// Push notifications, the routes: what /api/state says, a member turning notifications
// on and off for a device, the test notification, the organizer's automatic
// notifications and one-time messages, and the rules on all of them. The devices are
// the stand-in push service's (tests/support/push-service.mjs); nothing here reaches a
// real one. What the cron run sends is in push-delivery.test.js.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import { TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';
import { MockPushService } from '../support/push-service.mjs';
import {
  Client, addMinutes, at, expectError, expectOk, getState, joinParticipant, keysIn, useTestChallenge,
} from './helpers.js';

const challenge = useTestChallenge();
const NOW = at('2026-12-10', '12:00');
let push;

before(async () => {
  push = await MockPushService.start();
});
after(async () => {
  await push?.stop();
});

const overview = async () => expectOk(await challenge.admin.get('/api/admin/overview'));
const devicesOf = async (id) => (await overview()).users.find((user) => user.id === id).push_devices;

describe('what the state says about notifications', () => {
  test('push is on, with the public key to subscribe with and the reminder times', async () => {
    const state = await getState(NOW);
    assert.deepEqual(state.push, { enabled: true, public_key: TEST_VAPID_PUBLIC_KEY, reminder_times: ['19:00'] });
  });

  test('the reminder times are the enabled reminders for members who have not checked in, earliest first', async () => {
    const admin = challenge.admin;
    const created = [
      { time: '06:30', message: 'Early, {first_name}.', audience: 'not_checked_in' },
      { time: '05:00', message: 'Switched off.', audience: 'not_checked_in', enabled: false },
      { time: '08:00', message: 'For everyone.', audience: 'everyone' },
      { time: '19:00', message: 'A second one at the same time.', audience: 'not_checked_in' },
    ];
    for (const schedule of created) expectOk(await admin.post('/api/admin/push/schedules', schedule));
    assert.deepEqual((await getState(NOW)).push.reminder_times, ['06:30', '19:00']);
    for (const schedule of (await overview()).push.schedules) {
      if (schedule.message !== DEFAULT_PUSH_SCHEDULE.message) expectOk(await admin.delete(`/api/admin/push/schedules/${schedule.id}`));
    }
    assert.deepEqual((await getState(NOW)).push.reminder_times, ['19:00']);
  });
});

describe('turning notifications on for a device', () => {
  test('needs a signed-in member', async () => {
    const device = push.newDevice();
    expectError(await new Client({ now: NOW }).put('/api/me/push', device.subscription), 401, 'unauthenticated');
    expectError(await new Client({ now: NOW }).request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint } }), 401, 'unauthenticated');
    expectError(await new Client({ now: NOW }).post('/api/me/push/test', { endpoint: device.endpoint }), 401, 'unauthenticated');
  });

  test('stores the subscription once, however often it is sent', async () => {
    const member = await joinParticipant({ label: 'Subscriber', now: NOW });
    const device = push.newDevice();
    assert.deepEqual(expectOk(await member.client.put('/api/me/push', device.subscription)), { ok: true });
    assert.deepEqual(expectOk(await member.client.put('/api/me/push', device.subscription)), { ok: true });
    assert.equal(await devicesOf(member.id), 1);
    const { push: summary } = await overview();
    assert.deepEqual([summary.configured, summary.members, summary.devices], [true, 1, 1]);
  });

  test('refuses an endpoint that is not a push service, naming the field, and never contacts it', async () => {
    const member = await joinParticipant({ label: 'Forger', now: NOW });
    const { keys } = push.newDevice().subscription;
    const endpoints = [
      'https://evil.example/push',
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com@evil.example/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com:8443/x',
      'https://[::1]/x',
      'https://127.0.0.1/x',
      'http://localhost:8787/api/admin/reset',
      'http://169.254.169.254/latest/meta-data/',
      `http://127.0.0.1/push/no-port`,
      `${push.origin.replace('127.0.0.1', '127.0.0.2')}/push/x`,
      'file:///etc/passwd',
      'javascript:alert(1)',
      `https://fcm.googleapis.com/${'x'.repeat(2100)}`,
    ];
    for (const endpoint of endpoints) {
      const error = expectError(await member.client.put('/api/me/push', { endpoint, keys }), 400, 'bad_request');
      assert.equal(error.field, 'endpoint', endpoint);
    }
    assert.equal(await devicesOf(member.id), 0);
  });

  test('refuses keys that are missing or damaged, and fields it does not know', async () => {
    const member = await joinParticipant({ label: 'Damaged', now: NOW });
    const { endpoint, keys } = push.newDevice().subscription;
    const offCurve = Buffer.from(keys.p256dh, 'base64url');
    offCurve[64] ^= 1;
    const cases = [
      [{}, 'endpoint'],
      [{ endpoint }, 'keys'],
      [{ endpoint, keys: { auth: keys.auth } }, 'keys.p256dh'],
      [{ endpoint, keys: { p256dh: keys.p256dh } }, 'keys.auth'],
      [{ endpoint, keys: { ...keys, p256dh: offCurve.toString('base64url') } }, 'keys.p256dh'],
      [{ endpoint, keys: { ...keys, p256dh: keys.p256dh.slice(0, 40) } }, 'keys.p256dh'],
      [{ endpoint, keys: { ...keys, auth: 'short' } }, 'keys.auth'],
      [{ endpoint, keys, extra: true }, 'extra'],
    ];
    for (const [body, field] of cases) {
      assert.equal(expectError(await member.client.put('/api/me/push', body), 400, 'bad_request').field, field, JSON.stringify(body));
    }
    assert.equal(await devicesOf(member.id), 0);
  });

  test('a device signed in to another account moves to that member', async () => {
    const first = await joinParticipant({ label: 'First Owner', now: NOW });
    const second = await joinParticipant({ label: 'Second Owner', now: NOW });
    const device = push.newDevice();
    expectOk(await first.client.put('/api/me/push', device.subscription));
    expectOk(await second.client.put('/api/me/push', device.subscription));
    assert.deepEqual([await devicesOf(first.id), await devicesOf(second.id)], [0, 1]);
    expectError(await first.client.post('/api/me/push/test', { endpoint: device.endpoint }), 404, 'not_found');
  });

  test('a member keeps ten devices at most; the one that has had notifications on longest goes', async () => {
    const member = await joinParticipant({ label: 'Gadgets', now: NOW });
    const devices = Array.from({ length: 11 }, () => push.newDevice());
    for (const [index, device] of devices.entries()) {
      expectOk(await member.client.put('/api/me/push', device.subscription, { now: addMinutes(NOW, index) }));
    }
    assert.equal(await devicesOf(member.id), 10);
    expectError(await member.client.post('/api/me/push/test', { endpoint: devices[0].endpoint }), 404, 'not_found');
    expectOk(await member.client.post('/api/me/push/test', { endpoint: devices[1].endpoint }));
  });

  test('turning it off removes only the member\'s own device, and saying it twice is fine', async () => {
    const owner = await joinParticipant({ label: 'Owner', now: NOW });
    const other = await joinParticipant({ label: 'Other', now: NOW });
    const device = push.newDevice();
    expectOk(await owner.client.put('/api/me/push', device.subscription));
    const unsubscribe = (client) => client.request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint } });
    assert.deepEqual(expectOk(await unsubscribe(other.client)), { ok: true }, 'the same answer, and nothing removed');
    assert.equal(await devicesOf(owner.id), 1);
    expectOk(await unsubscribe(owner.client));
    expectOk(await unsubscribe(owner.client));
    assert.equal(await devicesOf(owner.id), 0);
    assert.equal(expectError(await owner.client.request('DELETE', '/api/me/push', { json: {} }), 400, 'bad_request').field, 'endpoint');
    assert.equal(expectError(await owner.client.request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint, x: 1 } }), 400, 'bad_request').field, 'x');
  });

  test('turning on is limited to 60 times an hour from one network', async () => {
    const member = await joinParticipant({ label: 'Hammer', now: NOW });
    const device = push.newDevice();
    for (let attempt = 0; attempt < 60; attempt++) expectOk(await member.client.put('/api/me/push', device.subscription));
    const error = expectError(await member.client.put('/api/me/push', device.subscription), 429, 'rate_limited');
    assert.match(error.message, /minute/);
  });
});

describe('the test notification', () => {
  test('reaches the device, readable, and names the reminder time', async () => {
    const member = await joinParticipant({ label: 'Tester', now: NOW });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription));
    assert.deepEqual(expectOk(await member.client.post('/api/me/push/test', { endpoint: device.endpoint })), { ok: true, sent: true });
    const [received] = push.received({ device });
    assert.deepEqual(received.notification, {
      title: 'December Finisher',
      body: "Notifications are on. You'll get a reminder at 7:00 PM on days you haven't checked in.",
      url: '/',
      tag: 'test',
    });
    assert.deepEqual([received.ttl, received.urgency, received.topic, received.problems], [3600, 'high', null, []]);
    assert.equal(received.claims.sub, 'https://decemberfinisher.com');
  });

  test('is refused for a device the member has not turned on', async () => {
    const member = await joinParticipant({ label: 'Stranger', now: NOW });
    expectError(await member.client.post('/api/me/push/test', { endpoint: push.newDevice().endpoint }), 404, 'not_found');
    assert.equal(expectError(await member.client.post('/api/me/push/test', {}), 400, 'bad_request').field, 'endpoint');
  });

  test('a device its push service no longer knows is forgotten; a push service that fails says so', async () => {
    const member = await joinParticipant({ label: 'Gone', now: NOW });
    const gone = push.newDevice({ status: 410 });
    const failing = push.newDevice({ status: 500 });
    for (const device of [gone, failing]) expectOk(await member.client.put('/api/me/push', device.subscription));
    expectError(await member.client.post('/api/me/push/test', { endpoint: gone.endpoint }), 410, 'push_gone');
    expectError(await member.client.post('/api/me/push/test', { endpoint: failing.endpoint }), 502, 'push_failed');
    assert.equal(await devicesOf(member.id), 1, 'the gone one is removed, the failing one kept');
  });

  test('is limited to 10 an hour from one network', async () => {
    const member = await joinParticipant({ label: 'Impatient', now: NOW });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription));
    for (let attempt = 0; attempt < 10; attempt++) expectOk(await member.client.post('/api/me/push/test', { endpoint: device.endpoint }));
    expectError(await member.client.post('/api/me/push/test', { endpoint: device.endpoint }), 429, 'rate_limited');
    assert.equal(push.received({ device }).length, 10);
  });
});

describe('the organizer\'s automatic notifications', () => {
  const schedules = async () => (await overview()).push.schedules;

  test('a fresh database has the evening reminder, and the organizer can add, change and delete them', async () => {
    const admin = challenge.admin;
    assert.deepEqual((await schedules()).map(({ id, ...rest }) => rest), [
      { ...DEFAULT_PUSH_SCHEDULE, enabled: true, sent_today: 0 },
    ]);
    const added = expectOk(await admin.post('/api/admin/push/schedules', {
      time: '08:15', message: 'Good morning, {first_name}!', audience: 'everyone', enabled: false,
    }));
    const morning = added.push.schedules[0];
    assert.deepEqual({ ...morning, id: null }, {
      id: null, time: '08:15', message: 'Good morning, {first_name}!', audience: 'everyone', enabled: false, sent_today: 0,
    });
    const changed = expectOk(await admin.patch(`/api/admin/push/schedules/${morning.id}`, {
      time: '09:45', message: 'Rise and shine.', audience: 'not_checked_in', enabled: true,
    }));
    assert.deepEqual(changed.push.schedules.map((schedule) => schedule.time), ['09:45', '19:00'], 'in the order of their times');
    assert.deepEqual(changed.push.schedules[0], { ...morning, time: '09:45', message: 'Rise and shine.', audience: 'not_checked_in', enabled: true });
    const deleted = expectOk(await admin.delete(`/api/admin/push/schedules/${morning.id}`));
    assert.equal(deleted.push.schedules.length, 1);
    expectError(await admin.delete(`/api/admin/push/schedules/${morning.id}`), 404, 'not_found');
    expectError(await admin.patch(`/api/admin/push/schedules/${morning.id}`, { enabled: false }), 404, 'not_found');
  });

  test('refuses a time outside 05:00 to 23:00 or off the quarter hour, and a message that is empty, too long or on several lines', async () => {
    const admin = challenge.admin;
    const valid = { time: '19:30', message: 'Hello.', audience: 'everyone' };
    const cases = [
      [{ ...valid, time: '04:45' }, 'time'], [{ ...valid, time: '23:15' }, 'time'], [{ ...valid, time: '19:10' }, 'time'],
      [{ ...valid, time: '7:00' }, 'time'], [{ ...valid, time: 1900 }, 'time'], [{ ...valid, time: undefined }, 'time'],
      [{ ...valid, message: '' }, 'message'], [{ ...valid, message: '   ' }, 'message'], [{ ...valid, message: 'x'.repeat(161) }, 'message'],
      [{ ...valid, message: 7 }, 'message'], [{ ...valid, message: 'x'.repeat(150) + '\u0007' }, 'message'],
      [{ ...valid, message: 'Leaders: {top_3} Again: {top_3}' }, 'message'],
      [{ ...valid, audience: 'admins' }, 'audience'], [{ ...valid, audience: undefined }, 'audience'],
      [{ ...valid, enabled: 'yes' }, 'enabled'], [{ ...valid, sent_today: 3 }, 'sent_today'],
    ];
    for (const [body, field] of cases) {
      const error = expectError(await admin.post('/api/admin/push/schedules', body), 400, 'bad_request');
      assert.equal(error.field, field, JSON.stringify(body));
    }
    const [reminder] = await schedules();
    assert.equal(expectError(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, {}), 400, 'bad_request').field, undefined);
    assert.equal(expectError(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, { time: '23:30' }), 400, 'bad_request').field, 'time');
    // A notification is one line: line breaks become spaces, as in a name.
    const flattened = expectOk(await admin.post('/api/admin/push/schedules', { ...valid, message: 'Two\nlines.' }));
    const twoLines = flattened.push.schedules.find((schedule) => schedule.time === '19:30');
    assert.equal(twoLines.message, 'Two lines.');
    expectOk(await admin.delete(`/api/admin/push/schedules/${twoLines.id}`));
    for (const time of ['05:00', '23:00']) {
      const body = expectOk(await admin.post('/api/admin/push/schedules', { ...valid, time, message: 'x'.repeat(160) }));
      const created = body.push.schedules.find((schedule) => schedule.time === time);
      expectOk(await admin.delete(`/api/admin/push/schedules/${created.id}`));
    }
  });

  test('keeps ten at most', async () => {
    const admin = challenge.admin;
    for (let index = 1; index < 10; index++) {
      expectOk(await admin.post('/api/admin/push/schedules', { time: `${String(5 + index).padStart(2, '0')}:00`, message: `Number ${index}.`, audience: 'everyone' }));
    }
    assert.equal((await schedules()).length, 10);
    const error = expectError(await admin.post('/api/admin/push/schedules', { time: '22:00', message: 'One too many.', audience: 'everyone' }), 409, 'conflict');
    assert.match(error.message, /at most 10/);
    for (const schedule of await schedules()) {
      if (schedule.message !== DEFAULT_PUSH_SCHEDULE.message) expectOk(await admin.delete(`/api/admin/push/schedules/${schedule.id}`));
    }
  });
});

describe('one-time messages', () => {
  test('need someone to send to, and a message like an automatic one', async () => {
    const admin = challenge.admin;
    expectOk(await admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
    const error = expectError(await admin.post('/api/admin/push/messages', { message: 'Anyone there?' }), 409, 'conflict');
    assert.match(error.message, /Nobody has notifications on/);
    for (const [body, field] of [
      [{}, 'message'], [{ message: '' }, 'message'], [{ message: 'x'.repeat(161) }, 'message'], [{ message: 'Hi.', to: 'all' }, 'to'],
      [{ message: '{top_3} {top_3}' }, 'message'],
    ]) {
      assert.equal(expectError(await admin.post('/api/admin/push/messages', body), 400, 'bad_request').field, field);
    }
  });

  test('go to every device straight away and show in the overview; 20 a day at most', async () => {
    const admin = challenge.admin;
    const member = await joinParticipant({ label: 'Reader', now: NOW });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription));
    const sent = expectOk(await admin.post('/api/admin/push/messages', { message: 'Big day tomorrow, {first_name}!' }));
    const [message] = sent.push.messages;
    assert.deepEqual({ ...message, id: null, created_at: null }, {
      id: null, body: 'Big day tomorrow, {first_name}!', created_at: null, total: 1, sent: 0, failed: 0, pending: 1,
    });
    // Sent after the answer, by the same request.
    const deadline = Date.now() + 10_000;
    while (push.notifications(device).length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(push.notifications(device), [{
      title: 'December Finisher', body: `Big day tomorrow, ${member.name.split(' ')[0]}!`, url: '/', tag: `message-${message.id}`,
    }]);
    const [after1] = (await overview()).push.messages;
    assert.deepEqual([after1.sent, after1.failed, after1.pending], [1, 0, 0]);

    for (let count = 2; count <= 20; count++) expectOk(await admin.post('/api/admin/push/messages', { message: `Message ${count}.` }));
    expectError(await admin.post('/api/admin/push/messages', { message: 'One too many.' }), 429, 'rate_limited');
    assert.equal((await overview()).push.messages.length, 5, 'the overview lists the five newest');
  });
});

describe('what never leaves the server', () => {
  test('no payload or export carries an endpoint or a key', async () => {
    const admin = challenge.admin;
    const member = await joinParticipant({ label: 'Private', now: NOW });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription));
    const secrets = [device.endpoint, device.subscription.keys.p256dh, device.subscription.keys.auth, device.id];

    const payloads = [
      await member.client.get('/api/state'),
      await member.client.get('/api/me'),
      await member.client.get(`/api/users/${member.id}`),
      await admin.get('/api/admin/overview'),
      await admin.get(`/api/admin/users/${member.id}/checkins`),
      await admin.put(`/api/admin/users/${member.id}/checkins/2026-12-10`, { activities: [] }),
      await admin.get('/api/admin/export?type=leaderboard'),
      await admin.get('/api/admin/export?type=checkins'),
      await admin.get('/api/admin/export?type=daily'),
    ];
    for (const response of payloads) {
      assert.equal(response.status, 200);
      const text = response.body instanceof Uint8Array ? Buffer.from(response.body).toString('utf8') : JSON.stringify(response.body);
      for (const secret of secrets) assert.equal(text.includes(secret), false, `${secret} in a payload`);
      if (!(response.body instanceof Uint8Array)) {
        for (const key of ['endpoint', 'p256dh', 'auth', 'keys']) assert.equal(keysIn(response.body).has(key), false, key);
      }
    }
  });
});
