// Every SQL statement that more than one route needs. All of them are prepared
// statements; the callers decide how to batch them.

import { RESCORE_ALL_CHECKINS_SQL, refreshAggregatesSql } from './lib/sql.js';

export const TIER_ORDER = "CASE tier WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END";

// What the leaderboard is built from. Public pages are answered from these columns
// only, so an email address or PIN hash is never even loaded for them.
const PUBLIC_USER_COLUMNS = `u.id, u.name, u.goal, u.points, u.days, u.total_acts,
  u.last_date, u.run_len, u.best_streak, u.created_at`;

const PRIVATE_USER_COLUMNS = `${PUBLIC_USER_COLUMNS}, u.email, u.last_active_at, u.locked_until`;

// Competition rank: one more than the number of people strictly ahead on (score, days).
const RANK_COLUMN = `1 + (SELECT COUNT(*) FROM users ahead
  WHERE ahead.points > u.points OR (ahead.points = u.points AND ahead.days > u.days)) AS rank`;

const CHECKIN_COLUMNS = 'c.date, c.acts, c.points, c.daily_count, c.extra_count, c.updated_at';

export function activeActivitiesQuery(db) {
  return db.prepare(
    `SELECT id, tier, label, points, sort FROM activities WHERE archived = 0 ORDER BY ${TIER_ORDER}, sort, id`,
  );
}

export function allActivitiesQuery(db) {
  return db.prepare(
    `SELECT id, tier, label, points, sort, archived FROM activities ORDER BY ${TIER_ORDER}, sort, id`,
  );
}

/**
 * How often each activity appears in any check-in.
 *
 * Counted without json_each: expanding every stored list reads two more rows for each
 * logged activity, and D1 bills rows read, which made this by far the most expensive
 * part of the organizer's overview as the month filled up. Instead each participant's
 * lists are joined into one text, ",1,2,3,,2,5,", and an id is counted by how much
 * shorter that text gets with every ",id," taken out. That reads one row per check-in
 * plus one per activity and participant. It relies on `acts` being stored the way the
 * Worker writes it: a JSON array of numbers without spaces.
 */
export function timesLoggedQuery(db) {
  return db.prepare(
    `WITH per_user AS MATERIALIZED (
       SELECT replace(replace(group_concat(acts, ''), '[', ','), ']', ',') AS logged
       FROM checkins GROUP BY user_id
     )
     SELECT a.id, SUM((length(p.logged) - length(replace(p.logged, ',' || a.id || ',', ''))) / (length(a.id) + 2)) AS times
     FROM activities a, per_user p
     GROUP BY a.id`,
  );
}

/** Everyone, with public columns only: what /api/state builds the leaderboard from. */
export function publicUsersQuery(db) {
  return db.prepare(`SELECT ${PUBLIC_USER_COLUMNS} FROM users u`);
}

export function publicUserQuery(db, userId) {
  return db.prepare(`SELECT ${PUBLIC_USER_COLUMNS}, ${RANK_COLUMN} FROM users u WHERE u.id = ?`).bind(userId);
}

/** Everyone, with the private columns the organizer may see. */
export function allUsersQuery(db) {
  return db.prepare(`SELECT ${PRIVATE_USER_COLUMNS} FROM users u`);
}

export function userWithRankQuery(db, userId) {
  return db.prepare(`SELECT ${PRIVATE_USER_COLUMNS}, ${RANK_COLUMN} FROM users u WHERE u.id = ?`).bind(userId);
}

/** The signed-in participant behind a session token, with their rank. */
export function sessionUserQuery(db, tokenHash) {
  return db.prepare(
    `SELECT ${PRIVATE_USER_COLUMNS}, ${RANK_COLUMN}, s.expires_at AS session_expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.kind = 'user'`,
  ).bind(tokenHash);
}

export function userCheckinsQuery(db, userId) {
  return db.prepare(`SELECT ${CHECKIN_COLUMNS} FROM checkins c WHERE c.user_id = ? ORDER BY c.date`).bind(userId);
}

/** Check-ins of the participant behind a session token, so they can ride in the same batch as the session lookup. */
export function sessionCheckinsQuery(db, tokenHash) {
  return db.prepare(
    `SELECT ${CHECKIN_COLUMNS}
     FROM sessions s JOIN checkins c ON c.user_id = s.user_id
     WHERE s.token_hash = ? AND s.kind = 'user'
     ORDER BY c.date`,
  ).bind(tokenHash);
}

// Profile photos. A payload needs only which participants have one and its version
// (see avatarUrl in src/lib/views.js), so every query here but one reads `user_id` and
// `version`, never `data`; `bytes > 0` leaves out the rows of removed photos, which are
// kept for their version (see clearAvatarStatement). Each payload asks for them in one
// query beside its others, never one per participant.

/** `{ user_id, version }` for everyone who has a photo. */
export function avatarVersionsQuery(db) {
  return db.prepare('SELECT user_id, version FROM avatars WHERE bytes > 0');
}

/** `{ user_id, version }` of one participant's photo: no row when there is none. */
export function userAvatarQuery(db, userId) {
  return db.prepare('SELECT user_id, version FROM avatars WHERE user_id = ? AND bytes > 0').bind(userId);
}

/** The same for the participant behind a session token, to ride in the same batch as the session lookup. */
export function sessionAvatarQuery(db, tokenHash) {
  return db.prepare(
    `SELECT a.user_id, a.version
     FROM sessions s JOIN avatars a ON a.user_id = s.user_id
     WHERE s.token_hash = ? AND s.kind = 'user' AND a.bytes > 0`,
  ).bind(tokenHash);
}

/** `{ version, bytes }` of a photo, without the photo: enough to answer HEAD and a revalidation. */
export function avatarHeadQuery(db, userId) {
  return db.prepare('SELECT version, bytes FROM avatars WHERE user_id = ? AND bytes > 0').bind(userId);
}

/** `{ version, bytes, data }`: the only query that reads a photo, for the route that sends it. */
export function avatarImageQuery(db, userId) {
  return db.prepare('SELECT version, bytes, data FROM avatars WHERE user_id = ? AND bytes > 0').bind(userId);
}

/**
 * Stores a participant's new photo (`image` from cleanAvatarImage) as version 1, or as
 * the next version when they have had one before. Nothing is stored for a participant
 * who has been removed meanwhile.
 */
export function saveAvatarStatement(db, userId, image, nowIso) {
  return db.prepare(
    `INSERT INTO avatars (user_id, version, bytes, data, updated_at)
     SELECT ?1, 1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)
     ON CONFLICT (user_id) DO UPDATE SET
       version = avatars.version + 1, bytes = excluded.bytes, data = excluded.data, updated_at = excluded.updated_at`,
  ).bind(userId, image.bytes.length, image.base64, nowIso);
}

/**
 * Removes a participant's photo, and does nothing when there is none. The row stays,
 * emptied, so that a later photo continues the version count: starting again at 1
 * would hand out an address that browsers may still hold the removed photo for.
 */
export function clearAvatarStatement(db, userId, nowIso) {
  return db.prepare("UPDATE avatars SET bytes = 0, data = '', updated_at = ?2 WHERE user_id = ?1 AND bytes > 0").bind(userId, nowIso);
}

// Push notifications. Every query here reads counts, times and texts only: a device's
// endpoint and keys are read by the routes that send to it and nowhere else.

/** `{ time }` of every enabled reminder for members who have not checked in, earliest first. */
export function reminderTimesQuery(db) {
  return db.prepare(
    "SELECT DISTINCT time FROM push_schedules WHERE enabled = 1 AND audience = 'not_checked_in' ORDER BY time",
  );
}

/** `{ user_id, devices }` for every member with notifications on somewhere. */
export function pushDeviceCountsQuery(db) {
  return db.prepare('SELECT user_id, COUNT(*) AS devices FROM push_subscriptions GROUP BY user_id');
}

/** The same for one member: no row when they have none. */
export function userPushDevicesQuery(db, userId) {
  return db.prepare('SELECT user_id, COUNT(*) AS devices FROM push_subscriptions WHERE user_id = ? GROUP BY user_id').bind(userId);
}

/** The organizer's automatic notifications, in the order of their times. */
export function pushSchedulesQuery(db) {
  return db.prepare('SELECT id, time, message, audience, enabled FROM push_schedules ORDER BY time, id');
}

/**
 * `{ schedule_id, date, sent }`: how many devices took each automatic notification, per
 * date from `sinceDate` on (older rows are removed by the cron run anyway).
 */
export function pushScheduleSentQuery(db, sinceDate) {
  return db.prepare(
    `SELECT schedule_id, date, COUNT(*) AS sent FROM push_schedule_sends
     WHERE date >= ? AND result = 'sent' GROUP BY schedule_id, date`,
  ).bind(sinceDate);
}

/**
 * The newest one-time messages and how far each has got. `pending` counts the devices
 * still waiting for one that is being sent: those that had notifications on when it
 * was written and have not had it yet.
 */
export function pushMessagesQuery(db, limit) {
  return db.prepare(
    `SELECT m.id, m.body, m.created_at, m.total, m.sent, m.failed,
       CASE WHEN m.finished_at IS NULL
            THEN (SELECT COUNT(*) FROM push_subscriptions s WHERE s.id <= m.last_subscription_id AND s.message_id < m.id)
            ELSE 0 END AS pending
     FROM push_messages m ORDER BY m.id DESC LIMIT ?`,
  ).bind(limit);
}

export function recentCheckinsQuery(db, limit) {
  return db.prepare(
    `SELECT user_id, date, acts, points, daily_count, extra_count, updated_at
     FROM checkins ORDER BY updated_at DESC LIMIT ?`,
  ).bind(limit);
}

export function rescoreAllCheckinsStatement(db) {
  return db.prepare(RESCORE_ALL_CHECKINS_SQL);
}

/** Leaderboard columns for one participant, or for everyone when `userId` is omitted. */
export function refreshAggregatesStatement(db, settings, userId = null) {
  const range = [settings.start_date, settings.end_date];
  const singleUser = userId !== null;
  return db.prepare(refreshAggregatesSql({ singleUser })).bind(...(singleUser ? [...range, userId] : range));
}

/**
 * Updates the given columns of one user. `changes` is built by the routes from a fixed
 * set of column names (never from request keys), so the column list is safe to inline.
 */
export function updateUserStatement(db, userId, changes) {
  const columns = Object.keys(changes);
  const assignments = columns.map((column) => `${column} = ?`).join(', ');
  return db.prepare(`UPDATE users SET ${assignments} WHERE id = ?`).bind(...columns.map((column) => changes[column]), userId);
}

/**
 * Which uniqueness rule a failed write to `users` broke: 'name', 'email', or null when
 * the error was something else.
 */
export function takenField(error) {
  const match = /UNIQUE constraint failed: users\.(name|email)_key/.exec(String(error?.message));
  return match ? match[1] : null;
}
