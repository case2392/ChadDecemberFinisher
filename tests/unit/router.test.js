// The route table: the push routes are where the API documents them, and the test-only
// route exists only in test mode.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findRoute, needsAdminSession } from '../../src/router.js';

test('the push routes answer the documented methods', () => {
  const routes = [
    ['PUT', '/api/me/push'], ['DELETE', '/api/me/push'], ['POST', '/api/me/push/test'],
    ['POST', '/api/admin/push/schedules'], ['PATCH', '/api/admin/push/schedules/3'], ['DELETE', '/api/admin/push/schedules/3'],
    ['POST', '/api/admin/push/messages'],
  ];
  for (const [method, path] of routes) assert.equal(typeof findRoute(method, path).handler, 'function', `${method} ${path}`);
  assert.deepEqual(findRoute('GET', '/api/me/push').allowed, ['PUT', 'DELETE']);
  assert.deepEqual(findRoute('PATCH', '/api/admin/push/schedules/x'), { allowed: [] });
  assert.equal(needsAdminSession('/api/admin/push/messages'), true);
  assert.equal(needsAdminSession('/api/me/push'), false);
});

test('POST /api/test/tick exists in test mode only', () => {
  assert.deepEqual(findRoute('POST', '/api/test/tick'), { allowed: [] }, 'an unknown address in production');
  assert.deepEqual(findRoute('POST', '/api/test/tick', { testMode: false }), { allowed: [] });
  assert.equal(typeof findRoute('POST', '/api/test/tick', { testMode: true }).handler, 'function');
  assert.equal(needsAdminSession('/api/test/tick'), false);
});
