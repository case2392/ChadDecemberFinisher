// Every SQL statement that more than one route needs. All of them are prepared
// statements; the callers decide how to batch them.

import { RESCORE_ALL_CHECKINS_SQL, refreshAggregatesSql } from './lib/sql.js';

export const TIER_ORDER = "CASE tier WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END";

const USER_COLUMNS = `u.id, u.name, u.email, u.goal, u.points, u.days, u.total_acts, u.last_date,
  u.run_len, u.best_streak, u.created_at, u.last_active_at, u.locked_until`;

// Competition rank: one more than the number of people strictly ahead on (points, days).
const RANK_COLUMN = `1 + (SELECT COUNT(*) FROM users ahead
  WHERE ahead.points > u.points OR (ahead.points = u.points AND ahead.days > u.days)) AS rank`;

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

/** How often each activity appears in any check-in. */
export function timesLoggedQuery(db) {
  return db.prepare(
    'SELECT logged.value AS id, COUNT(*) AS times FROM checkins c, json_each(c.acts) logged GROUP BY logged.value',
  );
}

export function allUsersQuery(db) {
  return db.prepare(`SELECT ${USER_COLUMNS} FROM users u`);
}

export function userWithRankQuery(db, userId) {
  return db.prepare(`SELECT ${USER_COLUMNS}, ${RANK_COLUMN} FROM users u WHERE u.id = ?`).bind(userId);
}

/** The signed-in participant behind a session token, with their rank. */
export function sessionUserQuery(db, tokenHash) {
  return db.prepare(
    `SELECT ${USER_COLUMNS}, ${RANK_COLUMN}, s.expires_at AS session_expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.kind = 'user'`,
  ).bind(tokenHash);
}

export function userCheckinsQuery(db, userId) {
  return db.prepare(
    'SELECT date, acts, points, daily_count, extra_count, updated_at FROM checkins WHERE user_id = ? ORDER BY date',
  ).bind(userId);
}

/** Check-ins of the participant behind a session token, so they can ride in the same batch as the session lookup. */
export function sessionCheckinsQuery(db, tokenHash) {
  return db.prepare(
    `SELECT c.date, c.acts, c.points, c.daily_count, c.extra_count, c.updated_at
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

/** True when a failed write was the UNIQUE constraint on participant names. */
export function isNameTakenError(error) {
  return /UNIQUE constraint failed: users\.name_key/.test(String(error?.message));
}
