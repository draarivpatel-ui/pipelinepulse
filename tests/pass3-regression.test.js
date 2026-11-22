'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const STYLES = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

/* ---------- CSP contract ---------- */

test('P3-CSP: frame-ancestors none present in the meta policy', () => {
  assert.ok(/frame-ancestors 'none'/.test(INDEX), 'CSP still forbids framing');
});

test('P3-CSP: the rest of the policy is intact', () => {
  [
    "default-src 'self'",
    "script-src 'self'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'"
  ].forEach(function (d) {
    assert.ok(INDEX.indexOf(d) !== -1, 'CSP still contains ' + d);
  });
});

test('P3-CSP: javascript frame buster still enforces what meta CSP cannot', () => {
  assert.match(APP, /window\.top\s*!==?\s*window\.self/);
});

/* ---------- module load order ---------- */

test('P3-WIRE: dag, optimizer and telemetry scripts load before app', () => {
  const iDag = INDEX.indexOf('js/dag.js');
  const iOpt = INDEX.indexOf('js/optimizer.js');
  const iTel = INDEX.indexOf('js/telemetry.js');
  const iApp = INDEX.indexOf('js/app.js');
  assert.ok(iDag !== -1 && iOpt !== -1 && iTel !== -1, 'all three modules are referenced');
  assert.ok(iDag < iOpt && iOpt < iTel && iTel < iApp, 'load order dag -> optimizer -> telemetry -> app');
});

test('P3-WIRE: optimizer loads after the analytics engines it consumes', () => {
  const iDur = INDEX.indexOf('js/duration.js');
  const iOpt = INDEX.indexOf('js/optimizer.js');
  assert.ok(iDur !== -1 && iDur < iOpt, 'duration engine before optimizer');
});

/* ---------- optimizer DOM contract ---------- */

test('P3-DOM: optimizer section exists with an aria labelled title', () => {
  assert.match(INDEX, /<section[^>]*id="optimizer"[^>]*aria-labelledby="optimizer-title"/);
  assert.match(INDEX, /<h2 id="optimizer-title">/);
});

test('P3-DOM: optimizer table body, footer and all control ids exist', () => {
  ['opt-body', 'opt-foot', 'export-status', 'verify-input', 'verify-result',
    'selftest-list', 'selftest-summary',
    'btn-opt-json', 'btn-opt-csv', 'btn-opt-md', 'btn-copy-link', 'btn-verify', 'btn-selftest'
  ].forEach(function (id) {
    assert.ok(INDEX.indexOf('id="' + id + '"') !== -1, 'missing id ' + id);
  });
});

test('P3-DOM: optimizer table has the promised columns', () => {
  ['Preset', 'Critical path', 'p95 flaky', 'Billable', 'Cost per run', 'Bottleneck', 'Min saved', 'per &#36;1|Min per']
    .forEach(function (col) {
      const re = new RegExp(col, 'i');
      assert.ok(re.test(INDEX), 'column ' + col);
    });
});

test('P3-DOM: every byId call in app.js resolves to an id in index.html', () => {
  const wanted = new Set();
  for (const m of APP.matchAll(/byId\('([^']+)'\)/g)) wanted.add(m[1]);
  const missing = Array.from(wanted).filter(function (id) {
    return INDEX.indexOf('id="' + id + '"') === -1;
  });
  assert.deepEqual(missing, []);
});

test('P3-DOM: export and verify regions announce status politely', () => {
  const m = INDEX.match(/id="export-status"[^>]*role="status"|role="status"[^>]*id="export-status"/);
  assert.ok(m, 'export-status has role=status');
  assert.ok(/id="verify-result"[^>]*role="status"|role="status"[^>]*id="verify-result"/.test(INDEX));
});

test('P3-DOM: optimizer nav entry exists', () => {
  assert.match(INDEX, /href="#optimizer"/);
});

test('P3-DOM: verify-input is a textarea, not a plain input', () => {
  assert.match(INDEX, /<textarea[^>]*id="verify-input"/);
});

/* ---------- app wiring contract ---------- */

test('P3-WIRE: compute() evaluates the optimizer alongside the other engines', () => {
  assert.match(APP, /state\.optimizer\s*=\s*PP\.Optimizer\.evaluate|PPd\.Optimizer\.evaluate/);
});

test('P3-WIRE: renderAll calls renderOptimizer', () => {
  assert.match(APP, /renderOptimizer\(\)/);
});

test('P3-WIRE: init wires all six new controls', () => {
  ['btn-opt-json', 'btn-opt-csv', 'btn-opt-md', 'btn-copy-link', 'btn-verify', 'btn-selftest']
    .forEach(function (id) {
      const re = new RegExp("byId\\('" + id + "'\\)");
      assert.ok(re.test(APP), 'app.js references ' + id);
    });
});

test('P3-WIRE: exports sign the telemetry report before downloading', () => {
  assert.match(APP, /PP\.signObject\(telemetryReport\(\)\)/);
});

test('P3-WIRE: scenario hash uses the ci= key', () => {
  assert.match(APP, /'ci='/);
});

/* ---------- styling contract ---------- */

test('P3-CSS: optimizer panel and new controls are styled', () => {
  ['panel-optimizer', 'selftest-list', 'verify-input', 'is-recommended', 'estimate-chip']
    .forEach(function (klass) {
      assert.ok(STYLES.indexOf(klass) !== -1, 'styles.css has .' + klass);
    });
});

/* ---------- video untouched ---------- */

test('P3-SAFE: video directory still holds only the demo asset', () => {
  const dir = path.join(ROOT, 'video');
  assert.ok(fs.existsSync(dir), 'video dir present');
  assert.deepEqual(fs.readdirSync(dir), ['demo.mp4']);
});
