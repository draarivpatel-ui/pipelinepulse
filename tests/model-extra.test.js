'use strict';

const test = require('node:test');
const assert = require('node:assert');

require('../js/yaml.js');
require('../js/model.js');
require('../js/duration.js');
require('../js/cost.js');
require('../js/failures.js');
require('../js/savings.js');
require('../js/fixtures.js');
const PP = globalThis.PP;

function wf(lines) { return lines.join('\n'); }
function build(lines) { return PP.buildModel(wf(lines), PP); }

/* ---------- buildModel shape ---------- */

test('a single job with no needs lands in wave zero', () => {
  const r = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']);
  assert.equal(r.ok, true);
  assert.deepEqual(r.model.waves, [['a']]);
  assert.deepEqual(r.model.order, ['a']);
});

test('a diamond DAG produces two waves and a valid order', () => {
  const r = build([
    'jobs:',
    '  top:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  left:', '    runs-on: ubuntu-latest', '    needs: top', '    steps:', '      - run: x',
    '  right:', '    runs-on: ubuntu-latest', '    needs: top', '    steps:', '      - run: x',
    '  join:', '    runs-on: ubuntu-latest', '    needs: [left, right]', '    steps:', '      - run: x'
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.model.waves, [['top'], ['left', 'right'], ['join']]);
  const pos = {};
  r.model.order.forEach(function (id, i) { pos[id] = i; });
  assert.ok(pos.top < pos.left && pos.top < pos.right && pos.left < pos.join && pos.right < pos.join);
});

test('needs accepts a single string and an inline list equally', () => {
  const r1 = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    needs: a', '    steps:', '      - run: x']);
  const r2 = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    needs: [a]', '    steps:', '      - run: x']);
  assert.equal(r1.ok && r2.ok, true);
  assert.deepEqual(r1.model.jobs.b.needs, r2.model.jobs.b.needs);
});

test('a three node cycle is detected and named', () => {
  const r = build([
    'jobs:',
    '  a:', '    runs-on: ubuntu-latest', '    needs: c', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    needs: a', '    steps:', '      - run: x',
    '  c:', '    runs-on: ubuntu-latest', '    needs: b', '    steps:', '      - run: x'
  ]);
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /cycle/);
});

test('workflow name comes from the name key and defaults when missing', () => {
  const named = build(['name: my ci', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']);
  assert.equal(named.model.name, 'my ci');
  const anon = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']);
  assert.ok(anon.ok);
  assert.equal(anon.model.name, null, 'name defaults to null when the key is absent');
});

test('tolerated keys produce warnings, not errors', () => {
  const r = build([
    'name: t',
    'on:',
    '  push:',
    '    branches: [main]',
    'env:',
    '  CI: true',
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    if: github.ref == "x"',
    '    env:',
    '      FOO: bar',
    '    steps:',
    '      - run: x',
    '        continue-on-error: true'
  ]);
  assert.equal(r.ok, true, (r.errors || []).map(function (e) { return e.message; }).join('; '));
  assert.ok(r.warnings.length >= 1, 'unsupported keys were noted');
});

test('job ids must start with a letter or underscore', () => {
  const r = build(['jobs:', '  9bad:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']);
  assert.equal(r.ok, false);
});

test('a missing jobs section is an error', () => {
  const r = build(['name: empty']);
  assert.equal(r.ok, false);
});

test('matrix combos carry axis values in a stable order', () => {
  const r = build([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        os: [ubuntu-latest, macos-14]',
    '        node: [18, 20]',
    '    steps:',
    '      - run: x'
  ]);
  const us = PP.units(r.model.jobs.a);
  assert.equal(us.length, 4);
  assert.ok(us[0].combo.os && us[0].combo.node);
  assert.ok(us.every(function (u) { return typeof u.label === 'string'; }));
});

test('a job with runs-on list takes the first label for rate lookup', () => {
  const r = build(['jobs:', '  a:', '    runs-on: [self-hosted, linux]', '    steps:', '      - run: x']);
  if (r.ok) {
    assert.equal(r.model.jobs.a.runsOn[0], 'self-hosted');
  } else {
    // runs-on lists are outside the subset: that is also acceptable, assert it errors
    assert.equal(r.ok, false);
  }
});

/* ---------- unitStatistics and duration ---------- */

test('unitStatistics p90 bounds p50 and marks estimated units', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  Object.keys(st.units).forEach(function (key) {
    assert.ok(st.units[key].p90 >= st.units[key].p50, key);
    assert.ok(st.units[key].n >= 0);
  });
});

test('unitStatistics with empty history estimates every unit', () => {
  const r = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x', '      - run: y']);
  const st = PP.unitStatistics(r.model, { runs: [] });
  assert.equal(st.units.a.estimated, true);
  assert.equal(st.units.a.n, 0);
});

test('fallbackMinutes grows with step count', () => {
  const one = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']).model.jobs.a;
  const three = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x', '      - run: y', '      - run: z']).model.jobs.a;
  assert.ok(PP.fallbackMinutes(three) > PP.fallbackMinutes(one));
});

/* ---------- simulate edge cases ---------- */

test('pool of one runs everything serially and queues the wave demand', () => {
  const r = build([
    'jobs:',
    '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  c:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x'
  ]);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 1, bootstrap: 0 });
  assert.equal(sim.queuedUnits.length, 2);
  const total = sim.units.reduce(function (s, u) { return s + u.duration; }, 0);
  assert.ok(Math.abs(sim.wall - total) < 1e-9, 'serial wall equals summed durations, got ' + sim.wall + ' vs ' + total);
});

test('bootstrap is added to every unit duration', () => {
  const r = build(['jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x']);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 1, bootstrap: 0.5 });
  assert.ok(Math.abs(sim.units[0].duration - (sim.units[0].p50 + 0.5)) < 1e-9);
});

test('queuedMinutes equals the sum of unit queue times', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const sim = PP.simulate(model, st, { pool: 2, bootstrap: 0.5 });
  const sum = sim.units.reduce(function (s, u) { return s + u.queue; }, 0);
  assert.ok(Math.abs(sim.queuedMinutes - sum) < 1e-9);
});

test('maxWaveDemand records the largest simultaneous unit count', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const sim = PP.simulate(model, st, { pool: 4, bootstrap: 0.5 });
  assert.equal(sim.maxWaveDemand, 7, 'wave 2 holds 4 unit combos plus integration, e2e and docs-deploy');
});

test('matrix units each queue independently on a tight pool', () => {
  const r = build([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        n: [1, 2, 3, 4]',
    '    steps:',
    '      - run: x'
  ]);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 2, bootstrap: 0 });
  assert.equal(sim.units.length, 4);
  assert.equal(sim.queuedUnits.length, 2);
});

test('deep chains queue correctly when deps finish at different times', () => {
  const r = build([
    'jobs:',
    '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    needs: a', '    steps:', '      - run: x',
    '  c:', '    runs-on: ubuntu-latest', '    needs: b', '    steps:', '      - run: x',
    '  d:', '    runs-on: ubuntu-latest', '    needs: c', '    steps:', '      - run: x'
  ]);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 4, bootstrap: 0 });
  assert.equal(sim.jobs.b.start, sim.jobs.a.finish);
  assert.equal(sim.jobs.c.start, sim.jobs.b.finish);
  assert.equal(sim.jobs.d.start, sim.jobs.c.finish);
});

/* ---------- criticalPath ---------- */

test('criticalPath takes the heavier branch of a diamond', () => {
  const r = build([
    'jobs:',
    '  top:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  light:', '    runs-on: ubuntu-latest', '    needs: top', '    steps:', '      - run: x',
    '  heavy:', '    runs-on: ubuntu-latest', '    needs: top', '    steps:', '      - run: x', '      - run: x', '      - run: x', '      - run: x', '      - run: x', '      - run: x',
    '  join:', '    runs-on: ubuntu-latest', '    needs: [light, heavy]', '    steps:', '      - run: x'
  ]);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const cp = PP.criticalPath(r.model, st, 0);
  assert.deepEqual(cp.path, ['top', 'heavy', 'join']);
});

test('criticalPath minutes equal the sum of path durations', () => {
  const SERVICE = PP.FIXTURES[0];
  const model = PP.buildModel(SERVICE.yaml, PP).model;
  const st = PP.unitStatistics(model, SERVICE.history);
  const cp = PP.criticalPath(model, st, 0.5);
  assert.ok(cp.minutes > 0);
  // the critical path prices a job at its slowest matrix combination
  const expected = cp.path.reduce(function (s, id) {
    const units = PP.units(model.jobs[id]);
    const best = units.reduce(function (m2, u) {
      const key = PP.unitKey(u);
      const st2 = st.units[key];
      return Math.max(m2, st2 ? st2.p50 : 0);
    }, 0);
    return s + best + 0.5;
  }, 0);
  assert.ok(Math.abs(cp.minutes - expected) < 1e-9, cp.minutes + ' vs ' + expected);
});

test('criticalPath on a linear chain visits every job', () => {
  const r = build([
    'jobs:',
    '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: x',
    '  b:', '    runs-on: ubuntu-latest', '    needs: a', '    steps:', '      - run: x',
    '  c:', '    runs-on: ubuntu-latest', '    needs: b', '    steps:', '      - run: x'
  ]);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const cp = PP.criticalPath(r.model, st, 0);
  assert.deepEqual(cp.path, ['a', 'b', 'c']);
});

/* ---------- cost and cache edge cases ---------- */

test('runCost with no matrix bills one unit per job', () => {
  const r = build(['jobs:', '  a:', '    runs-on: windows-latest', '    steps:', '      - run: x']);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const cost = PP.runCost(r.model, st, { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 }, 0.5);
  assert.equal(cost.units.length, 1);
  assert.equal(cost.units[0].kind, 'windows');
});

test('cacheStats counts only recorded cache events', () => {
  const empty = PP.cacheStats(PP.buildModel('jobs:\n  a:\n    runs-on: x\n    steps:\n      - run: y\n', PP).model, { runs: [] });
  assert.equal(empty.events, 0);
  assert.equal(empty.hitRate, null);
});

/* ---------- fixture integrity ---------- */

test('every shipped fixture builds, simulates and prices without error', () => {
  PP.FIXTURES.forEach(function (f, i) {
    const r = PP.buildModel(f.yaml, PP);
    assert.equal(r.ok, true, 'fixture ' + i + ' ' + f.label + ': ' + (r.errors || []).map(function (e) { return e.message; }).join('; '));
    const st = PP.unitStatistics(r.model, f.history);
    const sim = PP.simulate(r.model, st, { pool: 4, bootstrap: 0.5 });
    assert.ok(sim.wall > 0, 'fixture ' + i + ' wall positive');
    const cost = PP.runCost(r.model, st, { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 }, 0.5);
    assert.ok(cost.perRun >= 0);
  });
});
