'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

require('../js/yaml.js');
require('../js/model.js');
require('../js/duration.js');
require('../js/cost.js');
require('../js/failures.js');
require('../js/savings.js');
require('../js/insights.js');
require('../js/fixtures.js');
const PP = globalThis.PP;

function build(yaml) { return PP.buildModel(yaml, PP); }

/* ---------- the whole app wiring smoke runs clean ---------- */

test('dom smoke script passes every wiring check', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'dom-smoke.js')], { encoding: 'utf8' });
  assert.match(out, /dom smoke: \d+ checks passed/);
});

/* ---------- model edge cases ---------- */

test('a jobs section that is not a mapping is a clear error', () => {
  const r = build('jobs: [a, b]');
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /jobs/);
});

test('an empty jobs mapping is an error', () => {
  const r = build('jobs: {}');
  assert.equal(r.ok, false);
});

test('steps with uses and with parse, with is tolerated with a warning', () => {
  const r = build('jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Checkout\n        uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n      - run: npm test\n');
  assert.equal(r.ok, true);
  const steps = r.model.jobs.a.steps;
  assert.equal(steps.length, 2);
  assert.equal(steps[0].name, 'Checkout');
  assert.equal(steps[0].uses, 'actions/checkout@v4');
  assert.equal(steps[1].run, 'npm test');
  assert.ok(r.warnings.some(function (w) { return /"with"/.test(w); }));
});

test('timeout-minutes numeric value is stored on the job', () => {
  const r = build('jobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 15\n    steps:\n      - run: x\n');
  assert.equal(r.ok, true);
  assert.equal(r.model.jobs.a.timeoutMinutes, 15);
});

test('steps must be a list, a scalar steps key errors', () => {
  const r = build('jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: run x\n');
  assert.equal(r.ok, false);
});

test('a job can depend on a job declared after it in the document', () => {
  const r = build('jobs:\n  b:\n    runs-on: ubuntu-latest\n    needs: a\n    steps:\n      - run: x\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: y\n');
  assert.equal(r.ok, true);
  assert.deepEqual(r.model.jobs.b.needs, ['a']);
});

test('waves respect dependencies even when document order is reversed', () => {
  const r = build('jobs:\n  b:\n    runs-on: ubuntu-latest\n    needs: a\n    steps:\n      - run: x\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: y\n');
  assert.deepEqual(r.model.waves, [['a'], ['b']], 'a schedules before its dependent b');
  assert.deepEqual(r.model.order, ['b', 'a'], 'order keeps document order for display');
});

test('waves are disjoint and cover every job', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const seen = new Set();
  model.waves.forEach(function (wave) {
    wave.forEach(function (id) {
      assert.equal(seen.has(id), false, id + ' appears in two waves');
      seen.add(id);
    });
  });
  assert.equal(seen.size, model.order.length);
});

/* ---------- runner classification ---------- */

test('runner kinds classify hosted labels and default unknowns to linux', () => {
  assert.equal(PP.kindOf('windows-2022'), 'windows');
  assert.equal(PP.kindOf('windows-2019'), 'windows');
  assert.equal(PP.kindOf('macos-latest'), 'macos');
  assert.equal(PP.kindOf('ubuntu-22.04'), 'linux');
  assert.equal(PP.kindOf('self-hosted'), 'self-hosted');
  assert.equal(PP.kindOf('my-custom-runner'), 'linux', 'unknown labels bill at linux rates');
  assert.equal(PP.kindOf(''), 'linux');
});

/* ---------- path filters ---------- */

test('double star glob crosses directories, single star does not', () => {
  assert.equal(PP.pathsChanged(['src/deep/x.js'], ['src/**/*.js']), true);
  assert.equal(PP.pathsChanged(['a/b.js'], ['*.js']), false, 'single star stays within one path segment');
  assert.equal(PP.pathsChanged(['a/b.py'], ['*.js']), false);
});

test('pathsChanged treats empty inputs conservatively', () => {
  assert.equal(PP.pathsChanged(['a/b.js'], []), false, 'no watch patterns means no match');
  assert.equal(PP.pathsChanged([], ['*.js']), true, 'an unknown changed set errs toward running the job');
});

test('literal file paths match exactly', () => {
  assert.equal(PP.pathsChanged(['package.json'], ['package.json']), true);
  assert.equal(PP.pathsChanged(['a/package.json'], ['package.json']), false);
});

/* ---------- failure clustering edge cases ---------- */

test('normalizeSignature strips quoted numbers and hashes', () => {
  const a = PP.normalizeSignature('test failed at line 42 of spec.js');
  const b = PP.normalizeSignature('test failed at line 99 of spec.js');
  assert.equal(a, b);
  const c = PP.normalizeSignature('Error 0xdeadbeef in module');
  assert.equal(/\b0xdeadbeef\b/i.test(c), false, 'the leading hex prefix digits collapse');
});

test('jobFlakiness gives a passing job a zero score', () => {
  const hist = { runs: [
    { jobs: { a: [{ s: 'success', m: 2 }] } },
    { jobs: { a: [{ s: 'success', m: 2 }] } }
  ] };
  const clusters = PP.clusterFailures(hist);
  const flaky = PP.jobFlakiness(clusters);
  assert.ok(clusters.length === 0 || (flaky.a || { score: 0 }).score === 0);
});

/* ---------- insights integration on fixtures ---------- */

test('health score for the shipped service fixture lands in a sane band', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const sim = PP.simulate(model, st, { pool: 4, bootstrap: 0.5 });
  const h = PP.healthScore({
    simulation: sim,
    critical: PP.criticalPath(model, st, 0.5),
    cost: PP.runCost(model, st, { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 }, 0.5),
    cache: PP.cacheStats(model, SERVICE.history),
    failureRate: 0.3,
    hasHistory: true
  });
  assert.ok(h.score > 20 && h.score < 95, 'score ' + h.score);
  assert.equal(h.scoredComponents, 4);
});

test('critical path alignment is perfect when the wall equals the critical path', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const cp = PP.criticalPath(model, st, 0.5);
  const sim = PP.simulate(model, st, { pool: 40, bootstrap: 0.5 });
  assert.ok(Math.abs(sim.wall - cp.minutes) < 0.5, 'wall meets critical path on a big pool');
  const h = PP.healthScore({ simulation: sim, critical: cp, cost: {}, cache: {}, hasHistory: false });
  const comp = h.components[1];
  assert.ok(comp.score > 95, 'alignment nearly perfect, got ' + comp.score);
});

test('the sweep of the service fixture finds a zero queue pool inside the ladder', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const sw = PP.poolSweep({
    pools: [1, 2, 4, 6, 8, 12, 16, 20],
    simulate: function (n) { return PP.simulate(model, st, { pool: n, bootstrap: 0.5 }); }
  });
  assert.ok(sw.noQueue, 'some pool eliminates queueing');
  assert.ok(sw.noQueue.pool <= 20);
});

/* ---------- yaml edges not covered elsewhere ---------- */

test('numeric strings in needs stay strings', () => {
  const r = build('jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: x\n  b:\n    runs-on: ubuntu-latest\n    needs: [a, "a"]\n    steps:\n      - run: y\n');
  assert.equal(r.ok, true);
  assert.deepEqual(r.model.jobs.b.needs, ['a'], 'dedupe happens after coercion to strings');
});

test('runs-on with a matrix expression string is kept verbatim', () => {
  const r = build('jobs:\n  a:\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: x\n');
  assert.equal(r.ok, true);
  assert.equal(r.model.jobs.a.runsOn[0], '${{ matrix.os }}');
});

test('windows line endings and crlf inside a real workflow parse', () => {
  const yaml = 'name: ci\r\njobs:\r\n  a:\r\n    runs-on: ubuntu-latest\r\n    steps:\r\n      - run: npm test\r\n';
  const r = build(yaml);
  assert.equal(r.ok, true);
  assert.equal(r.model.name, 'ci');
});

test('a workflow with only on push and no name parses', () => {
  const r = build('on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: x\n');
  assert.equal(r.ok, true);
  assert.equal(r.model.name, null);
});

/* ---------- duration statistics ---------- */

test('attemptList filters to one matrix combination when asked', () => {
  const SERVICE = PP.FIXTURES[0];
  const c0 = PP.attemptList(SERVICE.history, 'build', 'node 18');
  const c1 = PP.attemptList(SERVICE.history, 'build', 'node 20');
  assert.ok(c0.length > 0 && c1.length > 0);
  c0.forEach(function (a) { assert.equal(a.combo, 'node 18'); });
  c1.forEach(function (a) { assert.equal(a.combo, 'node 20'); });
});

test('quantile on a single element returns that element', () => {
  assert.equal(PP.quantile([7], 0.5), 7);
  assert.equal(PP.quantile([7], 0.99), 7);
});

test('jobShare of an unknown job id is zero', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const sim = PP.simulate(model, st, { pool: 4, bootstrap: 0.5 });
  assert.equal(PP.jobShare(sim, 'no-such-job'), 0);
});

test('stateSignature differs between the two shipped fixture models', () => {
  const sigs = PP.FIXTURES.slice(0, 2).map(function (f) {
    const m = PP.buildModel(f.yaml, PP).model;
    const st = PP.unitStatistics(m, f.history);
    return PP.stateSignature({
      simulation: PP.simulate(m, st, { pool: 4, bootstrap: 0.5 }),
      cost: PP.runCost(m, st, { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 }, 0.5),
      clusters: PP.clusterFailures(f.history),
      jobCount: m.order.length
    });
  });
  assert.notEqual(sigs[0], sigs[1]);
});
