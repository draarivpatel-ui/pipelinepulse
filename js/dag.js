/*
 * PipelinePulse generic DAG engine. A small directed acyclic graph toolkit
 * shared by the optimizer bench and the in-page self-tests: topological
 * sort, wave assignment, cycle detection, longest path (the critical path)
 * and the lower/upper bound sanity invariant.
 *
 * A node looks like { id: 'build', duration: 7.2, deps: ['changes'] }.
 * Durations are minutes. Everything is pure and deterministic. No deps.
 */
(function () {
  'use strict';

  var root = typeof globalThis !== 'undefined' ? globalThis : {};
  root.PP = root.PP || {};

  /*
   * Validate and index a node list.
   * Returns { ok: true, list, byId, order } or { ok: false, errors: [..] }.
   * Every error is explicit; nothing is guessed.
   */
  function validate(nodes) {
    var errors = [];
    if (!Array.isArray(nodes)) {
      return { ok: false, errors: ['nodes must be an array'] };
    }
    var byId = Object.create(null);
    var order = [];
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n === null || typeof n !== 'object' || Array.isArray(n)) {
        errors.push('node at index ' + i + ' must be an object');
        continue;
      }
      if (typeof n.id !== 'string' || n.id === '') {
        errors.push('node at index ' + i + ' needs a non-empty string id');
        continue;
      }
      if (byId[n.id]) {
        errors.push('duplicate node id "' + n.id + '"');
        continue;
      }
      var duration = typeof n.duration === 'number' ? n.duration : NaN;
      if (!isFinite(duration)) {
        errors.push('node "' + n.id + '" has a non-finite duration');
        continue;
      }
      if (duration < 0) {
        errors.push('node "' + n.id + '" has a negative duration');
        continue;
      }
      var deps = n.deps === undefined || n.deps === null ? [] : n.deps;
      if (!Array.isArray(deps) || deps.some(function (d) { return typeof d !== 'string'; })) {
        errors.push('node "' + n.id + '" deps must be a list of node ids');
        continue;
      }
      // copy so callers cannot mutate the indexed graph
      var node = { id: n.id, duration: duration, deps: deps.slice() };
      byId[n.id] = node;
      order.push(n.id);
      list.push(node);
    }
    if (errors.length > 0) return { ok: false, errors: errors };
    for (var j = 0; j < list.length; j++) {
      var node2 = list[j];
      var seen = Object.create(null);
      for (var k = 0; k < node2.deps.length; k++) {
        var dep = node2.deps[k];
        if (dep === node2.id) {
          errors.push('node "' + node2.id + '" depends on itself');
        } else if (!byId[dep]) {
          errors.push('node "' + node2.id + '" depends on unknown node "' + dep + '"');
        } else if (seen[dep]) {
          errors.push('node "' + node2.id + '" lists dependency "' + dep + '" twice');
        }
        seen[dep] = true;
      }
    }
    if (errors.length > 0) return { ok: false, errors: errors };
    return { ok: true, list: list, byId: byId, order: order };
  }

  /*
   * Kahn topological sort. Deterministic: within a wave the input order is
   * preserved. Returns { ok: true, order, depth } where depth[id] is the
   * longest dependency chain ending at that node (0 for entry nodes), or
   * { ok: false, cycle: [ids] } listing the nodes trapped in the cycle.
   */
  function topoSort(nodes) {
    var v = validate(nodes);
    if (!v.ok) return { ok: false, errors: v.errors, cycle: [] };
    var indeg = Object.create(null);
    var dependents = Object.create(null);
    v.order.forEach(function (id) {
      indeg[id] = 0;
      dependents[id] = [];
    });
    v.list.forEach(function (node) {
      node.deps.forEach(function (d) {
        indeg[node.id]++;
        dependents[d].push(node.id);
      });
    });
    var depth = Object.create(null);
    var out = [];
    var frontier = v.order.filter(function (id) { return indeg[id] === 0; });
    var guard = v.order.length * (v.order.length + 2) + 2;
    while (frontier.length > 0 && guard-- > 0) {
      var next = [];
      for (var i = 0; i < frontier.length; i++) {
        var id = frontier[i];
        var node = v.byId[id];
        var d = 0;
        for (var k = 0; k < node.deps.length; k++) {
          var dd = depth[node.deps[k]] + 1;
          if (dd > d) d = dd;
        }
        depth[id] = d;
        out.push(id);
        for (var m = 0; m < dependents[id].length; m++) {
          var child = dependents[id][m];
          indeg[child]--;
          if (indeg[child] === 0) next.push(child);
        }
      }
      frontier = next;
    }
    if (out.length !== v.order.length) {
      var cycle = v.order.filter(function (id) { return out.indexOf(id) === -1; });
      return { ok: false, cycle: cycle, order: out, depth: depth };
    }
    return { ok: true, order: out, depth: depth };
  }

  /*
   * Wave assignment: node waves = depth + 1 grouped in input order.
   * Returns { ok: true, waves: [[ids]] } or the topo failure shape.
   */
  function waves(nodes) {
    var t = topoSort(nodes);
    if (!t.ok) return t;
    var maxDepth = 0;
    t.order.forEach(function (id) { if (t.depth[id] > maxDepth) maxDepth = t.depth[id]; });
    var out = [];
    for (var i = 0; i <= maxDepth; i++) out.push([]);
    // input order inside each wave keeps the drawing deterministic
    var v = validate(nodes);
    v.order.forEach(function (id) { out[t.depth[id]].push(id); });
    return { ok: true, waves: out, depth: t.depth, order: t.order };
  }

  /*
   * Critical path: the longest chain of durations through the graph.
   * Returns { ok, minutes, path: [ids], earliest } where earliest[id] is the
   * earliest finish time of the node, or the topo failure shape.
   */
  function criticalPath(nodes) {
    var t = topoSort(nodes);
    if (!t.ok) return t;
    var v = validate(nodes);
    var earliest = Object.create(null);
    var parent = Object.create(null);
    for (var i = 0; i < t.order.length; i++) {
      var id = t.order[i];
      var node = v.byId[id];
      var start = 0;
      var best = null;
      for (var k = 0; k < node.deps.length; k++) {
        var dep = node.deps[k];
        if (earliest[dep] > start) { start = earliest[dep]; best = dep; }
      }
      earliest[id] = start + node.duration;
      parent[id] = best;
    }
    var tail = null;
    for (var j = 0; j < t.order.length; j++) {
      var id2 = t.order[j];
      if (tail === null || earliest[id2] > earliest[tail]) tail = id2;
    }
    var path = [];
    var cur = tail;
    var guard = t.order.length + 2;
    while (cur !== null && guard-- > 0) {
      path.unshift(cur);
      cur = parent[cur];
    }
    return {
      ok: true,
      minutes: tail === null ? 0 : earliest[tail],
      path: path,
      earliest: earliest,
      parent: parent,
      order: t.order,
      depth: t.depth
    };
  }

  /*
   * Bound invariant: the critical path is at least the slowest single node
   * and at most the sum of all durations. Returns the three numbers plus a
   * boolean for the self-test panel.
   */
  function bounds(nodes) {
    var c = criticalPath(nodes);
    if (!c.ok) return c;
    var v = validate(nodes);
    var maxSingle = 0;
    var sum = 0;
    v.list.forEach(function (n) {
      if (n.duration > maxSingle) maxSingle = n.duration;
      sum += n.duration;
    });
    return {
      ok: true,
      lower: maxSingle,
      upper: sum,
      critical: c.minutes,
      holds: c.minutes >= maxSingle - 1e-9 && c.minutes <= sum + 1e-9
    };
  }

  var api = { validate: validate, topoSort: topoSort, waves: waves, criticalPath: criticalPath, bounds: bounds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PP.Dag = api;
})();
