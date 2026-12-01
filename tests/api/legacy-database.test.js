// The main flows on a database shaped like the live one: created by the earlier schema
// (see legacy-database.js), with a member, a file and hand-credited points that the
// earlier version stored. The runner loads that shape into the database of a second
// server before the Worker touches it, so the requests below are the first ones it gets.
// Everything has to work as on a new database, and nothing of what was left behind may
// show or count. The file ends by emptying the database, so it runs once per server.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_ACTIVITIES } from '../../src/defaults.js';
import {
  CALENDAR, Client, addActivity, adminClient, at, expectError, expectOk, joinParticipant, keysIn,
} from './helpers.js';
import { LEGACY_MEMBER, REMOVED_KEYS } from './legacy-database.js';

// The second server, which scripts/run-api-tests.mjs starts on the prepared database.
const { LEGACY_URL } = process.env;
if (!LEGACY_URL) throw new Error('This file needs LEGACY_URL. Run it with: npm run test:api');

const NOW = at('2026-12-10');
const onLegacy = (options = {}) => ({ baseUrl: LEGACY_URL, ...options });

/** Asserts that a body shows nothing of what the earlier version stored, and returns it. */
function assertClean(body) {
  const keys = keysIn(body);
  for (const key of REMOVED_KEYS) assert.equal(keys.has(key), false, `"${key}" is in the answer`);
  assert.equal(JSON.stringify(body).includes(LEGACY_MEMBER.leftoverNote), false, 'the leftover note is in the answer');
  return body;
}

/** Asserts a success whose body is clean, and returns the body. */
const clean = (response, status) => assertClean(expectOk(response, status));

async function exportCsv(admin, type) {
  const response = await admin.get(`/api/admin/export?type=${type}`);
  assert.equal(response.status, 200, type);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(response.body).slice(1);
  assert.equal(/LEFTOVER/.test(text), false, type);
  return text.trimEnd().split('\r\n').map((line) => line.split(','));
}

// Sent together before anything else, so that they race to add what the database lacks.
const firstAnswers = await Promise.all(Array.from({ length: 8 }, () => new Client(onLegacy()).get('/api/state')));
const admin = await adminClient(onLegacy({ now: NOW }));
const act = {};
const member = { client: new Client(onLegacy({ now: NOW })), pin: '8642' };
const online = {};

test('the first requests add the settings and activities and leave what was there alone', async () => {
  const overview = clean(await admin.put('/api/admin/settings', CALENDAR));
  const emails = overview.users.map((user) => user.email);
  assert.deepEqual(emails, [LEGACY_MEMBER.email], 'this file needs the database that scripts/run-api-tests.mjs prepares');
  for (const answer of firstAnswers) {
    const state = clean(answer);
    assert.equal(state.activities.length, DEFAULT_ACTIVITIES.length);
    assert.deepEqual(state.leaderboard.map((row) => [row.rank, row.name, row.points]), [[1, LEGACY_MEMBER.name, 0]]);
  }
  assert.equal(overview.activities.length, DEFAULT_ACTIVITIES.length, 'seeded exactly once');
  const [stored] = overview.users;
  assert.deepEqual(
    [stored.name, stored.email, stored.points, stored.days, stored.rank, stored.joined_at, stored.locked],
    [LEGACY_MEMBER.name, LEGACY_MEMBER.email, 0, 0, 1, LEGACY_MEMBER.joinedAt, false],
  );
  member.id = stored.id;

  act.daily = await addActivity(admin, 'daily', 'Test daily', 2);
  act.weekly = await addActivity(admin, 'weekly', 'Test weekly', 4);
  act.monthly = await addActivity(admin, 'monthly', 'Test monthly', 7);
});

test('joining, signing in and checking in work', async () => {
  Object.assign(online, await joinParticipant({ label: 'Online', pin: '0421', now: at('2026-12-09'), baseUrl: LEGACY_URL }));
  assertClean(online.me);

  const yesterday = clean(await online.client.put('/api/checkins/2026-12-09', { activities: [act.daily.id, act.weekly.id] }));
  assert.deepEqual(yesterday.saved, { date: '2026-12-09', activities: [act.daily.id, act.weekly.id], points: 6, ignored: [] });
  const today = clean(await online.client.put(
    '/api/checkins/2026-12-10',
    { activities: [act.daily.id, act.weekly.id, act.monthly.id] },
    { now: NOW },
  ));
  assert.deepEqual(today.saved.ignored, [{ id: act.weekly.id, reason: 'weekly_done', on: '2026-12-09' }]);
  assert.deepEqual([today.user.points, today.user.days, today.user.streak, today.user.rank], [15, 2, 2, 1]);

  const elsewhere = new Client(onLegacy({ now: NOW }));
  expectError(await elsewhere.post('/api/login', { email: online.email, pin: '9999' }), 401, 'invalid_credentials');
  const signedIn = clean(await elsewhere.post('/api/login', { email: online.email, pin: online.pin }));
  assert.deepEqual(signedIn.checkins, today.checkins);
  assert.equal(clean(await elsewhere.patch('/api/me', { goal: 'Finish strong' })).user.goal, 'Finish strong');
  assert.equal(clean(await elsewhere.patch('/api/me', { current_pin: online.pin, new_pin: '1357' })).user.id, online.id);
  expectOk(await elsewhere.post('/api/logout'));
  expectError(await online.client.get('/api/me', { now: NOW }), 401, 'unauthenticated');
  online.client = new Client(onLegacy({ now: NOW }));
  clean(await online.client.post('/api/login', { email: online.email, pin: '1357' }));
});

test('what the earlier version left on a member neither shows nor counts', async () => {
  // The points credited by hand would have put this member first; now only check-ins count.
  const state = clean(await new Client(onLegacy({ now: NOW })).get('/api/state'));
  assert.deepEqual(state.leaderboard.map((row) => [row.rank, row.name, row.points, row.days]), [
    [1, online.name, 15, 2], [2, LEGACY_MEMBER.name, 0, 0],
  ]);
  const profile = clean(await new Client(onLegacy({ now: NOW })).get(`/api/users/${member.id}`));
  assert.deepEqual([profile.user.points, profile.user.rank, profile.days], [0, 2, {}]);

  // The member signs in once the organizer has given them a PIN, and logs like anyone else.
  clean(await admin.patch(`/api/admin/users/${member.id}`, { new_pin: member.pin }));
  const me = clean(await member.client.post('/api/login', { email: LEGACY_MEMBER.email, pin: member.pin }));
  assert.deepEqual([me.user.name, me.user.points, me.user.rank, me.checkins], [LEGACY_MEMBER.name, 0, 2, {}]);
  const saved = clean(await member.client.put('/api/checkins/2026-12-10', { activities: [act.daily.id, act.monthly.id] }));
  assert.deepEqual([saved.saved.points, saved.user.points, saved.user.days, saved.user.rank], [9, 9, 1, 2]);
  assert.equal(clean(await member.client.get('/api/me')).user.points, 9);
});

test('the organizer can read, correct, export and recalculate', async () => {
  const overview = clean(await admin.get('/api/admin/overview'));
  assert.deepEqual(overview.users.map((user) => [user.rank, user.name, user.points]), [[1, online.name, 15], [2, LEGACY_MEMBER.name, 9]]);
  assert.equal(overview.activities.find((activity) => activity.id === act.daily.id).times_logged, 3);

  const month = clean(await admin.get(`/api/admin/users/${member.id}/checkins`));
  assert.deepEqual(Object.keys(month.checkins), ['2026-12-10']);
  const corrected = clean(await admin.put(`/api/admin/users/${member.id}/checkins/2026-12-08`, { activities: [act.daily.id, act.weekly.id] }));
  assert.deepEqual([corrected.saved.points, corrected.user.points, corrected.user.days], [6, 15, 2]);
  assert.equal(clean(await admin.patch(`/api/admin/users/${member.id}`, { goal: 'Corrected' })).users.length, 2);
  assert.equal(expectError(await admin.patch(`/api/admin/users/${member.id}`, { bonus_points: 5 }), 400, 'bad_request').field, 'bonus_points');

  // Level on 15 points and two days each: they share first place.
  const leaderboard = await exportCsv(admin, 'leaderboard');
  assert.deepEqual(leaderboard[0], ['rank', 'name', 'email', 'score', 'days_logged', 'current_streak', 'best_streak', 'joined_at', 'last_active_at']);
  assert.deepEqual(leaderboard.slice(1).map((row) => row.slice(0, 5)), [
    ['1', LEGACY_MEMBER.name, LEGACY_MEMBER.email, '15', '2'], ['1', online.name, online.email, '15', '2'],
  ]);
  const daily = await exportCsv(admin, 'daily');
  assert.deepEqual([daily[0].at(0), daily[0].at(-1), daily[0].length], ['name', 'total', 31 + 2]);
  assert.deepEqual(daily.slice(1).map((row) => [row.at(0), row.at(-1)]), [[LEGACY_MEMBER.name, '15'], [online.name, '15']]);
  const logged = await exportCsv(admin, 'checkins');
  assert.equal(logged.length - 1, 4 + 4, 'one row per logged activity');

  // Re-pricing and archiving an activity rescore every check-in; recalculating changes nothing more.
  const repriced = clean(await admin.patch(`/api/admin/activities/${act.daily.id}`, { points: 3 }));
  assert.deepEqual(repriced.users.map((user) => [user.name, user.points]), [[LEGACY_MEMBER.name, 17], [online.name, 17]]);
  const archived = clean(await admin.patch(`/api/admin/activities/${act.monthly.id}`, { archived: true }));
  assert.deepEqual(archived.users.map((user) => user.points), [17, 17]);
  const recalculated = clean(await admin.post('/api/admin/recompute'));
  assert.deepEqual(recalculated.users, archived.users);
  assert.deepEqual(recalculated.activities, archived.activities);
});

test('removing the member, and both resets, work with the leftover rows in place', async () => {
  const joinedLater = await joinParticipant({ label: 'Later', now: NOW, baseUrl: LEGACY_URL });
  const removed = clean(await admin.delete(`/api/admin/users/${member.id}`));
  assert.deepEqual(removed.users.map((user) => user.name), [online.name, joinedLater.name]);
  expectError(await member.client.get('/api/me'), 401, 'unauthenticated');
  expectError(await new Client(onLegacy()).get(`/api/users/${member.id}`), 404, 'not_found');

  const cleared = clean(await admin.post('/api/admin/reset', { scope: 'checkins', confirm: 'RESET' }));
  assert.deepEqual(cleared.users.map((user) => [user.points, user.days, user.rank]), [[0, 0, 1], [0, 0, 1]]);
  assert.deepEqual(clean(await online.client.get('/api/me')).checkins, {});
  assert.equal(clean(await online.client.put('/api/checkins/2026-12-10', { activities: [act.daily.id] })).user.points, 3);

  const emptied = clean(await admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
  assert.deepEqual([emptied.users, emptied.stats.participants], [[], 0]);
  expectError(await online.client.get('/api/me'), 401, 'unauthenticated');
  const state = clean(await new Client(onLegacy({ now: NOW })).get('/api/state'));
  assert.deepEqual([state.leaderboard, state.feed], [[], []]);
  // People can join again, under the earlier member's name and email too.
  const again = clean(await new Client(onLegacy({ now: NOW })).post('/api/join', { name: LEGACY_MEMBER.name, email: LEGACY_MEMBER.email, pin: '0421' }), 201);
  assert.deepEqual([again.user.points, again.user.rank], [0, 1]);
});
