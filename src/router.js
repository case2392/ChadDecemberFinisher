// Route table: which handler answers which method and path.

import {
  adminLogin, adminLogout, createActivity, deleteActivity, deleteUploadAsAdmin, deleteUser, downloadUpload,
  getOverview, getUserCheckins, patchActivity, patchUser, putActivityOrder, putPassword, putSettings,
  putUserCheckin, recompute, reset,
} from './routes/admin.js';
import { exportCsv } from './routes/export.js';
import {
  deleteUpload, getMe, join, login, logout, patchMe, putCheckin, putUpload,
} from './routes/participant.js';
import { getProfile, getState } from './routes/public.js';
import { getTrackerPdf, getTrackerXlsx } from './routes/tracker.js';

// ':id' matches a positive whole number and reaches the handler as a number;
// ':date' is passed through as text for the handler to validate.
// A fourth entry of `true` marks the one route whose body is a raw file rather than JSON.
const ROUTES = [
  ['GET', '/api/state', getState],
  ['GET', '/api/users/:id', getProfile],
  ['GET', '/api/tracker.pdf', getTrackerPdf],
  ['GET', '/api/tracker.xlsx', getTrackerXlsx],
  ['POST', '/api/join', join],
  ['POST', '/api/login', login],
  ['POST', '/api/logout', logout],
  ['GET', '/api/me', getMe],
  ['PATCH', '/api/me', patchMe],
  ['PUT', '/api/checkins/:date', putCheckin],
  ['PUT', '/api/uploads', putUpload, true],
  ['DELETE', '/api/uploads/:id', deleteUpload],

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
  ['GET', '/api/admin/users/:id/checkins', getUserCheckins],
  ['PUT', '/api/admin/users/:id/checkins/:date', putUserCheckin],
  ['GET', '/api/admin/uploads/:id', downloadUpload],
  ['DELETE', '/api/admin/uploads/:id', deleteUploadAsAdmin],
  ['GET', '/api/admin/export', exportCsv],
  ['POST', '/api/admin/recompute', recompute],
  ['POST', '/api/admin/reset', reset],
  ['PUT', '/api/admin/password', putPassword],
].map(([method, path, handler, rawBody = false]) => ({ method, segments: path.split('/'), handler, rawBody }));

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
 * Finds the route for a request. Returns `{ handler, params, rawBody }`, or `{ allowed }`
 * listing the methods the path does accept when only the method is wrong (empty when
 * the path is unknown altogether).
 */
export function findRoute(method, pathname) {
  const actual = pathname.split('/');
  const allowed = [];
  for (const route of ROUTES) {
    const params = matchSegments(route.segments, actual);
    if (!params) continue;
    if (route.method === method) return { handler: route.handler, params, rawBody: route.rawBody };
    allowed.push(route.method);
  }
  return { allowed };
}

/** Admin sign-in and sign-out are the only admin paths reachable without an admin session. */
export function needsAdminSession(pathname) {
  return pathname.startsWith('/api/admin/') && pathname !== '/api/admin/login' && pathname !== '/api/admin/logout';
}
