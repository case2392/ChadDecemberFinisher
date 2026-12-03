import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { decodeBase64, encodeBase64 } from '../../src/lib/base64.js';
import { decodeBase64Url, encodeBase64Url } from '../../src/lib/base64url.js';

const bytes = (...values) => new Uint8Array(values);

describe('base64', () => {
  test('round-trips every byte value and a whole photo', () => {
    const everyByte = Uint8Array.from({ length: 256 }, (_, index) => index);
    assert.deepEqual(decodeBase64(encodeBase64(everyByte)), everyByte);
    const photo = new Uint8Array(readFileSync(new URL('../fixtures/avatars/clean-256.jpg', import.meta.url)));
    const text = encodeBase64(photo);
    assert.equal(text, Buffer.from(photo).toString('base64'), 'standard base64 with padding');
    assert.deepEqual(decodeBase64(text), photo);
  });

  test('a large file is encoded in one piece', () => {
    const large = Uint8Array.from({ length: 150_000 }, (_, index) => (index * 31) % 256);
    assert.equal(encodeBase64(large), Buffer.from(large).toString('base64'));
  });

  test('reads padding as optional and skips whitespace, as browsers do', () => {
    assert.deepEqual(decodeBase64('/9j/'), bytes(0xff, 0xd8, 0xff));
    assert.deepEqual(decodeBase64('/9g='), bytes(0xff, 0xd8));
    assert.deepEqual(decodeBase64('/9g'), bytes(0xff, 0xd8));
    assert.deepEqual(decodeBase64(' /9j/\n/9j/\r\n'), bytes(0xff, 0xd8, 0xff, 0xff, 0xd8, 0xff));
    assert.deepEqual(decodeBase64(''), bytes());
    assert.equal(encodeBase64(bytes()), '');
  });

  test('anything else is not base64', () => {
    for (const text of ['/9j-', '_9j/', 'ab$c', 'QQ=', 'Q', 'QQ==QQ==', '/9j/é', 'data:image/jpeg;base64,/9j/', '{"a":1}']) {
      assert.equal(decodeBase64(text), null, JSON.stringify(text));
    }
    for (const value of [undefined, null, 42, ['/9j/'], { image: '/9j/' }]) assert.equal(decodeBase64(value), null, String(value));
  });
});

describe('base64url', () => {
  test('round-trips every byte value, written without padding in the URL-safe alphabet', () => {
    const everyByte = Uint8Array.from({ length: 256 }, (_, index) => index);
    const text = encodeBase64Url(everyByte);
    assert.equal(text, Buffer.from(everyByte).toString('base64url'));
    assert.match(text, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeBase64Url(text), everyByte);
    assert.deepEqual(decodeBase64Url('-_8'), bytes(0xfb, 0xff));
    assert.deepEqual(decodeBase64Url('-_8='), bytes(0xfb, 0xff), 'padding is allowed');
    assert.equal(encodeBase64Url(bytes()), '');
  });

  test('anything else is not base64url', () => {
    for (const text of ['+/8', '-_8 ', ' -_8', '-_\n8', 'Q', '-_8=x', 'QQ===', 'a$b', '{"a":1}']) {
      assert.equal(decodeBase64Url(text), null, JSON.stringify(text));
    }
    for (const value of [undefined, null, 42, ['-_8']]) assert.equal(decodeBase64Url(value), null, String(value));
  });
});
