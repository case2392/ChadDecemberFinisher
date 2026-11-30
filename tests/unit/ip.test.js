import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rateLimitKey } from '../../src/lib/ip.js';

test('IPv4 addresses are used as they are', () => {
  assert.equal(rateLimitKey('203.0.113.9'), '203.0.113.9');
  assert.equal(rateLimitKey(' 203.0.113.9 '), '203.0.113.9');
});

test('a missing address falls back to "local"', () => {
  assert.equal(rateLimitKey(null), 'local');
  assert.equal(rateLimitKey(undefined), 'local');
  assert.equal(rateLimitKey(''), 'local');
});

test('IPv6 addresses in the same /64 share one key', () => {
  const key = rateLimitKey('2001:db8:abcd:12:1:2:3:4');
  assert.equal(key, '2001:db8:abcd:12::/64');
  assert.equal(rateLimitKey('2001:0DB8:ABCD:0012:ffff:ffff:ffff:ffff'), key);
  assert.equal(rateLimitKey('2001:db8:abcd:12::1'), key);
  assert.notEqual(rateLimitKey('2001:db8:abcd:13::1'), key);
});

test('compressed IPv6 addresses are expanded before cutting', () => {
  assert.equal(rateLimitKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(rateLimitKey('::1'), '0:0:0:0::/64');
  assert.equal(rateLimitKey('fe80::'), 'fe80:0:0:0::/64');
});

test('IPv4-mapped IPv6 addresses stay whole', () => {
  assert.equal(rateLimitKey('::ffff:203.0.113.9'), '::ffff:203.0.113.9');
});
