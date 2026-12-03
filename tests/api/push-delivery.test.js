// Push notifications, what the cron run sends: automatic notifications on the days and
// at the times they are due, to the members they are for, each at most once a day to
// each device; one-time messages to the devices there when they were written; and
// what happens to devices whose push service turns pushes away; and {top_3}, the
// standings at the moment of sending, in the overview as they are now and never in the
// public state. The runs are made with
// POST /api/test/tick at the test clock's time, and once with the Worker's real cron
// handler (GET /__scheduled). Every push goes to the stand-in push service
// (tests/support/push-service.mjs), which checks it and reads it as the phone would.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import { MockPushService } from '../support/push-service.mjs';
import { Client, addMinutes, at, expectError, expectOk, keysIn, useTestChallenge } from './helpers.js';

const challenge = useTestChallenge();
let push;
before(async () => {
  push = await MockPushService.start();
});
after(async () => {
  await push?.stop();
});

const runTag = Math.random().toString(36).slice(2, 7);
const REMINDER = (name) => `${name}, you haven't checked in today. Tap to log your activities.`;

/** One cron run at `now`. */
async function tick(now, body = {}) {
  return expectOk(await new Client({ now }).post('/api/test/tick', body));
}

const overview = async () => expectOk(await challenge.admin.get('/api/admin/overview'));

/** A member with exactly this display name, joined at `now`. */
async function join(name, now) {
  const client = new Client({ now });
  const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${runTag}@example.com`;
  const me = expectOk(await client.post('/api/join', { name, email, pin: '2468' }), 201);
  return { client, id: me.user.id, name };
}

/** A new device of `member`'s with notifications on from `now`. */
async function subscribe(member, now, options) {
  const device = push.newDevice(options);
  expectOk(await member.client.put('/api/me/push', device.subscription, { now }));
  return device;
}

const bodies = (device) => push.notifications(device).map((notification) => notification.body);

/** Asks `read` until `done` holds for what it returns (ten seconds at most), and returns that. */
async function eventually(read, done) {
  const deadline = Date.now() + 10_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
}

const newestMessage = async () => (await overview()).push.messages[0];

async function checkIn(member, date, now) {
  const { activities } = expectOk(await member.client.get('/api/state', { now }));
  expectOk(await member.client.put(`/api/checkins/${date}`, { activities: [activities[0].id] }, { now }));
}

/**
 * No members, devices or messages; the default reminder only, switched on and not sent
 * today; the stand-in push service with nothing received. Returns the reminder.
 */
async function startOver() {
  const admin = challenge.admin;
  const { push: summary } = expectOk(await admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
  for (const schedule of summary.schedules) expectOk(await admin.delete(`/api/admin/push/schedules/${schedule.id}`));
  const created = expectOk(await admin.post('/api/admin/push/schedules', DEFAULT_PUSH_SCHEDULE));
  push.reset();
  return created.push.schedules[0];
}

async function addSchedule(schedule) {
  const body = expectOk(await challenge.admin.post('/api/admin/push/schedules', schedule));
  return body.push.schedules.find((entry) => entry.time === schedule.time && entry.message === schedule.message);
}

describe('only on check-in days', () => {
  test('nothing before check-ins open on the first day, every day after, and nothing after the last day', async () => {
    const reminder = await startOver();
    const early = await addSchedule({ time: '07:00', message: 'Up early, {first_name}?', audience: 'everyone' });
    const member = await join('Dawn Early', at('2026-11-30', '12:00'));
    const device = await subscribe(member, at('2026-11-30', '12:00'));

    assert.equal((await tick(at('2026-11-30', '19:30'))).attempted, 0, 'the day before');
    assert.equal((await tick(at('2026-12-01', '07:30'))).attempted, 0, 'day 1: check-ins open at 08:00');
    assert.equal((await tick(at('2026-12-01', '19:05'))).sent, 1, 'day 1, after they open');
    assert.equal((await tick(at('2026-12-02', '07:30'))).sent, 1, 'day 2');
    assert.deepEqual(push.notifications(device).map((notification) => notification.tag), [`auto-${reminder.id}`, `auto-${early.id}`]);
    assert.deepEqual(bodies(device)[1], 'Up early, Dawn?');
    assert.deepEqual(push.problems(), []);
  });
});

describe('the reminder and an announcement for everyone, on one evening', () => {
  const DAY = '2026-12-10';
  let reminder;
  let evening;
  let sam;
  let ana;
  let cher;
  let odd;
  let late;
  const devices = {};

  before(async () => {
    reminder = await startOver();
    evening = await addSchedule({ time: '20:00', message: 'Evening, {first_name}. Big day tomorrow.', audience: 'everyone' });
    const noon = at(DAY, '12:00');
    sam = await join('Sam Lee', noon);
    ana = await join('Ana Ruiz', noon);
    cher = await join('Cher', noon);
    odd = await join("$& O'Neil", noon);
    late = await join('Late Larry', noon);
    for (const member of [sam, ana, cher, odd]) devices[member.name] = await subscribe(member, noon);
    await checkIn(ana, DAY, at(DAY, '17:00'));
  });

  test('nothing is sent before its time', async () => {
    assert.equal((await tick(at(DAY, '18:59'))).attempted, 0);
    assert.equal(push.received().length, 0);
  });

  test('at its time the reminder goes to the members who have not checked in, with their first names', async () => {
    const run = await tick(at(DAY, '19:00'));
    assert.deepEqual([run.attempted, run.sent, run.automatic], [3, 3, 3]);
    assert.deepEqual(push.notifications(devices['Sam Lee']), [
      { title: 'December Finisher', body: REMINDER('Sam'), url: '/#today', tag: `auto-${reminder.id}` },
    ]);
    assert.deepEqual(bodies(devices.Cher), [REMINDER('Cher')], 'a one-word name');
    assert.deepEqual(bodies(devices["$& O'Neil"]), [REMINDER('$&')], 'an odd name, as it is written');
    assert.deepEqual(bodies(devices['Ana Ruiz']), [], 'she checked in');
    const [received] = push.received({ device: devices['Sam Lee'] });
    assert.deepEqual([received.ttl, received.urgency, received.topic], [4 * 3600, 'high', `auto-${reminder.id}`]);
    assert.deepEqual(push.problems(), []);
  });

  test('runs that come later, or several at once, send it to nobody twice', async () => {
    const runs = await Promise.all([1, 2, 3].map((minute) => tick(at(DAY, `19:0${minute}`))));
    assert.deepEqual(runs.map((run) => run.attempted), [0, 0, 0]);
    assert.equal((await tick(at(DAY, '19:45'))).attempted, 0);
    assert.equal(push.received().length, 3);
  });

  test('a device turned on after its time waits for tomorrow; one turned on before the next gets that one', async () => {
    devices['Late Larry'] = await subscribe(late, at(DAY, '19:30'));
    assert.equal((await tick(at(DAY, '19:31'))).attempted, 0);
    const run = await tick(at(DAY, '20:00'));
    assert.equal(run.sent, 5, 'the announcement is for everyone, checked in or not');
    assert.deepEqual(bodies(devices['Late Larry']), ['Evening, Late. Big day tomorrow.']);
    assert.deepEqual(bodies(devices['Ana Ruiz']), ['Evening, Ana. Big day tomorrow.']);
    assert.equal(push.notifications(devices['Ana Ruiz'])[0].url, '/');
    const sentToday = Object.fromEntries((await overview()).push.schedules.map((schedule) => [schedule.time, schedule.sent_today]));
    assert.deepEqual(sentToday, { '19:00': 3, '20:00': 5 });
  });

  test('changing a notification sends it again to nobody who has had it today', async () => {
    const admin = challenge.admin;
    expectOk(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, { message: 'New words, {first_name}.' }));
    assert.equal((await tick(at(DAY, '20:30'))).attempted, 0);
    // A later time is due again today, but only for the device that has not had it.
    expectOk(await admin.patch(`/api/admin/push/schedules/${reminder.id}`, { time: '20:15' }));
    const run = await tick(at(DAY, '20:31'));
    assert.equal(run.sent, 1);
    assert.deepEqual(bodies(devices['Late Larry']), ['Evening, Late. Big day tomorrow.', 'New words, Late.']);
    assert.equal(bodies(devices['Sam Lee']).length, 2);
  });

  test('the next day: a switched-off notification is not sent, and a deleted one never again', async () => {
    const admin = challenge.admin;
    expectOk(await admin.patch(`/api/admin/push/schedules/${evening.id}`, { enabled: false }));
    const run = await tick(at('2026-12-11', '20:20'));
    assert.equal(run.sent, 5, 'the reminder, to everyone: nobody has checked in yet today');
    assert.equal(push.received().filter((pushed) => pushed.notification.tag === `auto-${evening.id}`).length, 5, 'only yesterday\'s');
    for (const id of [reminder.id, evening.id]) expectOk(await admin.delete(`/api/admin/push/schedules/${id}`));
    assert.equal((await tick(at('2026-12-12', '20:20'))).attempted, 0);
    assert.deepEqual(push.problems(), []);
  });
});

describe('devices whose push service turns pushes away', () => {
  test('one that is gone (404 or 410) is forgotten at once', async () => {
    await startOver();
    const member = await join('Gone Gary', at('2026-12-13', '12:00'));
    await subscribe(member, at('2026-12-13', '12:00'), { status: 410 });
    await subscribe(member, at('2026-12-13', '12:00'), { status: 404 });
    const kept = await subscribe(member, at('2026-12-13', '12:00'));
    const run = await tick(at('2026-12-13', '19:05'));
    assert.deepEqual([run.attempted, run.sent, run.failed, run.removed], [3, 1, 2, 2]);
    const { push: summary } = await overview();
    assert.deepEqual([summary.members, summary.devices], [1, 1]);
    assert.equal(bodies(kept).length, 1);
  });

  test('one that fails five days in a row is forgotten; one that recovers in between is kept', async () => {
    await startOver();
    const member = await join('Flaky Fran', at('2026-12-13', '12:00'));
    const failing = await subscribe(member, at('2026-12-13', '12:00'), { status: 500 });
    const recovering = await subscribe(member, at('2026-12-13', '12:00'), { status: 429 });
    const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'];
    const removed = [];
    for (const [index, day] of days.entries()) {
      if (index === 3) push.respondWith(201, recovering);
      if (index === 4) push.respondWith(429, recovering);
      const run = await tick(at(day, '19:05'));
      removed.push(run.removed);
      assert.equal((await tick(at(day, '19:06'))).attempted, 0, 'never again the same day');
    }
    assert.deepEqual(removed, [0, 0, 0, 0, 1, 0]);
    assert.equal(push.received({ device: failing }).length, 5);
    assert.equal(push.received({ device: recovering }).length, 6);
    assert.equal((await overview()).push.devices, 1);
  });
});

describe('one-time messages', () => {
  test('reach every device there when they were written, a device at most once, however the runs overlap', async () => {
    const reminder = await startOver();
    // Off, so that the cron handler run below with the real clock sends nothing automatic.
    expectOk(await challenge.admin.patch(`/api/admin/push/schedules/${reminder.id}`, { enabled: false }));
    const now = at('2026-12-20', '10:00');
    const members = [await join('Mia Many', now), await join('Noah Many', now), await join('Olive Many', now)];
    const devices = [];
    for (const member of members) for (let index = 0; index < 9; index++) devices.push(await subscribe(member, now));

    const sent = expectOk(await challenge.admin.post('/api/admin/push/messages', { message: 'Halfway, {first_name}!' }));
    const message = sent.push.messages[0];
    assert.deepEqual([message.total, message.pending], [27, 27]);
    const lateDevice = await subscribe(members[0], addMinutes(now, 1));
    // The request sends the first 25 after its answer; these runs race it for the rest.
    await Promise.all([tick(addMinutes(now, 1), { limit: 2 }), tick(addMinutes(now, 1), { limit: 2 }), tick(addMinutes(now, 1), { limit: 2 })]);
    await push.waitFor(27);
    for (let run = 0; run < 3; run++) await tick(addMinutes(now, 2 + run));

    const tags = push.received().map((pushed) => pushed.notification.tag);
    assert.equal(tags.length, 27);
    assert.deepEqual(new Set(push.received().map((pushed) => pushed.device)).size, 27, 'each device once');
    assert.equal(push.received({ device: lateDevice }).length, 0, 'not to a device turned on afterwards');
    assert.deepEqual(push.notifications(devices[0]), [{ title: 'December Finisher', body: 'Halfway, Mia!', url: '/', tag: `message-${message.id}` }]);
    const latest = await eventually(newestMessage, (entry) => entry.sent === 27);
    assert.deepEqual([latest.total, latest.sent, latest.failed, latest.pending], [27, 27, 0, 0]);
    assert.equal(push.received()[0].ttl, 24 * 3600);
    assert.equal(push.received()[0].topic, null);
  });

  test('the Worker\'s own cron handler sends the rest of a long one', async () => {
    const before = push.received().length;
    const sent = expectOk(await challenge.admin.post('/api/admin/push/messages', { message: 'Second message.' }));
    const message = sent.push.messages[0];
    assert.equal(message.total, 28);
    await push.waitFor(before + 25);
    // Give the request's own run time to finish writing, then run the cron handler.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const scheduled = await new Client().get('/__scheduled?cron=*+*+*+*+*');
    assert.equal(scheduled.status, 200);
    await push.waitFor(before + 28);
    const latest = await eventually(newestMessage, (entry) => entry.sent === 28);
    assert.deepEqual([latest.id, latest.sent, latest.failed, latest.pending], [message.id, 28, 0, 0]);
    const second = push.received().slice(before);
    assert.equal(new Set(second.map((pushed) => pushed.device)).size, 28);
    assert.deepEqual(push.problems(), []);
  });
});

describe('removing members and resetting', () => {
  test('a removed member\'s devices are forgotten; a check-in reset keeps devices, a participant reset removes them', async () => {
    const reminder = await startOver();
    const now = at('2026-12-21', '12:00');
    const leaving = await join('Leaving Lou', now);
    const staying = await join('Staying Sue', now);
    const leavingDevices = [await subscribe(leaving, now), await subscribe(leaving, now)];
    const stayingDevice = await subscribe(staying, now);
    const admin = challenge.admin;

    const removed = expectOk(await admin.delete(`/api/admin/users/${leaving.id}`));
    assert.deepEqual([removed.push.members, removed.push.devices], [1, 1]);
    assert.equal((await tick(at('2026-12-21', '19:05'))).sent, 1);
    assert.deepEqual(leavingDevices.map((device) => push.received({ device }).length), [0, 0]);
    assert.equal(bodies(stayingDevice).length, 1);

    const afterCheckins = expectOk(await admin.post('/api/admin/reset', { scope: 'checkins', confirm: 'RESET' }));
    assert.deepEqual([afterCheckins.push.devices, afterCheckins.push.schedules.length], [1, 1]);
    expectOk(await admin.post('/api/admin/push/messages', { message: 'Still here?' }));
    const afterParticipants = expectOk(await admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
    assert.deepEqual(
      [afterParticipants.push.members, afterParticipants.push.devices, afterParticipants.push.messages],
      [0, 0, []],
    );
    assert.deepEqual(afterParticipants.push.schedules.map((schedule) => schedule.id), [reminder.id], 'the organizer\'s notifications stay');
    expectError(await staying.client.get('/api/me'), 401, 'unauthenticated');
  });
});

describe('the standings ({top_3})', () => {
  const DAY = '2026-12-23';
  let noon;
  let destiny;
  let jonas;
  let madison;
  let sam;
  const devices = {};

  /** `member` logs the first `count` daily activities for `date`, at `now`. */
  async function logDaily(member, date, count, now) {
    const { activities } = expectOk(await member.client.get('/api/state', { now }));
    const daily = activities.filter((activity) => activity.tier === 'daily').slice(0, count).map((activity) => activity.id);
    assert.equal(daily.length, count);
    expectOk(await member.client.put(`/api/checkins/${date}`, { activities: daily }, { now }));
  }

  before(async () => {
    await startOver();
    noon = await addSchedule({ time: '12:00', message: '{top_3}', audience: 'everyone' });
    const morning = at(DAY, '09:00');
    destiny = await join('Destiny Shelman', morning);
    jonas = await join('Jonas Gipson', morning);
    madison = await join('Madison Spangler', morning);
    sam = await join('Sam Lee', morning);
    for (const member of [destiny, jonas, madison, sam]) devices[member.name] = await subscribe(member, morning);
    await logDaily(destiny, '2026-12-22', 5, at(DAY, '09:30'));
    await logDaily(destiny, DAY, 5, at(DAY, '09:31'));
    await logDaily(jonas, DAY, 9, at(DAY, '09:32'));
    await logDaily(madison, DAY, 8, at(DAY, '09:33'));
  });

  test('the overview says what it would say now', async () => {
    const { push: summary } = await overview();
    assert.equal(summary.top_3, '🥇 Destiny Shelman 10 points\n🥈 Jonas Gipson 9 points\n🥉 Madison Spangler 8 points');
    assert.equal(summary.schedules.find((schedule) => schedule.id === noon.id).message, '{top_3}');
  });

  test('at noon everyone gets the leaderboard as it is then, a check-in a minute before included', async () => {
    assert.equal((await tick(at(DAY, '11:59'))).attempted, 0);
    // Ten points in one day: level with Destiny on points, behind her on days logged.
    await logDaily(sam, DAY, 10, at(DAY, '11:59'));
    const standings = '🥇 Destiny Shelman 10 points\n🥈 Sam Lee 10 points\n🥉 Jonas Gipson 9 points';
    assert.equal((await overview()).push.top_3, standings);
    const run = await tick(at(DAY, '12:00'));
    assert.deepEqual([run.attempted, run.sent, run.automatic], [4, 4, 4]);
    for (const device of Object.values(devices)) {
      assert.deepEqual(push.notifications(device), [{ title: 'December Finisher', body: standings, url: '/#board', tag: `auto-${noon.id}` }]);
    }
    assert.equal((await tick(at(DAY, '12:30'))).attempted, 0, 'once a day');
    assert.deepEqual(push.problems(), []);
  });

  test('a one-time message shows the standings as they are when it goes out', async () => {
    const before = push.received().length;
    // Jonas logs one more for yesterday: level with Destiny on points and days, so both are first.
    await logDaily(jonas, '2026-12-22', 1, at(DAY, '13:00'));
    const sent = expectOk(await challenge.admin.post('/api/admin/push/messages', { message: 'Halfway, {first_name}! {top_3} Keep going.' }));
    const message = sent.push.messages[0];
    await push.waitFor(before + 4);
    const standings = '🥇 Destiny Shelman 10 points\n🥇 Jonas Gipson 10 points\n🥉 Sam Lee 10 points';
    assert.deepEqual(push.notifications(devices['Madison Spangler']).at(-1), {
      title: 'December Finisher', body: `Halfway, Madison!\n${standings}\nKeep going.`, url: '/#board', tag: `message-${message.id}`,
    });
    assert.equal(push.notifications(devices['Sam Lee']).at(-1).body, `Halfway, Sam!\n${standings}\nKeep going.`);
    await eventually(newestMessage, (entry) => entry.sent === 4);
    assert.deepEqual(push.problems(), []);
  });

  test('nothing about it is in the public state', async () => {
    const state = expectOk(await sam.client.get('/api/state', { now: at(DAY, '14:00') }));
    assert.equal(keysIn(state).has('top_3'), false);
    assert.equal(/top_3|🥇/u.test(JSON.stringify(state)), false);
  });
});

describe('the last day', () => {
  test('is a day like the others, and after it nothing more is sent', async () => {
    await startOver();
    const member = await join('Final Fay', at('2026-12-30', '12:00'));
    const device = await subscribe(member, at('2026-12-30', '12:00'));
    assert.equal((await tick(at('2026-12-31', '19:05'))).sent, 1);
    assert.equal((await tick(at('2027-01-01', '19:05'))).attempted, 0);
    assert.equal(bodies(device).length, 1);
  });
});
