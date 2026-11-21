'use strict';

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
require('../js/fixtures.js');
const PP = globalThis.PP;

const ROOT = path.join(__dirname, '..');

function wf(lines) { return lines.join('\n'); }

/* ---------- duplicate needs must not fake a cycle ---------- */

test('duplicate needs entries are deduped instead of tripping cycle detection', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '  b:',
    '    runs-on: ubuntu-latest',
    '    needs: [a, a]',
    '    steps:',
    '      - run: y'
  ]), PP);
  assert.equal(r.ok, true, (r.errors || []).map(function (e) { return e.message; }).join('; '));
  assert.deepEqual(r.model.jobs.b.needs, ['a']);
});

test('needs listed twice on separate lines still dedupe', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '  b:',
    '    runs-on: ubuntu-latest',
    '    needs:',
    '      - a',
    '      - a',
    '    steps:',
    '      - run: y'
  ]), PP);
  assert.equal(r.ok, true);
  assert.deepEqual(r.model.jobs.b.needs, ['a']);
});

/* ---------- matrix size ceiling ---------- */

test('a matrix expanding beyond 256 combinations is rejected', () => {
  const axes = [];
  const vals = [];
  for (var i = 0; i < 17; i++) vals.push('v' + i);
  const yaml = wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        x: [' + vals.join(', ') + ']',
    '        y: [' + vals.join(', ') + ']',
    '    steps:',
    '      - run: x'
  ]);
  const r = PP.buildModel(yaml, PP);
  assert.equal(r.ok, false);
  assert.match(r.errors[0].message, /256/);
});

test('a matrix at exactly 256 combinations is accepted', () => {
  const vals = [];
  for (var i = 0; i < 16; i++) vals.push('v' + i);
  const r = PP.buildModel(wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      matrix:',
    '        x: [' + vals.join(', ') + ']',
    '        y: [' + vals.join(', ') + ']',
    '    steps:',
    '      - run: x'
  ]), PP);
  assert.equal(r.ok, true, (r.errors || []).map(function (e) { return e.message; }).join('; '));
  assert.equal(PP.units(r.model.jobs.a).length, 256);
});

/* ---------- per-job ready times (no wave barrier) ---------- */

test('a job starts when its own needs finish, not when the whole wave is free', () => {
  // quick depends on fast only; slow is an independent long job in wave 0.
  // With the old wave barrier quick would have waited for slow.
  const r = PP.buildModel(wf([
    'jobs:',
    '  fast:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '  slow:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '      - run: x',
    '  quick:',
    '    runs-on: ubuntu-latest',
    '    needs: fast',
    '    steps:',
    '      - run: x'
  ]), PP);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 8, bootstrap: 0 });
  const fastFinish = sim.jobs.fast.finish;
  assert.ok(Math.abs(sim.jobs.quick.ready - fastFinish) < 1e-9, 'quick ready equals fast finish, got ' + sim.jobs.quick.ready + ' vs ' + fastFinish);
  assert.ok(sim.jobs.quick.ready < sim.jobs.slow.finish, 'quick does not wait on the slow sibling');
});

test('job wall is measured from its own ready time', () => {
  const r = PP.buildModel(wf([
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: x',
    '  b:',
    '    runs-on: ubuntu-latest',
    '    needs: a',
    '    steps:',
    '      - run: x'
  ]), PP);
  const st = PP.unitStatistics(r.model, { runs: [] });
  const sim = PP.simulate(r.model, st, { pool: 4, bootstrap: 0.5 });
  assert.ok(Math.abs(sim.jobs.b.wall - (sim.jobs.b.finish - sim.jobs.b.ready)) < 1e-9);
  assert.equal(sim.jobs.b.ready, sim.jobs.a.finish);
});

/* ---------- glob ? support ---------- */

test('question mark glob matches exactly one non slash character', () => {
  assert.equal(PP.pathsChanged(['src/ab.js'], ['src/a?.js']), true);
  assert.equal(PP.pathsChanged(['src/abc.js'], ['src/a?.js']), false);
  assert.equal(PP.pathsChanged(['src/a/b.js'], ['src/a?.js']), false, '? never crosses a slash');
});

test('mixed glob metacharacters still escape regex syntax', () => {
  assert.equal(PP.pathsChanged(['src/a?.js'], ['src/a?.js']), true, 'literal text inside pattern is escaped');
  assert.equal(PP.pathsChanged(['src/ab.js'], ['src/a?.js']), true, 'the ? matches b');
});

/* ---------- shipped file hygiene ---------- */

test('index.html carries a restrictive Content Security Policy', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(m, 'CSP meta present');
  assert.match(m[1], /script-src 'self'/);
  assert.match(m[1], /object-src 'none'/);
});

test('stylesheets contain no scroll-behavior smooth', () => {
  ['styles.css', 'tokens.css'].forEach(function (f) {
    const css = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.equal(/scroll-behavior:\s*smooth/.test(css), false, f + ' has no smooth scrolling');
  });
});

test('shipped files contain no em dash or en dash bytes', () => {
  const files = ['index.html', 'styles.css', 'tokens.css', 'js/yaml.js', 'js/model.js', 'js/duration.js',
    'js/cost.js', 'js/failures.js', 'js/savings.js', 'js/insights.js', 'js/fixtures.js', 'js/graph.js', 'js/app.js'];
  files.forEach(function (f) {
    const buf = fs.readFileSync(path.join(ROOT, f));
    assert.equal(buf.indexOf(Buffer.from([0xe2, 0x80, 0x94])), -1, f + ' has an em dash');
    assert.equal(buf.indexOf(Buffer.from([0xe2, 0x80, 0x93])), -1, f + ' has an en dash');
  });
});

test('no inline script or style tags weaken the CSP', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const inlineScripts = (html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || []);
  assert.equal(inlineScripts.length, 0, 'no inline <script> blocks');
  const styleTags = (html.match(/<style[\s>]/g) || []);
  assert.equal(styleTags.length, 0, 'no <style> blocks');
});

test('title stands alone in the masthead without a tagline under it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const masthead = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  const h1end = masthead.indexOf('</h1>');
  const after = masthead.slice(h1end + 5);
  assert.equal(/<p/.test(after.split('</div>')[0]), false, 'no paragraph directly under the h1');
});
