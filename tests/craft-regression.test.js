'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const STYLES = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const TOKENS = fs.readFileSync(path.join(ROOT, 'tokens.css'), 'utf8');

test('P4-CRAFT: interactive controls keep high contrast boundaries and 44px targets', () => {
  assert.ok(TOKENS.indexOf('--color-control-line: oklch(0.56 0.014 247);') !== -1, 'control boundary token exists');
  assert.match(STYLES, /select,\s*\ninput,\s*\ntextarea\s*\{[\s\S]*?border: 1px solid var\(--color-control-line\);[\s\S]*?min-height: 44px;/);
  assert.match(STYLES, /\.btn\s*\{[\s\S]*?border: 1px solid var\(--color-control-line\);[\s\S]*?min-height: 44px;/);
  assert.match(STYLES, /\.job-chip\s*\{[\s\S]*?border: 1px solid var\(--color-control-line\);[\s\S]*?min-height: 44px;/);
  assert.match(STYLES, /\.section-nav a\s*\{[\s\S]*?min-width: 44px;[\s\S]*?min-height: 44px;/);
});

test('P4-CRAFT: print output is a static light report with unbroken cards', () => {
  assert.match(STYLES, /@page\s*\{\s*margin: 14mm;\s*\}/);
  assert.match(STYLES, /@media print\s*\{/);
  const printBlock = STYLES.slice(STYLES.indexOf('@media print'));
  assert.match(printBlock, /\.section-nav,[\s\S]*?button,[\s\S]*?input,[\s\S]*?select,[\s\S]*?textarea[\s\S]*?display: none !important;/);
  assert.match(printBlock, /\.readout-cell,[\s\S]*?\.job-detail,[\s\S]*?break-inside: avoid;/);
  assert.match(printBlock, /color-scheme: light;/);
  assert.match(printBlock, /\.panel \{[\s\S]*?break-inside: auto;/);
  assert.match(printBlock, /background: var\(--color-print-paper\) !important;/);
});
