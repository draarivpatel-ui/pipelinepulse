/*
 * PipelinePulse optimizer bench. Compares the baseline CI pipeline against
 * five deterministic optimization presets on the same DAG:
 *
 *   - critical-path wall clock (median, no retry)
 *   - p95 flaky-retry wall clock from a seeded Monte Carlo
 *   - expected runner billable minutes and cost per run
 *   - the bottleneck stage on the critical path
 *   - wall-clock minutes saved per dollar of runner cost
 *
 * The Monte Carlo is deterministic: a mulberry32 generator seeded per
 * evaluation, one draw per unit per trial. No dependencies beyond dag.js,
 * plus cost.js helpers when they are loaded.
 */
(function () {
  'use strict';

  var root = typeof globalThis !== 'undefined' ? globalThis : {};
  root.PP = root.PP || {};

  // Fixed seeds keep every report reproducible byte for byte.
  var SEED = 0xC0FFEE;
  var TRIALS = 512;
  var SHARD_PARTS = 4;
  var SHARD_OVERHEAD = 0.4; // minutes of per-shard checkout and setup
  var MIN_JOB_MINUTES = 0.1; // a job can shrink toward zero, never below

  /* mulberry32: small, fast, deterministic seeded PRNG in [0, 1). */
  function mulberry32(seed) {
    var a = (seed === undefined ? SEED : seed) >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function quantile(sorted, q) {
    if (sorted.length === 0) return 0;
    if (sorted.length === 1) return sorted[0];
    var idx = q * (sorted.length - 1);
    var lo = Math.floor(idx);
    var hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    var frac = idx - lo;
    return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
  }

  function round(value, places) {
    var f = Math.pow(10, places == null ? 4 : places);
    return Math.round(value * f) / f;
  }

  /*
   * The five presets. apply() rewrites the scenario jobs (transformed unit
   * durations, skip probabilities and the retry model); each is documented
   * so the bench stays honest about what it assumes.
   */
  var PRESETS = [
    {
      id: 'matrix-shard-x4',
      name: 'Matrix Sharding x4',
      summary: 'every matrix combination splits into four shards with a stated per-shard setup cost',
      shard: true
    },
    {
      id: 'cache-hit',
      name: 'Dependency Cache Hit',
      summary: 'jobs carrying cache steps save the observed median restore-to-rebuild time on every run',
      cache: true
    },
    {
      id: 'path-filter',
      name: 'Selective Path-Filter Trigger',
      summary: 'jobs skip when no watched path changed; saves billed minutes, wall is conservatively unchanged',
      pathFilter: true
    },
    {
      id: 'fail-fast',
      name: 'Fail-Fast Reordering',
      summary: 'flaky matrix combinations run first; a retry overlaps its siblings and unfinished siblings stop billing at first failure',
      retryOverlap: true,
      cancelCredit: true
    },
    {
      id: 'combined-turbo',
      name: 'Combined Turbo Pipeline',
      summary: 'sharding, cache hits, path filters and fail-fast retries applied together',
      shard: true,
      cache: true,
      pathFilter: true,
      retryOverlap: true,
      cancelCredit: true
    }
  ];

  /*
   * Per unit flake probability: the share of runs where the unit had a
   * failure that a later same-combination attempt recovered. Jobs absent
   * from the history flake with probability zero.
   */
  function flakyUnitStats(model, history) {
    var runs = history && history.runs ? history.runs : [];
    var runsWithJob = {};
    var flakyEvents = {};
    for (var r = 0; r < runs.length; r++) {
      var run = runs[r];
      var jobIds = Object.keys(run.jobs || {});
      for (var j = 0; j < jobIds.length; j++) {
        var jobId = jobIds[j];
        runsWithJob[jobId] = (runsWithJob[jobId] || 0) + 1;
        var recs = run.jobs[jobId];
        var flaked = Object.create(null);
        for (var a = 0; a < recs.length; a++) {
          var rec = recs[a];
          if (rec.s !== 'failure' && rec.s !== 'cancelled') continue;
          var combo = rec.c === undefined ? null : rec.c;
          var key = combo === null ? '' : combo;
          if (flaked[key]) continue;
          for (var b = a + 1; b < recs.length; b++) {
            var s = recs[b];
            var sameCombo = s.c === undefined ? combo === null : s.c === combo;
            if (s.s === 'success' && sameCombo) { flaked[key] = true; break; }
          }
        }
        Object.keys(flaked).forEach(function (k) {
          var ukey = jobId + '|' + k;
          flakyEvents[ukey] = (flakyEvents[ukey] || 0) + 1;
        });
      }
    }
    return { runsWithJob: runsWithJob, flakyEvents: flakyEvents };
  }

  /*
   * Build the scenario the presets act on: one entry per model job with its
   * units (durations and flake probabilities), runner rate, cache saving and
   * path-filter skip probability measured from the history.
   */
  function buildScenario(input) {
    var model = input.model;
    var unitStats = input.unitStats || { units: {}, jobs: {} };
    var history = input.history || { runs: [] };
    var cache = input.cache || { jobsWithCache: [], medianSavedSeconds: null };
    var watchPatterns = input.watchPatterns || {};
    var rates = input.rates || (root.PP.DEFAULT_RATES || { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 });
    var bootstrap = typeof input.bootstrap === 'number' ? input.bootstrap : 0;
    var flakes = flakyUnitStats(model, history);
    var runs = history && history.runs ? history.runs : [];

    var jobs = model.order.map(function (id) {
      var job = model.jobs[id];
      var ju = (root.PP.units ? root.PP.units(job) : [{ jobId: id, comboIndex: null, label: null, runner: job.runsOn ? job.runsOn[0] : null }]);
      var runsN = flakes.runsWithJob[id] || 0;
      var units = ju.map(function (u) {
        var key = (root.PP.unitKey ? root.PP.unitKey(u) : u.jobId + (u.comboIndex === null ? '' : '#' + u.comboIndex));
        var st = unitStats.units[key] || { p50: (root.PP.fallbackMinutes ? root.PP.fallbackMinutes(job) : 2), estimated: true, n: 0 };
        var combo = u.label === null || u.label === undefined ? '' : u.label;
        var ev = flakyEvents(flakes, id, combo);
        return {
          key: key,
          label: u.label,
          p50: st.p50,
          flake: runsN > 0 ? ev / runsN : 0,
          n: st.n
        };
      });
      var maxUnit = units.reduce(function (m, u) { return Math.max(m, u.p50); }, 0);
      var skipProb = 0;
      var patterns = watchPatterns ? watchPatterns[id] : null;
      if (patterns && patterns.length > 0 && runsN > 0 && root.PP.pathsChanged) {
        var skipped = 0;
        for (var r = 0; r < runs.length; r++) {
          var run = runs[r];
          if (!run.jobs || !run.jobs[id]) continue;
          if (!root.PP.pathsChanged(run.changedPaths, patterns)) skipped++;
        }
        skipProb = skipped / runsN;
      }
      var rate = root.PP.rateForRunsOn ? root.PP.rateForRunsOn(job.runsOn, rates) : 0.008;
      var cacheSave = 0;
      if (cache.jobsWithCache && cache.jobsWithCache.indexOf(id) !== -1 && typeof cache.medianSavedSeconds === 'number') {
        cacheSave = cache.medianSavedSeconds / 60;
      }
      return {
        id: id,
        deps: job.needs.slice(),
        isMatrix: !!job.matrix,
        units: units,
        duration: maxUnit + bootstrap,
        bootstrap: bootstrap,
        rate: rate,
        cacheSave: cacheSave,
        skipProb: skipProb,
        runsN: runsN
      };
    });
    return { jobs: jobs, runsN: runs.length, bootstrap: bootstrap };
  }

  function flakyEvents(flakes, jobId, combo) {
    return flakes.flakyEvents[jobId + '|' + combo] || 0;
  }

  /*
   * Apply a preset transform to the scenario. Units carry transformed
   * durations; the job wall contribution stays the max unit duration plus
   * bootstrap. Every transform is constructed so the critical path cannot
   * regress: sharding is only adopted per unit when it does not slow that
   * unit, cache savings only subtract, path filters never touch the wall.
   */
  function transformJobs(scenario, preset) {
    preset = preset || {};
    return scenario.jobs.map(function (job) {
      var units = [];
      for (var u = 0; u < job.units.length; u++) {
        var unit = job.units[u];
        var d = unit.p50;
        var flaked = unit.flake;
        if (preset.cache && job.cacheSave > 0) {
          d = Math.max(MIN_JOB_MINUTES, d - job.cacheSave);
        }
        if (preset.shard && job.isMatrix) {
          var shardD = d / SHARD_PARTS + SHARD_OVERHEAD;
          if (shardD < d) {
            for (var s = 0; s < SHARD_PARTS; s++) {
              units.push({ label: (unit.label || 'unit') + ' shard ' + (s + 1), d: shardD, flake: flaked });
            }
            continue;
          }
        }
        units.push({ label: unit.label || 'unit', d: d, flake: flaked });
      }
      var maxD = units.reduce(function (m, x) { return Math.max(m, x.d); }, 0);
      return {
        id: job.id,
        deps: job.deps,
        isMatrix: job.isMatrix,
        units: units,
        duration: maxD + job.bootstrap,
        bootstrap: job.bootstrap,
        rate: job.rate,
        skipProb: preset.pathFilter ? job.skipProb : 0,
        retryOverlap: !!preset.retryOverlap,
        cancelCredit: !!preset.cancelCredit
      };
    });
  }

  // Deterministic critical path over transformed durations, no flake draws.
  function deterministicWall(jobs) {
    var nodes = jobs.map(function (j) { return { id: j.id, duration: j.duration, deps: j.deps }; });
    var cp = root.PP.Dag.criticalPath(nodes);
    return cp.ok ? cp.minutes : 0;
  }

  function bottleneckOf(jobs) {
    var nodes = jobs.map(function (j) { return { id: j.id, duration: j.duration, deps: j.deps }; });
    var cp = root.PP.Dag.criticalPath(nodes);
    if (!cp.ok || cp.minutes <= 0) return { id: null, share: 0, minutes: 0 };
    var best = null;
    var bestD = 0;
    jobs.forEach(function (j) {
      if (cp.path.indexOf(j.id) === -1) return;
      if (j.duration > bestD) { bestD = j.duration; best = j.id; }
    });
    return { id: best, share: bestD / cp.minutes, minutes: bestD };
  }

  /*
   * One Monte Carlo trial: draw skips and flakes, compute the trial wall
   * clock from the critical path and the billed minutes under the preset's
   * retry model.
   *
   * Retry model, stated plainly:
   *  - baseline: a flaked unit re-runs after the job's matrix finishes, so
   *    the job wall is max(units) + max(flaked units); a non-matrix job pays
   *    its full duration twice.
   *  - retryOverlap (fail-fast reordering): the retry runs while siblings
   *    are still running, so the job wall is max over units of d*(1+r);
   *    unfinished siblings bill only up to the first failure (cancel credit).
   */
  function trial(jobs, rng, order, byId) {
    var durations = Object.create(null);
    var billed = 0;
    var cost = 0;
    for (var i = 0; i < jobs.length; i++) {
      var job = jobs[i];
      var skipped = job.skipProb > 0 && rng() < job.skipProb;
      var flaked = [];
      var maxUnflaked = 0;
      var maxFlaked = 0;
      var maxOverlap = 0;
      var firstFail = Infinity;
      for (var u = 0; u < job.units.length; u++) {
        var unit = job.units[u];
        var r = !skipped && unit.flake > 0 && rng() < unit.flake;
        if (r) {
          flaked.push(u);
          if (unit.d > maxFlaked) maxFlaked = unit.d;
          if (unit.d < firstFail) firstFail = unit.d;
        } else if (unit.d > maxUnflaked) {
          maxUnflaked = unit.d;
        }
        var full = unit.d * (r ? 2 : 1);
        if (full > maxOverlap) maxOverlap = full;
      }
      var dur;
      if (job.retryOverlap) {
        dur = maxOverlap;
      } else if (job.isMatrix) {
        dur = Math.max(maxUnflaked, maxFlaked) + maxFlaked;
      } else {
        dur = flaked.length > 0 ? job.units[0].d * 2 : job.units[0].d;
      }
      durations[job.id] = dur + job.bootstrap;
      if (skipped) {
        // conservative: a skipped job still gates dependents on the wall
        // clock, it just stops billing minutes
        continue;
      }
      var jobBilled = 0;
      if (job.retryOverlap && job.isMatrix && flaked.length > 0) {
        for (var u2 = 0; u2 < job.units.length; u2++) {
          var un2 = job.units[u2];
          var isFlaked = flaked.indexOf(u2) !== -1;
          if (isFlaked) {
            jobBilled += Math.ceil(un2.d) * 2;
          } else {
            jobBilled += Math.ceil(Math.min(un2.d, firstFail));
          }
        }
      } else {
        for (var u3 = 0; u3 < job.units.length; u3++) {
          var un3 = job.units[u3];
          var r3 = flaked.indexOf(u3) !== -1;
          jobBilled += Math.ceil(un3.d) + (r3 ? Math.ceil(un3.d) : 0);
        }
      }
      billed += jobBilled;
      cost += jobBilled * job.rate;
    }
    // critical path with the trial durations, reusing the precomputed order
    var earliest = Object.create(null);
    var wall = 0;
    for (var k = 0; k < order.length; k++) {
      var id = order[k];
      var node = byId[id];
      var start = 0;
      for (var d = 0; d < node.deps.length; d++) {
        var e = earliest[node.deps[d]];
        if (e > start) start = e;
      }
      earliest[id] = start + durations[id];
      if (earliest[id] > wall) wall = earliest[id];
    }
    return { wall: wall, billed: billed, cost: cost };
  }

  /*
   * Evaluate one preset (or the baseline) against the scenario.
   * Returns the metric row the bench renders.
   */
  function evaluatePreset(scenario, preset, opts) {
    var trials = Math.max(16, Math.floor(opts.trials || TRIALS));
    var rng = mulberry32(opts.seed);
    var jobs = transformJobs(scenario, preset);
    var nodes = jobs.map(function (j) { return { id: j.id, duration: j.duration, deps: j.deps }; });
    var topo = root.PP.Dag.topoSort(nodes);
    var order = topo.ok ? topo.order : jobs.map(function (j) { return j.id; });
    var byId = Object.create(null);
    jobs.forEach(function (j) {
      byId[j.id] = { deps: j.deps };
    });

    var walls = [];
    var billedRuns = [];
    var costRuns = [];
    for (var t = 0; t < trials; t++) {
      var res = trial(jobs, rng, order, byId);
      walls.push(res.wall);
      billedRuns.push(res.billed);
      costRuns.push(res.cost);
    }
    walls.sort(function (a, b) { return a - b; });
    var costPerRun = costRuns.reduce(function (a, b) { return a + b; }, 0) / trials;
    var billable = billedRuns.reduce(function (a, b) { return a + b; }, 0) / trials;
    var bottleneck = bottleneckOf(jobs);
    var detWall = deterministicWall(jobs);
    return {
      id: preset ? preset.id : 'baseline',
      name: preset ? preset.name : 'Baseline CI Pipeline',
      summary: preset ? preset.summary : 'the pipeline as written, measured on the same seeded draws',
      wallP50: round(quantile(walls, 0.5), 4),
      wallP95: round(quantile(walls, 0.95), 4),
      wallMean: round(walls.reduce(function (a, b) { return a + b; }, 0) / trials, 4),
      wallDeterministic: round(detWall, 4),
      billableMinutes: round(billable, 4),
      costPerRun: round(costPerRun, 6),
      bottleneck: bottleneck,
      unitCount: jobs.reduce(function (a, j) { return a + j.units.length; }, 0),
      jobs: jobs
    };
  }

  /*
   * The whole bench: baseline plus every preset, minutes saved, cost delta,
   * minutes saved per dollar, and a recommendation.
   */
  function evaluate(input) {
    var opts = {
      trials: input.trials || TRIALS,
      seed: input.seed === undefined ? SEED : input.seed,
      bootstrap: input.bootstrap
    };
    var scenario = buildScenario(input);
    var baseline = evaluatePreset(scenario, null, opts);
    var rows = [baseline];
    PRESETS.forEach(function (p) {
      rows.push(evaluatePreset(scenario, p, opts));
    });
    rows.forEach(function (row) {
      row.minutesSaved = round(baseline.wallP50 - row.wallP50, 4);
      row.costDelta = round(row.costPerRun - baseline.costPerRun, 6);
      row.minutesPerDollar = row.costPerRun > 0 && row.minutesSaved > 0
        ? round(row.minutesSaved / row.costPerRun, 4)
        : (row.minutesSaved > 0 ? null : 0);
    });
    var recommended = rows.slice(1).reduce(function (best, row) {
      if (!best) return row;
      var bs = best.minutesPerDollar === null ? Infinity : best.minutesPerDollar;
      var rs = row.minutesPerDollar === null ? Infinity : row.minutesPerDollar;
      if (rs > bs + 1e-9) return row;
      if (Math.abs(rs - bs) <= 1e-9 && row.minutesSaved > best.minutesSaved) return row;
      return best;
    }, null);
    return {
      seed: opts.seed,
      trials: opts.trials,
      bootstrap: scenario.bootstrap,
      jobCount: scenario.jobs.length,
      runsN: scenario.runsN,
      baseline: baseline,
      presets: rows.slice(1),
      rows: rows,
      recommended: recommended ? recommended.id : null,
      note: 'Expected values over ' + opts.trials + ' seeded trials; retry model assumptions are stated per preset'
    };
  }

  var api = {
    SEED: SEED,
    TRIALS: TRIALS,
    SHARD_PARTS: SHARD_PARTS,
    SHARD_OVERHEAD: SHARD_OVERHEAD,
    PRESETS: PRESETS,
    mulberry32: mulberry32,
    quantile: quantile,
    flakyUnitStats: flakyUnitStats,
    buildScenario: buildScenario,
    transformJobs: transformJobs,
    deterministicWall: deterministicWall,
    bottleneckOf: bottleneckOf,
    evaluatePreset: evaluatePreset,
    evaluate: evaluate
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PP.Optimizer = api;
})();
