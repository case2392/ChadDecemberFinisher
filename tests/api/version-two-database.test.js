// The upgrade from version 2 of the schema to version 3 (push notifications), on a
// database like the live one on the day it is deployed (see version-two-database.js):
// members with PINs and photos, three days of check-ins, two members signed in, and
// the organizer's changes. The runner loads it into the database of a server of its
// own, with the test VAPID keys, before the Worker touches it, so the requests below
// are the first ones it gets. Everything has to read exactly as before, apart from the
// new push fields; there has to be exactly one automatic notification, the default
// evening reminder; and then notifications have to work. (tests/unit/schema.test.js
// checks the same upgrade row by row, cold starts and a deleted reminder included.)

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import { TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';
import { MockPushService } from '../support/push-service.mjs';
import { Client, adminClient, at, expectError, expectOk } from './helpers.js';
import { SAVED_SETTINGS, SESSION_TOKEN } from './version-one-database.js';
import { MEMBERS, NOW, PHOTO, SECOND_SESSION_TOKEN, TODAY, TODAYS_CHECKINS } from './version-two-database.js';

const { VERSION_TWO_URL } = process.env;
if (!VERSION_TWO_URL) throw new Error('This file needs VERSION_TWO_URL. Run it with: npm run test:api');

const onServer = (options = {}) => ({ baseUrl: VERSION_TWO_URL, now: NOW, ...options });

// Sent together before anything else, so that they race to upgrade the database.
const firstStates = await Promise.all(Array.from({ length: 8 }, () => new Client(onServer()).get('/api/state')));

const signedIn = (token) => {
  const client = new Client(onServer());
  client.cookies.set('df_session', token);
  return client;
};
const avery = signedIn(SESSION_TOKEN);
const blake = signedIn(SECOND_SESSION_TOKEN);

let push;
before(async () => {
  push = await MockPushService.start();
});
after(async () => {
  await push?.stop();
});

test('the first requests all succeed and agree, and push is on with the one default reminder time', () => {
  const states = firstStates.map((response) => expectOk(response));
  for (const state of states) assert.deepEqual({ ...state, server_time: null }, { ...states[0], server_time: null });
  assert.deepEqual(states[0].push, { enabled: true, public_key: TEST_VAPID_PUBLIC_KEY, reminder_times: ['19:00'] });
});

test('the standings, the photos and the settings read as before', async () => {
  const { leaderboard, stats, settings } = expectOk(firstStates[0]);
  assert.deepEqual(
    leaderboard.map((row) => [row.rank, row.name, row.points, row.days, row.streak, row.logged_today, row.avatar_url]),
    [
      [1, 'Avery Stone', 23, 3, 3, true, '/api/avatars/1?v=2'],
      [2, 'Blake Rivers', 16, 3, 3, true, null],
      [3, 'Casey Moreau', 9, 1, 1, false, null],
      [4, 'Devon Park', 2, 1, 0, false, null],
      [5, 'Emery Lane', 0, 0, 0, false, null],
    ],
  );
  assert.deepEqual(stats, { participants: 5, checkins_today: 2, total_activities: 33 });
  for (const [key, value] of Object.entries(SAVED_SETTINGS)) assert.equal(settings[key], value, key);

  const photo = await new Client(onServer()).get('/api/avatars/1?v=2');
  assert.deepEqual([photo.status, photo.headers.get('Content-Type')], [200, 'image/jpeg']);
  assert.deepEqual(Buffer.from(photo.body), PHOTO);
  expectError(await new Client(onServer()).get('/api/avatars/3'), 404, 'not_found');
});

test('both members signed in before the upgrade are still signed in, with their days as they were', async () => {
  const me = expectOk(await avery.get('/api/me'));
  assert.deepEqual([me.user.name, me.user.points, me.user.avatar_url], ['Avery Stone', 23, '/api/avatars/1?v=2']);
  assert.deepEqual(me.checkins[TODAY].activities, [...TODAYS_CHECKINS[1]].sort((a, b) => a - b));
  const other = expectOk(await blake.get('/api/me'));
  assert.deepEqual([other.user.name, other.user.points, Object.keys(other.checkins).length], ['Blake Rivers', 16, 3]);
});

test('the organizer sees one automatic notification, the default reminder, and nobody with notifications yet', async () => {
  const admin = await adminClient(onServer());
  const overview = expectOk(await admin.get('/api/admin/overview'));
  assert.deepEqual(overview.push.schedules.map(({ id, ...rest }) => rest), [{ ...DEFAULT_PUSH_SCHEDULE, enabled: true, sent_today: 0 }]);
  assert.deepEqual([overview.push.configured, overview.push.members, overview.push.devices, overview.push.messages], [true, 0, 0, []]);
  assert.deepEqual(overview.users.map((user) => user.push_devices), [0, 0, 0, 0, 0]);
  assert.deepEqual(overview.users.map((user) => user.name).sort(), MEMBERS.map((member) => member.name).sort());
});

test('notifications work: the evening reminder reaches the member who has not checked in, and only them', async () => {
  const casey = new Client(onServer());
  expectOk(await casey.post('/api/login', { email: MEMBERS[2].email, pin: MEMBERS[2].pin }));
  const caseyDevice = push.newDevice();
  const averyDevice = push.newDevice();
  expectOk(await casey.put('/api/me/push', caseyDevice.subscription));
  expectOk(await avery.put('/api/me/push', averyDevice.subscription));
  expectOk(await avery.post('/api/me/push/test', { endpoint: averyDevice.endpoint }));

  const run = expectOk(await new Client(onServer({ now: at(TODAY, '19:05') })).post('/api/test/tick', {}));
  assert.deepEqual([run.attempted, run.sent], [1, 1]);
  assert.deepEqual(push.notifications(caseyDevice).map((notification) => notification.body), [
    "Casey, you haven't checked in today. Tap to log your activities.",
  ]);
  assert.deepEqual(push.notifications(averyDevice).map((notification) => notification.tag), ['test'], 'she checked in today');
  assert.deepEqual(push.problems(), []);
});

test('every member signs in with their old PIN and saves a check-in', async () => {
  for (const member of MEMBERS) {
    const client = new Client(onServer({ now: at(TODAY, '20:00') }));
    const me = expectOk(await client.post('/api/login', { email: member.email, pin: member.pin }));
    assert.equal(me.user.name, member.name);
  }
  const devon = new Client(onServer({ now: at(TODAY, '20:00') }));
  const before = expectOk(await devon.post('/api/login', { email: MEMBERS[3].email, pin: MEMBERS[3].pin })).user;
  const { activities } = expectOk(await devon.get('/api/state'));
  const saved = expectOk(await devon.put(`/api/checkins/${TODAY}`, { activities: [activities[0].id] }));
  assert.equal(saved.user.points, before.points + activities[0].points);
  assert.equal(saved.user.days, before.days + 1);
});

test('the organizer can delete the default reminder, and it is gone', async () => {
  const admin = await adminClient(onServer());
  const [reminder] = expectOk(await admin.get('/api/admin/overview')).push.schedules;
  assert.deepEqual(expectOk(await admin.delete(`/api/admin/push/schedules/${reminder.id}`)).push.schedules, []);
  assert.deepEqual(expectOk(await new Client(onServer()).get('/api/state')).push.reminder_times, []);
});
