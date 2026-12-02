// The upgrade from version 1 of the schema to version 2 (profile photos), on a database
// like the live one on the day it is deployed (see version-one-database.js): members
// with PINs, check-ins of every tier, a session that is signed in, and the organizer's
// changes to the activities and the settings. The runner loads it into the database of
// a server of its own before the Worker touches it, so the requests below are the first
// ones it gets. Everything has to read exactly as before, apart from the new
// avatar_url: null; then the photos have to work. (tests/unit/schema.test.js checks
// the same upgrade row by row.)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { DEFAULT_SETTINGS } from '../../src/defaults.js';
import { Client, adminClient, expectError, expectOk } from './helpers.js';
import {
  ACTIVITIES, ADDED_ACTIVITY, DELETED_ACTIVITY, MEMBERS, NOW, RENAMED_ACTIVITY, SAVED_SETTINGS, SESSION_TOKEN,
} from './version-one-database.js';

const { VERSION_ONE_URL } = process.env;
if (!VERSION_ONE_URL) throw new Error('This file needs VERSION_ONE_URL. Run it with: npm run test:api');

const onServer = (options = {}) => ({ baseUrl: VERSION_ONE_URL, now: NOW, ...options });
const PHOTO = readFileSync(new URL('../fixtures/avatars/clean-256.jpg', import.meta.url));
const TIERS = ['daily', 'weekly', 'monthly'];
/** The activities as the API lists them: by tier, then in the organizer's order. */
const visibleActivities = ACTIVITIES
  .map(({ id, tier, label, points, sort }) => ({ id, tier, label, points, sort }))
  .sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.sort - b.sort || a.id - b.id);

// Sent together before anything else, so that they race to upgrade the database.
const firstStates = await Promise.all(Array.from({ length: 8 }, () => new Client(onServer()).get('/api/state')));
const signedIn = new Client(onServer());
signedIn.cookies.set('df_session', SESSION_TOKEN);

test('the first requests all succeed and agree, and the activities are the organizer\'s, not the defaults', () => {
  const states = firstStates.map((response) => expectOk(response));
  for (const state of states) {
    assert.deepEqual(state.activities, visibleActivities);
    assert.deepEqual({ ...state, server_time: null }, { ...states[0], server_time: null });
  }
  const [state] = states;
  assert.equal(state.activities.some((activity) => activity.id === DELETED_ACTIVITY.id || activity.label === DELETED_ACTIVITY.label), false);
  assert.equal(state.activities.find((activity) => activity.id === RENAMED_ACTIVITY.id).label, RENAMED_ACTIVITY.label);
  assert.equal(state.activities.find((activity) => activity.id === ADDED_ACTIVITY.id).label, ADDED_ACTIVITY.label);
});

test('the settings read as before: what the organizer saved, an emptied prize included, and the defaults elsewhere', () => {
  const { settings } = expectOk(firstStates[0]);
  for (const [key, value] of Object.entries(SAVED_SETTINGS)) assert.equal(settings[key], value, key);
  assert.equal(settings.prize_2, '');
  assert.equal(settings.prize_1, DEFAULT_SETTINGS.prize_1);
  assert.equal(settings.prize_3, DEFAULT_SETTINGS.prize_3);
  assert.equal(settings.title, DEFAULT_SETTINGS.title);
});

test('the leaderboard is the stored one, everyone without a photo', () => {
  const { leaderboard, stats } = expectOk(firstStates[0]);
  assert.deepEqual(
    leaderboard.map((row) => [row.rank, row.name, row.points, row.days, row.avatar_url]),
    [[1, 'Avery Stone', 17, 2, null], [2, 'Blake Rivers', 11, 2, null], [3, 'Casey Moreau', 9, 1, null],
      [4, 'Devon Park', 2, 1, null], [5, 'Emery Lane', 0, 0, null]],
  );
  assert.deepEqual(stats, { participants: MEMBERS.length, checkins_today: 3, total_activities: 24 });
});

test('a member signed in before the upgrade is still signed in, with their month as it was', async () => {
  const me = expectOk(await signedIn.get('/api/me'));
  assert.deepEqual(
    [me.user.name, me.user.email, me.user.points, me.user.days, me.user.streak, me.user.rank, me.user.avatar_url],
    ['Avery Stone', 'avery@example.com', 17, 2, 2, 1, null],
  );
  assert.deepEqual(Object.keys(me.checkins), Object.keys(MEMBERS[0].checkins));
  assert.deepEqual(me.checkins['2026-12-02'].activities, [...MEMBERS[0].checkins['2026-12-02']].sort((a, b) => a - b));
});

test('every member signs in with their old PIN and saves a check-in', async () => {
  for (const member of MEMBERS) {
    const client = new Client(onServer());
    expectError(await client.post('/api/login', { email: member.email, pin: '0000' }), 401, 'invalid_credentials');
    const me = expectOk(await client.post('/api/login', { email: member.email, pin: member.pin }));
    assert.deepEqual([me.user.name, me.user.avatar_url], [member.name, null]);
  }
  const blake = new Client(onServer());
  const before = expectOk(await blake.post('/api/login', { email: MEMBERS[1].email, pin: MEMBERS[1].pin })).user.points;
  const today = MEMBERS[1].checkins['2026-12-02'];
  const saved = expectOk(await blake.put('/api/checkins/2026-12-02', { activities: [...today, RENAMED_ACTIVITY.id] }));
  assert.deepEqual(saved.saved.ignored, [], 'the renamed activity was already on the day');
  const more = ACTIVITIES.find((activity) => activity.tier === 'daily' && !today.includes(activity.id));
  const added = expectOk(await blake.put('/api/checkins/2026-12-02', { activities: [...today, more.id] }));
  assert.equal(added.user.points, before + more.points);
});

test('photos work: a member adds one and it is served', async () => {
  const uploaded = expectOk(await signedIn.put('/api/me/avatar', { image: PHOTO.toString('base64') }));
  assert.equal(uploaded.user.avatar_url, '/api/avatars/1?v=1');
  const served = await new Client(onServer()).get('/api/avatars/1?v=1');
  assert.deepEqual([served.status, served.headers.get('Content-Type')], [200, 'image/jpeg']);
  assert.deepEqual(Buffer.from(served.body), PHOTO);
  const { leaderboard } = expectOk(await new Client(onServer()).get('/api/state'));
  assert.deepEqual(leaderboard.map((row) => row.avatar_url), ['/api/avatars/1?v=1', null, null, null, null]);
});

test('the organizer signs in and sees everyone, the activities and the settings as they were', async () => {
  const admin = await adminClient(onServer());
  const overview = expectOk(await admin.get('/api/admin/overview'));
  const listed = (user) => [user.name, user.email, user.avatar_url];
  assert.deepEqual(
    overview.users.map(listed).sort(),
    MEMBERS.map((member, index) => [member.name, member.email, index === 0 ? '/api/avatars/1?v=1' : null]).sort(),
  );
  assert.deepEqual(overview.activities.map(({ id, tier, label, points, sort }) => ({ id, tier, label, points, sort })), visibleActivities);
  for (const [key, value] of Object.entries(SAVED_SETTINGS)) assert.equal(overview.settings[key], value, key);
  expectOk(await admin.delete('/api/admin/users/1/avatar'));
  assert.equal(expectOk(await signedIn.get('/api/me')).user.avatar_url, null);
});
