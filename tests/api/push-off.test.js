// A site without the VAPID secrets: push notifications are off, and quietly so. The
// state says so, turning them on is refused with a sentence a member can read, and the
// cron run does nothing. The organizer can still prepare the automatic notifications.
// This file has a server of its own (PUSH_OFF_URL), started without the keys.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MockPushService } from '../support/push-service.mjs';
import { Client, adminClient, at, expectError, expectOk } from './helpers.js';

const { PUSH_OFF_URL } = process.env;
if (!PUSH_OFF_URL) throw new Error('This file needs PUSH_OFF_URL. Run it with: npm run test:api');

const NOW = at('2026-12-10', '12:00');
const onServer = (options = {}) => ({ baseUrl: PUSH_OFF_URL, now: NOW, ...options });

test('the state says push is off, gives no key and announces no reminder (SPEC: off is false, null, [])', async () => {
  const state = expectOk(await new Client(onServer()).get('/api/state'));
  assert.deepEqual(state.push, { enabled: false, public_key: null, reminder_times: [] });
  // The default reminder is still there for the organizer to prepare; it is only not announced.
  const admin = await adminClient(onServer());
  const overview = expectOk(await admin.get('/api/admin/overview'));
  assert.deepEqual(overview.push.schedules.map((schedule) => [schedule.time, schedule.enabled]), [['19:00', true]]);
});

test('turning notifications on or sending a test is refused; turning them off is fine', async () => {
  const push = await MockPushService.start();
  try {
    const client = new Client(onServer());
    expectOk(await client.post('/api/join', { name: 'Offline Olga', email: `olga.${Date.now()}@example.com`, pin: '2468' }), 201);
    const device = push.newDevice();
    const refused = expectError(await client.put('/api/me/push', device.subscription), 503, 'push_not_configured');
    assert.equal(refused.message, "Notifications aren't set up on this site yet.");
    expectError(await client.post('/api/me/push/test', { endpoint: device.endpoint }), 503, 'push_not_configured');
    assert.deepEqual(expectOk(await client.request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint } })), { ok: true });
    assert.equal(push.received().length, 0);
  } finally {
    await push.stop();
  }
});

test('the organizer sees push is not set up, can edit the automatic notifications, and cannot send a message', async () => {
  const admin = await adminClient(onServer());
  const { push } = expectOk(await admin.get('/api/admin/overview'));
  assert.deepEqual([push.configured, push.members, push.devices, push.schedules.length, push.messages], [false, 0, 0, 1, []]);
  const [reminder] = push.schedules;
  const changed = expectOk(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, { time: '18:30' }));
  assert.equal(changed.push.schedules[0].time, '18:30');
  expectOk(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, { time: '19:00' }));
  expectError(await admin.post('/api/admin/push/messages', { message: 'Hello?' }), 503, 'push_not_configured');
});

test('the cron run does nothing at all', async () => {
  const run = expectOk(await new Client(onServer({ now: at('2026-12-10', '19:05') })).post('/api/test/tick', {}));
  assert.deepEqual(run, { ok: true, configured: false, attempted: 0, sent: 0, failed: 0, removed: 0, automatic: 0, messages: 0 });
});
