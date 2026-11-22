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
require('../js/dag.js');
require('../js/optimizer.js');
require('../js/fixtures.js');
require('../js/telemetry.js');
const PP = globalThis.PP;

const SERVICE = PP.FIXTURES[0];
const model = PP.buildModel(SERVICE.yaml, PP).model;
const stats = PP.unitStatistics(model, SERVICE.history);
const cache = PP.cacheStats(model, SERVICE.history);
const RATES = { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 };

function report(opts) {
  opts = opts || {};
  const optimizer = PP.Optimizer.evaluate({
    model: model, unitStats: stats, history: SERVICE.history,
    cache: cache, watchPatterns: SERVICE.watchPatterns, rates: RATES,
    bootstrap: 0.5, trials: opts.trials || 96
  });
  return PP.buildTelemetryReport({
    fixtureId: SERVICE.id,
    model: model,
    opts: { pool: 20, bootstrap: 0.5, runsPerDay: 24, daysPerMonth: 30 },
    rates: RATES,
    simulation: PP.simulate(model, stats, { pool: 20, bootstrap: 0.5 }),
    critical: PP.criticalPath(model, stats, 0.5),
    cost: PP.runCost(model, stats, RATES, 0.5),
    cache: cache,
    clusters: PP.clusterFailures(SERVICE.history),
    health: null,
    optimizer: optimizer
  });
}

/* ---------- telemetry report ---------- */

test('telemetry report carries schema and provenance', () => {
  const r = report();
  assert.equal(r.schema, 'pipelinepulse-telemetry/1');
  assert.equal(r.fixture, SERVICE.id);
  assert.equal(r.model.jobs, model.order.length);
  assert.equal(r.model.waves, model.waves.length);
});

test('telemetry report embeds the control options', () => {
  const r = report();
  assert.equal(r.options.pool, 20);
  assert.equal(r.options.bootstrap, 0.5);
  assert.deepEqual(r.options.rates, RATES);
});

test('telemetry report carries the measured wall, critical path and cost', () => {
  const r = report();
  assert.ok(r.measurement.wallMinutes > 0);
  assert.ok(Array.isArray(r.measurement.criticalPath));
  assert.ok(r.measurement.criticalMinutes > 0);
  assert.ok(r.measurement.costPerRun > 0);
  assert.ok(r.measurement.cacheHitRate !== null);
});

test('telemetry report embeds all five optimizer presets plus baseline', () => {
  const r = report();
  assert.ok(r.optimizer.baseline);
  assert.equal(r.optimizer.presets.length, 5);
  assert.equal(r.optimizer.trials, 96);
  assert.ok(r.optimizer.recommended);
});

test('telemetry report preset rows carry the promised metrics', () => {
  const r = report();
  r.optimizer.presets.forEach(function (p) {
    ['id', 'wallP50', 'wallP95', 'billableMinutes', 'costPerRun', 'minutesSaved', 'costDelta', 'minutesPerDollar']
      .forEach(function (k) {
        assert.ok(k in p, 'preset row missing ' + k);
      });
    assert.ok('bottleneck' in p);
  });
});

/* ---------- CSV export ---------- */

test('telemetryCsv emits a header plus one row per pipeline variant', () => {
  const csv = PP.telemetryCsv(report());
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'section,name,wall_p50_min,wall_p95_min,billable_min,cost_per_run_usd,bottleneck,min_saved,cost_delta,min_per_dollar');
  assert.equal(lines.length - 1, 7, 'header + 6 rows, trailing newline leaves an empty last element');
  assert.match(lines[1], /^baseline,Baseline CI Pipeline,/);
});

test('telemetryCsv neutralizes formula injection in names', () => {
  const r = report();
  r.optimizer.presets[0].id = '=cmd|"/C calc"!A0';
  const csv = PP.telemetryCsv(r);
  assert.ok(csv.indexOf("'=cmd|") !== -1, 'leading quote neutralizes the formula');
});

test('telemetryCsv quotes cells that contain commas', () => {
  const r = report();
  r.optimizer.presets[0].bottleneck = 'e2e, "macos"';
  const csv = PP.telemetryCsv(r);
  assert.match(csv, /"e2e, ""macos"""/);
});

test('telemetryCsv CRLF terminates the output', () => {
  const csv = PP.telemetryCsv(report());
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(/\n(?!\r)/.test(csv.replace(/\r\n/g, '')), false);
});

/* ---------- Markdown brief ---------- */

test('telemetryMarkdown opens with the brief title', () => {
  assert.match(PP.telemetryMarkdown(report()), /^# PipelinePulse optimization brief/);
});

test('telemetryMarkdown lists every preset id', () => {
  const md = PP.telemetryMarkdown(report());
  ['matrix-shard-x4', 'cache-hit', 'path-filter', 'fail-fast', 'combined-turbo']
    .forEach(function (id) {
      assert.ok(md.indexOf(id) !== -1, 'md missing ' + id);
    });
});

test('telemetryMarkdown names the recommended preset and seed', () => {
  const r = report();
  const md = PP.telemetryMarkdown(r);
  assert.match(md, new RegExp('Recommended preset: ' + r.optimizer.recommended));
  assert.match(md, /seed 0xc0ffee/i);
  assert.match(md, /96 trials/);
});

test('telemetryMarkdown carries the critical path join', () => {
  const r = report();
  const md = PP.telemetryMarkdown(r);
  assert.ok(md.indexOf(r.measurement.criticalPath.join(' > ')) !== -1);
});

/* ---------- signed export end to end ---------- */

test('a signed report verifies clean', () => {
  const s = PP.signObject(report());
  assert.equal(PP.verifySignedObject(s).ok, true);
});

test('flipping one optimizer number invalidates the signature', () => {
  const s = PP.signObject(report());
  s.payload.optimizer.presets[0].wallP50 += 0.01;
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('editing the recommended preset invalidates the signature', () => {
  const s = PP.signObject(report());
  s.payload.optimizer.recommended = 'baseline';
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('the signature survives an insightsJson round trip', () => {
  const s = PP.signObject(report());
  const parsed = JSON.parse(PP.insightsJson(s));
  assert.equal(PP.verifySignedObject(parsed).ok, true);
});

test('two reports built from the same inputs sign identically', () => {
  assert.equal(PP.signObject(report()).sha256, PP.signObject(report()).sha256);
});
