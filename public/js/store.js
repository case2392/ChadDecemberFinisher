// What the app knows: the public challenge state, the signed-in participant, and the
// server's clock. Views read `store` and re-render when `subscribe` listeners fire.

import { api } from './api.js';

export const store = {
  /** The latest /api/state body, or null before the first answer. */
  state: null,
  /** `{ user, checkins }` of the signed-in participant, or null when signed out. */
  me: null,
  /** Why the latest refresh failed (an ApiError), or null when it worked. */
  refreshError: null,
};

const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of [...listeners]) listener();
}

// ---------------------------------------------------------------- server clock
// The device clock is trusted only to measure time passing; what time it *is* comes from
// the server. `clockOffset` is "server now minus device now", taken from server_time and
// corrected by half the round trip of the request that carried it.

const CLOCK_TOLERANCE_MS = 1000;
let clockOffset = 0;
let bestRoundTrip = Infinity;

function syncClock(serverTime, sentAt, receivedAt) {
  const roundTrip = receivedAt - sentAt;
  const offset = Date.parse(serverTime) + roundTrip / 2 - receivedAt;
  // The server read its clock somewhere inside the round trip, so a measurement is only
  // good to half of it. A quicker answer is a better measurement. A slower one is used
  // only when it disagrees by more than its own uncertainty, which means the device
  // clock was changed or the device slept. Anything else is jitter, and ignoring it
  // keeps the ticker from stuttering.
  const isTighter = roundTrip < bestRoundTrip;
  const disagrees = Math.abs(offset - clockOffset) > roundTrip / 2 + CLOCK_TOLERANCE_MS;
  if (isTighter || disagrees) {
    clockOffset = offset;
    bestRoundTrip = roundTrip;
  }
}

/** The server's current time in epoch milliseconds. */
export function now() {
  return Date.now() + clockOffset;
}

// ---------------------------------------------------------------- public state

let stateRequest = null;
let stateRequestsSent = 0;
/**
 * The participant's latest change of photo, `{ userId, avatarUrl, before }`: it is put on
 * their leaderboard row the moment it is saved, and an answer to a state request sent
 * before then (number `before` or lower) still has the old photo, so it gets the new one.
 */
let ownPhoto = null;

function showOwnPhoto(state) {
  const row = ownPhoto && state?.leaderboard.find((person) => person.id === ownPhoto.userId);
  if (row) row.avatar_url = ownPhoto.avatarUrl;
}

async function loadState() {
  const sentAt = Date.now();
  const number = ++stateRequestsSent;
  try {
    const body = await api('GET', '/api/state');
    syncClock(body.server_time, sentAt, Date.now());
    if (ownPhoto && number <= ownPhoto.before) showOwnPhoto(body);
    store.state = body;
    store.refreshError = null;
  } catch (error) {
    store.refreshError = error;
  }
  notify();
  return store.refreshError === null;
}

/** Reloads the challenge state; simultaneous callers share one request. Resolves to whether it worked. */
export function refreshState() {
  if (!stateRequest) {
    stateRequest = loadState().finally(() => {
      stateRequest = null;
    });
  }
  return stateRequest;
}

// ---------------------------------------------------------------- the participant
// Several requests can return the participant's state (a save, an account change, a refresh).
// Each takes a ticket when it is sent, and an answer is dropped when a later-sent
// request has already been applied, so an old answer never undoes a newer one.

let lastTicket = 0;
let appliedTicket = 0;

// Remembers on this device whether somebody is signed in, so start-up knows at once
// whether to ask for the participant. It is a hint and nothing more: the session itself
// lives in an HttpOnly cookie the page cannot see. Without a hint (a new browser, or
// storage switched off) the server's own hint in /api/state decides.
const SESSION_HINT_KEY = 'df:session';
const SIGNED_IN = 'active';
const SIGNED_OUT = 'none';

function readSessionHint() {
  try {
    return localStorage.getItem(SESSION_HINT_KEY);
  } catch {
    return null;
  }
}

/** True when this browser has held a session before, signed in now or not: its owner is a member, not a newcomer. */
export function hasSignedInBefore() {
  return readSessionHint() !== null;
}

function writeSessionHint(value) {
  try {
    localStorage.setItem(SESSION_HINT_KEY, value);
  } catch {
    // Storage can be unavailable (private browsing); the app then simply asks the server each time.
  }
}

function applyMe(body, ticket) {
  if (ticket < appliedTicket) return;
  appliedTicket = ticket;
  store.me = body ? { user: body.user, checkins: body.checkins } : null;
  writeSessionHint(body ? SIGNED_IN : SIGNED_OUT);
  notify();
}

const isSignedOutError = (error) => error.status === 401 && error.code === 'unauthenticated';

async function meRequest(send) {
  const ticket = ++lastTicket;
  try {
    const body = await send();
    applyMe(body, ticket);
    return body;
  } catch (error) {
    if (isSignedOutError(error)) applyMe(null, ticket);
    throw error;
  }
}

/** Loads the signed-in participant. Being signed out is a normal answer, not a failure. */
export async function refreshMe() {
  try {
    await meRequest(() => api('GET', '/api/me'));
  } catch (error) {
    if (!isSignedOutError(error)) throw error;
  }
}

/**
 * Loads the challenge and, when somebody is signed in on this device, the participant.
 * A visitor who has never signed in is not asked about at all: the answer could only be
 * a 401. Resolves to whether the challenge state arrived; rejects when the participant
 * could not be loaded for any reason other than being signed out.
 */
export async function loadEverything() {
  const hint = readSessionHint();
  if (hint === SIGNED_IN) {
    const [stateLoaded] = await Promise.all([refreshState(), refreshMe()]);
    return stateLoaded;
  }
  const stateLoaded = await refreshState();
  if (stateLoaded && hint === null && store.state.session_hint.participant) await refreshMe();
  return stateLoaded;
}

// Signing in or out in another tab of the same browser shows up here straight away.
window.addEventListener('storage', (event) => {
  if (event.key !== SESSION_HINT_KEY) return;
  if (event.newValue === SIGNED_IN && !store.me) refreshMe().catch(() => {});
  if (event.newValue === SIGNED_OUT && store.me) applyMe(null, ++lastTicket);
});

/** Ids of the members who joined in this page load. */
const joinedNow = new Set();

/** True when member `id` joined in this very page load (rather than coming back to the app). */
export function joinedInThisVisit(id) {
  return joinedNow.has(id);
}

// A new member, or a new name, changes the leaderboard everyone sees: the public state
// is fetched again at once (not waited for) instead of at the next timed refresh.
export async function join(fields) {
  const body = await meRequest(async () => {
    const joined = await api('POST', '/api/join', { json: fields });
    // Known before anyone hears of the new participant.
    joinedNow.add(joined.user.id);
    return joined;
  });
  refreshState();
  return body;
}

export const signIn = (fields) => meRequest(() => api('POST', '/api/login', { json: fields }));

export async function updateAccount(changes) {
  const body = await meRequest(() => api('PATCH', '/api/me', { json: changes }));
  if ('name' in changes) refreshState();
  return body;
}

export const saveCheckin = (date, activityIds, { keepalive = false } = {}) =>
  meRequest(() => api('PUT', `/api/checkins/${date}`, { json: { activities: activityIds }, keepalive }));

/**
 * Saves or removes the participant's profile photo. The answer is the participant's own
 * state; their row on the leaderboard follows at once, so the new photo (or the initial)
 * shows everywhere on the page without waiting for the next refresh.
 */
async function changePhoto(send) {
  const body = await meRequest(send);
  ownPhoto = { userId: body.user.id, avatarUrl: body.user.avatar_url, before: stateRequestsSent };
  showOwnPhoto(store.state);
  notify();
  refreshState();
  return body;
}

/** `image` is the JPEG as base64. */
export const savePhoto = (image) => changePhoto(() => api('PUT', '/api/me/avatar', { json: { image } }));

export const removePhoto = () => changePhoto(() => api('DELETE', '/api/me/avatar'));

export async function signOut() {
  await api('POST', '/api/logout');
  applyMe(null, ++lastTicket);
}

export async function loadProfile(userId) {
  return api('GET', `/api/users/${userId}`);
}
