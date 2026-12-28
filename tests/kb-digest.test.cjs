'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const native = require('../connectors/kb-digest.cjs');
const code = fs.readFileSync(require.resolve('../connectors/kb-digest.cjs'), 'utf8');
const isolated = vm.runInNewContext(code + '\nKBDigest');
const reference = text => createHash('sha256').update(text, 'utf8').digest('hex');

test('both runtimes match standard SHA-256 known answers', () => {
  const vectors = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(1000000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0']
  ];
  for (const [text, expected] of vectors) {
    assert.equal(native.sha256(text), expected);
    assert.equal(isolated.sha256(text), expected);
  }
});

test('isolated UTF-8 encoding, block boundaries and padding agree with Node', () => {
  const samples = [
    '', '\0\r\n', '\x7f\u0080\u07ff\u0800\ud7ff\ue000\uffff',
    '\u{10000}\u{1f4d6}\u{10ffff}', '\ud800', '\udfff', '\ud800\ud800\udc00\udc00'
  ];
  for (let length = 0; length <= 129; length++) {
    for (const suffix of samples) {
      const text = 'x'.repeat(length) + suffix;
      assert.equal(isolated.sha256(text), reference(text));
    }
  }
});

test('exact digest leaves normalization to callers and rejects absent content', () => {
  for (const {sha256} of [native, isolated]) {
    assert.notEqual(sha256('\u00e9'), sha256('e\u0301'));
    assert.notEqual(sha256('text'), sha256('text\n'));
    assert.equal(sha256('\ud800'), sha256('\ufffd'));
    for (const bad of [undefined, null, 0, {}, ['abc']])
      assert.throws(() => sha256(bad), /Expected text/);
  }
});
