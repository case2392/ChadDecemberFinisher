// The admin overview as last received from the server. Every change the organizer
// makes answers with a fresh overview, which is stored here and re-drawn by the views.

import { api } from './api.js';

let overview = null;
const listeners = new Set();

export function getOverview() {
  return overview;
}

export function setOverview(next) {
  overview = next;
  for (const listener of listeners) listener(overview);
}

/** Forgets everything on sign-out, so no participant data lingers behind the gate. */
export function clearOverview() {
  overview = null;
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
