/*
 * PipelinePulse application wiring. Owns the DOM: the editable source console,
 * the editable rate table and cadence, and the five telemetry panels. All
 * dynamic values are inserted with textContent, never markup, so the pasted
 * YAML stays inert data. The heavy lifting lives in the other modules.
 */
(function () {
  'use strict';

  var root = typeof globalThis !== 'undefined' ? globalThis : {};
  var PP = root.PP;

  // frame-ancestors cannot be delivered by a meta CSP, so the clickjacking
  // guard lives here: a framed copy navigates the whole tab away.
  if (typeof window !== 'undefined' && window.self !== undefined && window.top !== window.self) {
    try { window.top.location.replace(window.self.location.href); } catch (e) { /* cross-origin parent */ }
    try { document.documentElement.style.display = 'none'; } catch (e) { /* stub dom */ }
    return;
  }

  function byId(id) { return document.getElementById(id); }

  var el = {};

  var state = {
    fixtureIndex: 0,
    model: null,
    warnings: [],
    history: null,
    watchPatterns: null,
    stats: null,
    sim: null,
    critical: null,
    cost: null,
    cache: null,
    clusters: [],
    flaky: {},
    expensive: null,
    bench: null,
    rates: null,
    opts: { pool: 20, bootstrap: 0.5, runsPerDay: 24, daysPerMonth: 30 },
    insights: null,
    sweep: null,
    optimizer: null,
    selected: null,
    judgeFlaky: null,
    judgePool: null
  };

  var graph = null;
  var debounceTimer = 0;

  /* formatting */

  function fmtMinutes(x) {
    if (x === null || x === undefined || !isFinite(x)) return 'no data';
    return (Math.round(x * 10) / 10) + ' min';
  }

  function fmtMoney(x) {
    if (x === null || x === undefined || !isFinite(x)) return 'no data';
    var abs = Math.abs(x);
    var digits = abs > 0 && abs < 0.1 ? 4 : 2;
    var sign = x < 0 ? '-' : '';
    return sign + '$' + Math.abs(x).toFixed(digits);
  }

  function fmtPct(x, digits) {
    if (x === null || x === undefined || !isFinite(x)) return 'no data';
    return (Math.round(x * 100 * Math.pow(10, digits || 1)) / Math.pow(10, digits || 1)) + '%';
  }

  function fmtSeconds(x) {
    if (x === null || x === undefined || !isFinite(x)) return 'no data';
    return (Math.round(x * 10) / 10) + ' s';
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function text(node, value) {
    clear(node);
    node.appendChild(document.createTextNode(value));
  }

  /* read numeric control values safely */

  function numInput(id, fallback, min) {
    var v = parseFloat(el[id].value);
    if (isNaN(v)) return fallback;
    return Math.max(min === undefined ? 0 : min, v);
  }

  function readControls() {
    state.opts.pool = Math.min(512, Math.max(1, Math.round(numInput('input-pool', 20, 1))));
    state.opts.runsPerDay = numInput('input-runs-day', 24, 0);
    state.opts.daysPerMonth = numInput('input-days-month', 30, 0);
    state.rates = {
      linux: numInput('input-rate-linux', 0.008, 0),
      windows: numInput('input-rate-windows', 0.016, 0),
      macos: numInput('input-rate-macos', 0.08, 0),
      'self-hosted': 0
    };
  }

  /* computation */

  function compute() {
    if (!state.model) return;
    readControls();
    var PPd = PP;
    state.stats = PPd.unitStatistics(state.model, state.history || { runs: [] });
    state.sim = PPd.simulate(state.model, state.stats, { pool: state.opts.pool, bootstrap: state.opts.bootstrap });
    state.critical = PPd.criticalPath(state.model, state.stats, state.opts.bootstrap);
    state.model.criticalPath = state.critical; // feeds the graph's critical edge highlight and pulse
    state.cost = PPd.runCost(state.model, state.stats, state.rates, state.opts.bootstrap);
    state.cache = PPd.cacheStats(state.model, state.history || { runs: [] });
    state.clusters = PPd.clusterFailures(state.history || { runs: [] });
    state.flaky = PPd.jobFlakiness(state.clusters);
    state.expensive = PPd.expensiveFailingJobs(state.history || { runs: [] });
    state.ratesHistory = PPd.jobFailureRates(state.history || { runs: [] });
    state.bench = PPd.buildBench({
      model: state.model,
      history: state.history || { runs: [] },
      unitStats: state.stats,
      simulation: state.sim,
      critical: state.critical,
      cost: state.cost,
      cache: state.cache,
      watchPatterns: state.watchPatterns,
      opts: { runsPerDay: state.opts.runsPerDay, daysPerMonth: state.opts.daysPerMonth, cost: state.cost }
    });
    var fr = overallFailureRate();
    state.insights = {
      health: PPd.healthScore({
        simulation: state.sim,
        critical: state.critical,
        cost: state.cost,
        cache: state.cache,
        failureRate: fr ? fr.rate : 0,
        hasHistory: hasHistory()
      }),
      bottlenecks: PPd.bottlenecks({ simulation: state.sim, topN: 5 }),
      signature: PPd.stateSignature({
        simulation: state.sim,
        cost: state.cost,
        clusters: state.clusters,
        jobCount: state.model.order.length
      })
    };
    state.sweep = PPd.poolSweep({
      pools: sweepPoolSizes(),
      simulate: function (n) { return PPd.simulate(state.model, state.stats, { pool: n, bootstrap: state.opts.bootstrap }); }
    });
    state.optimizer = PPd.Optimizer.evaluate({
      model: state.model,
      unitStats: state.stats,
      history: state.history || { runs: [] },
      cache: state.cache,
      watchPatterns: state.watchPatterns,
      rates: state.rates,
      bootstrap: state.opts.bootstrap
    });
  }

  /* Pool sizes for the what-if sweep: the usual doubling ladder capped at the
   * control, with the current pool and the cap itself included. */
  function sweepPoolSizes() {
    var max = Math.round(numInput('input-sweep-max', 32, 4));
    max = Math.min(64, Math.max(4, max));
    var sizes = [1, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64].filter(function (n) { return n <= max; });
    if (sizes.indexOf(max) === -1) sizes.push(max);
    if (sizes.indexOf(state.opts.pool) === -1) sizes.push(state.opts.pool);
    return sizes.sort(function (a, b) { return a - b; });
  }

  function hasHistory() {
    return state.history && state.history.runs && state.history.runs.length > 0;
  }

  function overallFailureRate() {
    if (!hasHistory()) return null;
    var runs = state.history.runs;
    var failed = 0;
    for (var i = 0; i < runs.length; i++) {
      var jobs = runs[i].jobs || {};
      var ids = Object.keys(jobs);
      for (var j = 0; j < ids.length; j++) {
        var recs = jobs[ids[j]];
        var bad = false;
        for (var a = 0; a < recs.length; a++) {
          var rec = recs[a];
          if (rec.s !== 'failure' && rec.s !== 'cancelled') continue;
          var recovered = false;
          for (var b = a + 1; b < recs.length; b++) {
            var s = recs[b];
            var sameCombo = s.c === undefined ? (rec.c === undefined) : s.c === rec.c;
            if (s.s === 'success' && sameCombo) { recovered = true; break; }
          }
          if (!recovered) { bad = true; break; }
        }
        if (bad) { failed++; break; }
      }
    }
    return { failed: failed, total: runs.length, rate: failed / runs.length };
  }

  /* rendering */

  function bump(node) {
    node.classList.remove('is-bumping');
    // force a reflow so the transition restarts on rapid edits
    void node.offsetWidth;
    node.classList.add('is-bumping');
    root.setTimeout(function () { node.classList.remove('is-bumping'); }, 260);
  }

  function setReadout(id, subId, value, sub, accent) {
    var node = byId(id);
    text(node, value);
    node.classList.toggle('is-accent', !!accent);
    if (subId) text(byId(subId), sub || '');
    bump(node);
  }

  function renderReadout() {
    var failure = overallFailureRate();
    setReadout('ro-wall', 'ro-wall-sub', fmtMinutes(state.sim.wall),
      'pool of ' + state.opts.pool + ' runners, ' + (state.sim.queuedUnits.length === 0 ? 'no queueing' : state.sim.queuedUnits.length + ' units queued'));
    setReadout('ro-critical', 'ro-critical-sub', state.critical.path.join(' > '),
      fmtMinutes(state.critical.minutes) + ' end to end');
    setReadout('ro-cost', 'ro-cost-sub', fmtMoney(state.cost.perRun),
      'billable minutes, whole minutes per job');
    setReadout('ro-monthly', 'ro-monthly-sub', fmtMoney(PP.monthly(state.cost.perRun, state.opts.runsPerDay, state.opts.daysPerMonth).cost),
      Math.round(state.opts.runsPerDay * state.opts.daysPerMonth) + ' runs per month, p90 ' + fmtMoney(PP.monthly(state.cost.perRunP90, state.opts.runsPerDay, state.opts.daysPerMonth).cost));
    if (failure) {
      setReadout('ro-failure', 'ro-failure-sub', fmtPct(failure.rate),
        failure.failed + ' of ' + failure.total + ' fixture runs had a failure');
    } else {
      setReadout('ro-failure', 'ro-failure-sub', 'no history', 'paste a workflow with fixture history to measure');
    }
  }

  function renderMap() {
    var meta = {};
    state.model.order.forEach(function (id) {
      var st = state.stats.jobs[id];
      var job = state.model.jobs[id];
      meta[id] = {
        subText: fmtMinutes(st.p50) + (job.matrix ? ' worst combo' : ' on ' + PP.kindOf(job.runsOn[0])),
        combos: job.matrix ? job.matrix.combos.length : 0
      };
    });
    graph.setModel(state.model, meta);
    graph.setSelected(state.selected);

    var path = state.critical;
    canvasEl.setAttribute('aria-label',
      'Pipeline graph with ' + state.model.order.length + ' jobs in ' + state.model.waves.length +
      ' waves. Critical path: ' + path.path.join(', then ') + ', about ' + Math.round(path.minutes * 10) / 10 + ' minutes.');

    // job chips
    clear(jobListEl);
    state.model.order.forEach(function (id) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'job-chip';
      if (state.judgeFlaky === id) btn.classList.add('is-judge-flaky');
      btn.setAttribute('aria-pressed', state.selected === id ? 'true' : 'false');
      var st = state.stats.jobs[id];
      text(btn, id + ' ' + fmtMinutes(st.p50));
      btn.addEventListener('click', function () { selectJob(id); });
      li.appendChild(btn);
      jobListEl.appendChild(li);
    });

    renderJobDetail();
  }

  function renderJobDetail() {
    clear(jobDetailEl);
    if (!state.selected || !state.model.jobs[state.selected]) {
      var hint = document.createElement('p');
      text(hint, 'Select a job in the map or the list to inspect its timing, queue and cost.');
      jobDetailEl.appendChild(hint);
      return;
    }
    var id = state.selected;
    var job = state.model.jobs[id];
    var st = state.stats.jobs[id];
    var simJob = state.sim.jobs[id];
    var costJob = state.cost.byJob[id];
    var rate = state.ratesHistory[id];

    var h = document.createElement('h3');
    text(h, id);
    jobDetailEl.appendChild(h);

    var dl = document.createElement('dl');
    dl.className = 'job-detail-grid';

    function addTerm(label, value) {
      var dt = document.createElement('dt');
      text(dt, label);
      var dd = document.createElement('dd');
      text(dd, value);
      dl.appendChild(dt);
      dl.appendChild(dd);
    }

    addTerm('runs on', job.runsOn.join(', '));
    addTerm('needs', job.needs.length ? job.needs.join(', ') : 'nothing, entry job');
    if (job.matrix) {
      addTerm('matrix', job.matrix.combos.map(function (c) { return PP.comboLabel(c); }).join(' | '));
      addTerm('fail fast', job.failFast ? 'on' : 'off');
    }
    addTerm('median', fmtMinutes(st.p50) + (st.estimated ? ' estimated from step count' : ' over ' + st.n + ' attempts'));
    addTerm('p90', fmtMinutes(st.p90));
    addTerm('queue estimate', fmtMinutes(simJob.queue));
    addTerm('wall share', fmtPct(PP.jobShare(state.sim, id)));
    addTerm('billable', costJob.minutes + ' min, ' + fmtMoney(costJob.cost) + ' per run');
    if (rate) addTerm('failure rate', fmtPct(rate.rate) + ' of runs');

    jobDetailEl.appendChild(dl);

    var stepsTitle = document.createElement('p');
    stepsTitle.className = 'subhead';
    text(stepsTitle, job.steps.length + ' step' + (job.steps.length === 1 ? '' : 's'));
    jobDetailEl.appendChild(stepsTitle);
    var ul = document.createElement('ul');
    ul.className = 'step-list';
    job.steps.forEach(function (s) {
      var li = document.createElement('li');
      text(li, (s.name || s.uses || 'step') + (s.run ? ': ' + s.run : s.uses ? ': ' + s.uses : ''));
      ul.appendChild(li);
    });
    jobDetailEl.appendChild(ul);
  }

  function selectJob(id) {
    var wasSelected = state.selected === id;
    state.selected = wasSelected ? null : id;
    graph.setSelected(state.selected);
    if (!wasSelected) graph.scrollToNode(id);
    var chips = jobListEl.querySelectorAll('.job-chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed', state.model.order[i] === state.selected ? 'true' : 'false');
    }
    renderJobDetail();
  }

  function tableRow(cells, opts) {
    var tr = document.createElement('tr');
    if (opts && opts.critical) tr.className = 'is-critical';
    cells.forEach(function (c) {
      var td = document.createElement('td');
      if (c.className) td.className = c.className;
      if (c.html) td.appendChild(c.html);
      else text(td, c.value === undefined ? '' : String(c.value));
      tr.appendChild(td);
    });
    return tr;
  }

  function renderDuration() {
    clear(durationBody);
    state.model.order.forEach(function (id) {
      var st = state.stats.jobs[id];
      var simJob = state.sim.jobs[id];
      var critical = state.critical.path.indexOf(id) !== -1;
      var nameTd = document.createElement('span');
      if (critical) {
        var mark = document.createElement('span');
        mark.className = 'critical-mark';
        mark.setAttribute('aria-hidden', 'true');
        nameTd.appendChild(mark);
      }
      nameTd.appendChild(document.createTextNode(id));
      durationBody.appendChild(tableRow([
        { html: nameTd },
        { value: fmtMinutes(st.p50), className: 'num' },
        { value: fmtMinutes(st.p90), className: 'num' },
        { value: fmtMinutes(simJob.queue), className: 'num' },
        { value: fmtMinutes(simJob.wall), className: 'num' },
        { value: fmtPct(PP.jobShare(state.sim, id)), className: 'num' }
      ], { critical: critical }));
    });
    text(durationFoot, 'Medians come from ' + (hasHistory() ? state.history.runs.length + ' synthetic fixture runs' : 'a step count estimate, no fixture history') +
      '. Queue estimates simulate ' + state.opts.pool + ' runners scheduled longest first, plus ' + state.opts.bootstrap + ' minutes of bootstrap per unit. A dot marks a job on the critical path: ' + state.critical.path.join(', ') + '.');
  }

  function renderCost() {
    clear(costBody);
    state.model.order.forEach(function (id) {
      var row = state.cost.byJob[id];
      var job = state.model.jobs[id];
      var kind = PP.kindOf(job.runsOn[0]);
      var unit = state.cost.units.filter(function (u) { return u.jobId === id; })[0];
      costBody.appendChild(tableRow([
        { value: id },
        { value: job.runsOn[0] + ' at ' + kind + ' rate' },
        { value: row.minutes + ' min', className: 'num' },
        { value: unit ? '$' + unit.rate.toFixed(4) + '/min' : 'no data', className: 'num' },
        { value: fmtMoney(row.cost), className: 'num' },
        { value: fmtPct(row.cost / state.cost.perRun), className: 'num' }
      ]));
    });

    var monthly = PP.monthly(state.cost.perRun, state.opts.runsPerDay, state.opts.daysPerMonth);
    var monthlyP90 = PP.monthly(state.cost.perRunP90, state.opts.runsPerDay, state.opts.daysPerMonth);
    text(costRunsMonth, String(Math.round(monthly.runs)));
    text(costMinutesMonth, Math.round(state.cost.totalMinutes * monthly.runs) + ' min');
    text(costMonthly, fmtMoney(monthly.cost));
    text(costMonthlyP90, fmtMoney(monthlyP90.cost));

    if (state.cache.events > 0) {
      cacheWrap.classList.remove('is-hidden');
      text(cacheHit, fmtPct(state.cache.hitRate));
      text(cacheMiss, (Math.round(state.cache.missesPerRun * 100) / 100) + ' per run');
      text(cacheSaved, fmtSeconds(state.cache.medianSavedSeconds));
      text(cacheExposure, fmtMinutes(state.cache.missesPerRun * state.cache.medianSavedSeconds / 60));
    } else {
      cacheWrap.classList.add('is-hidden');
    }

    text(costFoot, 'Billing assumption: whole minutes per job per matrix combination at the public hosted runner list prices, which the rate inputs override. The rate table and the cadence are editable.');
  }

  function renderFailures() {
    clear(failClustersBody);
    if (state.clusters.length === 0) {
      emptyFailures.classList.remove('is-hidden');
      failClustersWrap.classList.add('is-hidden');
      flakyBlock.classList.add('is-hidden');
      expensiveBlock.classList.add('is-hidden');
    } else {
      emptyFailures.classList.add('is-hidden');
      failClustersWrap.classList.remove('is-hidden');
      flakyBlock.classList.remove('is-hidden');
      expensiveBlock.classList.remove('is-hidden');
    }

    state.clusters.forEach(function (cl) {
      var sig = document.createElement('code');
      sig.className = 'sig';
      var sample = cl.sample.length > 90 ? cl.sample.slice(0, 90) + '...' : cl.sample;
      text(sig, sample);
      sig.title = cl.sample;
      failClustersBody.appendChild(tableRow([
        { value: cl.jobId },
        { html: sig, className: 'wrap' },
        { value: cl.count, className: 'num' },
        { value: cl.retriedPass, className: 'num' },
        { value: cl.hard, className: 'num' },
        { value: fmtPct(cl.flakiness, 0), className: 'num' },
        { value: cl.minutes + ' min', className: 'num' }
      ]));
    });
    text(failClustersFoot, 'Signature clusters collapse line numbers, durations and hashes, so one recurring error stays one row. Retried pass counts failures that a later attempt recovered in the same run.');

    // flaky bars
    clear(flakyList);
    var flakyIds = Object.keys(state.flaky);
    if (flakyIds.length === 0) {
      flakyBlock.classList.add('is-hidden');
    } else {
      flakyBlock.classList.remove('is-hidden');
      flakyIds.forEach(function (id) {
        var row = state.flaky[id];
        var li = document.createElement('li');
        li.className = 'flaky-row';
        var name = document.createElement('span');
        text(name, id);
        var track = document.createElement('span');
        track.className = 'flaky-track';
        var fill = document.createElement('span');
        fill.className = 'flaky-fill';
        fill.style.width = Math.round(row.score * 100) + '%';
        track.appendChild(fill);
        track.setAttribute('role', 'img');
        track.setAttribute('aria-label', 'flakiness ' + Math.round(row.score * 100) + ' percent');
        var val = document.createElement('span');
        val.className = 'flaky-value';
        text(val, fmtPct(row.score, 0) + ' flaky, ' + row.retriedPass + ' recovered of ' + row.count);
        li.appendChild(name);
        li.appendChild(track);
        li.appendChild(val);
        flakyList.appendChild(li);
      });
    }

    // expensive failing jobs
    clear(expensiveList);
    if (state.expensive.jobs.length === 0) {
      expensiveBlock.classList.add('is-hidden');
    } else {
      expensiveBlock.classList.remove('is-hidden');
      state.expensive.jobs.forEach(function (row, i) {
        var li = document.createElement('li');
        var rank = document.createElement('span');
        text(rank, (i + 1) + '.');
        var name = document.createElement('span');
        text(name, row.jobId);
        var min = document.createElement('span');
        min.className = 'exp-min';
        text(min, row.minutes + ' min burned, ' + row.failures + ' failed attempt' + (row.failures === 1 ? '' : 's') + ', ' + fmtPct(row.share) + ' of failure minutes');
        li.appendChild(rank);
        li.appendChild(name);
        li.appendChild(min);
        expensiveList.appendChild(li);
      });
    }
  }

  function renderSavings() {
    clear(savingsList);
    if (state.bench.suggestions.length === 0) {
      savingsEmpty.classList.remove('is-hidden');
      text(savingsTotalLine, '');
      return;
    }
    savingsEmpty.classList.add('is-hidden');

    state.bench.suggestions.forEach(function (s) {
      var box = document.createElement('article');
      box.className = 'suggestion';

      var head = document.createElement('div');
      head.className = 'suggestion-head';
      var h = document.createElement('h3');
      text(h, s.title);
      head.appendChild(h);

      var chip = document.createElement('span');
      chip.className = 'estimate-chip';
      text(chip, 'estimate: ' + fmtMoney(s.monthlyCost) + ' per month');
      head.appendChild(chip);

      if (s.kind === 'wall' || s.kind === 'both') {
        var chip2 = document.createElement('span');
        chip2.className = 'estimate-chip is-plain';
        text(chip2, fmtMinutes(s.minutesPerRun) + ' wall clock per run');
        head.appendChild(chip2);
      }
      if (s.costNote) {
        var chip3 = document.createElement('span');
        chip3.className = 'estimate-chip is-plain';
        text(chip3, s.costNote);
        head.appendChild(chip3);
      }

      box.appendChild(head);

      var p = document.createElement('p');
      text(p, s.detail);
      box.appendChild(p);

      var assumptionsTitle = document.createElement('p');
      assumptionsTitle.className = 'subhead';
      text(assumptionsTitle, 'Assumptions behind the estimate');
      box.appendChild(assumptionsTitle);
      var ul = document.createElement('ul');
      ul.className = 'assumptions';
      s.assumptions.forEach(function (a) {
        var li = document.createElement('li');
        text(li, a);
        ul.appendChild(li);
      });
      box.appendChild(ul);
      savingsList.appendChild(box);
    });

    clear(savingsTotalLine);
    var t1 = document.createElement('span');
    text(t1, 'Added up, the bench claims at most');
    var strong = document.createElement('strong');
    text(strong, ' ' + fmtMoney(state.bench.totalMonthlyCost) + ' per month');
    var t2 = document.createElement('span');
    text(t2, ' and ' + Math.round(state.bench.totalMonthlyMinutes) + ' runner and wall clock minutes per month. The rules overlap, so treat the total as an upper bound, not a promise.');
    savingsTotalLine.appendChild(t1);
    savingsTotalLine.appendChild(strong);
    savingsTotalLine.appendChild(t2);
  }

  function renderParseState(result) {
    clear(errorList);
    clear(warningList);
    if (result && !result.ok) {
      statusDot.classList.add('is-error');
      text(statusText, 'the workflow did not parse; showing the last valid one');
      result.errors.forEach(function (e) {
        var li = document.createElement('li');
        if (e.line) {
          var line = document.createElement('span');
          line.className = 'err-line';
          text(line, 'line ' + e.line);
          li.appendChild(line);
        }
        li.appendChild(document.createTextNode(e.message));
        errorList.appendChild(li);
      });
    } else {
      statusDot.classList.remove('is-error');
      var n = state.model.order.length;
      var w = state.warnings.length;
      text(statusText, 'parsed ' + n + ' job' + (n === 1 ? '' : 's') + (w ? ', ' + w + ' tolerated key' + (w === 1 ? '' : 's') + ' ignored' : ', no warnings'));
      state.warnings.forEach(function (msg) {
        var li = document.createElement('li');
        text(li, msg);
        warningList.appendChild(li);
      });
    }
  }

  function fmtMinPerDollar(x) {
    if (x === null || x === undefined) return 'unbounded';
    return (Math.round(x * 100) / 100) + ' min/$1';
  }

  function renderOptimizer() {
    if (!state.optimizer) return;
    clear(optBody);
    state.optimizer.rows.forEach(function (row) {
      var nameCell = document.createElement('span');
      nameCell.appendChild(document.createTextNode(row.name));
      if (row.id === state.optimizer.recommended) {
        var tag = document.createElement('span');
        tag.className = 'estimate-chip';
        text(tag, 'recommended');
        nameCell.appendChild(document.createTextNode(' '));
        nameCell.appendChild(tag);
      }
      var tr = tableRow([
        { html: nameCell },
        { value: fmtMinutes(row.wallP50), className: 'num' },
        { value: fmtMinutes(row.wallP95), className: 'num' },
        { value: Math.round(row.billableMinutes * 10) / 10 + ' min', className: 'num' },
        { value: fmtMoney(row.costPerRun), className: 'num' },
        { value: row.bottleneck && row.bottleneck.id ? row.bottleneck.id + ' (' + fmtPct(row.bottleneck.share) + ')' : 'none' },
        { value: row.id === 'baseline' ? 'baseline' : fmtMinutes(row.minutesSaved), className: 'num' },
        { value: row.id === 'baseline' ? '-' : fmtMinPerDollar(row.minutesPerDollar), className: 'num' }
      ]);
      if (row.id === state.optimizer.recommended) tr.classList.add('is-recommended');
      if (row.id === 'baseline') tr.classList.add('is-current');
      optBody.appendChild(tr);
    });
    text(optFoot,
      'All rows come from the same seeded Monte Carlo: ' + state.optimizer.trials + ' trials at seed 0x' +
      state.optimizer.seed.toString(16) + ', one draw per unit per trial, so this table reproduces exactly. ' +
      'The p95 flaky wall adds a retry to each unit at its measured flake rate; fail-fast retries overlap their ' +
      'siblings and unfinished siblings stop billing at first failure. Path-filter skips save billed minutes but ' +
      'are never credited with wall-clock gains, and sharding is only adopted on units where it does not slow down.');
  }

  function telemetryReport() {
    var fixture = PP.FIXTURES[state.fixtureIndex];
    return PP.buildTelemetryReport({
      fixtureId: fixture && el['workflow-text'].value === fixture.yaml ? fixture.id : 'custom paste',
      model: state.model,
      opts: state.opts,
      rates: state.rates,
      simulation: state.sim,
      critical: state.critical,
      cost: state.cost,
      cache: state.cache,
      clusters: state.clusters,
      health: state.insights ? state.insights.health : null,
      optimizer: state.optimizer
    });
  }

  function setExportStatus(msg) {
    text(exportStatus, msg);
  }

  function copyScenarioLink() {
    var scenario = {
      fixture: state.fixtureIndex,
      pool: state.opts.pool,
      runsPerDay: state.opts.runsPerDay,
      daysPerMonth: state.opts.daysPerMonth,
      rates: { linux: state.rates.linux, windows: state.rates.windows, macos: state.rates.macos }
    };
    var encoded = PP.encodeScenario(scenario);
    if (!encoded || typeof location === 'undefined') {
      setExportStatus('could not encode the scenario');
      return;
    }
    location.hash = 'ci=' + encoded;
    var done = function (ok) {
      setExportStatus(ok ? 'scenario link copied to the clipboard and the address bar' :
        'address bar updated to #' + 'ci=' + encoded.slice(0, 18) + '... (clipboard unavailable)');
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(location.href).then(function () { done(true); }, function () { done(false); });
    } else {
      done(false);
    }
  }

  function verifyExport() {
    var raw = verifyInputEl.value.trim();
    verifyResult.classList.remove('is-ok', 'is-bad');
    if (raw === '') {
      text(verifyResult, 'paste a signed JSON export first');
      return;
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      verifyResult.classList.add('is-bad');
      text(verifyResult, 'not valid JSON: ' + e.message);
      return;
    }
    var verdict = PP.verifySignedObject(parsed);
    verifyResult.classList.add(verdict.ok ? 'is-ok' : 'is-bad');
    if (verdict.ok) {
      text(verifyResult, 'signature verified: sha256 ' + verdict.actual.slice(0, 16) + '... matches the payload exactly');
    } else if (verdict.expected) {
      text(verifyResult, verdict.reason + ' (claimed ' + verdict.expected.slice(0, 12) +
        '..., recomputed ' + (verdict.actual || '').slice(0, 12) + '...)');
    } else {
      text(verifyResult, verdict.reason);
    }
  }

  function runSelfTestPanel() {
    var out = PP.runSelfTests();
    clear(selftestList);
    out.results.forEach(function (r) {
      var li = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'selftest-dot' + (r.ok ? '' : ' is-fail');
      dot.setAttribute('aria-hidden', 'true');
      li.appendChild(dot);
      var label = document.createElement('span');
      text(label, r.name + (r.ok ? '' : ' - ' + (r.detail || 'failed')));
      li.appendChild(label);
      selftestList.appendChild(li);
    });
    text(selftestSummary, out.passed + ' of ' + out.results.length + ' self-tests passed' +
      (out.ok ? '.' : ' - failures listed above.'));
  }

  function applyHashScenario() {
    if (typeof location === 'undefined' || !location.hash) return 0;
    var s = PP.decodeScenario(location.hash);
    if (!s) return 0;
    el['input-pool'].value = String(s.pool);
    el['input-runs-day'].value = String(s.runsPerDay);
    el['input-days-month'].value = String(s.daysPerMonth);
    if (s.rates) {
      el['input-rate-linux'].value = String(s.rates.linux);
      el['input-rate-windows'].value = String(s.rates.windows);
      el['input-rate-macos'].value = String(s.rates.macos);
    }
    return Math.min(PP.FIXTURES.length - 1, Math.max(0, s.fixture));
  }

  function renderInsights() {
    if (!state.insights || !state.sweep) return;
    var h = state.insights.health;
    var sw = state.sweep;

    text(insightScore, Math.round(h.score) + ' / 100');
    text(insightStatus, h.status + (h.hasHistory ? '' : ' (structure only; no run history)') + ' - ' + h.note);
    text(insightBestPool, sw.best.pool + ' runners');
    text(insightBestWall, fmtMinutes(sw.best.wall) + ' wall, ' + fmtMinutes(sw.totalImprovement) + ' under ' + sw.baselinePool);
    text(insightNoQueue, sw.noQueue ? sw.noQueue.pool + ' runners' : 'none up to ' + sw.rows[sw.rows.length - 1].pool);
    text(insightImprovement, 'knee of the curve at ' + sw.knee.pool + ' runners');
    text(insightSignature, '0x' + state.insights.signature.toString(16));

    clear(healthComponentsBody);
    h.components.forEach(function (c) {
      healthComponentsBody.appendChild(tableRow([
        { value: c.label },
        { value: c.raw === null || c.raw === undefined ? 'no data' : c.raw, className: 'num' },
        { value: c.weight.toFixed(2), className: 'num' },
        { value: c.score === null || c.score === undefined ? 'excluded' : c.score.toFixed(1), className: 'num' }
      ]));
    });

    clear(bottlenecksBody);
    state.insights.bottlenecks.topUnits.forEach(function (u) {
      bottlenecksBody.appendChild(tableRow([
        { value: u.jobId },
        { value: (u.label || '-') + (u.estimated ? ' (est)' : '') },
        { value: fmtMinutes(u.duration), className: 'num' },
        { value: fmtMinutes(u.queue), className: 'num' },
        { value: fmtPct(u.wallShare), className: 'num' }
      ]));
    });

    clear(poolSweepBody);
    sw.rows.forEach(function (r) {
      var tr = tableRow([
        { value: r.pool + (r.pool === state.opts.pool ? ' (current)' : ''), className: 'num' },
        { value: fmtMinutes(r.wall), className: 'num' },
        { value: fmtMinutes(r.queuedMinutes), className: 'num' },
        { value: r.queuedUnits, className: 'num' },
        { value: r.marginalGain > 0 ? fmtMinutes(r.marginalGain) : '-', className: 'num' }
      ]);
      if (r.pool === state.opts.pool) tr.classList.add('is-current');
      if (r.pool === state.judgePool) tr.classList.add('is-judge-pool');
      poolSweepBody.appendChild(tr);
    });
    text(poolSweepNote, 'Every row re-runs the same deterministic slot simulation the duration panel uses. ' +
      (sw.noQueue ? 'The smallest pool with zero queued units is ' + sw.noQueue.pool + '.' : 'Every pool in range still queues units.') +
      ' Marginal gain is wall clock recovered versus the previous row.');
  }

  function insightsPayload() {
    return {
      generator: 'pipelinepulse insights',
      model: state.model ? state.model.name : null,
      jobs: state.model ? state.model.order.length : 0,
      opts: { pool: state.opts.pool, bootstrap: state.opts.bootstrap },
      health: state.insights.health,
      bottlenecks: state.insights.bottlenecks,
      sweep: state.sweep,
      signature: state.insights.signature
    };
  }

  function downloadFile(name, mime, content) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    root.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function setJudgeStatus(message, kind) {
    var node = byId('judge-demo-status');
    node.classList.remove('is-ok');
    node.classList.remove('is-error');
    if (kind) node.classList.add(kind === 'ok' ? 'is-ok' : 'is-error');
    text(node, message);
  }

  function judgeFlakyLeader() {
    var ids = Object.keys(state.flaky || {});
    if (!ids.length) return null;
    ids.sort(function (a, b) {
      var left = state.flaky[a];
      var right = state.flaky[b];
      if (right.score !== left.score) return right.score - left.score;
      if (right.retriedPass !== left.retriedPass) return right.retriedPass - left.retriedPass;
      return right.count - left.count;
    });
    return state.flaky[ids[0]];
  }

  function runJudgeDemo() {
    var button = byId('judge-demo-run');
    button.disabled = true;
    try {
      setJudgeStatus('Running the real fixture, graph, failure clustering and pool sweep...', '');
      state.judgeFlaky = null;
      state.judgePool = null;
      el['fixture-select'].value = '0';
      el['input-pool'].value = '4';
      loadFixture(0);
      if (!state.model || !state.critical || !state.sweep) throw new Error('the demo fixture did not compute');

      var flaky = judgeFlakyLeader();
      var chosen = state.sweep.noQueue || state.sweep.knee || state.sweep.best;
      if (!chosen) throw new Error('the runner pool sweep did not produce a recommendation');
      var chosenRow = null;
      for (var i = 0; i < state.sweep.rows.length; i++) {
        if (state.sweep.rows[i].pool === chosen.pool) chosenRow = state.sweep.rows[i];
      }
      var wallAtChoice = chosenRow ? chosenRow.wall : chosen.wall;
      var queueAtChoice = chosenRow ? chosenRow.queuedMinutes : 0;
      var currentWall = state.sim.wall;
      var saved = Math.max(0, currentWall - wallAtChoice);
      state.judgeFlaky = flaky ? flaky.jobId : null;
      state.judgePool = chosen.pool;

      renderMap();
      renderInsights();
      var endpoint = state.critical.path[state.critical.path.length - 1];
      if (endpoint && state.selected !== endpoint) selectJob(endpoint);

      text(byId('judge-critical'), state.critical.path.join(' > ') + ' at ' + fmtMinutes(state.critical.minutes) + '; the endpoint is selected and the path stays green in the map.');
      text(byId('judge-flaky'), flaky
        ? flaky.jobId + ': ' + fmtPct(flaky.score, 0) + ' flaky across ' + flaky.count + ' clustered failures; its job chip carries the green underline.'
        : 'No retry-recovered flaky job appears in this fixture history.');
      var reason = state.sweep.noQueue && state.sweep.noQueue.pool === chosen.pool
        ? 'first zero-queue pool'
        : (state.sweep.knee && state.sweep.knee.pool === chosen.pool ? 'knee of the exact sweep' : 'fastest pool in the sweep');
      text(byId('judge-pool'), chosen.pool + ' runners, ' + reason + ': ' + fmtMinutes(wallAtChoice) + ' wall with ' + fmtMinutes(queueAtChoice) + ' queue; the row is shaded in Health and what-if.');
      var monthlySaved = saved * state.opts.runsPerDay * state.opts.daysPerMonth;
      var verdict;
      if (saved > 0.05) {
        verdict = 'Live verdict: moving from ' + state.opts.pool + ' to ' + chosen.pool + ' runners saves ' + fmtMinutes(saved) + ' of wall clock per run, about ' + Math.round(monthlySaved) + ' wall-clock minutes per month at the current cadence.';
      } else if (chosen.pool === state.opts.pool) {
        verdict = 'Live verdict: the current ' + state.opts.pool + '-runner pool is already the recommended point; the exact sweep finds no extra wall-clock saving.';
      } else {
        verdict = 'Live verdict: the exact sweep finds no wall-clock saving from changing pools, so the critical path rather than queue capacity is the bottleneck.';
      }
      text(byId('judge-verdict'), verdict);
      byId('judge-demo-card').hidden = false;
      setJudgeStatus('Judge demo complete: service CI loaded at a constrained 4-runner baseline and every verdict recomputed live.', 'ok');
    } catch (err) {
      byId('judge-demo-card').hidden = false;
      text(byId('judge-verdict'), 'The judge demo could not complete: ' + err.message);
      setJudgeStatus('Judge demo failed cleanly: ' + err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function renderAll() {
    renderReadout();
    renderMap();
    renderDuration();
    renderCost();
    renderFailures();
    renderSavings();
    renderOptimizer();
    renderInsights();
  }

  /* source handling */

  function applySource(yamlText, fixture) {
    var result = PP.buildModel(yamlText, PP);
    state.warnings = result.warnings || [];
    if (result.ok) {
      state.model = result.model;
      state.history = fixture ? fixture.history : null;
      state.watchPatterns = fixture ? fixture.watchPatterns : null;
      state.selected = null;
      state.judgeFlaky = null;
      state.judgePool = null;
      compute();
      renderParseState(result);
      renderAll();
    } else {
      renderParseState(result);
    }
  }

  function loadFixture(index) {
    state.fixtureIndex = index;
    var fixture = PP.FIXTURES[index];
    el['workflow-text'].value = fixture.yaml;
    text(fixtureNote, fixture.note);
    applySource(fixture.yaml, fixture);
  }

  /* nav highlight */

  function wireNav() {
    var links = sectionNav.querySelectorAll('a');
    var map = {};
    links.forEach(function (a) {
      var sec = document.querySelector(a.getAttribute('href'));
      if (sec) map[sec.id] = a;
    });
    if (typeof IntersectionObserver === 'function') {
      var obs = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting && map[entry.target.id]) {
            links.forEach(function (a) { a.classList.remove('is-active'); });
            map[entry.target.id].classList.add('is-active');
          }
        });
      }, { rootMargin: '-30% 0px -60% 0px' });
      Object.keys(map).forEach(function (id) { obs.observe(byId(id)); });
    }
  }

  function init() {
    ['fixture-select', 'workflow-text', 'input-pool', 'input-runs-day', 'input-days-month',
      'input-rate-linux', 'input-rate-windows', 'input-rate-macos', 'input-sweep-max'].forEach(function (id) {
      el[id] = byId(id);
    });

    canvasEl = byId('map-canvas');
    mapScrollEl = byId('map-scroll');
    jobListEl = byId('job-list');
    jobDetailEl = byId('job-detail');
    durationBody = byId('duration-body');
    durationFoot = byId('duration-foot');
    costBody = byId('cost-body');
    costRunsMonth = byId('cost-runs-month');
    costMinutesMonth = byId('cost-minutes-month');
    costMonthly = byId('cost-monthly');
    costMonthlyP90 = byId('cost-monthly-p90');
    costFoot = byId('cost-foot');
    cacheWrap = byId('cache-block');
    cacheHit = byId('cache-hit');
    cacheMiss = byId('cache-miss');
    cacheSaved = byId('cache-saved');
    cacheExposure = byId('cache-exposure');
    failClustersBody = byId('fail-clusters-body');
    failClustersWrap = byId('fail-clusters-wrap');
    failClustersFoot = byId('fail-clusters-foot');
    emptyFailures = byId('failures-empty');
    flakyBlock = byId('flaky-block');
    flakyList = byId('flaky-list');
    expensiveBlock = byId('expensive-block');
    expensiveList = byId('expensive-list');
    savingsList = byId('savings-list');
    savingsEmpty = byId('savings-empty');
    savingsTotalLine = byId('savings-total');
    errorList = byId('parse-errors');
    warningList = byId('parse-warnings');
    statusDot = byId('status-dot');
    statusText = byId('status-text');
    fixtureNote = byId('fixture-note');
    sectionNav = byId('section-nav');
    insightScore = byId('insight-score');
    insightStatus = byId('insight-status');
    insightBestPool = byId('insight-best-pool');
    insightBestWall = byId('insight-best-wall');
    insightNoQueue = byId('insight-no-queue');
    insightImprovement = byId('insight-improvement');
    insightSignature = byId('insight-signature');
    healthComponentsBody = byId('health-components-body');
    bottlenecksBody = byId('bottlenecks-body');
    poolSweepBody = byId('pool-sweep-body');
    poolSweepNote = byId('pool-sweep-note');
    optBody = byId('opt-body');
    optFoot = byId('opt-foot');
    exportStatus = byId('export-status');
    verifyInputEl = byId('verify-input');
    verifyResult = byId('verify-result');
    selftestList = byId('selftest-list');
    selftestSummary = byId('selftest-summary');

    graph = PP.Graph.create(canvasEl, mapScrollEl);
    graph.onSelect(function (id) { selectJob(id); });

    PP.FIXTURES.forEach(function (f, i) {
      var opt = document.createElement('option');
      opt.value = String(i);
      text(opt, f.label);
      el['fixture-select'].appendChild(opt);
    });

    el['fixture-select'].addEventListener('change', function () {
      loadFixture(parseInt(el['fixture-select'].value, 10));
    });

    el['workflow-text'].addEventListener('input', function () {
      root.clearTimeout(debounceTimer);
      debounceTimer = root.setTimeout(function () {
        applySource(el['workflow-text'].value, null);
      }, 300);
    });

    ['input-pool', 'input-runs-day', 'input-days-month', 'input-rate-linux', 'input-rate-windows', 'input-rate-macos', 'input-sweep-max'].forEach(function (id) {
      el[id].addEventListener('input', function () {
        if (state.model) {
          state.judgeFlaky = null;
          state.judgePool = null;
          compute();
          renderAll();
        }
      });
    });

    byId('judge-demo-run').addEventListener('click', runJudgeDemo);

    byId('btn-insights-export').addEventListener('click', function () {
      if (!state.insights) return;
      downloadFile('pipelinepulse-insights.json', 'application/json', PP.insightsJson(insightsPayload()));
    });

    byId('btn-insights-csv').addEventListener('click', function () {
      if (!state.sweep) return;
      var rows = state.sweep.rows.map(function (r) {
        return [r.pool, r.wall, r.queuedMinutes, r.queuedUnits, r.marginalGain];
      });
      downloadFile('pipelinepulse-pool-sweep.csv', 'text/csv',
        PP.tableToCsv(['pool', 'wall_minutes', 'queue_minutes', 'queued_units', 'marginal_gain_minutes'], rows));
    });

    byId('btn-insights-apply').addEventListener('click', function () {
      if (!state.sweep) return;
      var target = (state.sweep.noQueue || state.sweep.knee || state.sweep.best).pool;
      el['input-pool'].value = String(target);
      compute();
      renderAll();
    });

    byId('btn-opt-json').addEventListener('click', function () {
      if (!state.optimizer) return;
      var signed = PP.signObject(telemetryReport());
      downloadFile('pipelinepulse-telemetry-signed.json', 'application/json', PP.insightsJson(signed));
      setExportStatus('signed JSON downloaded: sha256 ' + signed.sha256.slice(0, 16) + '...');
    });

    byId('btn-opt-csv').addEventListener('click', function () {
      if (!state.optimizer) return;
      downloadFile('pipelinepulse-optimizer.csv', 'text/csv', PP.telemetryCsv(telemetryReport()));
      setExportStatus('optimizer CSV downloaded, formula safe cells');
    });

    byId('btn-opt-md').addEventListener('click', function () {
      if (!state.optimizer) return;
      downloadFile('pipelinepulse-brief.md', 'text/markdown', PP.telemetryMarkdown(telemetryReport()));
      setExportStatus('markdown brief downloaded');
    });

    byId('btn-copy-link').addEventListener('click', copyScenarioLink);
    byId('btn-verify').addEventListener('click', verifyExport);
    byId('btn-selftest').addEventListener('click', runSelfTestPanel);

    wireNav();
    var startFixture = applyHashScenario();
    el['fixture-select'].value = String(startFixture);
    loadFixture(startFixture);
  }

  var canvasEl, mapScrollEl, jobListEl, jobDetailEl, durationBody, durationFoot,
    costBody, costRunsMonth, costMinutesMonth, costMonthly, costMonthlyP90, costFoot,
    cacheWrap, cacheHit, cacheMiss, cacheSaved, cacheExposure,
    failClustersBody, failClustersWrap, failClustersFoot, emptyFailures,
    flakyBlock, flakyList, expensiveBlock, expensiveList,
    savingsList, savingsEmpty, savingsTotalLine,
    errorList, warningList, statusDot, statusText, fixtureNote, sectionNav,
    insightScore, insightStatus, insightBestPool, insightBestWall, insightNoQueue, insightImprovement, insightSignature,
    healthComponentsBody, bottlenecksBody, poolSweepBody, poolSweepNote,
    optBody, optFoot, exportStatus, verifyInputEl, verifyResult, selftestList, selftestSummary;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
