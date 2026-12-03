// Push notifications: the VAPID keys the Worker signs with, sending one push, and the
// run that the cron trigger starts every minute to send what is due.
//
// Push is on only when both VAPID secrets are set and make a valid pair. Without them
// every part of it stays quiet: /api/state says it is off, subscribing is refused, and
// the cron run returns before it reads anything.
//
// A run reads one row to learn whether anything is due. Only then does it claim the
// devices to send to (at most PUSH_PER_RUN, in one statement per kind, never one per
// member), send to them in parallel, and record the answers in one batch. Claims are
// final: a device claimed for a notification is never sent it again, by this run or
// another one running beside it, whatever the push service answered. A run that sends
// a text with {top_3} in it reads the standings in the same batch as its claims.

import { DEFAULT_SETTINGS } from './defaults.js';
import { decodeBase64Url } from './lib/base64url.js';
import { addDays, dateInZone } from './lib/dates.js';
import { dueSchedules } from './lib/push-schedule.js';
import { allowedEndpoint } from './lib/push-subscription.js';
import { TOP_3, automaticNotification, messageNotification, topThreeText } from './lib/push-text.js';
import { encryptPayload, importVapidKeys, vapidAuthorization, vapidToken } from './lib/webpush.js';
import { publicUsersQuery } from './store.js';

/** The `sub` of every VAPID token unless VAPID_SUBJECT names another. A web address, not an email. */
export const DEFAULT_VAPID_SUBJECT = 'https://decemberfinisher.com';
/** The most pushes one run (or one request) sends, so that it stays within a Worker's limits. */
export const PUSH_PER_RUN = 25;
/** How long a push service keeps trying to deliver each kind, in seconds. */
export const PUSH_TTL = { automatic: 4 * 3600, message: 24 * 3600, test: 3600 };
/** Failed sends in a row after which a device is removed. */
export const MAX_FAILURES = 5;
/** How long one push may take before it counts as failed. */
const SEND_TIMEOUT_MS = 10_000;
/** A VAPID token is valid for 12 hours; one is reused for an hour per push service. */
const TOKEN_REUSE_MS = 3600_000;

const TICK_SETTINGS = ['title', 'timezone', 'start_date', 'end_date', 'checkin_open_time'];

function vapidSubject(value) {
  if (typeof value !== 'string') return DEFAULT_VAPID_SUBJECT;
  const subject = value.trim();
  if (subject.startsWith('mailto:') && subject.length > 'mailto:'.length) return subject;
  try {
    return new URL(subject).protocol === 'https:' ? subject : DEFAULT_VAPID_SUBJECT;
  } catch {
    return DEFAULT_VAPID_SUBJECT;
  }
}

let configCache = { key: null, config: null };

/**
 * What push needs from the environment: `{ publicKey, signingKey, subject, testMode }`,
 * or null when it is off because a key is missing or the two do not make a pair. The
 * keys are imported once per isolate.
 */
export async function loadPushConfig(env) {
  const publicText = typeof env.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  const privateText = typeof env.VAPID_PRIVATE_KEY === 'string' ? env.VAPID_PRIVATE_KEY.trim() : '';
  const subject = vapidSubject(env.VAPID_SUBJECT);
  const testMode = env.TEST_MODE === '1';
  const key = JSON.stringify([publicText, privateText, subject, testMode]);
  if (configCache.key !== key) {
    const keys = publicText && privateText ? await importVapidKeys(publicText, privateText) : null;
    configCache = { key, config: keys ? { ...keys, subject, testMode } : null };
  }
  return configCache.config;
}

const tokens = new Map();

/** A VAPID token for one push service, made fresh at most once an hour. Real time, not the test clock. */
async function tokenFor(config, audience) {
  const cacheKey = `${config.publicKey} ${config.subject} ${audience}`;
  const nowMs = Date.now();
  const cached = tokens.get(cacheKey);
  if (cached && nowMs - cached.madeAt < TOKEN_REUSE_MS) return cached.token;
  const token = await vapidToken({ audience, subject: config.subject, signingKey: config.signingKey, nowMs });
  tokens.set(cacheKey, { token, madeAt: nowMs });
  return token;
}

/**
 * Sends one notification (`{ title, body, url, tag }`) to one device (`{ endpoint,
 * p256dh, auth }` as stored). Resolves to 'sent' when the push service took it,
 * 'gone' when the device no longer exists there (404 or 410, or an endpoint that is
 * not allowed), and 'failed' for anything else. Never throws, and never retries.
 */
export async function sendPush(config, device, notification, { ttl, topic = null, fetcher = fetch }) {
  const endpoint = allowedEndpoint(device.endpoint, { testMode: config.testMode });
  if (endpoint === null) return 'gone';
  try {
    const body = await encryptPayload(new TextEncoder().encode(JSON.stringify(notification)), {
      p256dh: decodeBase64Url(device.p256dh),
      auth: decodeBase64Url(device.auth),
    });
    const token = await tokenFor(config, new URL(endpoint).origin);
    const headers = {
      Authorization: vapidAuthorization(token, config.publicKey),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'high',
    };
    if (topic) headers.Topic = topic;
    const response = await fetcher(endpoint, {
      method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status >= 200 && response.status < 300) return 'sent';
    if (response.status === 404 || response.status === 410) return 'gone';
    return 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * The one statement an idle run costs: the settings a run needs, the enabled automatic
 * notifications, and the oldest one-time message still being sent. A few rows at most.
 * Of each automatic notification it says whether its text holds {top_3} (`top_3`, 1 or
 * 0), so that a run knows before it claims anything whether it needs the standings.
 */
function lookStatement(db) {
  return db.prepare(
    `SELECT
       (SELECT json_group_array(json_array(key, value)) FROM settings
         WHERE key IN (SELECT value FROM json_each(?1))) AS settings,
       (SELECT json_group_array(json_object('id', id, 'time', time, 'audience', audience, 'done_on', done_on,
                 'updated_at', updated_at, 'top_3', instr(message, ?2) > 0))
         FROM push_schedules WHERE enabled = 1) AS schedules,
       (SELECT json_object('id', id, 'body', body, 'last_subscription_id', last_subscription_id)
         FROM push_messages WHERE finished_at IS NULL ORDER BY id LIMIT 1) AS message`,
  ).bind(JSON.stringify(TICK_SETTINGS), TOP_3);
}

function tickSettings(json) {
  const settings = { ...DEFAULT_SETTINGS };
  for (const [key, value] of JSON.parse(json)) settings[key] = JSON.parse(value);
  return settings;
}

/**
 * Claims devices for the automatic notifications that are due, in the order of their
 * times and then of the devices: one row per notification and device and day, inserted
 * only if there is none, so that two runs can never claim the same one. A device is
 * due one if it had notifications on before its time today and, for a reminder, its
 * member has not checked in today.
 */
function claimAutomaticStatement(db, { today, claim, due, limit }) {
  const dueList = due.map((schedule) => ({ id: schedule.id, audience: schedule.audience, due_at: schedule.due_at }));
  return db.prepare(
    `INSERT OR IGNORE INTO push_schedule_sends (date, schedule_id, subscription_id, claim)
     SELECT ?1, due.schedule_id, s.id, ?2
     FROM (SELECT json_extract(value, '$.id') AS schedule_id, json_extract(value, '$.audience') AS audience,
                  json_extract(value, '$.due_at') AS due_at, key AS position
           FROM json_each(?3)) AS due
     JOIN push_subscriptions s ON s.created_at < due.due_at
     WHERE NOT EXISTS (SELECT 1 FROM push_schedule_sends d
                       WHERE d.date = ?1 AND d.schedule_id = due.schedule_id AND d.subscription_id = s.id)
       AND (due.audience = 'everyone'
            OR NOT EXISTS (SELECT 1 FROM checkins c WHERE c.user_id = s.user_id AND c.date = ?1))
     ORDER BY due.position, s.id
     LIMIT ?4
     RETURNING schedule_id`,
  ).bind(today, claim, JSON.stringify(dueList), limit);
}

/**
 * What the claimed rows are to be sent to, and with which text: the notification as it
 * is now, so one the organizer switched off or deleted a moment ago is not sent.
 */
function claimedAutomaticQuery(db, { today, claim }) {
  return db.prepare(
    `SELECT d.schedule_id, p.message, p.audience, d.subscription_id AS id, s.endpoint, s.p256dh, s.auth, u.name
     FROM push_schedule_sends d
     JOIN push_schedules p ON p.id = d.schedule_id AND p.enabled = 1
     JOIN push_subscriptions s ON s.id = d.subscription_id
     LEFT JOIN users u ON u.id = s.user_id
     WHERE d.date = ?1 AND d.claim = ?2
     ORDER BY d.schedule_id, d.subscription_id`,
  ).bind(today, claim);
}

/**
 * Claims devices for a one-time message: those that had notifications on when it was
 * written and have not had it, as many as the automatic claims of this run left room
 * for. A device's `message_id` moves on to the message as it is claimed.
 */
function claimMessageStatement(db, { message, limit, today, claim }) {
  return db.prepare(
    `UPDATE push_subscriptions SET message_id = ?1
     WHERE id IN (SELECT id FROM push_subscriptions WHERE id <= ?2 AND message_id < ?1 ORDER BY id
                  LIMIT max(0, ?3 - (SELECT COUNT(*) FROM push_schedule_sends WHERE date = ?4 AND claim = ?5)))
     RETURNING id, endpoint, p256dh, auth, (SELECT name FROM users WHERE users.id = push_subscriptions.user_id) AS name`,
  ).bind(message.id, message.last_subscription_id, limit, today, claim);
}

function randomClaim() {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The automatic notifications this run has finished for today: all that were due when
 * it claimed fewer devices than it could, or else those before the last one it
 * claimed for (the claim takes them in order, so those have no device left).
 */
function finishedSchedules(due, claimedScheduleIds, limit) {
  if (claimedScheduleIds.length < limit) return due;
  const last = Math.max(...claimedScheduleIds.map((id) => due.findIndex((schedule) => schedule.id === id)));
  return due.slice(0, last);
}

const idList = (ids) => JSON.stringify(ids);

const plural = (count, word, words) => `${count} ${count === 1 ? word : words}`;

/** The log line of a run: "Push run: 3 pushes (2 automatic, 1 one-time): 3 accepted, 0 not accepted, 0 devices removed." */
export function summaryLine(counts) {
  return `Push run: ${plural(counts.attempted, 'push', 'pushes')} (${counts.automatic} automatic, ${counts.messages} one-time): `
    + `${counts.sent} accepted, ${counts.failed} not accepted, ${plural(counts.removed, 'device', 'devices')} removed.`;
}

/**
 * Records what the push services answered, in one batch. Returns the statements and
 * the position of the one that returns the ids of the devices it removed.
 */
function resultStatements(db, { nowIso, today, outcomes, finished, message }) {
  const ids = (result) => outcomes.filter((outcome) => outcome.result === result).map((outcome) => outcome.id);
  const sent = ids('sent');
  const failed = ids('failed');
  const gone = ids('gone');
  const statements = [];
  if (sent.length > 0) {
    statements.push(db.prepare(
      'UPDATE push_subscriptions SET failures = 0, last_success_at = ?2 WHERE id IN (SELECT value FROM json_each(?1))',
    ).bind(idList(sent), nowIso));
  }
  if (failed.length > 0) {
    statements.push(db.prepare(
      'UPDATE push_subscriptions SET failures = failures + 1 WHERE id IN (SELECT value FROM json_each(?1))',
    ).bind(idList(failed)));
  }
  // The device is gone from its push service, or has failed too often in a row.
  const removedAt = statements.length;
  statements.push(db.prepare(
    `DELETE FROM push_subscriptions
     WHERE id IN (SELECT value FROM json_each(?1))
        OR (id IN (SELECT value FROM json_each(?2)) AND failures >= ?3)
     RETURNING id`,
  ).bind(idList(gone), idList(failed), MAX_FAILURES));
  const automatic = outcomes.filter((outcome) => outcome.scheduleId !== undefined);
  if (automatic.length > 0) {
    statements.push(db.prepare(
      `UPDATE push_schedule_sends SET result = json_extract(j.value, '$[2]')
       FROM json_each(?2) AS j
       WHERE push_schedule_sends.date = ?1
         AND push_schedule_sends.schedule_id = json_extract(j.value, '$[0]')
         AND push_schedule_sends.subscription_id = json_extract(j.value, '$[1]')`,
    ).bind(today, JSON.stringify(automatic.map((outcome) => [outcome.scheduleId, outcome.id, outcome.result]))));
  }
  if (finished.length > 0) {
    // Only if the organizer has not changed it since this run read it: a new time may be due again today.
    statements.push(db.prepare(
      `UPDATE push_schedules SET done_on = ?1
       WHERE enabled = 1 AND EXISTS (SELECT 1 FROM json_each(?2) AS j
                                     WHERE json_extract(j.value, '$[0]') = push_schedules.id
                                       AND json_extract(j.value, '$[1]') = push_schedules.updated_at)`,
    ).bind(today, JSON.stringify(finished.map((schedule) => [schedule.id, schedule.updated_at]))));
  }
  if (message) {
    const messageOutcomes = outcomes.filter((outcome) => outcome.scheduleId === undefined);
    statements.push(db.prepare(
      `UPDATE push_messages SET sent = sent + ?2, failed = failed + ?3,
         finished_at = CASE WHEN ?4 = 1 THEN COALESCE(finished_at, ?5) ELSE finished_at END
       WHERE id = ?1`,
    ).bind(
      message.id,
      messageOutcomes.filter((outcome) => outcome.result === 'sent').length,
      messageOutcomes.filter((outcome) => outcome.result !== 'sent').length,
      message.finished ? 1 : 0,
      nowIso,
    ));
  }
  return { statements, removedAt };
}

/**
 * One run: sends the automatic notifications that are due at `nowMs` and the next part
 * of a one-time message, at most `limit` pushes in all. `automatic: false` sends only
 * the message (the first part, right after the organizer writes one).
 *
 * When a due automatic notification or the message has {top_3} in it, the run reads
 * everyone's points with its claims, in the same batch, and every push of the run
 * shows the standings as they were then. Any other run reads nothing more.
 *
 * Resolves to `{ attempted, sent, failed, removed, automatic, messages }`: pushes
 * tried, accepted, not accepted, devices removed, and how many of the pushes were
 * automatic notifications and one-time messages. A run that tried any push writes one
 * line about it to `log`, counts only.
 */
export async function runPushTick({
  db, config, nowMs, fetcher = fetch, automatic = true, limit = PUSH_PER_RUN, log = console.log,
}) {
  const counts = { attempted: 0, sent: 0, failed: 0, removed: 0, automatic: 0, messages: 0 };
  const look = await lookStatement(db).first();
  const settings = tickSettings(look.settings);
  const schedules = new Map(JSON.parse(look.schedules).map((schedule) => [schedule.id, schedule]));
  const due = automatic ? dueSchedules([...schedules.values()], settings, nowMs) : [];
  const message = look.message === null ? null : JSON.parse(look.message);
  if (due.length === 0 && message === null) return counts;

  const nowIso = new Date(nowMs).toISOString();
  const today = dateInZone(nowMs, settings.timezone);
  const claim = randomClaim();
  const claims = [];
  if (due.length > 0) {
    claims.push(
      claimAutomaticStatement(db, { today, claim, due, limit }),
      claimedAutomaticQuery(db, { today, claim }),
      // Yesterday's rows are kept for the overview; older ones are no longer needed.
      db.prepare('DELETE FROM push_schedule_sends WHERE date < ?').bind(addDays(today, -1)),
    );
  }
  const messageAt = message ? claims.push(claimMessageStatement(db, { message, limit, today, claim })) - 1 : -1;
  const showsStandings = due.some((schedule) => schedules.get(schedule.id).top_3) || Boolean(message?.body.includes(TOP_3));
  const usersAt = showsStandings ? claims.push(publicUsersQuery(db)) - 1 : -1;
  const results = await db.batch(claims);

  const claimedScheduleIds = due.length > 0 ? results[0].results.map((row) => row.schedule_id) : [];
  const automaticRows = due.length > 0 ? results[1].results : [];
  const messageRows = message ? results[messageAt].results : [];
  // Worked out once, for every push of the run.
  let standings = usersAt >= 0 ? topThreeText(results[usersAt].results) : null;
  if (standings === null && automaticRows.some((row) => row.message.includes(TOP_3))) {
    // The organizer put {top_3} into a notification between the two reads of this run.
    standings = topThreeText((await publicUsersQuery(db).all()).results);
  }
  const finished = finishedSchedules(due, claimedScheduleIds, limit)
    .map((schedule) => ({ id: schedule.id, updated_at: schedules.get(schedule.id).updated_at }));
  if (message) message.finished = messageRows.length < limit - claimedScheduleIds.length;

  const sends = [
    ...automaticRows.map((row) => ({
      row,
      scheduleId: row.schedule_id,
      notification: automaticNotification(
        { id: row.schedule_id, message: row.message, audience: row.audience }, row.name, settings.title, standings,
      ),
      options: { ttl: PUSH_TTL.automatic, topic: `auto-${row.schedule_id}`, fetcher },
    })),
    ...messageRows.map((row) => ({
      row,
      notification: messageNotification(message, row.name, settings.title, standings),
      options: { ttl: PUSH_TTL.message, fetcher },
    })),
  ];
  const outcomes = await Promise.all(sends.map(async (send) => ({
    id: send.row.id,
    scheduleId: send.scheduleId,
    result: await sendPush(config, send.row, send.notification, send.options),
  })));

  const { statements, removedAt } = resultStatements(db, { nowIso, today, outcomes, finished, message });
  const written = await db.batch(statements);
  counts.attempted = outcomes.length;
  counts.sent = outcomes.filter((outcome) => outcome.result === 'sent').length;
  counts.failed = outcomes.length - counts.sent;
  counts.removed = written[removedAt].results.length;
  counts.automatic = automaticRows.length;
  counts.messages = messageRows.length;
  // One line per run that sent anything, with counts only: no endpoint, key or name.
  if (counts.attempted > 0) log(summaryLine(counts));
  return counts;
}
