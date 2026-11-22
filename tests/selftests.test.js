'use strict';

const test = require('node:test');
const assert = require('node:assert');

require('../js/yaml.js');
require('../js/model.js');
require('../js/duration.js');
require('../js/cost.js');
require('../js/failures.js');
require('../js/savings.js');
require('../js/insights.js');
require('../js/dag.js');
require('../js/optimizer.js');
require('../js/fixtures.js');
require('../js/telemetry.js');
const PP = globalThis.PP;

const suite = PP.runSelfTests();

function covered(re, label) {
  const hits = suite.results.filter(function (r) { return re.test(r.name); });
  assert.ok(hits.length >= 1, label + ' covered');
  hits.forEach(function (r) { assert.equal(r.ok, true, r.name + ' actually passed'); });
}

test('runSelfTests returns a list of named results', () => {
  assert.ok(Array.isArray(suite.results));
  assert.ok(suite.results.length >= 15);
  suite.results.forEach(function (r) {
    assert.equal(typeof r.name, 'string');
    assert.ok(r.name.length > 0);
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(typeof r.detail, 'string');
  });
});

test('runSelfTests reports ok, passed and failed counts', () => {
  assert.equal(suite.ok, true);
  assert.equal(suite.passed, suite.results.filter(function (r) { return r.ok; }).length);
  assert.equal(suite.failed, suite.results.filter(function (r) { return !r.ok; }).length);
});

test('every shipped self test currently passes', () => {
  const failed = suite.results.filter(function (r) { return !r.ok; }).map(function (r) { return r.name; });
  assert.deepEqual(failed, []);
});

test('self tests cover sha256 FIPS known answer vectors', () => {
  covered(/sha-?256|fips/i, 'sha256');
});

test('self tests cover DAG topological ordering', () => {
  covered(/topolog|topo/i, 'topological sort');
});

test('self tests cover cycle detection', () => {
  covered(/cycle/i, 'cycle detection');
});

test('self tests cover the critical path bounds invariant', () => {
  covered(/bound|critical/i, 'bounds invariant');
});

test('self tests cover cache and shard non worsening', () => {
  covered(/worsen/i, 'non worsening invariant');
});

test('self tests cover CSV formula escaping', () => {
  covered(/csv/i, 'csv escaping');
});

test('self tests cover signature and tamper detection', () => {
  covered(/tamper|sign|forg|verif|payload/i, 'tamper detection');
});

test('self tests cover the scenario hash codec', () => {
  covered(/scenario|bookmark|hash/i, 'scenario codec');
});

test('self tests cover the seeded Monte Carlo', () => {
  covered(/monte|seed|prng|reproducib/i, 'monte carlo');
});

test('runSelfTests is repeatable: two runs agree', () => {
  const again = PP.runSelfTests();
  assert.equal(again.ok, suite.ok);
  assert.equal(again.results.length, suite.results.length);
});

test('self test names are unique', () => {
  const names = suite.results.map(function (r) { return r.name; });
  assert.equal(new Set(names).size, names.length);
});
