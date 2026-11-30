// Every SQL statement that more than one route needs. All of them are prepared
// statements; the callers decide how to batch them.

const TIER_ORDER = "CASE tier WHEN 'daily' THEN 0 WHEN 'weekly' THEN 1 ELSE 2 END";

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

/** The signed-in participant behind a session token, with rank and PIN material for re-verification. */
export function sessionUserQuery(db, tokenHash) {
  return db.prepare(
    `SELECT ${USER_COLUMNS}, ${RANK_COLUMN}, u.pin_hash, u.pin_salt, s.expires_at AS session_expires_at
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

/** Re-derives points and tier counts of every check-in from the current activities. */
export function rescoreAllCheckinsStatement(db) {
  return db.prepare(
    `UPDATE checkins
     SET points = fresh.points, daily_count = fresh.daily_count, extra_count = fresh.extra_count
     FROM (
       SELECT c.user_id, c.date,
              COALESCE(SUM(a.points), 0) AS points,
              COALESCE(SUM(a.tier = 'daily'), 0) AS daily_count,
              COALESCE(SUM(a.tier <> 'daily'), 0) AS extra_count
       FROM checkins c, json_each(c.acts) logged
       LEFT JOIN activities a ON a.id = logged.value
       GROUP BY c.user_id, c.date
     ) AS fresh
     WHERE checkins.user_id = fresh.user_id AND checkins.date = fresh.date`,
  );
}

/**
 * Rebuilds the leaderboard columns on `users` from the check-ins that fall inside the
 * challenge dates — for one participant, or for everyone when `userId` is omitted.
 *
 * Consecutive dates share the same (date − row number), which groups each participant's
 * check-ins into runs; the longest run is the best streak and the most recent run is
 * the one a current streak is read from.
 */
export function refreshAggregatesStatement(db, settings, userId = null) {
  const onlyUser = userId === null ? '' : 'AND user_id = ?3';
  const onlyUserRow = userId === null ? '' : 'WHERE u.id = ?3';
  const statement = db.prepare(
    `UPDATE users
     SET points = fresh.points, days = fresh.days, total_acts = fresh.total_acts,
         last_date = fresh.last_date, run_len = fresh.run_len, best_streak = fresh.best_streak
     FROM (
       WITH logged AS (
         SELECT user_id, date, points, daily_count + extra_count AS acts,
                julianday(date) - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY date) AS run_id
         FROM checkins
         WHERE date BETWEEN ?1 AND ?2 ${onlyUser}
       ),
       runs AS (
         SELECT user_id, COUNT(*) AS length, MAX(date) AS ends_on, SUM(points) AS points, SUM(acts) AS acts
         FROM logged GROUP BY user_id, run_id
       ),
       newest_first AS (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY ends_on DESC) AS recency FROM runs
       ),
       summary AS (
         SELECT user_id, SUM(points) AS points, SUM(length) AS days, SUM(acts) AS total_acts,
                MAX(ends_on) AS last_date, MAX(length) AS best_streak,
                MAX(CASE WHEN recency = 1 THEN length END) AS run_len
         FROM newest_first GROUP BY user_id
       )
       SELECT u.id AS user_id,
              COALESCE(summary.points, 0) AS points, COALESCE(summary.days, 0) AS days,
              COALESCE(summary.total_acts, 0) AS total_acts, summary.last_date AS last_date,
              COALESCE(summary.run_len, 0) AS run_len, COALESCE(summary.best_streak, 0) AS best_streak
       FROM users u LEFT JOIN summary ON summary.user_id = u.id
       ${onlyUserRow}
     ) AS fresh
     WHERE users.id = fresh.user_id`,
  );
  const range = [settings.start_date, settings.end_date];
  return userId === null ? statement.bind(...range) : statement.bind(...range, userId);
}
