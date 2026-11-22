'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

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

/* ---------- utf8Bytes ---------- */

test('utf8Bytes encodes ascii as single bytes', () => {
  assert.deepEqual(PP.utf8Bytes('abc'), [0x61, 0x62, 0x63]);
});

test('utf8Bytes encodes a two byte character', () => {
  assert.deepEqual(PP.utf8Bytes('\u00e9'), [0xC3, 0xA9]);
});

test('utf8Bytes encodes a three byte character', () => {
  assert.deepEqual(PP.utf8Bytes('\u20ac'), [0xE2, 0x82, 0xAC]);
});

test('utf8Bytes encodes a surrogate pair as four bytes', () => {
  assert.deepEqual(PP.utf8Bytes('\u{1F600}'), [0xF0, 0x9F, 0x98, 0x80]);
});

test('utf8Bytes of an empty string is empty', () => {
  assert.deepEqual(PP.utf8Bytes(''), []);
});

/* ---------- sha256Hex: FIPS 180-4 known answers ---------- */

test('sha256 of the empty string matches the FIPS vector', () => {
  assert.equal(PP.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('sha256 of abc matches the FIPS vector', () => {
  assert.equal(PP.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sha256 of the 56 byte FIPS vector matches', () => {
  assert.equal(
    PP.sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  );
});

test('sha256 of the 64 byte FIPS vector matches', () => {
  assert.equal(
    PP.sha256Hex('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'),
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1'
  );
});

test('sha256 of the quick brown fox matches', () => {
  assert.equal(
    PP.sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'
  );
});

test('sha256 matches node crypto on unicode inputs', () => {
  const inputs = ['héllo wörld', '\u{1F680} rocket \u{1F4A5}', 'naïve café', '日本語のテスト'];
  inputs.forEach(function (s) {
    const want = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    assert.equal(PP.sha256Hex(s), want, s);
  });
});

test('sha256 matches node crypto across block boundaries', () => {
  [55, 56, 63, 64, 65, 119, 120, 127, 128, 129, 1000].forEach(function (n) {
    const s = 'a'.repeat(n);
    const want = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    assert.equal(PP.sha256Hex(s), want, 'length ' + n);
  });
});

test('sha256 matches node crypto on arbitrary byte content', () => {
  let s = '';
  for (let i = 0; i < 500; i++) s += String.fromCharCode(i % 256);
  const want = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  assert.equal(PP.sha256Hex(s), want);
});

test('sha256 is a 64 char lowercase hex string', () => {
  assert.match(PP.sha256Hex('anything'), /^[0-9a-f]{64}$/);
});

/* ---------- canonicalJson ---------- */

test('canonicalJson sorts object keys', () => {
  assert.equal(PP.canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('canonicalJson sorts nested keys recursively', () => {
  assert.equal(PP.canonicalJson({ z: { b: 1, a: 2 }, a: 1 }), '{"a":1,"z":{"a":2,"b":1}}');
});

test('canonicalJson keeps array order', () => {
  assert.equal(PP.canonicalJson([3, 1, 2]), '[3,1,2]');
});

test('canonicalJson renders null booleans and strings like JSON', () => {
  assert.equal(PP.canonicalJson(null), 'null');
  assert.equal(PP.canonicalJson(true), 'true');
  assert.equal(PP.canonicalJson('x"y'), '"x\\"y"');
});

test('canonicalJson drops undefined and functions in objects', () => {
  assert.equal(PP.canonicalJson({ a: undefined, b: function () {}, c: 1 }), '{"c":1}');
});

test('canonicalJson renders null for undefined inside arrays', () => {
  assert.equal(PP.canonicalJson([1, undefined, 3]), '[1,null,3]');
});

test('canonicalJson renders non-finite numbers as null', () => {
  assert.equal(PP.canonicalJson({ a: Infinity, b: -Infinity, c: NaN, d: 4 }),
    '{"a":null,"b":null,"c":null,"d":4}');
});

test('canonicalJson escapes control characters in strings', () => {
  assert.equal(PP.canonicalJson('a\nb\tc'), '"a\\nb\\tc"');
});

test('canonicalJson is order independent across equal objects', () => {
  const a = PP.canonicalJson({ x: [1, { b: 2, a: 3 }], y: 's' });
  const b = PP.canonicalJson({ y: 's', x: [1, { a: 3, b: 2 }] });
  assert.equal(a, b);
});

/* ---------- sign + verify ---------- */

test('signObject returns the envelope with a 64 hex digest', () => {
  const s = PP.signObject({ a: 1 });
  assert.equal(s.schema, 'pipelinepulse-signed/1');
  assert.deepEqual(s.payload, { a: 1 });
  assert.match(s.sha256, /^[0-9a-f]{64}$/);
});

test('signObject is deterministic', () => {
  assert.equal(PP.signObject({ a: [1, 2] }).sha256, PP.signObject({ a: [1, 2] }).sha256);
});

test('different payloads sign to different digests', () => {
  assert.notEqual(PP.signObject({ a: 1 }).sha256, PP.signObject({ a: 2 }).sha256);
});

test('verifySignedObject accepts a clean envelope', () => {
  const s = PP.signObject({ metric: [1, 2, 3], name: 'x' });
  const v = PP.verifySignedObject(s);
  assert.equal(v.ok, true);
  assert.equal(v.actual, s.sha256);
});

test('verifySignedObject catches a modified payload value', () => {
  const s = PP.signObject({ total: 10 });
  s.payload.total = 11;
  const v = PP.verifySignedObject(s);
  assert.equal(v.ok, false);
  assert.match(v.reason, /mismatch/);
  assert.notEqual(v.expected, v.actual);
});

test('verifySignedObject catches an added payload key', () => {
  const s = PP.signObject({ total: 10 });
  s.payload.extra = 'injected';
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('verifySignedObject catches a removed payload key', () => {
  const s = PP.signObject({ a: 1, b: 2 });
  delete s.payload.b;
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('verifySignedObject catches a forged digest', () => {
  const s = PP.signObject({ a: 1 });
  s.sha256 = 'f'.repeat(64);
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('verifySignedObject rejects a malformed digest', () => {
  const s = PP.signObject({ a: 1 });
  s.sha256 = 'not hex';
  const v = PP.verifySignedObject(s);
  assert.equal(v.ok, false);
  assert.match(v.reason, /malformed/);
});

test('verifySignedObject rejects an uppercase digest as malformed', () => {
  const s = PP.signObject({ a: 1 });
  s.sha256 = s.sha256.toUpperCase();
  const v = PP.verifySignedObject(s);
  assert.equal(v.ok, false);
});

test('verifySignedObject rejects a wrong schema', () => {
  const s = PP.signObject({ a: 1 });
  s.schema = 'something-else/9';
  const v = PP.verifySignedObject(s);
  assert.equal(v.ok, false);
  assert.match(v.reason, /schema/);
});

test('verifySignedObject rejects non objects without throwing', () => {
  assert.equal(PP.verifySignedObject(null).ok, false);
  assert.equal(PP.verifySignedObject([1, 2]).ok, false);
  assert.equal(PP.verifySignedObject('str').ok, false);
  assert.equal(PP.verifySignedObject(42).ok, false);
  assert.equal(PP.verifySignedObject(undefined).ok, false);
});

test('verifySignedObject rejects a missing digest', () => {
  const s = PP.signObject({ a: 1 });
  delete s.sha256;
  assert.equal(PP.verifySignedObject(s).ok, false);
});

test('a serialized envelope verifies after a JSON round trip', () => {
  const s = PP.signObject({ deep: { a: [1, { b: 'two' }] }, n: 4.5 });
  const copy = JSON.parse(JSON.stringify(s));
  assert.equal(PP.verifySignedObject(copy).ok, true);
});

/* ---------- base64 codec ---------- */

test('base64 round trips plain ascii', () => {
  const enc = PP.b64EncodeText('hello world');
  assert.equal(PP.b64DecodeText(enc), 'hello world');
});

test('base64 output is url safe', () => {
  const enc = PP.b64EncodeText('\u{1F4A3}\uffff' + '>>>???');
  assert.equal(/[+/=]/.test(enc), false, 'no +, / or = in the url safe form');
});

test('base64 round trips unicode', () => {
  const s = 'naïve café \u{1F680} 日本語';
  assert.equal(PP.b64DecodeText(PP.b64EncodeText(s)), s);
});

test('base64 decode of empty input returns null', () => {
  assert.equal(PP.b64DecodeText(''), null);
});

test('base64 decode tolerates url safe substitutions', () => {
  const std = PP.b64EncodeText('a?b>c');
  const mangled = std.replace(/-/g, '+').replace(/_/g, '/');
  assert.equal(PP.b64DecodeText(mangled), 'a?b>c');
});

/* ---------- scenario codec ---------- */

test('encodeScenario produces a nonempty url safe token', () => {
  const e = PP.encodeScenario({ fixture: 0, pool: 20, runsPerDay: 24, daysPerMonth: 30, rates: { linux: 0.008, windows: 0.016, macos: 0.08 } });
  assert.ok(e.length > 8);
  assert.equal(/[^A-Za-z0-9_-]/.test(e), false);
});

test('scenario round trip preserves every field', () => {
  const s = { fixture: 1, pool: 9, runsPerDay: 33, daysPerMonth: 28, rates: { linux: 0.01, windows: 0.02, macos: 0.09 } };
  const back = PP.decodeScenario('ci=' + PP.encodeScenario(s));
  assert.equal(back.fixture, 1);
  assert.equal(back.pool, 9);
  assert.equal(back.runsPerDay, 33);
  assert.equal(back.daysPerMonth, 28);
  assert.deepEqual(back.rates, s.rates);
});

test('decodeScenario accepts a # prefixed hash', () => {
  const e = PP.encodeScenario({ fixture: 0, pool: 4 });
  const back = PP.decodeScenario('#ci=' + e);
  assert.equal(back.pool, 4);
});

test('decodeScenario accepts a bare token', () => {
  const e = PP.encodeScenario({ fixture: 0, pool: 6 });
  assert.equal(PP.decodeScenario(e).pool, 6);
});

test('decodeScenario fills defaults for missing fields', () => {
  const back = PP.decodeScenario('ci=' + PP.encodeScenario({}));
  assert.equal(back.pool, 20);
  assert.equal(back.runsPerDay, 24);
  assert.equal(back.daysPerMonth, 30);
  assert.equal(back.rates, null);
});

test('decodeScenario clamps out of range values', () => {
  const back = PP.decodeScenario('ci=' + PP.encodeScenario({ pool: 99999, fixture: 99, runsPerDay: -5, daysPerMonth: 1e9 }));
  assert.equal(back.pool, 512);
  assert.equal(back.fixture, 64);
  assert.equal(back.runsPerDay, 0);
  assert.equal(back.daysPerMonth, 400);
});

test('decodeScenario floors fractional pool', () => {
  const back = PP.decodeScenario('ci=' + PP.encodeScenario({ pool: 7.9 }));
  assert.equal(back.pool, 7);
});

test('decodeScenario rejects garbage without throwing', () => {
  assert.equal(PP.decodeScenario(''), null);
  assert.equal(PP.decodeScenario('#'), null);
  assert.equal(PP.decodeScenario('ci='), null);
  assert.equal(PP.decodeScenario('not a token'), null);
  assert.equal(PP.decodeScenario(null), null);
  assert.equal(PP.decodeScenario(undefined), null);
});

test('decodeScenario rejects non object payloads', () => {
  const num = PP.b64EncodeText('42');
  const str = PP.b64EncodeText('"x"');
  const arr = PP.b64EncodeText('[1,2]');
  assert.equal(PP.decodeScenario(num), null);
  assert.equal(PP.decodeScenario(str), null);
  assert.equal(PP.decodeScenario(arr), null);
});

test('encodeScenario returns null for non objects', () => {
  assert.equal(PP.encodeScenario(null), null);
  assert.equal(PP.encodeScenario('x'), null);
});
