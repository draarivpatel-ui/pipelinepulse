/*
 * PipelinePulse deterministic health insights and runner pool what-if bench.
 *
 * Every function here is pure with respect to the already computed model,
 * unit statistics, simulation, cost and failure clusters. No clocks, no random
 * values and no network access. The UI reads the results; it does not invent
 * any of the numbers.
 */
(function () {
  'use strict';

  var root = typeof globalThis !== 'undefined' ? globalThis : {};
  var PP = root.PP = root.PP || {};

  function round(value, places) {
    var f = Math.pow(10, places == null ? 4 : places);
    return Math.round(value * f) / f;
  }

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  /*
   * A single deterministic health score in [0, 100] built from four measured
   * components: queue pressure, critical path share, failure rate and cache
   * hit rate. Each component carries its own weight and raw value so the
   * score can be audited line by line.
   */
  function healthScore(input) {
    var opts = input || {};
    var sim = opts.simulation || { wall: 0, queuedMinutes: 0, units: [], maxWaveDemand: 1, pool: 1 };
    var critical = opts.critical || { minutes: 0 };
    var cost = opts.cost || { perRun: 0 };
    var cache = opts.cache || { hitRate: 0, events: 0 };
    var cacheEvents = typeof cache.events === 'number' ? cache.events : 0;
    var failureRate = typeof opts.failureRate === 'number' ? clamp(opts.failureRate, 0, 1) : 0;
    var hasHistory = Boolean(opts.hasHistory);
    var totalUnitMinutes = (sim.units || []).reduce(function (sum, u) {
      return sum + (u.duration || 0);
    }, 0);
    var queueMinutes = sim.queuedMinutes || 0;
    var wall = Math.max(0.000001, sim.wall || 0);
    var criticalMinutes = Math.max(0, critical.minutes || 0);
    // A pipeline with no cache steps is not penalized: the component drops
    // out of the weighted average instead of scoring zero.
    var hasCache = hasHistory && cacheEvents > 0;
    var hitRate = hasCache ? clamp(cache.hitRate || 0, 0, 1) : null;

    var queuePressure = clamp(queueMinutes / (totalUnitMinutes || 1), 0, 1);
    var criticalShare = clamp(criticalMinutes / wall, 0, 1);
    var criticalPenalty = Math.abs(1 - criticalShare);

    var components = [
      { key: 'queue', label: 'Queue pressure', raw: round(queuePressure, 6), weight: 0.30,
        score: round(100 * (1 - queuePressure), 4) },
      { key: 'critical', label: 'Critical path alignment', raw: round(criticalShare, 6), weight: 0.25,
        score: round(100 * (1 - criticalPenalty), 4) },
      { key: 'reliability', label: 'Run reliability', raw: round(failureRate, 6), weight: 0.30,
        score: hasHistory ? round(100 * (1 - failureRate), 4) : null },
      { key: 'cache', label: 'Cache hit rate', raw: hasCache ? round(hitRate, 6) : null, weight: 0.15,
        score: hasCache ? round(100 * hitRate, 4) : null }
    ];
    var scored = components.filter(function (c) { return c.score !== null; });
    var weightSum = scored.reduce(function (s, c) { return s + c.weight; }, 0);
    var total = weightSum > 0
      ? scored.reduce(function (s, c) { return s + c.score * c.weight; }, 0) / weightSum
      : 0;
    var status = total >= 85 ? 'excellent' : total >= 70 ? 'good' : total >= 50 ? 'fair' : 'needs attention';
    return {
      score: round(total, 2),
      status: status,
      hasHistory: hasHistory,
      scoredComponents: scored.length,
      components: components,
      queueMinutes: round(queueMinutes, 4),
      criticalMinutes: round(criticalMinutes, 4),
      wallMinutes: round(sim.wall || 0, 4),
      costPerRun: round(cost.perRun || 0, 6),
      note: 'Deterministic composite of measured model outputs, not a production SLO'
    };
  }

  /*
   * Rank the units and jobs that dominate wall clock and queue time.
   * Returns the top N by wall share, plus the single worst queue offender.
   */
  function bottlenecks(input) {
    var opts = input || {};
    var sim = opts.simulation || { units: [], jobs: {}, wall: 0, queuedMinutes: 0 };
    var topN = Math.max(1, Math.floor(opts.topN || 5));
    var wall = sim.wall || 0;
    var units = (sim.units || []).map(function (u) {
      return {
        jobId: u.jobId,
        label: u.label,
        duration: round(u.duration || 0, 4),
        queue: round(u.queue || 0, 4),
        finish: round(u.finish || 0, 4),
        wallShare: wall > 0 ? round((u.duration || 0) / wall, 6) : 0,
        estimated: Boolean(u.estimated)
      };
    });
    var byDuration = units.slice().sort(function (a, b) {
      if (b.duration !== a.duration) return b.duration - a.duration;
      return a.jobId.localeCompare(b.jobId);
    });
    var byQueue = units.slice().sort(function (a, b) {
      if (b.queue !== a.queue) return b.queue - a.queue;
      return a.jobId.localeCompare(b.jobId);
    });
    var jobs = Object.keys(sim.jobs || {}).map(function (id) {
      var j = sim.jobs[id];
      return {
        jobId: id,
        wall: round(j.wall || 0, 4),
        queue: round(j.queue || 0, 4),
        finish: round(j.finish || 0, 4),
        wallShare: wall > 0 ? round((j.wall || 0) / wall, 6) : 0
      };
    }).sort(function (a, b) { return b.wall - a.wall; });
    return {
      topUnits: byDuration.slice(0, topN),
      topQueuedUnits: byQueue.slice(0, topN),
      topJobs: jobs.slice(0, topN),
      worstQueueUnit: byQueue[0] || null,
      totalQueuedMinutes: round(sim.queuedMinutes || 0, 4),
      queuedUnitCount: (sim.queuedUnits || []).length,
      unitCount: units.length,
      maxWaveDemand: sim.maxWaveDemand || 0,
      pool: sim.pool || 0
    };
  }

  /*
   * Re-run the real slot simulation across a range of runner pool sizes and
   * report the exact wall clock, queue minutes and marginal gain for each.
   * The caller supplies `simulate(pool)`, which must be the shipped engine.
   */
  function poolSweep(input) {
    var opts = input || {};
    var simulate = opts.simulate;
    if (typeof simulate !== 'function') throw new Error('poolSweep requires the shipped simulate function');
    var sizes = Array.isArray(opts.pools) && opts.pools.length
      ? opts.pools.slice() : [1, 2, 4, 6, 8, 12, 16, 20, 24, 32];
    sizes = sizes.map(function (n) { return Math.max(1, Math.floor(n)); });
    var rows = [];
    for (var i = 0; i < sizes.length; i++) {
      var res = simulate(sizes[i]);
      rows.push({
        pool: sizes[i],
        wall: round(res.wall || 0, 4),
        queuedMinutes: round(res.queuedMinutes || 0, 4),
        queuedUnits: (res.queuedUnits || []).length,
        maxWaveDemand: res.maxWaveDemand || 0
      });
    }
    for (var j = 0; j < rows.length; j++) {
      rows[j].marginalGain = j === 0 ? 0 : round(rows[j - 1].wall - rows[j].wall, 4);
    }
    var best = rows.reduce(function (a, b) { return b.wall < a.wall ? b : a; }, rows[0]);
    var noQueue = rows.filter(function (r) { return r.queuedUnits === 0; })[0] || null;
    var knee = rows[0];
    for (var k = 1; k < rows.length; k++) {
      if (rows[k].marginalGain > 0.5) knee = rows[k];
    }
    return {
      rows: rows,
      best: best,
      noQueue: noQueue,
      knee: knee,
      baselinePool: rows[0].pool,
      baselineWall: rows[0].wall,
      optimalWall: best.wall,
      totalImprovement: round(rows[0].wall - best.wall, 4),
      note: 'Exact re-runs of the deterministic slot simulation, not an estimate'
    };
  }

  /*
   * Formula safe CSV cell. A cell that opens with = + - @ or a control
   * character is prefixed with a single quote so spreadsheet programs treat
   * it as text; commas, quotes and line breaks force quoting.
   */
  function csvCell(value) {
    var s = value == null ? '' : String(value);
    // Leading whitespace is a formula-guard bypass: "  =2+5" reaches the
    // spreadsheet's parser just the same, so the check runs on the trimmed
    // string while the quote carries every space, tab or NBSP through.
    var lead = s.replace(/^\s+/, '');
    if (/^[=+\-@\t\x00-\x1f]/.test(s) || /^[=+\-@]/.test(lead)) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function tableToCsv(headers, rows) {
    var lines = [headers.map(csvCell).join(',')];
    (rows || []).forEach(function (row) {
      lines.push(row.map(csvCell).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  function insightsJson(payload) {
    // Infinity and NaN serialize to null in JSON; make the export honest
    // instead of emitting literal "Infinity" or silently nulled numbers.
    return JSON.stringify(payload, function (key, v) {
      if (typeof v === 'number' && !isFinite(v)) return null;
      return v;
    }, 2) + '\n';
  }

  /* Compact signature of a computed state for regression pinning. */
  function stateSignature(input) {
    var opts = input || {};
    var sim = opts.simulation || {};
    var cost = opts.cost || {};
    var material = [
      sim.pool, sim.wall, sim.queuedMinutes,
      (sim.units || []).length, (sim.waves || []).length,
      cost.perRun, cost.perRunP90,
      (opts.clusters || []).length,
      opts.jobCount || 0
    ].map(function (v) { return String(round(Number(v) || 0, 6)); }).join('|');
    var h = 0x811c9dc5;
    for (var i = 0; i < material.length; i++) {
      h ^= material.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  var api = {
    healthScore: healthScore,
    bottlenecks: bottlenecks,
    poolSweep: poolSweep,
    stateSignature: stateSignature,
    csvCell: csvCell,
    tableToCsv: tableToCsv,
    insightsJson: insightsJson
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  PP.healthScore = healthScore;
  PP.bottlenecks = bottlenecks;
  PP.poolSweep = poolSweep;
  PP.stateSignature = stateSignature;
  PP.csvCell = csvCell;
  PP.tableToCsv = tableToCsv;
  PP.insightsJson = insightsJson;
})();
