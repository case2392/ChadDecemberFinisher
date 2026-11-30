import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { describe, test } from 'node:test';

import { hashSecret, hashToken, randomToken, stringsMatch, verifySecret } from '../../src/crypto.js';

const fromBase64Url = (text) => Buffer.from(text, 'base64url');

describe('PIN and password hashing', () => {
  test('a hash verifies with the same secret and pepper only', async () => {
    const { salt, hash } = await hashSecret('0421', 'pepper');
    assert.equal(await verifySecret('0421', salt, hash, 'pepper'), true);
    assert.equal(await verifySecret('0422', salt, hash, 'pepper'), false);
    assert.equal(await verifySecret('0421', salt, hash, 'other pepper'), false);
    assert.equal(await verifySecret('0421', salt, hash, ''), false);
  });

  test('works without a pepper, as in local development', async () => {
    const { salt, hash } = await hashSecret('123456', '');
    assert.equal(await verifySecret('123456', salt, hash, ''), true);
    assert.equal(await verifySecret('123457', salt, hash, ''), false);
  });

  test('is PBKDF2-SHA256, 10,000 rounds, over "pepper:secret" with a 16-byte salt and 32-byte output', async () => {
    const { salt, hash } = await hashSecret('0421', 'pepper');
    assert.equal(fromBase64Url(salt).length, 16);
    assert.equal(fromBase64Url(hash).length, 32);
    const expected = pbkdf2Sync('pepper:0421', fromBase64Url(salt), 10_000, 32, 'sha256');
    assert.deepEqual(fromBase64Url(hash), expected);
  });

  test('every hash gets its own salt', async () => {
    const first = await hashSecret('0421', '');
    const second = await hashSecret('0421', '');
    assert.notEqual(first.salt, second.salt);
    assert.notEqual(first.hash, second.hash);
  });
});

describe('session tokens', () => {
  test('are 32 random bytes in URL-safe base64', () => {
    const token = randomToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(fromBase64Url(token).length, 32);
    assert.notEqual(randomToken(), token);
  });

  test('are stored as their SHA-256, never as themselves', async () => {
    const token = randomToken();
    const stored = await hashToken(token);
    assert.equal(fromBase64Url(stored).length, 32);
    assert.equal(stored, await hashToken(token));
    assert.notEqual(stored, token);
    assert.notEqual(stored, await hashToken(randomToken()));
  });
});

test('stringsMatch compares whole strings of any length', async () => {
  assert.equal(await stringsMatch('correct horse', 'correct horse'), true);
  assert.equal(await stringsMatch('correct horse', 'correct horsf'), false);
  assert.equal(await stringsMatch('short', 'a much longer string'), false);
  assert.equal(await stringsMatch('', ''), true);
});
