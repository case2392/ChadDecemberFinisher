// Route table: which handler answers which method and path.

import {
  adminLogin, adminLogout, createActivity, deleteActivity, deleteUser, deleteUserAvatar, getOverview, getUserCheckins,
  patchActivity, patchUser, putActivityOrder, putPassword, putSettings, putUserCheckin, recompute, reset,
} from './routes/admin.js';
import { createMessage, createSchedule, deleteSchedule, patchSchedule } from './routes/admin-push.js';
import { exportCsv } from './routes/export.js';
import { deleteAvatar, getMe, join, login, logout, patchMe, putAvatar, putCheckin } from './routes/participant.js';
import { getAvatar, getProfile, getState } from './routes/public.js';
import { deletePush, putPush, testPush, testTick } from './routes/push.js';

// ':id' matches a positive whole number and reaches the handler as a number;
// ':date' is passed through as text for the handler to validate. A photo is the one
// thing the API answers HEAD for, as a file would be.
const ROUTES = [
  ['GET', '/api/state', getState],
  ['GET', '/api/users/:id', getProfile],
  ['GET', '/api/avatars/:id', getAvatar],
  ['HEAD', '/api/avatars/:id', getAvatar],
  ['POST', '/api/join', join],
  ['POST', '/api/login', login],
  ['POST', '/api/logout', logout],
  ['GET', '/api/me', getMe],
  ['PATCH', '/api/me', patchMe],
  ['PUT', '/api/me/avatar', putAvatar],
  ['DELETE', '/api/me/avatar', deleteAvatar],
  ['PUT', '/api/checkins/:date', putCheckin],
  ['PUT', '/api/me/push', putPush],
  ['DELETE', '/api/me/push', deletePush],
  ['POST', '/api/me/push/test', testPush],

  ['POST', '/api/admin/login', adminLogin],
  ['POST', '/api/admin/logout', adminLogout],
  ['GET', '/api/admin/overview', getOverview],
  ['PUT', '/api/admin/settings', putSettings],
  ['POST', '/api/admin/activities', createActivity],
  ['PUT', '/api/admin/activities/order', putActivityOrder],
  ['PATCH', '/api/admin/activities/:id', patchActivity],
  ['DELETE', '/api/admin/activities/:id', deleteActivity],
  ['PATCH', '/api/admin/users/:id', patchUser],
  ['DELETE', '/api/admin/users/:id', deleteUser],
  ['DELETE', '/api/admin/users/:id/avatar', deleteUserAvatar],
  ['GET', '/api/admin/users/:id/checkins', getUserCheckins],
  ['PUT', '/api/admin/users/:id/checkins/:date', putUserCheckin],
  ['GET', '/api/admin/export', exportCsv],
  ['POST', '/api/admin/recompute', recompute],
  ['POST', '/api/admin/reset', reset],
  ['PUT', '/api/admin/password', putPassword],
  ['POST', '/api/admin/push/schedules', createSchedule],
  ['PATCH', '/api/admin/push/schedules/:id', patchSchedule],
  ['DELETE', '/api/admin/push/schedules/:id', deleteSchedule],
  ['POST', '/api/admin/push/messages', createMessage],
].map(([method, path, handler]) => ({ method, segments: path.split('/'), handler }));

// Routes that exist only in test mode (TEST_MODE=1: local development and the tests).
// Anywhere else they are unknown addresses, like any other.
const TEST_ROUTES = [
  ['POST', '/api/test/tick', testTick],
].map(([method, path, handler]) => ({ method, segments: path.split('/'), handler }));

function matchSegments(pattern, actual) {
  if (pattern.length !== actual.length) return null;
  const params = {};
  for (let index = 0; index < pattern.length; index++) {
    const expected = pattern[index];
    const given = actual[index];
    if (expected === ':id') {
      if (!/^[1-9]\d{0,14}$/.test(given)) return null;
      params.id = Number(given);
    } else if (expected === ':date') {
      params.date = given;
    } else if (expected !== given) {
      return null;
    }
  }
  return params;
}

/**
 * Finds the route for a request. Returns `{ handler, params }`, or `{ allowed }`
 * listing the methods the path does accept when only the method is wrong (empty when
 * the path is unknown altogether). `testMode` adds the test-only routes.
 */
export function findRoute(method, pathname, { testMode = false } = {}) {
  const actual = pathname.split('/');
  const allowed = [];
  for (const route of testMode ? [...ROUTES, ...TEST_ROUTES] : ROUTES) {
    const params = matchSegments(route.segments, actual);
    if (!params) continue;
    if (route.method === method) return { handler: route.handler, params };
    allowed.push(route.method);
  }
  return { allowed };
}

/** Admin sign-in and sign-out are the only admin paths reachable without an admin session. */
export function needsAdminSession(pathname) {
  return pathname.startsWith('/api/admin/') && pathname !== '/api/admin/login' && pathname !== '/api/admin/logout';
}
