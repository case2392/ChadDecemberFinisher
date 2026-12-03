// Shared plumbing for the API tests: an HTTP client with a cookie jar, a test clock
// and its own client address, plus helpers that put the challenge into a known state.
//
// The tests talk to a real `wrangler dev` (see scripts/run-api-tests.mjs), never to the
// real date: every request carries X-Test-Now. All of them use the server at BASE_URL,
// except legacy-database.test.js, seeded-earlier-database.test.js,
// version-one-database.test.js, version-two-database.test.js and push-off.test.js,
// which each have another one to themselves.

import assert from 'node:assert/strict';
import { after, before } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_PUSH_SCHEDULE, DEFAULT_SETTINGS } from '../../src/defaults.js';

export const BASE_URL = process.env.BASE_URL;
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!BASE_URL || !ADMIN_PASSWORD) {
  throw new Error('The API tests need BASE_URL and ADMIN_PASSWORD. Run them with: npm run test:api');
}

/**
 * The calendar the tests pin the challenge to, so they keep working if the organizer
 * changes the default dates. All of December 2026 is on Central Standard Time (UTC−6).
 */
export const CALENDAR = {
  start_date: '2026-12-01',
  end_date: '2026-12-31',
  kickoff_time: '15:00',
  checkin_open_time: '08:00',
  timezone: 'America/Chicago',
  grace_days: 1,
};
export const KICKOFF = '2026-12-01T21:00:00.000Z';
export const CHECKINS_OPEN = '2026-12-01T14:00:00.000Z';

/** The instant at which a clock in the challenge zone reads `time` on `date`. */
export function at(date, time = '12:00') {
  return new Date(`${date}T${time}:00-06:00`).toISOString();
}

export function addMinutes(instant, minutes) {
  return new Date(Date.parse(instant) + minutes * 60_000).toISOString();
}

/** Settings the organizer can edit, as a fresh database has them. */
export const EDITABLE_DEFAULTS = Object.fromEntries(
  Object.entries(DEFAULT_SETTINGS).filter(([key]) => key !== 'admin_password_hash'),
);

function randomIp() {
  const octet = () => 1 + Math.floor(Math.random() * 254);
  return `10.${octet()}.${octet()}.${octet()}`;
}

let sequence = 0;
const runId = Math.random().toString(36).slice(2, 7);

/** A name (and matching email) no other test uses. */
export function uniquePerson(label = 'Tester') {
  sequence += 1;
  const tag = `${runId}${sequence}`;
  return { name: `${label} ${tag}`, email: `${label.toLowerCase().replace(/\W+/g, '.')}.${tag}@example.com` };
}

/**
 * One browser, as far as the server can tell: it keeps cookies, has its own address
 * (so the per-address rate limits of one test never trip another) and its own clock.
 */
export class Client {
  constructor({ now = at('2026-12-10'), ip = randomIp(), baseUrl = BASE_URL } = {}) {
    this.now = now;
    this.ip = ip;
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  /** Sets the instant this client's following requests happen at. */
  setNow(instant) {
    this.now = instant;
    return this;
  }

  #storeCookies(response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';').map((part) => part.trim());
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(pair.indexOf('=') + 1);
      if (value === '' || attributes.some((attribute) => attribute.toLowerCase() === 'max-age=0')) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /**
   * Sends a request and returns `{ status, headers, body }`. `json` is sent as a JSON
   * body; `body` is sent as it is. Mutating requests get `Content-Type: application/json`
   * unless `headers` says otherwise (pass `'Content-Type': null` to send none).
   */
  async request(method, path, { json, body, headers = {}, now = this.now } = {}) {
    const mutating = method !== 'GET' && method !== 'HEAD';
    const all = {
      'X-Test-Now': now,
      'CF-Connecting-IP': this.ip,
      ...(mutating ? { 'Content-Type': 'application/json' } : {}),
      ...(this.cookies.size > 0 ? { Cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
      ...headers,
    };
    for (const [name, value] of Object.entries(all)) if (value === null) delete all[name];

    const payload = json === undefined ? body : JSON.stringify(json);
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: all,
      body: payload,
      redirect: 'manual',
      duplex: payload instanceof ReadableStream ? 'half' : undefined,
    });
    this.#storeCookies(response);
    const type = response.headers.get('Content-Type') ?? '';
    const parsed = type.startsWith('application/json') ? await response.json() : new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, body: parsed };
  }

  get(path, options) { return this.request('GET', path, options); }
  post(path, json = {}, options) { return this.request('POST', path, { json, ...options }); }
  put(path, json = {}, options) { return this.request('PUT', path, { json, ...options }); }
  patch(path, json = {}, options) { return this.request('PATCH', path, { json, ...options }); }
  delete(path, options) { return this.request('DELETE', path, options); }
}

/** Asserts a success response and returns its body. */
export function expectOk(response, status = 200) {
  assert.equal(response.status, status, `expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`);
  assert.equal(response.body.ok, true);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  return response.body;
}

/** Asserts a failure response of the documented shape, with a message fit to show a person, and returns its error. */
export function expectError(response, status, code) {
  assert.equal(response.status, status, `expected ${status} ${code}, got ${response.status}: ${JSON.stringify(response.body)}`);
  assert.equal(response.body.ok, false);
  const { error } = response.body;
  assert.equal(error.code, code);
  assert.match(error.message, /^[A-Z"].*[.!?]$/s, 'the message should be a sentence');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  return error;
}

// Organizer sessions last 12 hours and every organizer sign-in sweeps out expired
// sessions, so with tests jumping around the calendar a session opened "on December 10"
// would be swept by a sign-in "on December 12". The helper therefore signs in at one
// fixed late instant: the session is then valid for every earlier test clock, and the
// sweep never reaches the 90-day sessions of participants who joined in the autumn.
// (The same sweep drops old rate-limit counters, which is what lets the suite run again
// on a database it has already used.)
const ADMIN_SIGN_IN_AT = at('2027-02-01');

/** A client signed in as the organizer, whose following requests happen at `now`. */
export async function adminClient(options) {
  const client = new Client(options);
  expectOk(await client.post('/api/admin/login', { password: ADMIN_PASSWORD }, { now: ADMIN_SIGN_IN_AT }));
  return client;
}

/** Joins a new participant and returns `{ client, me, name, email, pin, id }`. */
export async function joinParticipant({ label = 'Tester', pin = '2468', now, joinCode, baseUrl } = {}) {
  const person = uniquePerson(label);
  const client = new Client({ ...(now ? { now } : {}), ...(baseUrl ? { baseUrl } : {}) });
  const body = { ...person, pin, ...(joinCode === undefined ? {} : { join_code: joinCode }) };
  const me = expectOk(await client.post('/api/join', body), 201);
  return { client, me, ...person, pin, id: me.user.id };
}

/** The ids of the active activities by tier, in list order: `{ daily, weekly, monthly }`. */
export function idsByTier(activities) {
  const byTier = { daily: [], weekly: [], monthly: [] };
  for (const activity of activities) byTier[activity.tier].push(activity.id);
  return byTier;
}

/** Every key that appears anywhere inside a JSON value, at any depth. */
export function keysIn(value, found = new Set()) {
  if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (!Array.isArray(value)) found.add(key);
      keysIn(inner, found);
    }
  }
  return found;
}

/** The public state as an anonymous visitor sees it at `now`. */
export async function getState(now = at('2026-12-10')) {
  return expectOk(await new Client({ now }).get('/api/state'));
}

/** Adds an activity as the organizer and returns it as the overview lists it. */
export async function addActivity(admin, tier, label, points) {
  const overview = expectOk(await admin.post('/api/admin/activities', { tier, label, points }));
  return overview.activities.findLast((activity) => activity.tier === tier && activity.label === label);
}

const isDefault = (activity) =>
  DEFAULT_ACTIVITIES.some((seeded) => seeded.tier === activity.tier && seeded.label === activity.label);

/**
 * Puts the database back the way a fresh one starts: no participants or check-ins (and
 * so no devices with notifications on, nor one-time messages), default settings, exactly
 * the default activities with their default points and order, and the one default
 * automatic notification, not yet sent today. (The organizer password is the one thing
 * it cannot restore.)
 */
export async function restoreDefaults(admin) {
  const overview = expectOk(await admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
  expectOk(await admin.put('/api/admin/settings', EDITABLE_DEFAULTS));
  for (const schedule of overview.push.schedules) expectOk(await admin.delete(`/api/admin/push/schedules/${schedule.id}`));
  expectOk(await admin.post('/api/admin/push/schedules', DEFAULT_PUSH_SCHEDULE));

  for (const activity of overview.activities) {
    if (!isDefault(activity)) {
      expectOk(await admin.delete(`/api/admin/activities/${activity.id}`));
      continue;
    }
    const seeded = DEFAULT_ACTIVITIES.find((entry) => entry.tier === activity.tier && entry.label === activity.label);
    if (activity.archived || activity.points !== seeded.points) {
      expectOk(await admin.patch(`/api/admin/activities/${activity.id}`, { archived: false, points: seeded.points }));
    }
  }
  for (const tier of ['daily', 'weekly', 'monthly']) {
    const labels = DEFAULT_ACTIVITIES.filter((activity) => activity.tier === tier).map((activity) => activity.label);
    const ids = overview.activities
      .filter((activity) => activity.tier === tier && isDefault(activity))
      .sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label))
      .map((activity) => activity.id);
    expectOk(await admin.put('/api/admin/activities/order', { tier, ids }));
  }
}

/**
 * Registers hooks that give a test file the default challenge on the test calendar
 * before its first test and clean up after its last. Returns a holder whose `admin`
 * is an organizer client once the tests run. `setUp(admin)` is for whatever else the
 * file needs in place first; it runs inside the same hook because node:test does not
 * wait for one file-level hook before starting the next.
 *
 * For the same reason the clean-up waits for the preparation itself: when a name filter
 * leaves a file with no tests to run, node:test starts both hooks together, and two
 * overlapping resets would trip over each other.
 */
export function useTestChallenge(setUp = async () => {}) {
  const context = { admin: null };
  let prepared = Promise.resolve();
  before(() => {
    prepared = (async () => {
      context.admin = await adminClient();
      await restoreDefaults(context.admin);
      expectOk(await context.admin.put('/api/admin/settings', CALENDAR));
      await setUp(context.admin);
    })();
    return prepared;
  });
  after(async () => {
    // A failed preparation is reported by its own hook; the clean-up still has to run.
    await prepared.catch(() => {});
    await restoreDefaults(await adminClient());
  });
  return context;
}
