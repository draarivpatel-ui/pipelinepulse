/*
 * PipelinePulse telemetry and signing toolkit. Pure JavaScript, zero
 * dependencies:
 *
 *   - FIPS 180-4 SHA-256 over UTF-8 text
 *   - canonical JSON (sorted keys, non-finite numbers as null)
 *   - signed export envelopes { schema, payload, sha256 } with a replay
 *     verifier that recomputes the digest and reports tampering
 *   - URL-hash scenario bookmarking (#ci=...) over a url-safe base64 codec
 *   - a self-test battery the page can run and show
 *
 * Deterministic everywhere. No clocks, no randomness, no network.
 */
(function () {
  'use strict';

  var root = typeof globalThis !== 'undefined' ? globalThis : {};
  root.PP = root.PP || {};

  /* ---------- UTF-8 ---------- */

  function utf8Bytes(str) {
    var out = [];
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        var c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) {
        out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      } else if (c < 0x10000) {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      } else {
        out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      }
    }
    return out;
  }

  /* ---------- SHA-256 (FIPS 180-4) ---------- */

  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Bytes(bytes) {
    var bitLen = bytes.length * 8;
    var padded = bytes.slice();
    padded.push(0x80);
    while (padded.length % 64 !== 56) padded.push(0);
    // 64-bit big-endian length; messages here are far below 2^32 bits so the
    // high word is zero unless the input is huge, handled for completeness.
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    padded.push((hi >>> 24) & 0xFF, (hi >>> 16) & 0xFF, (hi >>> 8) & 0xFF, hi & 0xFF);
    padded.push((lo >>> 24) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 8) & 0xFF, lo & 0xFF);

    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);

    for (var block = 0; block < padded.length; block += 64) {
      for (var t = 0; t < 16; t++) {
        var o = block + t * 4;
        w[t] = ((padded[o] << 24) | (padded[o + 1] << 16) | (padded[o + 2] << 8) | padded[o + 3]) >>> 0;
      }
      for (var t2 = 16; t2 < 64; t2++) {
        var x = w[t2 - 15];
        var y = w[t2 - 2];
        var s0 = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) >>> 0;
        var s1 = (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) >>> 0;
        w[t2] = (w[t2 - 16] + s0 + w[t2 - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (var i = 0; i < 64; i++) {
        var S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return h;
  }

  function hexOfWords(words) {
    var s = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i] >>> 0;
      s += ('00000000' + w.toString(16)).slice(-8);
    }
    return s;
  }

  function sha256Hex(text) {
    return hexOfWords(sha256Bytes(utf8Bytes(text)));
  }

  /* ---------- canonical JSON ---------- */

  /*
   * Deterministic serialization: object keys sorted, arrays in order,
   * undefined and functions dropped (matching JSON.stringify), non-finite
   * numbers as null, no whitespace. Same value, same bytes, every time.
   */
  function canonicalJson(value) {
    var t = typeof value;
    if (value === null || t === 'boolean') return String(value);
    if (t === 'number') return isFinite(value) ? String(value) : 'null';
    if (t === 'string') return JSON.stringify(value);
    if (Array.isArray(value)) {
      var parts = [];
      for (var i = 0; i < value.length; i++) {
        var v = value[i];
        parts.push(v === undefined || typeof v === 'function' || typeof v === 'symbol' ? 'null' : canonicalJson(v));
      }
      return '[' + parts.join(',') + ']';
    }
    if (t === 'object') {
      var keys = Object.keys(value).sort();
      var kv = [];
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var val = value[key];
        if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
        kv.push(JSON.stringify(key) + ':' + canonicalJson(val));
      }
      return '{' + kv.join(',') + '}';
    }
    return 'null';
  }

  /* ---------- signed envelopes ---------- */

  var SIGN_SCHEMA = 'pipelinepulse-signed/1';

  function signObject(payload) {
    var canon = canonicalJson(payload);
    return {
      schema: SIGN_SCHEMA,
      payload: payload,
      sha256: sha256Hex(canon)
    };
  }

  /*
   * Replay verification: recompute the digest over the payload and compare
   * it against the claimed one. Returns { ok, reason, expected, actual }.
   * Any structural problem is reported, never thrown.
   */
  function verifySignedObject(signed) {
    if (signed === null || typeof signed !== 'object' || Array.isArray(signed)) {
      return { ok: false, reason: 'not a signed export object', expected: null, actual: null };
    }
    if (signed.schema !== SIGN_SCHEMA) {
      return { ok: false, reason: 'unrecognized schema "' + String(signed.schema) + '"', expected: null, actual: null };
    }
    if (typeof signed.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(signed.sha256)) {
      return { ok: false, reason: 'missing or malformed sha256 digest', expected: null, actual: null };
    }
    var actual = sha256Hex(canonicalJson(signed.payload));
    var claimed = signed.sha256;
    // constant-work comparison: same loop regardless of where a difference sits
    var diff = 0;
    for (var i = 0; i < 64; i++) {
      diff |= actual.charCodeAt(i) ^ claimed.charCodeAt(i);
    }
    if (diff !== 0) {
      return {
        ok: false,
        reason: 'digest mismatch: the payload was modified after signing',
        expected: claimed,
        actual: actual
      };
    }
    return { ok: true, reason: 'signature verified', expected: claimed, actual: actual };
  }

  /* ---------- url-safe base64 + scenario codec ---------- */

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function b64EncodeText(text) {
    var bytes = utf8Bytes(text);
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : null;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : null;
      out += B64[b0 >> 2];
      out += B64[((b0 & 3) << 4) | (b1 === null ? 0 : b1 >> 4)];
      out += b1 === null ? '=' : B64[((b1 & 15) << 2) | (b2 === null ? 0 : b2 >> 6)];
      out += b2 === null ? '=' : B64[b2 & 63];
    }
    return out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64DecodeText(b64) {
    var clean = String(b64).replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
    if (clean.length === 0) return null;
    var bytes = [];
    for (var i = 0; i < clean.length; i += 4) {
      var n = 0;
      var cnt = 0;
      for (var j = 0; j < 4; j++) {
        var ch = clean.charAt(i + j);
        var v = ch === '' ? 64 : B64.indexOf(ch);
        if (v === -1) return null;
        if (v < 64) cnt++;
        n = (n << 6) | (v & 63);
      }
      n = n >>> 0;
      if (cnt >= 2) bytes.push((n >> 16) & 0xFF);
      if (cnt >= 3) bytes.push((n >> 8) & 0xFF);
      if (cnt >= 4) bytes.push(n & 0xFF);
    }
    // UTF-8 decode
    var s = '';
    for (var k = 0; k < bytes.length; k++) {
      var b = bytes[k];
      if (b < 0x80) { s += String.fromCharCode(b); continue; }
      var need = b < 0xE0 ? 1 : b < 0xF0 ? 2 : 3;
      var code = b & (b < 0xE0 ? 0x1F : b < 0xF0 ? 0x0F : 0x07);
      for (var m = 0; m < need && k + 1 < bytes.length; m++) {
        k++;
        code = (code << 6) | (bytes[k] & 0x3F);
      }
      s += String.fromCodePoint(code);
    }
    return s;
  }

  /*
   * Bookmarking codec. A scenario is a small JSON object describing which
   * fixture and control values produce this exact studio state:
   * { fixture, pool, runsPerDay, daysPerMonth, rates: {linux, windows, macos} }.
   * encodeScenario returns the payload that follows "#ci=" in the URL.
   * decodeScenario accepts "#ci=...", "ci=..." or a bare payload and returns
   * the object or null on any problem; it never throws.
   */
  function encodeScenario(scenario) {
    if (scenario === null || typeof scenario !== 'object') return null;
    var packed = {
      f: scenario.fixture === undefined ? 0 : scenario.fixture,
      p: scenario.pool === undefined ? 20 : scenario.pool,
      rd: scenario.runsPerDay === undefined ? 24 : scenario.runsPerDay,
      dm: scenario.daysPerMonth === undefined ? 30 : scenario.daysPerMonth,
      r: scenario.rates === undefined ? null : scenario.rates
    };
    return b64EncodeText(JSON.stringify(packed));
  }

  function decodeScenario(text) {
    var s = String(text === undefined || text === null ? '' : text).trim();
    if (s.charAt(0) === '#') s = s.slice(1);
    if (s.indexOf('ci=') === 0) s = s.slice(3);
    if (s === '') return null;
    var json = b64DecodeText(s);
    if (json === null) return null;
    var packed;
    try {
      packed = JSON.parse(json);
    } catch (e) {
      return null;
    }
    if (packed === null || typeof packed !== 'object' || Array.isArray(packed)) return null;
    var num = function (v, dflt, lo, hi) {
      var n = Number(v);
      if (!isFinite(n)) return dflt;
      return Math.min(hi, Math.max(lo, n));
    };
    var rates = null;
    if (packed.r && typeof packed.r === 'object') {
      rates = {
        linux: num(packed.r.linux, 0.008, 0, 100),
        windows: num(packed.r.windows, 0.016, 0, 100),
        macos: num(packed.r.macos, 0.08, 0, 100)
      };
    }
    return {
      fixture: Math.floor(num(packed.f, 0, 0, 64)),
      pool: Math.floor(num(packed.p, 20, 1, 512)),
      runsPerDay: num(packed.rd, 24, 0, 10000),
      daysPerMonth: num(packed.dm, 30, 0, 400),
      rates: rates
    };
  }

  /* ---------- telemetry report ---------- */

  function round(value, places) {
    var f = Math.pow(10, places == null ? 4 : places);
    return isFinite(value) ? Math.round(value * f) / f : null;
  }

  /*
   * Assemble the signable telemetry + optimization brief. Every number in it
   * was already computed by the deterministic engines; this only shapes it.
   */
  function buildTelemetryReport(input) {
    var opt = input.optimizer || {};
    var presetRows = (opt.presets || []).map(function (p) {
      return {
        id: p.id,
        wallP50: p.wallP50,
        wallP95: p.wallP95,
        billableMinutes: p.billableMinutes,
        costPerRun: p.costPerRun,
        bottleneck: p.bottleneck ? p.bottleneck.id : null,
        minutesSaved: p.minutesSaved,
        costDelta: p.costDelta,
        minutesPerDollar: p.minutesPerDollar
      };
    });
    return {
      generator: 'PipelinePulse telemetry brief',
      schema: 'pipelinepulse-telemetry/1',
      fixture: input.fixtureId === undefined ? null : input.fixtureId,
      model: {
        name: input.model ? input.model.name : null,
        jobs: input.model ? input.model.order.length : 0,
        waves: input.model ? input.model.waves.length : 0
      },
      options: {
        pool: input.opts ? input.opts.pool : null,
        bootstrap: input.opts ? input.opts.bootstrap : null,
        runsPerDay: input.opts ? input.opts.runsPerDay : null,
        daysPerMonth: input.opts ? input.opts.daysPerMonth : null,
        rates: input.rates || null
      },
      measurement: {
        wallMinutes: input.simulation ? round(input.simulation.wall, 4) : null,
        queuedUnits: input.simulation ? (input.simulation.queuedUnits || []).length : null,
        criticalPath: input.critical ? input.critical.path : null,
        criticalMinutes: input.critical ? round(input.critical.minutes, 4) : null,
        costPerRun: input.cost ? round(input.cost.perRun, 6) : null,
        costPerRunP90: input.cost ? round(input.cost.perRunP90, 6) : null,
        cacheHitRate: input.cache ? round(input.cache.hitRate, 6) : null,
        failureClusters: input.clusters ? input.clusters.length : 0,
        healthScore: input.health ? input.health.score : null,
        healthStatus: input.health ? input.health.status : null
      },
      optimizer: {
        seed: opt.seed === undefined ? null : opt.seed,
        trials: opt.trials === undefined ? null : opt.trials,
        recommended: opt.recommended || null,
        baseline: opt.baseline ? {
          wallP50: opt.baseline.wallP50,
          wallP95: opt.baseline.wallP95,
          billableMinutes: opt.baseline.billableMinutes,
          costPerRun: opt.baseline.costPerRun,
          bottleneck: opt.baseline.bottleneck ? opt.baseline.bottleneck.id : null
        } : null,
        presets: presetRows
      }
    };
  }

  /* CSV export: metric rows, formula safe via the shared tableToCsv. */
  function telemetryCsv(report) {
    var headers = ['section', 'name', 'wall_p50_min', 'wall_p95_min', 'billable_min', 'cost_per_run_usd', 'bottleneck', 'min_saved', 'cost_delta', 'min_per_dollar'];
    var rows = [];
    var b = report.optimizer && report.optimizer.baseline;
    if (b) {
      rows.push(['baseline', 'Baseline CI Pipeline', b.wallP50, b.wallP95, b.billableMinutes, b.costPerRun, b.bottleneck, 0, 0, 0]);
    }
    (report.optimizer && report.optimizer.presets || []).forEach(function (p) {
      rows.push(['preset', p.id, p.wallP50, p.wallP95, p.billableMinutes, p.costPerRun, p.bottleneck, p.minutesSaved, p.costDelta, p.minutesPerDollar === null ? 'unbounded' : p.minutesPerDollar]);
    });
    return root.PP.tableToCsv(headers, rows);
  }

  /* Markdown brief: the same numbers in a human readable doc. */
  function telemetryMarkdown(report) {
    var m = report.measurement || {};
    var lines = [];
    lines.push('# PipelinePulse optimization brief');
    lines.push('');
    lines.push('Fixture: ' + String(report.fixture === null ? 'custom paste' : report.fixture) +
      ', ' + (report.model ? report.model.jobs : 0) + ' jobs in ' + (report.model ? report.model.waves : 0) + ' waves.');
    lines.push('Wall clock ' + m.wallMinutes + ' min, critical path ' +
      (m.criticalPath ? m.criticalPath.join(' > ') : 'n/a') + ' (' + m.criticalMinutes + ' min), ' +
      'cost per run $' + m.costPerRun + '.');
    lines.push('');
    lines.push('| Preset | Critical path | p95 flaky wall | Billable | Cost/run | Bottleneck | Min saved | Min per $1 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    var b = report.optimizer && report.optimizer.baseline;
    if (b) {
      lines.push('| Baseline CI Pipeline | ' + b.wallP50 + ' | ' + b.wallP95 + ' | ' + b.billableMinutes + ' | $' + b.costPerRun + ' | ' + b.bottleneck + ' | - | - |');
    }
    (report.optimizer && report.optimizer.presets || []).forEach(function (p) {
      lines.push('| ' + p.id + ' | ' + p.wallP50 + ' | ' + p.wallP95 + ' | ' + p.billableMinutes +
        ' | $' + p.costPerRun + ' | ' + p.bottleneck + ' | ' + p.minutesSaved +
        ' | ' + (p.minutesPerDollar === null ? 'unbounded' : p.minutesPerDollar) + ' |');
    });
    lines.push('');
    lines.push('Recommended preset: ' + String(report.optimizer ? report.optimizer.recommended : 'n/a') +
      '. Monte Carlo: ' + (report.optimizer ? report.optimizer.trials : 0) + ' trials, seed ' +
      (report.optimizer ? '0x' + Number(report.optimizer.seed).toString(16) : 'n/a') + '.');
    lines.push('');
    lines.push('Every number on this page is deterministic: the same workflow and controls reproduce this brief byte for byte.');
    return lines.join('\n') + '\n';
  }

  /* ---------- self-test battery ---------- */

  function runSelfTests() {
    var results = [];
    function check(name, fn) {
      var detail = '';
      var ok = false;
      try {
        var res = fn();
        ok = res === true;
        if (typeof res === 'string') detail = res;
      } catch (e) {
        detail = 'threw: ' + (e && e.message ? e.message : String(e));
      }
      results.push({ name: name, ok: ok, detail: detail });
    }

    // FIPS 180-4 known-answer vectors
    check('SHA-256 empty message matches FIPS 180-4', function () {
      return sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    });
    check('SHA-256 "abc" matches FIPS 180-4', function () {
      return sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    });
    check('SHA-256 56-byte vector matches FIPS 180-4', function () {
      return sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq') ===
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';
    });
    check('SHA-256 quick-brown-fox vector', function () {
      return sha256Hex('The quick brown fox jumps over the lazy dog') ===
        'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592';
    });

    // canonical JSON
    check('canonical JSON is key-order independent', function () {
      return canonicalJson({ b: 1, a: { d: 2, c: 3 } }) === canonicalJson({ a: { c: 3, d: 2 }, b: 1 });
    });
    check('canonical JSON renders non-finite numbers as null', function () {
      return canonicalJson({ a: Infinity, b: NaN }) === '{"a":null,"b":null}';
    });

    // sign + tamper
    check('signed envelope verifies clean', function () {
      var s = signObject({ x: 1, y: [2, 3] });
      return verifySignedObject(s).ok === true;
    });
    check('a modified payload fails verification', function () {
      var s = signObject({ x: 1 });
      s.payload.x = 2;
      var v = verifySignedObject(s);
      return v.ok === false && /mismatch/.test(v.reason);
    });
    check('a forged digest fails verification', function () {
      var s = signObject({ x: 1 });
      s.sha256 = '0'.repeat(64);
      return verifySignedObject(s).ok === false;
    });

    // DAG engine
    check('topological sort orders every dependency first', function () {
      var nodes = [
        { id: 'a', duration: 1, deps: [] },
        { id: 'b', duration: 1, deps: ['a'] },
        { id: 'c', duration: 1, deps: ['a'] },
        { id: 'd', duration: 1, deps: ['b', 'c'] }
      ];
      var t = root.PP.Dag.topoSort(nodes);
      if (!t.ok) return false;
      return t.order.every(function (id, i) {
        var deps = nodes.filter(function (n) { return n.id === id; })[0].deps;
        return deps.every(function (d) { return t.order.indexOf(d) < i; });
      });
    });
    check('cycle detection reports the trapped nodes', function () {
      var t = root.PP.Dag.topoSort([
        { id: 'a', duration: 1, deps: ['c'] },
        { id: 'b', duration: 1, deps: ['a'] },
        { id: 'c', duration: 1, deps: ['b'] },
        { id: 'free', duration: 1, deps: [] }
      ]);
      return t.ok === false && t.cycle.sort().join(',') === 'a,b,c';
    });
    check('critical path honors the bounds invariant', function () {
      // generated DAGs via the seeded PRNG, bounds checked on each
      var rng = root.PP.Optimizer.mulberry32(0xBEEF);
      for (var g = 0; g < 24; g++) {
        var n = 2 + Math.floor(rng() * 8);
        var nodes = [];
        for (var i = 0; i < n; i++) {
          var deps = [];
          for (var d = 0; d < i; d++) {
            if (rng() < 0.3) deps.push('n' + d);
          }
          nodes.push({ id: 'n' + i, duration: 0.5 + rng() * 12, deps: deps });
        }
        var b = root.PP.Dag.bounds(nodes);
        if (!b.ok || !b.holds) return false;
      }
      return true;
    });
    check('cache and shard presets never worsen the critical path', function () {
      if (!root.PP.FIXTURES || !root.PP.Optimizer) return 'skipped: fixture or optimizer missing';
      var f = root.PP.FIXTURES[0];
      var model = root.PP.buildModel(f.yaml, root.PP).model;
      var st = root.PP.unitStatistics(model, f.history);
      var out = root.PP.Optimizer.evaluate({
        model: model, unitStats: st, history: f.history,
        cache: root.PP.cacheStats(model, f.history),
        watchPatterns: f.watchPatterns,
        rates: { linux: 0.008, windows: 0.016, macos: 0.08, 'self-hosted': 0 },
        trials: 128
      });
      return out.presets.every(function (p) {
        return p.wallP50 <= out.baseline.wallP50 + 1e-9;
      });
    });
    check('seeded Monte Carlo is reproducible', function () {
      if (!root.PP.FIXTURES || !root.PP.Optimizer) return 'skipped';
      var f = root.PP.FIXTURES[0];
      var model = root.PP.buildModel(f.yaml, root.PP).model;
      var st = root.PP.unitStatistics(model, f.history);
      var mk = function () {
        return root.PP.Optimizer.evaluate({
          model: model, unitStats: st, history: f.history,
          cache: {}, watchPatterns: {}, trials: 64
        }).baseline.wallP95;
      };
      return mk() === mk();
    });

    // CSV formula safety
    check('CSV cells neutralize formula injection', function () {
      return root.PP.csvCell('=1+1') === "'=1+1" && root.PP.csvCell('x,y') === '"x,y"';
    });

    // scenario codec
    check('scenario bookmark encodes and decodes losslessly', function () {
      var s = { fixture: 1, pool: 12, runsPerDay: 40, daysPerMonth: 31, rates: { linux: 0.01, windows: 0.02, macos: 0.09 } };
      var back = decodeScenario('ci=' + encodeScenario(s));
      return back !== null && back.pool === 12 && back.fixture === 1 && Math.abs(back.rates.macos - 0.09) < 1e-9;
    });

    var passed = results.filter(function (r) { return r.ok; }).length;
    return { ok: passed === results.length, passed: passed, failed: results.length - passed, results: results };
  }

  var api = {
    utf8Bytes: utf8Bytes,
    sha256Bytes: sha256Bytes,
    sha256Hex: sha256Hex,
    canonicalJson: canonicalJson,
    SIGN_SCHEMA: SIGN_SCHEMA,
    signObject: signObject,
    verifySignedObject: verifySignedObject,
    b64EncodeText: b64EncodeText,
    b64DecodeText: b64DecodeText,
    encodeScenario: encodeScenario,
    decodeScenario: decodeScenario,
    buildTelemetryReport: buildTelemetryReport,
    telemetryCsv: telemetryCsv,
    telemetryMarkdown: telemetryMarkdown,
    runSelfTests: runSelfTests
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  Object.keys(api).forEach(function (k) { root.PP[k] = api[k]; });
})();
