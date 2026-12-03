// The cron run, on the Worker's own SQL (node:sqlite standing in for D1) with a fake
// push service: what an idle minute costs, that the cost does not grow with the number
// of members, that runs overlapping each other never send anything twice, what
// happens to devices whose push service turns a push away, and the standings that
// {top_3} brings, read at the moment of sending and only by a run that needs them.

import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { beforeEach, describe, test } from 'node:test';

import { hashToken } from '../../src/crypto.js';
import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import { topThreeText } from '../../src/lib/push-text.js';
import { MAX_FAILURES, PUSH_TTL, loadPushConfig, runPushTick, summaryLine } from '../../src/push.js';
import { putCheckin } from '../../src/routes/participant.js';
import { publicUsersQuery } from '../../src/store.js';
import { TEST_VAPID_PRIVATE_KEY, TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';
import { checkVapid, decryptPushMessage } from '../support/push-service.mjs';
import { NEEDS_SQLITE, SqliteD1 } from './sqlite-d1.js';

const PUSH_ORIGIN = 'http://127.0.0.1:9';
/** December 2026 is on Central Standard Time, UTC-6. */
const central = (date, time) => Date.parse(`${date}T${time}:00-06:00`);
const EVENING = central('2026-12-10', '19:05');

let isolates = 0;
const config = await loadPushConfig({ VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY, TEST_MODE: '1' });

/** A fresh database as the Worker creates it, with the default 19:00 reminder. */
async function freshDatabase() {
  const db = new SqliteD1();
  const { ensureSchema } = await import(`../../src/schema.js?push-tick=${++isolates}`);
  await ensureSchema(db, '2026-11-20T12:00:00.000Z');
  return db;
}

/**
 * `count` members, each with one device that turned notifications on at `since`.
 * Returns the devices by endpoint, with the private keys a test reads pushes with.
 */
function addMembers(db, count, { since = '2026-12-05T12:00:00.000Z', firstId = 1 } = {}) {
  const devices = new Map();
  for (let index = 0; index < count; index++) {
    const id = firstId + index;
    db.exec(`INSERT INTO users (id, name, name_key, email, email_key, pin_hash, pin_salt, created_at)
             VALUES (${id}, 'Member${id} Lee', 'member${id} lee', 'm${id}@example.com', 'm${id}@example.com', 'h', 's', '2026-11-30T12:00:00.000Z')`);
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    const endpoint = `${PUSH_ORIGIN}/push/${id}`;
    db.exec(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
             VALUES (${id}, '${endpoint}', '${ecdh.getPublicKey().toString('base64url')}', '${auth.toString('base64url')}', '${since}')`);
    devices.set(endpoint, { memberId: id, privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth });
  }
  return devices;
}

/** A push service that reads every push it gets. `statusFor(endpoint)` says what it answers. */
function fakePushService(devices, statusFor = () => 201) {
  const received = [];
  const fetcher = async (url, init) => {
    const device = devices.get(url);
    const body = new Uint8Array(init.body);
    received.push({
      url,
      headers: init.headers,
      notification: JSON.parse(decryptPushMessage(body, device).toString('utf8')),
      vapidProblems: checkVapid(init.headers.Authorization, { audience: PUSH_ORIGIN }).problems,
    });
    return new Response(null, { status: statusFor(url) });
  };
  return { fetcher, received };
}

const logged = [];
const tick = (db, fetcher, nowMs, options = {}) => runPushTick({ db, config, nowMs, fetcher, log: (line) => logged.push(line), ...options });

describe('the cron run', NEEDS_SQLITE, () => {
  let db;
  beforeEach(async () => {
    db = await freshDatabase();
  });

  test('an idle minute costs one statement and sends nothing', async () => {
    const devices = addMembers(db, 3);
    const service = fakePushService(devices);
    db.statements.length = 0;
    for (const nowMs of [central('2026-12-10', '12:00'), central('2026-12-10', '18:59'), central('2026-12-10', '21:00')]) {
      assert.deepEqual(await tick(db, service.fetcher, nowMs), { attempted: 0, sent: 0, failed: 0, removed: 0, automatic: 0, messages: 0 });
    }
    assert.equal(db.statements.length, 3, 'one per run');
    assert.equal(service.received.length, 0);
  });

  test('sends the reminder to members who have not checked in, readable on their devices, with the right headers', async () => {
    const devices = addMembers(db, 3);
    db.exec(`INSERT INTO checkins (user_id, date, acts, points, daily_count, extra_count, updated_at)
             VALUES (2, '2026-12-10', '[1]', 1, 1, 0, '2026-12-10T20:00:00.000Z')`);
    const service = fakePushService(devices);
    const counts = await tick(db, service.fetcher, EVENING);
    assert.deepEqual(counts, { attempted: 2, sent: 2, failed: 0, removed: 0, automatic: 2, messages: 0 });
    assert.deepEqual(service.received.map((push) => push.url).sort(), [`${PUSH_ORIGIN}/push/1`, `${PUSH_ORIGIN}/push/3`]);
    const first = service.received.find((push) => push.url.endsWith('/1'));
    assert.deepEqual(first.notification, {
      title: 'December Finisher',
      body: DEFAULT_PUSH_SCHEDULE.message.replace('{first_name}', 'Member1'),
      url: '/#today',
      tag: 'auto-1',
    });
    assert.deepEqual(
      { ...first.headers, Authorization: undefined },
      {
        Authorization: undefined, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        TTL: String(PUSH_TTL.automatic), Urgency: 'high', Topic: 'auto-1',
      },
    );
    assert.deepEqual(first.vapidProblems, []);
    assert.equal(logged.at(-1), 'Push run: 2 pushes (2 automatic, 0 one-time): 2 accepted, 0 not accepted, 0 devices removed.');
    assert.deepEqual(db.rows('SELECT done_on FROM push_schedules'), [{ done_on: '2026-12-10' }]);
    assert.deepEqual(db.rows('SELECT subscription_id, result FROM push_schedule_sends ORDER BY 1'), [
      { subscription_id: 1, result: 'sent' }, { subscription_id: 3, result: 'sent' },
    ]);
  });

  test('costs the same number of statements for 30 members as for 60, and never one per member', async () => {
    const statementsFor = async (count) => {
      const fresh = await freshDatabase();
      const service = fakePushService(addMembers(fresh, count));
      fresh.statements.length = 0;
      await tick(fresh, service.fetcher, EVENING);
      assert.equal(service.received.length, 25, 'at most 25 pushes a run');
      return fresh.statements;
    };
    const thirty = await statementsFor(30);
    const sixty = await statementsFor(60);
    assert.deepEqual(sixty, thirty);
    assert.ok(thirty.length <= 8, `${thirty.length} statements`);
  });

  test('works through a long list over several runs, a device at most once, then is done for the day', async () => {
    const devices = addMembers(db, 30);
    const service = fakePushService(devices);
    assert.equal((await tick(db, service.fetcher, EVENING)).sent, 25);
    assert.deepEqual(db.rows('SELECT done_on FROM push_schedules'), [{ done_on: null }]);
    assert.equal((await tick(db, service.fetcher, EVENING + 60_000)).sent, 5);
    assert.deepEqual(db.rows('SELECT done_on FROM push_schedules'), [{ done_on: '2026-12-10' }]);
    db.statements.length = 0;
    assert.equal((await tick(db, service.fetcher, EVENING + 120_000)).attempted, 0);
    assert.equal(db.statements.length, 1, 'done for the day: back to one statement');
    assert.equal(new Set(service.received.map((push) => push.url)).size, 30);
    assert.equal(service.received.length, 30);
  });

  test('runs that overlap share the work and send nothing twice', async () => {
    const devices = addMembers(db, 40);
    const service = fakePushService(devices);
    const runs = await Promise.all([1, 2, 3].map((minute) => tick(db, service.fetcher, EVENING + minute * 1000)));
    const more = await tick(db, service.fetcher, EVENING + 60_000);
    assert.equal(runs.reduce((sum, run) => sum + run.sent, 0) + more.sent, 40);
    assert.equal(service.received.length, 40);
    assert.equal(new Set(service.received.map((push) => push.url)).size, 40);
  });

  test('forgets a device its push service says is gone, and one that fails five times in a row', async () => {
    const devices = addMembers(db, 4);
    db.exec(`UPDATE push_subscriptions SET failures = ${MAX_FAILURES - 1} WHERE id = 3`);
    db.exec('UPDATE push_subscriptions SET failures = 2 WHERE id = 4');
    const answers = { 1: 410, 2: 404, 3: 500, 4: 201 };
    const service = fakePushService(devices, (url) => answers[url.split('/').at(-1)]);
    const counts = await tick(db, service.fetcher, EVENING);
    assert.deepEqual(counts, { attempted: 4, sent: 1, failed: 3, removed: 3, automatic: 4, messages: 0 });
    assert.deepEqual(db.rows('SELECT id, failures FROM push_subscriptions'), [{ id: 4, failures: 0 }]);
  });

  test('the log line says how many, in words that fit the count', () => {
    assert.equal(
      summaryLine({ attempted: 1, sent: 0, failed: 1, removed: 1, automatic: 1, messages: 0 }),
      'Push run: 1 push (1 automatic, 0 one-time): 0 accepted, 1 not accepted, 1 device removed.',
    );
  });

  test('a device that fails is tried again on another day, not again the same day', async () => {
    const devices = addMembers(db, 1);
    const service = fakePushService(devices, () => 503);
    assert.equal((await tick(db, service.fetcher, EVENING)).failed, 1);
    assert.equal((await tick(db, service.fetcher, EVENING + 60_000)).attempted, 0);
    assert.equal((await tick(db, service.fetcher, central('2026-12-11', '19:01'))).failed, 1);
    assert.deepEqual(db.rows('SELECT failures FROM push_subscriptions'), [{ failures: 2 }]);
  });

  test('a one-time message reaches the devices there when it was written, in order, over as many runs as it takes', async () => {
    db.exec('UPDATE push_schedules SET enabled = 0');
    const devices = addMembers(db, 30);
    db.exec(`INSERT INTO push_messages (body, created_at, last_subscription_id, total) VALUES ('First, {first_name}.', 'then', 30, 30)`);
    const late = addMembers(db, 2, { firstId: 31 });
    for (const [endpoint, device] of late) devices.set(endpoint, device);
    db.exec(`INSERT INTO push_messages (body, created_at, last_subscription_id, total) VALUES ('Second.', 'later', 32, 32)`);
    const service = fakePushService(devices);

    const runs = [];
    for (let minute = 0; minute < 4; minute++) runs.push(await tick(db, service.fetcher, EVENING + minute * 60_000));
    assert.deepEqual(runs.map((run) => run.messages), [25, 5, 25, 7]);
    const byTag = (tag) => service.received.filter((push) => push.notification.tag === tag);
    assert.equal(byTag('message-1').length, 30);
    assert.equal(byTag('message-1').some((push) => /\/(31|32)$/.test(push.url)), false, 'not to a device that came later');
    assert.equal(byTag('message-2').length, 32);
    // The pushes of a run are sent side by side, so they arrive in no fixed order.
    const toFirst = byTag('message-1').find((push) => push.url.endsWith('/push/1'));
    assert.equal(toFirst.notification.body, 'First, Member1.');
    assert.equal(toFirst.headers.TTL, String(PUSH_TTL.message));
    assert.equal('Topic' in toFirst.headers, false);
    assert.deepEqual(db.rows('SELECT id, sent, failed, finished_at IS NOT NULL AS finished FROM push_messages'), [
      { id: 1, sent: 30, failed: 0, finished: 1 }, { id: 2, sent: 32, failed: 0, finished: 1 },
    ]);
    db.statements.length = 0;
    assert.equal((await tick(db, service.fetcher, EVENING + 10 * 60_000)).attempted, 0);
    assert.equal(db.statements.length, 1);
  });

  test('reminders come first; a message fills what room is left', async () => {
    const devices = addMembers(db, 20);
    db.exec(`INSERT INTO push_messages (body, created_at, last_subscription_id, total) VALUES ('Hello.', 'then', 20, 20)`);
    const service = fakePushService(devices);
    const first = await tick(db, service.fetcher, EVENING);
    assert.deepEqual([first.automatic, first.messages], [20, 5]);
    const second = await tick(db, service.fetcher, EVENING + 60_000);
    assert.deepEqual([second.automatic, second.messages], [0, 15]);
  });
});

/** A statement's SQL with its layout taken out, to compare whole statements. */
const flat = (sql) => sql.trim().replace(/\s+/g, ' ');
/** The first four words of a statement's SQL, enough to tell the statements of a run apart. */
const head = (sql) => flat(sql).split(' ').slice(0, 4).join(' ');

/** Gives members their names, and some of them points and days logged on earlier days. */
function setStandings(db, members) {
  for (const { id, name, points = 0, days = 0 } of members) {
    db.exec(`UPDATE users SET name = '${name}', name_key = '${name.toLowerCase()}', points = ${points}, days = ${days} WHERE id = ${id}`);
  }
}

/** A noon notification for everyone, as the organizer adds it. Returns its id. */
function addNoon(db, message) {
  db.exec(`INSERT INTO push_schedules (time, message, audience, enabled, created_at, updated_at)
           VALUES ('12:00', '${message}', 'everyone', 1, '2026-12-01T12:00:00.000Z', '2026-12-01T12:00:00.000Z')`);
  return db.rows('SELECT MAX(id) AS id FROM push_schedules')[0].id;
}

/** Saves member `userId`'s check-in for `date` the way the app does (PUT /api/checkins/:date), at `nowMs`. */
async function checkIn(db, userId, date, activities, nowMs) {
  const token = `session-of-${userId}`;
  const nowIso = new Date(nowMs).toISOString();
  db.connection.prepare("INSERT INTO sessions (token_hash, kind, user_id, created_at, expires_at) VALUES (?, 'user', ?, ?, '2027-03-01T00:00:00.000Z')")
    .run(await hashToken(token), userId, nowIso);
  const url = new URL(`https://decemberfinisher.test/api/checkins/${date}`);
  const request = new Request(url, {
    method: 'PUT', headers: { Cookie: `df_session=${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ activities }),
  });
  const response = await putCheckin({ db, request, url, now: nowMs, nowIso, secure: true, pepper: '', clientKey: 'local' }, { date });
  assert.equal(response.status, 200);
}

const NOON = central('2026-12-10', '12:00');
const LEADERS = [
  { id: 1, name: 'Destiny Shelman', points: 9, days: 3 },
  { id: 2, name: 'Jonas Gipson', points: 8, days: 3 },
  { id: 3, name: 'Madison Spangler', points: 7, days: 3 },
  { id: 4, name: 'Sam Lee' },
];

describe('the standings in a notification ({top_3})', NEEDS_SQLITE, () => {
  let db;
  beforeEach(async () => {
    db = await freshDatabase();
  });

  test('a noon notification for everyone sends the leaderboard as it is at noon, with a check-in saved just before', async () => {
    const devices = addMembers(db, 4);
    setStandings(db, LEADERS);
    const noon = addNoon(db, '{top_3}');
    const service = fakePushService(devices);
    assert.equal((await tick(db, service.fetcher, NOON - 60_000)).attempted, 0, 'not before its time');

    // Sam logs ten daily activities at 11:59: ten points, and first place.
    const daily = db.rows("SELECT id FROM activities WHERE tier = 'daily' ORDER BY sort LIMIT 10").map((row) => row.id);
    await checkIn(db, 4, '2026-12-10', daily, NOON - 30_000);
    const counts = await tick(db, service.fetcher, NOON);
    assert.deepEqual(counts, { attempted: 4, sent: 4, failed: 0, removed: 0, automatic: 4, messages: 0 });

    const standings = '🥇 Sam Lee 10 points\n🥈 Destiny Shelman 9 points\n🥉 Jonas Gipson 8 points';
    assert.equal(topThreeText(db.rows('SELECT id, name, points, days FROM users')), standings, 'what the database says');
    assert.equal(service.received.length, 4);
    for (const push of service.received) {
      assert.deepEqual(push.notification, { title: 'December Finisher', body: standings, url: '/#board', tag: `auto-${noon}` });
      assert.equal(push.headers.Topic, `auto-${noon}`);
    }
    assert.equal((await tick(db, service.fetcher, NOON + 60_000)).attempted, 0, 'once a day');
  });

  test('around the organizer\'s words, with each member\'s first name, a line of its own', async () => {
    const devices = addMembers(db, 4);
    setStandings(db, LEADERS);
    addNoon(db, '{first_name}, noon standings: {top_3} Keep going!');
    const service = fakePushService(devices);
    await tick(db, service.fetcher, NOON + 5 * 60_000);
    const standings = '🥇 Destiny Shelman 9 points\n🥈 Jonas Gipson 8 points\n🥉 Madison Spangler 7 points';
    const bodies = service.received.map((push) => push.notification.body).sort();
    assert.deepEqual(bodies, ['Destiny', 'Jonas', 'Madison', 'Sam'].map((first) => `${first}, noon standings:\n${standings}\nKeep going!`));
  });

  test('before anyone has a point', async () => {
    const devices = addMembers(db, 2);
    addNoon(db, '{top_3}');
    const service = fakePushService(devices);
    await tick(db, service.fetcher, NOON);
    assert.deepEqual(service.received.map((push) => push.notification.body), ['Nobody has scored yet.', 'Nobody has scored yet.']);
  });

  test('a one-time message with {top_3} in it', async () => {
    const devices = addMembers(db, 4);
    setStandings(db, LEADERS);
    db.exec(`INSERT INTO push_messages (body, created_at, last_subscription_id, total) VALUES ('Halfway, {first_name}! {top_3}', 'then', 4, 4)`);
    const service = fakePushService(devices);
    db.statements.length = 0;
    const counts = await tick(db, service.fetcher, NOON, { automatic: false });
    assert.deepEqual([counts.sent, counts.messages], [4, 4]);
    const toDestiny = service.received.find((push) => push.url.endsWith('/push/1'));
    assert.deepEqual(toDestiny.notification, {
      title: 'December Finisher',
      body: 'Halfway, Destiny!\n🥇 Destiny Shelman 9 points\n🥈 Jonas Gipson 8 points\n🥉 Madison Spangler 7 points',
      url: '/#board',
      tag: 'message-1',
    });
    assert.deepEqual(db.statements.slice(1, 3).map(flat), [
      flat(db.statements[1]), flat(publicUsersQuery(db).sql),
    ], 'the standings are read in the batch of the claim');
    assert.equal(head(db.statements[1]), 'UPDATE push_subscriptions SET message_id');
  });

  test('read once, in the same batch as the claims; a run without {top_3} reads exactly what it did before', async () => {
    const statementsOf = async (message, nowMs) => {
      const fresh = await freshDatabase();
      const service = fakePushService(addMembers(fresh, 30));
      setStandings(fresh, LEADERS);
      addNoon(fresh, message);
      const batches = [];
      const watched = {
        prepare: (sql) => fresh.prepare(sql),
        batch: async (statements) => {
          batches.push(statements.map((statement) => flat(statement.sql)));
          return fresh.batch(statements);
        },
      };
      fresh.statements.length = 0;
      const counts = await runPushTick({ db: watched, config, nowMs, fetcher: service.fetcher, log: () => {} });
      return { statements: fresh.statements.map(flat), batches, counts, received: service.received };
    };
    const users = flat(publicUsersQuery(db).sql);

    // Idle: one statement, the same whatever the notifications say.
    const idle = await statementsOf('{top_3}', NOON - 60_000);
    assert.equal(idle.statements.length, 1);
    assert.deepEqual((await statementsOf('Hello, {first_name}.', NOON - 60_000)).statements, idle.statements);

    // The 19:00 reminder: no {top_3} in it, so no standings either.
    const reminder = await statementsOf('{top_3}', EVENING);
    assert.deepEqual(reminder.statements.map(head), [
      'SELECT (SELECT json_group_array(json_array(key, value))', 'INSERT OR IGNORE INTO', 'SELECT d.schedule_id, p.message, p.audience,',
      'DELETE FROM push_schedule_sends WHERE', 'UPDATE push_subscriptions SET failures', 'DELETE FROM push_subscriptions WHERE',
      'UPDATE push_schedule_sends SET result',
    ]);
    assert.equal(reminder.statements[0], idle.statements[0]);
    assert.equal(reminder.counts.sent, 25);

    // The same noon run, with and without {top_3}: one statement more, in the claims' batch.
    const plain = await statementsOf('Hello, {first_name}.', NOON);
    const withTop = await statementsOf('{top_3}', NOON);
    assert.deepEqual(plain.statements, reminder.statements);
    assert.equal(plain.statements.includes(users), false);
    assert.deepEqual(withTop.statements, [...plain.statements.slice(0, 4), users, ...plain.statements.slice(4)]);
    assert.deepEqual(withTop.batches, [[...plain.batches[0], users], plain.batches[1]], 'no round trip more');
    assert.equal(withTop.counts.sent, 25, 'still 25 a run at most');
    assert.equal(new Set(withTop.received.map((push) => push.notification.body)).size, 1, 'every push of the run shows the same standings');
  });

  test('a notification given {top_3} between the two reads of a run still shows the standings', async () => {
    const devices = addMembers(db, 3);
    setStandings(db, LEADERS.slice(0, 3));
    const noon = addNoon(db, 'Lunch time.');
    const service = fakePushService(devices);
    const racing = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        db.exec(`UPDATE push_schedules SET message = 'Noon: {top_3}' WHERE id = ${noon}`);
        return db.batch(statements);
      },
    };
    await runPushTick({ db: racing, config, nowMs: NOON, fetcher: service.fetcher, log: () => {} });
    assert.deepEqual(
      service.received.map((push) => push.notification.body),
      Array(3).fill('Noon:\n🥇 Destiny Shelman 9 points\n🥈 Jonas Gipson 8 points\n🥉 Madison Spangler 7 points'),
    );
  });
});
