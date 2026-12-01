// The admin overview as last received from the server. Every change the organizer
// makes answers with a fresh overview, which is stored here and re-drawn by the views.

import { api } from './api.js';

// How long an overview is relied on before it is asked for again (when the tab comes back
// into view, a section is opened or the check-in editor opens).
const STALE_AFTER_MS = 30_000;

let overview = null;
let receivedAt = 0;
const listeners = new Set();

export function getOverview() {
  return overview;
}

export function setOverview(next) {
  overview = next;
  receivedAt = performance.now();
  for (const listener of listeners) listener(overview);
}

/** Forgets everything on sign-out, so no participant data lingers behind the gate. */
export function clearOverview() {
  overview = null;
}

/** True once the overview has been on screen long enough that it should be asked for again. */
export function overviewIsStale() {
  return performance.now() - receivedAt >= STALE_AFTER_MS;
}

export function subscribe(listener) {
  listeners.add(listener);
}

export async function loadOverview() {
  setOverview(await api.get('/api/admin/overview'));
  return overview;
}

export function findUser(id) {
  return overview.users.find((user) => user.id === id) ?? null;
}

export function uploadsOf(userId) {
  return overview.uploads.filter((upload) => upload.user_id === userId);
}
