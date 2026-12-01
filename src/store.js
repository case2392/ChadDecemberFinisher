// Every SQL statement that more than one route needs. All of them are prepared
// statements; the callers decide how to batch them.

import { RESCORE_ALL_CHECKINS_SQL, refreshAggregatesSql } from './lib/sql.js';

export const TIER_ORDER = "CASE tier WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END";

// What the leaderboard is built from. Public pages are answered from these columns
// only, so an email address or PIN hash is never even loaded for them.
const PUBLIC_USER_COLUMNS = `u.id, u.name, u.goal, u.points, u.bonus_points, u.days, u.total_acts,
  u.last_date, u.run_len, u.best_streak, u.created_at`;

const PRIVATE_USER_COLUMNS = `${PUBLIC_USER_COLUMNS}, u.email, u.bonus_note, u.last_active_at, u.locked_until`;

// Competition rank: one more than the number of people strictly ahead on (score, days).
const RANK_COLUMN = `1 + (SELECT COUNT(*) FROM users ahead
  WHERE ahead.points + ahead.bonus_points > u.points + u.bonus_points
     OR (ahead.points + ahead.bonus_points = u.points + u.bonus_points AND ahead.days > u.days)) AS rank`;

// A row in `uploads` has size 0 while its chunks are still being written (see uploads.js);
// only finished files are ever counted or listed.
const UPLOAD_COUNT_COLUMN = '(SELECT COUNT(*) FROM uploads f WHERE f.user_id = u.id AND f.size > 0) AS upload_count';

const CHECKIN_COLUMNS = 'c.date, c.acts, c.points, c.daily_count, c.extra_count, c.updated_at';
const UPLOAD_COLUMNS = 'f.id, f.filename, f.size, f.created_at';
const NEWEST_UPLOAD_FIRST = 'f.created_at DESC, f.id DESC';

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
  return db.prepare(`SELECT ${PRIVATE_USER_COLUMNS}, ${UPLOAD_COUNT_COLUMN} FROM users u`);
}

export function userWithRankQuery(db, userId) {
  return db
    .prepare(`SELECT ${PRIVATE_USER_COLUMNS}, ${RANK_COLUMN}, ${UPLOAD_COUNT_COLUMN} FROM users u WHERE u.id = ?`)
    .bind(userId);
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

export function recentCheckinsQuery(db, limit) {
  return db.prepare(
    `SELECT user_id, date, acts, points, daily_count, extra_count, updated_at
     FROM checkins ORDER BY updated_at DESC LIMIT ?`,
  ).bind(limit);
}

/** One participant's finished uploads, newest first. */
export function userUploadsQuery(db, userId) {
  return db.prepare(
    `SELECT ${UPLOAD_COLUMNS} FROM uploads f WHERE f.user_id = ? AND f.size > 0 ORDER BY ${NEWEST_UPLOAD_FIRST}`,
  ).bind(userId);
}

export function sessionUploadsQuery(db, tokenHash) {
  return db.prepare(
    `SELECT ${UPLOAD_COLUMNS}
     FROM sessions s JOIN uploads f ON f.user_id = s.user_id
     WHERE s.token_hash = ? AND s.kind = 'user' AND f.size > 0
     ORDER BY ${NEWEST_UPLOAD_FIRST}`,
  ).bind(tokenHash);
}

/** Every finished upload with its owner's name, newest first. */
export function allUploadsQuery(db) {
  return db.prepare(
    `SELECT ${UPLOAD_COLUMNS}, f.user_id, u.name AS user_name
     FROM uploads f JOIN users u ON u.id = f.user_id
     WHERE f.size > 0
     ORDER BY ${NEWEST_UPLOAD_FIRST}`,
  );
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
