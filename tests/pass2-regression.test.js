'use strict';

// Pass 2 adversarial regressions. One test per reproduced finding from the
// hostile audit; ids in comments map to the report.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

require('../js/yaml.js');
require('../js/model.js');
require('../js/duration.js');
require('../js/cost.js');
require('../js/failures.js');
require('../js/savings.js');
require('../js/insights.js');
const PP = globalThis.PP;

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function wf(lines) { return lines.join('\n'); }

/* H1: prototype-named job ids no longer trip bogus cycle detection */
test('H1: jobs named constructor/toString/valueOf model cleanly', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  constructor:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: make',
    '  toString:',
    '    runs-on: ubuntu-latest',
    '    needs: [constructor]',
    '    steps:',
    '      - run: t',
    '  valueOf:',
    '    runs-on: ubuntu-latest',
    '    needs: [toString]',
    '    steps:',
    '      - run: v'
  ]));
  assert.ok(r.ok, 'should build: ' + JSON.stringify(r.errors));
  assert.equal(r.model.waves.length, 3);
  assert.deepEqual(r.model.waves[2], ['valueOf']);
});

/* H2: needs entries named after Object.prototype members are kept */
test('H2: needs [constructor, toString] survive dedupe', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    needs: [constructor, toString]',
    '    steps:',
    '      - run: x',
    '  constructor:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: y',
    '  toString:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: z'
  ]));
  assert.ok(r.ok);
  assert.deepEqual(r.model.jobs.a.needs, ['constructor', 'toString']);
});

/* H3: __proto__ keys cannot pollute prototypes at parse or model level */
test('H3: yaml __proto__ key stays an own key, Object.prototype unpolluted', () => {
  const doc = PP.parseYaml('a:\n  __proto__:\n    polluted: true');
  assert.equal({}.polluted, undefined);
  assert.ok(Object.prototype.hasOwnProperty.call(doc.a, '__proto__'));
  assert.equal(doc.a.__proto__.polluted, true);
});

test('H3b: __proto__ as job id is rejected, not silently merged', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  __proto__:',
    '    polluted: true',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x'
  ]));
  assert.equal({}.polluted, undefined);
  assert.equal(r.ok, false);
});

test('H3c: duplicate __proto__ keys still collide instead of evading the check', () => {
  assert.throws(
    () => PP.parseYaml('a:\n  __proto__: 1\n  __proto__: 2'),
    /duplicate key/
  );
});

/* H4: slot simulator backfills idle gaps instead of reporting phantom queue */
test('H4: dependent unit starts in the gap before a long sibling finishes', () => {
  const model = {
    order: ['big', 'small', 'down'],
    waves: [['big', 'small'], ['down']],
    jobs: {
      big: { id: 'big', needs: [], runsOn: ['ubuntu-latest'], steps: [{ run: 'x' }], matrix: null },
      small: { id: 'small', needs: [], runsOn: ['ubuntu-latest'], steps: [{ run: 'x' }], matrix: null },
      down: { id: 'down', needs: ['small'], runsOn: ['ubuntu-latest'], steps: [{ run: 'x' }], matrix: null }
    }
  };
  const stats = { units: { big: { p50: 10 }, small: { p50: 1 }, down: { p50: 5 } }, jobs: {} };
  const sim = PP.simulate(model, stats, { pool: 2, bootstrap: 0 });
  assert.equal(sim.jobs.down.start, 1, 'down backfills the idle slot at small finish');
  assert.equal(sim.jobs.down.queue, 0);
  assert.equal(sim.wall, 10);
});

test('H4b: wall clock never exceeds the sum of real reservations', () => {
  const model = {
    order: ['a', 'b', 'c'],
    waves: [['a', 'b'], ['c']],
    jobs: {
      a: { id: 'a', needs: [], runsOn: ['u'], steps: [{ run: 'x' }], matrix: null },
      b: { id: 'b', needs: [], runsOn: ['u'], steps: [{ run: 'x' }], matrix: null },
      c: { id: 'c', needs: ['b'], runsOn: ['u'], steps: [{ run: 'x' }], matrix: null }
    }
  };
  const stats = { units: { a: { p50: 20 }, b: { p50: 1 }, c: { p50: 4 } }, jobs: {} };
  const sim = PP.simulate(model, stats, { pool: 2, bootstrap: 0 });
  assert.ok(sim.wall <= 20 + 1e-9, 'wall ' + sim.wall + ' exceeds the feasible schedule');
  assert.equal(sim.jobs.c.start, 1);
});

/* H5: empty matrix axis is a validation error, not a render crash */
test('H5: matrix axis with an empty list is rejected', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  t:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        os: []',
    '    steps:',
    '      - run: x'
  ]));
  assert.equal(r.ok, false);
  assert.ok(/zero combinations/.test(r.errors[0].message), r.errors[0].message);
});

test('H5b: a job with no units reports a zero-length result, not negative wall', () => {
  const model = {
    order: ['ghost'],
    waves: [['ghost']],
    jobs: { ghost: { id: 'ghost', needs: [], runsOn: ['u'], steps: [{ run: 'x' }], matrix: { combos: [] } } }
  };
  const sim = PP.simulate(model, { units: {}, jobs: {} }, { pool: 2, bootstrap: 0 });
  const jr = sim.jobs.ghost;
  assert.equal(jr.wall, 0);
  assert.equal(jr.start, null);
  assert.ok(jr.finish >= 0);
});

/* M1: failure rate counts only runs that ended red */
test('M1: recovered retries do not count as failed runs', () => {
  const history = { runs: [] };
  for (let i = 0; i < 16; i++) {
    history.runs.push({ id: i, jobs: { j: [{ s: 'failure', m: 2 }, { s: 'success', m: 3 }] } });
  }
  for (let i = 16; i < 19; i++) {
    history.runs.push({ id: i, jobs: { j: [{ s: 'failure', m: 2 }] } });
  }
  const rates = PP.jobFailureRates(history);
  assert.ok(Math.abs(rates.j.rate - 3 / 19) < 1e-9, 'rate ' + rates.j.rate);
});

/* M2: pool input is bounded so paste errors cannot exhaust memory */
test('M2: simulate clamps an absurd pool size', () => {
  const model = {
    order: ['a'], waves: [['a']],
    jobs: { a: { id: 'a', needs: [], runsOn: ['u'], steps: [{ run: 'x' }], matrix: null } }
  };
  const sim = PP.simulate(model, { units: { a: { p50: 1 } }, jobs: {} }, { pool: 1e9, bootstrap: 0 });
  assert.equal(sim.pool, 512);
  assert.equal(sim.wall, 1);
});

/* M3: runs-on label order cannot change the price */
test('M3: self-hosted anywhere in runs-on makes the job free', () => {
  const rates = { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 };
  assert.equal(PP.rateForRunsOn(['linux', 'self-hosted'], rates), 0);
  assert.equal(PP.rateForRunsOn(['self-hosted', 'linux'], rates), 0);
  assert.equal(PP.rateForRunsOn(['linux'], rates), 0.008);
  assert.equal(PP.kindOf('notwindows-latest'), 'linux', 'substring match must not fake windows');
  assert.equal(PP.kindOf('windows-latest'), 'windows');
});

test('M3b: runCost bills identical label sets identically', () => {
  const mk = (labels) => ({
    order: ['j'], waves: [['j']],
    jobs: { j: { id: 'j', needs: [], runsOn: labels, steps: [{ run: 'x' }], matrix: null } }
  });
  const stats = { units: { j: { p50: 3, p90: 4 } }, jobs: {} };
  const rates = { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 };
  const a = PP.runCost(mk(['linux', 'self-hosted']), stats, rates, 0);
  const b = PP.runCost(mk(['self-hosted', 'linux']), stats, rates, 0);
  assert.equal(a.perRun, b.perRun);
  assert.equal(a.perRun, 0);
});

/* M4 + M5: graph honors model.criticalPath and caps its canvas */
function fakeCanvas() {
  const calls = { fillText: 0 };
  const ctx = new Proxy({}, {
    get(t, p) {
      if (p === 'canvas') return canvas;
      if (typeof p === 'string' && !(p in t)) {
        t[p] = function () { if (p === 'fillText') calls.fillText++; };
      }
      return t[p];
    },
    set(t, p, v) { t[p] = v; return true; }
  });
  const canvas = {
    style: {}, width: 0, height: 0,
    getContext: () => ctx,
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0 })
  };
  return { canvas, calls };
}

test('M4+M5: critical edges mark and huge graphs compress under the canvas limit', () => {
  globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || function () {};
  require('../js/graph.js');
  const jobs = {};
  const order = [];
  const waves = [];
  for (let i = 0; i < 200; i++) {
    const id = 'j' + i;
    jobs[id] = { id, needs: i ? ['j' + (i - 1)] : [], runsOn: ['u'], steps: [{ run: 'x' }], matrix: null };
    order.push(id);
    waves.push([id]);
  }
  const model = { order, waves, jobs, criticalPath: { path: order.slice() } };
  const { canvas } = fakeCanvas();
  const graph = PP.Graph.create(canvas, null);
  graph.setModel(model, {});
  const cssW = parseInt(canvas.style.width, 10);
  assert.ok(cssW <= 16000, 'canvas css width ' + cssW + 'px exceeds the browser ceiling');
  assert.ok(canvas.width <= 16300, 'backing width ' + canvas.width);
});

/* M6: colliding combo labels are disambiguated per job */
test('M6: matrix values containing the label separator still get unique labels', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  m:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        a: ["x, b y", "x"]',
    '        b: ["y", "y, b y"]',
    '    steps:',
    '      - run: x'
  ]));
  assert.ok(r.ok, JSON.stringify(r.errors));
  const labels = PP.units(r.model.jobs.m).map((u) => u.label);
  assert.equal(new Set(labels).size, 4, 'labels collide: ' + JSON.stringify(labels));
});

/* M7: no timeout suggestion for a job already capped at or below the proposal */
test('M7: timeoutRule skips jobs whose timeout-minutes already beats the cap', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  j:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 5',
    '    steps:',
    '      - run: x'
  ]));
  assert.ok(r.ok);
  const unitStats = { units: {}, jobs: { j: { p50: 3, p90: 4, n: 8, estimated: false } } };
  const history = { runs: [{ id: 1, jobs: { j: [{ s: 'failure', m: 40 }] } }] };
  const out = PP.timeoutRule(r.model, unitStats, history, { byJob: { j: { cost: 0.01 } }, perRun: 0.01 }, {});
  assert.equal(out, null, 'expected no suggestion, got ' + JSON.stringify(out));
});

/* M8/M9/L7: markup and CSP accessibility + security contract */
test('M8: every scroll region is keyboard focusable', () => {
  const scrollDivs = INDEX.match(/<div class="(?:table-scroll|map-scroll)[^"]*"[^>]*>/g) || [];
  assert.ok(scrollDivs.length >= 6, 'expected scroll regions, got ' + scrollDivs.length);
  scrollDivs.forEach((tag) => assert.ok(/tabindex="0"/.test(tag), tag + ' lacks tabindex'));
});

test('M9: CSP forbids framing', () => {
  assert.ok(/frame-ancestors 'none'/.test(INDEX));
});

test('L7: parse errors live inside the status live region', () => {
  assert.ok(/role="status"[^>]*id="parse-announce"|id="parse-announce"[^>]*role="status"/.test(INDEX));
  const region = INDEX.slice(INDEX.indexOf('parse-announce'), INDEX.indexOf('parse-announce') + 700);
  assert.ok(region.indexOf('parse-errors') !== -1, 'error list outside live region');
});

/* M10: non-finite numbers cannot leak into the JSON export */
test('M10: insightsJson renders Infinity and NaN as null', () => {
  const parsed = JSON.parse(PP.insightsJson({ a: Infinity, b: NaN, c: -Infinity, d: 5 }));
  assert.deepEqual(parsed, { a: null, b: null, c: null, d: 5 });
});

/* L1: a backslash escaped quote does not end the quoted string for comments */
test('L1: escaped quote inside double quotes keeps following # quoted', () => {
  const doc = PP.parseYaml('a: "x\\"y # still inside"\nb: 2');
  assert.equal(doc.a, 'x"y # still inside');
  assert.equal(doc.b, 2);
});

/* L2: document markers bound one document */
test('L2: a second document marker or trailing content is rejected', () => {
  assert.throws(() => PP.parseYaml('a: 1\n---\nb: 2'), /multiple YAML documents/);
  assert.throws(() => PP.parseYaml('a: 1\n...\nb: 2'), /multiple YAML documents|document end/);
  const ok = PP.parseYaml('---\na: 1\n...\n');
  assert.equal(ok.a, 1);
});

/* L3: step timeout-minutes is preserved on the step, not dropped */
test('L3: step timeout-minutes is stored', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  j:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '        timeout-minutes: 7'
  ]));
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.model.jobs.j.steps[0].timeoutMinutes, 7);
});

/* L4: whitespace cannot smuggle a formula past the CSV guard */
test('L4: csvCell guards formula leaders after whitespace', () => {
  assert.equal(PP.csvCell('  =2+5'), "'  =2+5");
  assert.equal(PP.csvCell('\t@sum(1)'), "'\t@sum(1)");
  assert.equal(PP.csvCell(' +3'), "' +3");
  assert.equal(PP.csvCell('plain'), 'plain');
});

/* L5: status codes stay in the signature */
test('L5: http 404 and http 500 are different signatures', () => {
  const s404 = PP.normalizeSignature('HTTP 404 not found at line 22');
  const s500 = PP.normalizeSignature('HTTP 500 not found at line 99');
  assert.notEqual(s404, s500);
  assert.ok(s404.indexOf('404') !== -1, s404);
  const a = PP.normalizeSignature('timeout after 30 s at line 5');
  const b = PP.normalizeSignature('timeout after 44 s at line 9');
  assert.equal(a, b, 'durations should still fold');
});

/* L6: retry credit works without attempt numbers */
test('L6: a later success recovers a failure even with no a fields', () => {
  const cl = PP.clusterFailures({ runs: [{ id: 1, jobs: { j: [{ s: 'failure', m: 3, msg: 'boom' }, { s: 'success', m: 2 }] } }] });
  assert.equal(cl[0].retriedPass, 1);
  assert.equal(cl[0].hard, 0);
});

test('L6b: a retry of a different combo does not recover this failure', () => {
  const cl = PP.clusterFailures({
    runs: [{ id: 1, jobs: { j: [{ s: 'failure', m: 3, c: 'linux', msg: 'boom' }, { s: 'success', m: 2, c: 'windows' }] } }]
  });
  assert.equal(cl[0].retriedPass, 0);
  assert.equal(cl[0].hard, 1);
});
