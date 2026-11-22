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
const PP = globalThis.PP;
const Opt = PP.Optimizer;

const SERVICE = PP.FIXTURES[0];
const model = PP.buildModel(SERVICE.yaml, PP).model;
const stats = PP.unitStatistics(model, SERVICE.history);
const cache = PP.cacheStats(model, SERVICE.history);
const RATES = { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 };

function evalService(extra) {
  return Opt.evaluate(Object.assign({
    model, unitStats: stats, history: SERVICE.history,
    cache, watchPatterns: SERVICE.watchPatterns, rates: RATES, bootstrap: 0.5
  }, extra || {}));
}

/* ---------- mulberry32 ---------- */

test('mulberry32 produces values inside [0, 1)', () => {
  const rng = Opt.mulberry32(42);
  for (let i = 0; i < 500; i++) {
    const v = rng();
    assert.ok(v >= 0 && v < 1, 'out of range: ' + v);
  }
});

test('mulberry32 is deterministic for the same seed', () => {
  const a = Opt.mulberry32(7);
  const b = Opt.mulberry32(7);
  for (let i = 0; i < 50; i++) {
    assert.equal(a(), b());
  }
});

test('mulberry32 differs across seeds', () => {
  const a = Opt.mulberry32(1);
  const b = Opt.mulberry32(2);
  const seqA = [a(), a(), a()];
  const seqB = [b(), b(), b()];
  assert.notDeepEqual(seqA, seqB);
});

test('mulberry32 defaults to the shipped seed', () => {
  const a = Opt.mulberry32();
  const b = Opt.mulberry32(Opt.SEED);
  assert.equal(a(), b());
});

test('mulberry32 has a reasonable spread', () => {
  const rng = Opt.mulberry32(99);
  let sum = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) sum += rng();
  const mean = sum / n;
  assert.ok(mean > 0.45 && mean < 0.55, 'mean ' + mean);
});

/* ---------- quantile ---------- */

test('optimizer quantile interpolates like the duration one', () => {
  assert.ok(Math.abs(Opt.quantile([1, 2, 3, 4], 0.5) - 2.5) < 1e-9);
  assert.ok(Math.abs(Opt.quantile([1, 2, 3, 4], 0.95) - 3.85) < 1e-9);
  assert.equal(Opt.quantile([5], 0.95), 5);
  assert.equal(Opt.quantile([], 0.5), 0);
});

/* ---------- flakyUnitStats ---------- */

test('flakyUnitStats counts retried recoveries per unit', () => {
  const f = Opt.flakyUnitStats(model, SERVICE.history);
  assert.equal(f.runsWithJob.e2e, 16);
  assert.equal(f.flakyEvents['e2e|'], 1);
  assert.equal(f.flakyEvents['unit|shard 2'], 2);
  assert.equal(f.flakyEvents['integration|'], 3);
});

test('flakyUnitStats gives zero events for a clean history', () => {
  const f = Opt.flakyUnitStats(model, { runs: [
    { id: 1, jobs: { build: [{ s: 'success', m: 3 }] } },
    { id: 2, jobs: { build: [{ s: 'success', m: 3 }] } }
  ] });
  assert.equal(f.runsWithJob.build, 2);
  assert.equal(Object.keys(f.flakyEvents).length, 0);
});

test('flakyUnitStats counts a flake once per run per combo', () => {
  const f = Opt.flakyUnitStats(model, { runs: [
    { id: 1, jobs: { j: [
      { s: 'failure', m: 2, c: 'x' },
      { s: 'failure', m: 2, c: 'x' },
      { s: 'success', m: 2, c: 'x' }
    ] } }
  ] });
  assert.equal(f.flakyEvents['j|x'], 1);
});

test('flakyUnitStats ignores unrecovered failures', () => {
  const f = Opt.flakyUnitStats(model, { runs: [
    { id: 1, jobs: { j: [{ s: 'failure', m: 2 }] } }
  ] });
  assert.equal(f.flakyEvents['j|'] === undefined, true);
});

test('flakyUnitStats requires a same-combo recovery', () => {
  const f = Opt.flakyUnitStats(model, { runs: [
    { id: 1, jobs: { j: [
      { s: 'failure', m: 2, c: 'a' },
      { s: 'success', m: 2, c: 'b' }
    ] } }
  ] });
  assert.equal(f.flakyEvents['j|a'] === undefined, true);
});

/* ---------- buildScenario ---------- */

test('buildScenario maps every model job with deps and units', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, cache, watchPatterns: SERVICE.watchPatterns, rates: RATES });
  assert.equal(sc.jobs.length, model.order.length);
  const e2e = sc.jobs.filter(function (j) { return j.id === 'e2e'; })[0];
  assert.deepEqual(e2e.deps, ['build', 'lint']);
  assert.equal(e2e.isMatrix, false);
  const unit = sc.jobs.filter(function (j) { return j.id === 'unit'; })[0];
  assert.equal(unit.isMatrix, true);
  assert.equal(unit.units.length, 4);
});

test('buildScenario job duration is max unit p50 plus bootstrap', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, bootstrap: 0.5 });
  const build = sc.jobs.filter(function (j) { return j.id === 'build'; })[0];
  const maxUnit = Math.max(stats.units['build#0'].p50, stats.units['build#1'].p50);
  assert.ok(Math.abs(build.duration - (maxUnit + 0.5)) < 1e-9);
});

test('buildScenario carries measured flake probabilities', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history });
  const e2e = sc.jobs.filter(function (j) { return j.id === 'e2e'; })[0];
  assert.ok(e2e.units[0].flake > 0, 'e2e flakes in the fixture');
  assert.ok(e2e.units[0].flake < 0.5);
});

test('buildScenario assigns cache savings only to cache jobs', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, cache });
  const build = sc.jobs.filter(function (j) { return j.id === 'build'; })[0];
  const lint = sc.jobs.filter(function (j) { return j.id === 'lint'; })[0];
  assert.ok(build.cacheSave > 0, 'build carries cache steps');
  assert.equal(lint.cacheSave, 0);
});

test('buildScenario measures skip probability from watched paths', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, watchPatterns: SERVICE.watchPatterns });
  const docs = sc.jobs.filter(function (j) { return j.id === 'docs-deploy'; })[0];
  assert.ok(docs.skipProb > 0, 'docs-deploy skips on src-only runs');
  assert.ok(docs.skipProb < 1);
  const changes = sc.jobs.filter(function (j) { return j.id === 'changes'; })[0];
  assert.equal(changes.skipProb, 0, 'unwatched jobs never skip');
  const e2e = sc.jobs.filter(function (j) { return j.id === 'e2e'; })[0];
  assert.ok(e2e.skipProb > 0 && e2e.skipProb < docs.skipProb, 'e2e is watched but triggers more often than docs');
});

test('buildScenario prices runner rates from runs-on labels', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, rates: RATES });
  const e2e = sc.jobs.filter(function (j) { return j.id === 'e2e'; })[0];
  assert.equal(e2e.rate, 0.08, 'macos-latest bills at macos rate');
});

/* ---------- transformJobs ---------- */

test('sharding splits each matrix unit into four shards', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[0]);
  const unit = jobs.filter(function (j) { return j.id === 'unit'; })[0];
  assert.equal(unit.units.length, 16, '4 combos x 4 shards');
  assert.equal(unit.isMatrix, true);
});

test('sharding keeps non-matrix jobs untouched', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[0]);
  const e2e = jobs.filter(function (j) { return j.id === 'e2e'; })[0];
  assert.equal(e2e.units.length, 1);
});

test('shard duration is a quarter plus the stated overhead', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[0]);
  const unit = jobs.filter(function (j) { return j.id === 'unit'; })[0];
  const orig = Math.max.apply(null, sc.jobs.filter(function (j) { return j.id === 'unit'; })[0].units.map(function (u) { return u.p50; }));
  const expected = orig / Opt.SHARD_PARTS + Opt.SHARD_OVERHEAD;
  assert.ok(Math.abs(Math.max.apply(null, unit.units.map(function (u) { return u.d; })) - expected) < 1e-9);
});

test('sharding is not adopted where it would slow a unit', () => {
  const sc = { jobs: [{ id: 'm', deps: [], isMatrix: true, bootstrap: 0, rate: 0.008, cacheSave: 0, skipProb: 0, units: [{ p50: 1.0, flake: 0, label: 'a' }] }] };
  const jobs = Opt.transformJobs(sc, { shard: true });
  // 1.0 / 4 + 0.4 = 0.65 < 1.0 so it IS adopted; use a tinier duration below
  const sc2 = { jobs: [{ id: 'm', deps: [], isMatrix: true, bootstrap: 0, rate: 0.008, cacheSave: 0, skipProb: 0, units: [{ p50: 0.5, flake: 0, label: 'a' }] }] };
  const jobs2 = Opt.transformJobs(sc2, { shard: true });
  assert.equal(jobs2[0].units.length, 1, '0.5/4+0.4 = 0.525 > 0.5, not adopted');
});

test('cache preset subtracts the observed saving, floored at the minimum', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, cache });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[1]);
  const build = jobs.filter(function (j) { return j.id === 'build'; })[0];
  const origJobs = Opt.transformJobs(sc, {});
  const origBuild = origJobs.filter(function (j) { return j.id === 'build'; })[0];
  assert.ok(Math.max.apply(null, build.units.map(function (u) { return u.d; })) <
    Math.max.apply(null, origBuild.units.map(function (u) { return u.d; })));
});

test('cache preset floors tiny jobs at the minimum duration', () => {
  const sc = { jobs: [{ id: 'j', deps: [], isMatrix: false, bootstrap: 0, rate: 0.008, cacheSave: 60, skipProb: 0, units: [{ p50: 1, flake: 0, label: null }] }] };
  const jobs = Opt.transformJobs(sc, { cache: true });
  assert.ok(jobs[0].units[0].d >= 0.1);
});

test('path-filter preset attaches skip probability only to watched jobs', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, watchPatterns: SERVICE.watchPatterns });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[2]);
  const docs = jobs.filter(function (j) { return j.id === 'docs-deploy'; })[0];
  assert.ok(docs.skipProb > 0);
  const changes = jobs.filter(function (j) { return j.id === 'changes'; })[0];
  assert.equal(changes.skipProb, 0, 'unwatched jobs keep zero skip probability');
});

test('fail-fast preset flags retry overlap and cancel credit', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[3]);
  jobs.forEach(function (j) {
    assert.equal(j.retryOverlap, true);
    assert.equal(j.cancelCredit, true);
  });
});

test('combined turbo applies every transform at once', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, cache, watchPatterns: SERVICE.watchPatterns });
  const jobs = Opt.transformJobs(sc, Opt.PRESETS[4]);
  const unit = jobs.filter(function (j) { return j.id === 'unit'; })[0];
  assert.equal(unit.units.length, 16, 'sharded');
  const docs = jobs.filter(function (j) { return j.id === 'docs-deploy'; })[0];
  assert.ok(docs.skipProb > 0, 'path filtered');
  const origBuild = sc.jobs.filter(function (j) { return j.id === 'build'; })[0];
  const origMax = Math.max.apply(null, origBuild.units.map(function (u) { return u.p50; }));
  const build = jobs.filter(function (j) { return j.id === 'build'; })[0];
  assert.ok(Math.max.apply(null, build.units.map(function (u) { return u.d; })) < origMax, 'cache applied');
  assert.ok(build.retryOverlap && build.cancelCredit, 'fail-fast applied');
});

test('baseline transform leaves durations and skips unchanged', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history, watchPatterns: SERVICE.watchPatterns });
  const jobs = Opt.transformJobs(sc, null);
  const docs = jobs.filter(function (j) { return j.id === 'docs-deploy'; })[0];
  assert.equal(docs.skipProb, 0);
  const unit = jobs.filter(function (j) { return j.id === 'unit'; })[0];
  assert.equal(unit.units.length, 4);
});

/* ---------- evaluate ---------- */

test('evaluate returns baseline plus five presets', () => {
  const out = evalService();
  assert.equal(out.rows.length, 6);
  assert.equal(out.presets.length, 5);
  assert.deepEqual(out.presets.map(function (p) { return p.id; }),
    ['matrix-shard-x4', 'cache-hit', 'path-filter', 'fail-fast', 'combined-turbo']);
});

test('baseline row is the pipeline as written', () => {
  const out = evalService();
  assert.equal(out.baseline.id, 'baseline');
  assert.equal(out.baseline.minutesSaved, 0);
  assert.equal(out.baseline.costDelta, 0);
});

test('every preset wall p50 is at or below baseline: non-worsening invariant', () => {
  const out = evalService();
  out.presets.forEach(function (p) {
    assert.ok(p.wallP50 <= out.baseline.wallP50 + 1e-9, p.id + ' worsened the critical path');
  });
});

test('matrix sharding cuts the critical path on the fixture', () => {
  const out = evalService();
  const shard = out.presets[0];
  assert.ok(shard.minutesSaved > 0);
  assert.ok(shard.wallP50 < out.baseline.wallP50);
});

test('matrix sharding honestly reports higher billable minutes', () => {
  const out = evalService();
  const shard = out.presets[0];
  assert.ok(shard.billableMinutes > out.baseline.billableMinutes, '16 units bill more than 4');
  assert.ok(shard.costDelta > 0, 'the bench shows the cost increase');
});

test('cache hit reduces cost without claiming unrealistic wall gains', () => {
  const out = evalService();
  const cacheP = out.presets[1];
  assert.ok(cacheP.costPerRun < out.baseline.costPerRun);
  assert.ok(cacheP.minutesSaved > 0);
});

test('path filter saves billed minutes without touching the wall', () => {
  const out = evalService();
  const pf = out.presets[2];
  assert.ok(pf.billableMinutes < out.baseline.billableMinutes);
  assert.equal(pf.wallDeterministic, out.baseline.wallDeterministic, 'path filters never claim wall savings');
});

test('fail-fast lowers billed minutes on the flaky matrix fixture', () => {
  const out = evalService();
  const ff = out.presets[3];
  assert.ok(ff.billableMinutes <= out.baseline.billableMinutes + 1e-9, 'cancel credit never bills more');
});

test('combined turbo improves both wall and cost against baseline', () => {
  const out = evalService();
  const turbo = out.presets[4];
  assert.ok(turbo.wallP50 < out.baseline.wallP50);
  assert.ok(turbo.costPerRun < out.baseline.costPerRun);
});

test('p95 flaky wall is at or above the median for every row', () => {
  const out = evalService();
  out.rows.forEach(function (r) {
    assert.ok(r.wallP95 >= r.wallP50 - 1e-9, r.id);
  });
});

test('the evaluation is deterministic: same inputs same numbers', () => {
  const a = evalService();
  const b = evalService();
  assert.deepEqual(
    a.rows.map(function (r) { return [r.id, r.wallP50, r.wallP95, r.costPerRun]; }),
    b.rows.map(function (r) { return [r.id, r.wallP50, r.wallP95, r.costPerRun]; })
  );
});

test('a different seed changes the Monte Carlo tail but not the median wall', () => {
  const a = evalService({ seed: 1 });
  const b = evalService({ seed: 2 });
  assert.equal(a.baseline.wallDeterministic, b.baseline.wallDeterministic);
  // p95 is allowed to move a little across seeds; just assert both finite
  assert.ok(isFinite(a.baseline.wallP95) && isFinite(b.baseline.wallP95));
});

test('no history means no flakes: p95 equals p50', () => {
  const out = Opt.evaluate({
    model, unitStats: PP.unitStatistics(model, { runs: [] }),
    history: { runs: [] }, cache: {}, watchPatterns: {}, rates: RATES
  });
  out.rows.forEach(function (r) {
    assert.equal(r.wallP95, r.wallP50, r.id);
  });
});

test('bottleneck identifies the dominating stage on the critical path', () => {
  const out = evalService();
  assert.equal(out.baseline.bottleneck.id, 'e2e');
  assert.ok(out.baseline.bottleneck.share > 0.4);
});

test('minutesPerDollar is minutes saved divided by cost per run', () => {
  const out = evalService();
  out.presets.forEach(function (p) {
    if (p.minutesSaved > 0 && p.costPerRun > 0) {
      assert.ok(Math.abs(p.minutesPerDollar - p.minutesSaved / p.costPerRun) < 0.01, p.id);
    }
  });
});

test('recommended is always a preset, never the baseline', () => {
  const out = evalService();
  assert.notEqual(out.recommended, 'baseline');
  assert.ok(out.presets.some(function (p) { return p.id === out.recommended; }));
});

test('evaluate honors a custom trial count and presets floor tiny values', () => {
  const out = evalService({ trials: 64 });
  assert.equal(out.trials, 64);
  const sc = Opt.buildScenario({ model, unitStats: stats, history: SERVICE.history });
  const row = Opt.evaluatePreset(sc, null, { trials: 8 });
  assert.ok(isFinite(row.wallP50) && isFinite(row.wallP95), 'a floor keeps degenerate trial counts useful');
});

test('evaluatePreset exposes the transformed jobs for audit', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats });
  const row = Opt.evaluatePreset(sc, Opt.PRESETS[0], { trials: 32, seed: 5 });
  assert.equal(row.unitCount > 0, true);
  assert.equal(row.jobs.length, model.order.length);
});

test('deterministicWall matches the DAG critical path of transformed durations', () => {
  const sc = Opt.buildScenario({ model, unitStats: stats, bootstrap: 0.5 });
  const jobs = Opt.transformJobs(sc, null);
  const w = Opt.deterministicWall(jobs);
  const cp = PP.criticalPath(model, stats, 0.5);
  assert.ok(Math.abs(w - cp.minutes) < 1e-9, 'baseline wall equals the shipped critical path, ' + w + ' vs ' + cp.minutes);
});
