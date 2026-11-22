'use strict';

const test = require('node:test');
const assert = require('node:assert');

require('../js/dag.js');
const Dag = globalThis.PP.Dag;

function chain(n, dur) {
  const nodes = [];
  for (let i = 0; i < n; i++) {
    nodes.push({ id: 'n' + i, duration: dur === undefined ? i + 1 : dur, deps: i === 0 ? [] : ['n' + (i - 1)] });
  }
  return nodes;
}

/* ---------- validation ---------- */

test('validate rejects a non-array input', () => {
  const v = Dag.validate('nope');
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /array/);
});

test('validate accepts an empty node list', () => {
  const v = Dag.validate([]);
  assert.equal(v.ok, true);
  assert.equal(v.list.length, 0);
});

test('validate rejects a non-object node', () => {
  const v = Dag.validate([42]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /index 0/);
});

test('validate rejects an empty id', () => {
  const v = Dag.validate([{ id: '', duration: 1, deps: [] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /id/);
});

test('validate rejects duplicate ids', () => {
  const v = Dag.validate([
    { id: 'a', duration: 1, deps: [] },
    { id: 'a', duration: 2, deps: [] }
  ]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /duplicate/);
});

test('validate rejects a NaN duration', () => {
  const v = Dag.validate([{ id: 'a', duration: NaN, deps: [] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /non-finite/);
});

test('validate rejects an infinite duration', () => {
  const v = Dag.validate([{ id: 'a', duration: Infinity, deps: [] }]);
  assert.equal(v.ok, false);
});

test('validate rejects a negative duration', () => {
  const v = Dag.validate([{ id: 'a', duration: -2, deps: [] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /negative/);
});

test('validate accepts a zero duration', () => {
  const v = Dag.validate([{ id: 'a', duration: 0, deps: [] }]);
  assert.equal(v.ok, true);
});

test('validate rejects non-string deps', () => {
  const v = Dag.validate([{ id: 'a', duration: 1, deps: [3] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /deps/);
});

test('validate rejects a missing deps array shape', () => {
  const v = Dag.validate([{ id: 'a', duration: 1, deps: 'b' }]);
  assert.equal(v.ok, false);
});

test('validate rejects unknown deps', () => {
  const v = Dag.validate([{ id: 'a', duration: 1, deps: ['ghost'] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /unknown node "ghost"/);
});

test('validate rejects a self dependency', () => {
  const v = Dag.validate([{ id: 'a', duration: 1, deps: ['a'] }]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /itself/);
});

test('validate rejects a dep listed twice', () => {
  const v = Dag.validate([
    { id: 'a', duration: 1, deps: [] },
    { id: 'b', duration: 1, deps: ['a', 'a'] }
  ]);
  assert.equal(v.ok, false);
  assert.match(v.errors[0], /twice/);
});

test('validate copies deps so callers cannot mutate the graph', () => {
  const src = { id: 'a', duration: 1, deps: [] };
  const nodes = [src, { id: 'b', duration: 1, deps: ['a'] }];
  const v = Dag.validate(nodes);
  src.deps.push('b');
  assert.equal(v.byId.a.deps.length, 0);
});

/* ---------- topological sort ---------- */

test('topoSort orders a simple chain', () => {
  const t = Dag.topoSort(chain(4));
  assert.equal(t.ok, true);
  assert.deepEqual(t.order, ['n0', 'n1', 'n2', 'n3']);
});

test('topoSort gives every node a depth equal to its chain distance', () => {
  const t = Dag.topoSort(chain(5));
  assert.equal(t.depth.n0, 0);
  assert.equal(t.depth.n4, 4);
});

test('topoSort on a diamond puts the join last', () => {
  const t = Dag.topoSort([
    { id: 'a', duration: 1, deps: [] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'c', duration: 1, deps: ['a'] },
    { id: 'd', duration: 1, deps: ['b', 'c'] }
  ]);
  assert.equal(t.ok, true);
  assert.equal(t.order[0], 'a');
  assert.equal(t.order[3], 'd');
  assert.equal(t.depth.d, 2);
});

test('topoSort keeps input order inside a wave', () => {
  const t = Dag.topoSort([
    { id: 'z', duration: 1, deps: [] },
    { id: 'y', duration: 1, deps: [] },
    { id: 'x', duration: 1, deps: [] }
  ]);
  assert.deepEqual(t.order.slice(0, 3), ['z', 'y', 'x']);
});

test('topoSort handles disconnected components', () => {
  const t = Dag.topoSort([
    { id: 'a', duration: 1, deps: [] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'x', duration: 1, deps: [] },
    { id: 'y', duration: 1, deps: ['x'] }
  ]);
  assert.equal(t.ok, true);
  assert.equal(t.order.length, 4);
});

test('topoSort validates before sorting', () => {
  const t = Dag.topoSort([{ id: 'a', duration: 1, deps: ['ghost'] }]);
  assert.equal(t.ok, false);
  assert.ok(t.errors.length > 0);
});

/* ---------- cycles ---------- */

test('topoSort detects a two node cycle', () => {
  const t = Dag.topoSort([
    { id: 'a', duration: 1, deps: ['b'] },
    { id: 'b', duration: 1, deps: ['a'] }
  ]);
  assert.equal(t.ok, false);
  assert.deepEqual(t.cycle.slice().sort(), ['a', 'b']);
});

test('topoSort detects a three node cycle and reports only trapped nodes', () => {
  const t = Dag.topoSort([
    { id: 'free', duration: 1, deps: [] },
    { id: 'a', duration: 1, deps: ['c'] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'c', duration: 1, deps: ['b'] }
  ]);
  assert.equal(t.ok, false);
  assert.deepEqual(t.cycle.slice().sort(), ['a', 'b', 'c']);
  assert.deepEqual(t.order, ['free']);
});

test('topoSort reports downstream dependents of a cycle as trapped too', () => {
  const t = Dag.topoSort([
    { id: 'a', duration: 1, deps: ['b'] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'after', duration: 1, deps: ['a'] }
  ]);
  assert.equal(t.ok, false);
  assert.ok(t.cycle.indexOf('after') !== -1, 'a node needing a cycle can never schedule');
});

/* ---------- waves ---------- */

test('waves groups nodes by longest dependency depth', () => {
  const w = Dag.waves([
    { id: 'a', duration: 1, deps: [] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'c', duration: 1, deps: ['a'] },
    { id: 'd', duration: 1, deps: ['b', 'c'] }
  ]);
  assert.equal(w.ok, true);
  assert.deepEqual(w.waves, [['a'], ['b', 'c'], ['d']]);
});

test('waves returns the failure shape on a cycle', () => {
  const w = Dag.waves([
    { id: 'a', duration: 1, deps: ['b'] },
    { id: 'b', duration: 1, deps: ['a'] }
  ]);
  assert.equal(w.ok, false);
});

/* ---------- critical path ---------- */

test('criticalPath of a single node is its own duration', () => {
  const c = Dag.criticalPath([{ id: 'only', duration: 7.5, deps: [] }]);
  assert.equal(c.minutes, 7.5);
  assert.deepEqual(c.path, ['only']);
});

test('criticalPath sums a chain exactly', () => {
  const c = Dag.criticalPath(chain(3, 2));
  assert.equal(c.minutes, 6);
  assert.deepEqual(c.path, ['n0', 'n1', 'n2']);
});

test('criticalPath picks the slower branch of a diamond', () => {
  const c = Dag.criticalPath([
    { id: 'a', duration: 1, deps: [] },
    { id: 'fast', duration: 2, deps: ['a'] },
    { id: 'slow', duration: 9, deps: ['a'] },
    { id: 'd', duration: 1, deps: ['fast', 'slow'] }
  ]);
  assert.equal(c.minutes, 11);
  assert.deepEqual(c.path, ['a', 'slow', 'd']);
});

test('criticalPath over disconnected graphs is the max component', () => {
  const c = Dag.criticalPath([
    { id: 'a', duration: 10, deps: [] },
    { id: 'b', duration: 3, deps: [] },
    { id: 'c', duration: 4, deps: ['b'] }
  ]);
  assert.equal(c.minutes, 10);
  assert.deepEqual(c.path, ['a']);
});

test('criticalPath records earliest finish times', () => {
  const c = Dag.criticalPath(chain(3, 2));
  assert.equal(c.earliest.n0, 2);
  assert.equal(c.earliest.n2, 6);
});

test('criticalPath on an empty graph is zero with an empty path', () => {
  const c = Dag.criticalPath([]);
  assert.equal(c.minutes, 0);
  assert.deepEqual(c.path, []);
});

test('criticalPath is deterministic across calls', () => {
  const nodes = chain(6);
  const a = Dag.criticalPath(nodes);
  const b = Dag.criticalPath(nodes);
  assert.deepEqual(a.path, b.path);
  assert.equal(a.minutes, b.minutes);
});

/* ---------- bounds invariant ---------- */

test('bounds holds on a single node: lower equals upper equals critical', () => {
  const b = Dag.bounds([{ id: 'x', duration: 4, deps: [] }]);
  assert.equal(b.lower, 4);
  assert.equal(b.upper, 4);
  assert.equal(b.critical, 4);
  assert.equal(b.holds, true);
});

test('bounds: critical >= max single stage on a wide graph', () => {
  const b = Dag.bounds([
    { id: 'a', duration: 12, deps: [] },
    { id: 'b', duration: 1, deps: ['a'] },
    { id: 'c', duration: 1, deps: ['a'] },
    { id: 'd', duration: 1, deps: ['b', 'c'] }
  ]);
  assert.ok(b.critical >= b.lower);
  assert.ok(b.critical <= b.upper);
  assert.equal(b.holds, true);
});

test('bounds: critical <= sum of all stages on a serial graph', () => {
  const b = Dag.bounds(chain(7, 3));
  assert.equal(b.critical, 21);
  assert.equal(b.upper, 21);
  assert.equal(b.holds, true);
});

test('bounds invariant on generated DAGs from a seeded generator', () => {
  // deterministic pseudo-random DAGs: same generator the optimizer ships
  let s = 0x12345;
  const rng = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  for (let g = 0; g < 40; g++) {
    const n = 2 + Math.floor(rng() * 10);
    const nodes = [];
    for (let i = 0; i < n; i++) {
      const deps = [];
      for (let d = 0; d < i; d++) {
        if (rng() < 0.35) deps.push('n' + d);
      }
      nodes.push({ id: 'n' + i, duration: rng() * 15, deps });
    }
    const b = Dag.bounds(nodes);
    assert.equal(b.ok, true, 'generated graph ' + g);
    assert.equal(b.holds, true, 'bounds on graph ' + g + ': ' + b.critical + ' vs [' + b.lower + ', ' + b.upper + ']');
  }
});

test('bounds fails gracefully on a cyclic input', () => {
  const b = Dag.bounds([
    { id: 'a', duration: 1, deps: ['b'] },
    { id: 'b', duration: 1, deps: ['a'] }
  ]);
  assert.equal(b.ok, false);
});
