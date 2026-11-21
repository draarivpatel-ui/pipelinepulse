'use strict';

const test = require('node:test');
const assert = require('node:assert');

require('../js/yaml.js');
require('../js/model.js');
require('../js/duration.js');
require('../js/cost.js');
require('../js/failures.js');
require('../js/savings.js');
require('../js/insights.js');
require('../js/fixtures.js');
const PP = globalThis.PP;

const SERVICE = PP.FIXTURES[0];
const model = PP.buildModel(SERVICE.yaml, PP).model;
const stats = PP.unitStatistics(model, SERVICE.history);
const RATES = { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 };
const sim = PP.simulate(model, stats, { pool: 3, bootstrap: 0.5 });
const critical = PP.criticalPath(model, stats, 0.5);
const cost = PP.runCost(model, stats, RATES, 0.5);
const cache = PP.cacheStats(model, SERVICE.history);
const clusters = PP.clusterFailures(SERVICE.history);

function simFor(n) { return PP.simulate(model, stats, { pool: n, bootstrap: 0.5 }); }

/* ---------- csvCell formula safety ---------- */

test('csvCell prefixes formula triggers so spreadsheets keep them inert', () => {
  assert.equal(PP.csvCell('=cmd|calc'), "'=cmd|calc");
  assert.equal(PP.csvCell('+1-1'), "'+1-1");
  assert.equal(PP.csvCell('-10'), "'-10");
  assert.equal(PP.csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(PP.csvCell('\t=payload'), "'\t=payload");
});

test('csvCell leaves ordinary values untouched', () => {
  assert.equal(PP.csvCell('build'), 'build');
  assert.equal(PP.csvCell(12.5), '12.5');
  assert.equal(PP.csvCell('node 18'), 'node 18');
  assert.equal(PP.csvCell(''), '');
  assert.equal(PP.csvCell(null), '');
  assert.equal(PP.csvCell(undefined), '');
});

test('csvCell quotes commas, quotes and line breaks and doubles inner quotes', () => {
  assert.equal(PP.csvCell('a,b'), '"a,b"');
  assert.equal(PP.csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(PP.csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(PP.csvCell('=x,"y"'), '"\'=x,""y"""');
});

test('tableToCsv emits CRLF rows and guards every cell', () => {
  const csv = PP.tableToCsv(['name', 'value'], [['=bad', 'a,b'], ['ok', 1]]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'name,value');
  assert.equal(lines[1], "'=bad,\"a,b\"");
  assert.equal(lines[2], 'ok,1');
  assert.ok(csv.endsWith('\r\n'));
});

test('insightsJson round trips through JSON.parse', () => {
  const parsed = JSON.parse(PP.insightsJson({ a: 1, b: '<script>' }));
  assert.equal(parsed.a, 1);
  assert.equal(parsed.b, '<script>');
  assert.ok(PP.insightsJson({}).endsWith('\n'));
});

/* ---------- healthScore ---------- */

test('healthScore reports all four components with weights', () => {
  const h = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0.25, hasHistory: true });
  assert.equal(h.components.length, 4);
  const keys = h.components.map(function (c) { return c.key; });
  assert.deepEqual(keys, ['queue', 'critical', 'reliability', 'cache']);
  assert.ok(Math.abs(h.components.reduce(function (s, c) { return s + c.weight; }, 0) - 1) < 1e-9);
  h.components.forEach(function (c) { assert.notEqual(c.score, null, c.key + ' scored'); });
});

test('healthScore stays inside 0 to 100 and is deterministic', () => {
  const a = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0.4, hasHistory: true });
  const b = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0.4, hasHistory: true });
  assert.ok(a.score >= 0 && a.score <= 100);
  assert.equal(a.score, b.score);
});

test('healthScore without history excludes reliability and cache and renormalizes', () => {
  const h = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0, hasHistory: false });
  const scored = h.components.filter(function (c) { return c.score !== null; });
  assert.equal(scored.length, 2);
  assert.equal(h.components[2].score, null);
  assert.equal(h.components[3].score, null);
  assert.equal(h.hasHistory, false);
});

test('a pipeline with no cache steps is not punished on the cache component', () => {
  const noCache = { events: 0, hitRate: null };
  const h = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: noCache, failureRate: 0.1, hasHistory: true });
  const cacheComp = h.components[3];
  assert.equal(cacheComp.score, null);
  assert.equal(cacheComp.raw, null);
  // reliability still scored because history exists
  assert.notEqual(h.components[2].score, null);
});

test('healthScore rewards a perfect cache hit rate', () => {
  const perfect = { events: 10, hitRate: 1 };
  const terrible = { events: 10, hitRate: 0 };
  const good = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: perfect, failureRate: 0, hasHistory: true });
  const bad = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: terrible, failureRate: 0, hasHistory: true });
  assert.ok(good.score > bad.score);
  assert.equal(good.components[3].score, 100);
  assert.equal(bad.components[3].score, 0);
});

test('healthScore penalizes queue pressure and failures', () => {
  const congested = simFor(1);
  const roomy = simFor(40);
  const qc = PP.healthScore({ simulation: congested, critical: critical, cost: cost, cache: cache, failureRate: 0, hasHistory: true });
  const qr = PP.healthScore({ simulation: roomy, critical: critical, cost: cost, cache: cache, failureRate: 0, hasHistory: true });
  assert.ok(qr.components[0].score >= qc.components[0].score);
  const hf = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0.9, hasHistory: true });
  const lf = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0.05, hasHistory: true });
  assert.ok(lf.score > hf.score);
});

test('healthScore status bands follow the documented thresholds', () => {
  const mk = function (score) { return score >= 85 ? 'excellent' : score >= 70 ? 'good' : score >= 50 ? 'fair' : 'needs attention'; };
  const h = PP.healthScore({ simulation: simFor(40), critical: critical, cost: cost, cache: { events: 5, hitRate: 1 }, failureRate: 0, hasHistory: true });
  assert.equal(h.status, mk(h.score));
});

test('healthScore keeps a copy of the measured inputs for auditing', () => {
  const h = PP.healthScore({ simulation: sim, critical: critical, cost: cost, cache: cache, failureRate: 0, hasHistory: true });
  assert.equal(typeof h.queueMinutes, 'number');
  assert.equal(typeof h.criticalMinutes, 'number');
  assert.equal(typeof h.wallMinutes, 'number');
  assert.equal(typeof h.costPerRun, 'number');
  assert.equal(typeof h.note, 'string');
});

test('healthScore survives a sparse input object', () => {
  const h = PP.healthScore({});
  assert.ok(h.score >= 0 && h.score <= 100);
  assert.equal(h.hasHistory, false);
});

/* ---------- bottlenecks ---------- */

test('bottlenecks ranks units by duration descending and respects topN', () => {
  const b = PP.bottlenecks({ simulation: sim, topN: 3 });
  assert.equal(b.topUnits.length, 3);
  assert.ok(b.topUnits[0].duration >= b.topUnits[1].duration);
  assert.ok(b.topUnits[1].duration >= b.topUnits[2].duration);
  assert.equal(b.topUnits[0].jobId, 'e2e');
});

test('bottlenecks finds the worst queued unit on a tight pool', () => {
  const tight = simFor(1);
  const b = PP.bottlenecks({ simulation: tight, topN: 4 });
  assert.ok(b.worstQueueUnit, 'a single runner queues work');
  assert.ok(b.worstQueueUnit.queue > 0);
  assert.equal(b.queuedUnitCount, tight.queuedUnits.length);
  assert.ok(b.topQueuedUnits[0].queue >= b.topQueuedUnits[b.topQueuedUnits.length - 1].queue);
});

test('bottlenecks reports job level rollups and wall shares', () => {
  const b = PP.bottlenecks({ simulation: simFor(20), topN: 5 });
  assert.ok(b.topJobs.length > 0);
  assert.ok(b.topJobs[0].wall >= b.topJobs[1].wall);
  b.topUnits.forEach(function (u) {
    assert.ok(u.wallShare >= 0 && u.wallShare <= 1);
  });
  assert.equal(b.unitCount, simFor(20).units.length);
});

test('bottlenecks survives an empty simulation', () => {
  const b = PP.bottlenecks({ simulation: { units: [], jobs: {}, wall: 0 } });
  assert.deepEqual(b.topUnits, []);
  assert.equal(b.worstQueueUnit, null);
  assert.equal(b.unitCount, 0);
});

/* ---------- poolSweep ---------- */

test('poolSweep reruns the real simulation at every pool size', () => {
  const calls = [];
  const sw = PP.poolSweep({ pools: [1, 2, 4], simulate: function (n) { calls.push(n); return simFor(n); } });
  assert.deepEqual(calls, [1, 2, 4]);
  assert.equal(sw.rows.length, 3);
  assert.ok(Math.abs(sw.rows[0].wall - simFor(1).wall) < 1e-9);
});

test('poolSweep requires the shipped simulate callback', () => {
  assert.throws(function () { PP.poolSweep({ pools: [1] }); }, /simulate/);
});

test('poolSweep wall clock never increases as the pool grows', () => {
  const sw = PP.poolSweep({ pools: [1, 2, 4, 8, 16, 32], simulate: simFor });
  for (var i = 1; i < sw.rows.length; i++) {
    assert.ok(sw.rows[i].wall <= sw.rows[i - 1].wall + 1e-9, 'pool ' + sw.rows[i].pool + ' wall ' + sw.rows[i].wall);
  }
  // best is the smallest pool reaching the minimum wall, not the largest
  assert.equal(sw.best.pool, 4);
  assert.ok(sw.totalImprovement >= 0);
});

test('poolSweep reports the first pool with zero queued units', () => {
  const sw = PP.poolSweep({ pools: [1, 2, 4, 6, 8, 11, 12, 16], simulate: simFor });
  assert.ok(sw.noQueue);
  assert.equal(simFor(sw.noQueue.pool).queuedUnits.length, 0);
  if (sw.noQueue.pool > 1) {
    assert.ok(sw.rows.some(function (r) { return r.queuedUnits > 0; }));
  }
});

test('poolSweep marginal gain is measured against the previous row', () => {
  const sw = PP.poolSweep({ pools: [1, 2, 4, 8], simulate: simFor });
  assert.equal(sw.rows[0].marginalGain, 0);
  for (var i = 1; i < sw.rows.length; i++) {
    assert.ok(Math.abs(sw.rows[i].marginalGain - (sw.rows[i - 1].wall - sw.rows[i].wall)) < 1e-9);
  }
});

test('poolSweep picks a knee on the curve', () => {
  const sw = PP.poolSweep({ pools: [1, 2, 4, 8, 12, 16, 24, 32], simulate: simFor });
  assert.ok(sw.knee.pool >= 1);
  assert.ok(sw.knee.pool <= 32);
});

/* ---------- stateSignature ---------- */

test('stateSignature is stable for identical inputs', () => {
  const sig1 = PP.stateSignature({ simulation: sim, cost: cost, clusters: clusters, jobCount: model.order.length });
  const sig2 = PP.stateSignature({ simulation: sim, cost: cost, clusters: clusters, jobCount: model.order.length });
  assert.equal(sig1, sig2);
  assert.ok(sig1 >>> 0 === sig1, 'unsigned 32 bit');
});

test('stateSignature changes when the pool changes', () => {
  const a = PP.stateSignature({ simulation: simFor(3), cost: cost, clusters: clusters, jobCount: 7 });
  const b = PP.stateSignature({ simulation: simFor(4), cost: cost, clusters: clusters, jobCount: 7 });
  assert.notEqual(a, b);
});

test('stateSignature changes when the cost model changes', () => {
  const cheap = PP.runCost(model, stats, { linux: 0, windows: 0, macos: 0, 'self-hosted': 0 }, 0.5);
  const a = PP.stateSignature({ simulation: sim, cost: cost, clusters: clusters, jobCount: 7 });
  const b = PP.stateSignature({ simulation: sim, cost: cheap, clusters: clusters, jobCount: 7 });
  assert.notEqual(a, b);
});
