// The SQL that keeps scores honest. It lives here as plain text, free of anything
// Worker-specific, so the unit tests can run the very same statements against an
// in-memory SQLite database.

/**
 * Re-derives points and tier counts of every check-in from the current activities.
 * Only rows whose figures actually change are written: D1 bills every row written, and
 * most recalculations (archiving an activity, pressing "Recalculate") change few or none.
 */
export const RESCORE_ALL_CHECKINS_SQL = `
  UPDATE checkins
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
  WHERE checkins.user_id = fresh.user_id AND checkins.date = fresh.date
    AND (checkins.points IS NOT fresh.points OR checkins.daily_count IS NOT fresh.daily_count
         OR checkins.extra_count IS NOT fresh.extra_count)`;

/**
 * Rebuilds the leaderboard columns on `users` from the check-ins dated inside the
 * challenge (?1 = start date, ?2 = end date). With `singleUser` it touches only the
 * participant bound as ?3 and reads only their rows.
 *
 * Consecutive dates share the same (date − row number), which groups a participant's
 * check-ins into runs: the longest run is the best streak, and the most recent run is
 * the one a current streak is read from.
 */
export function refreshAggregatesSql({ singleUser }) {
  return `
  UPDATE users
  SET points = fresh.points, days = fresh.days, total_acts = fresh.total_acts,
      last_date = fresh.last_date, run_len = fresh.run_len, best_streak = fresh.best_streak
  FROM (
    WITH logged AS (
      SELECT user_id, date, points, daily_count + extra_count AS acts,
             julianday(date) - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY date) AS run_id
      FROM checkins
      WHERE date BETWEEN ?1 AND ?2 ${singleUser ? 'AND user_id = ?3' : ''}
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
    ${singleUser ? 'WHERE u.id = ?3' : ''}
  ) AS fresh
  WHERE users.id = fresh.user_id`;
}

/**
 * Stores one check-in (insert or replace).
 *
 * Parameters: ?1 user id, ?2 date, ?3 activity ids as a JSON array, ?4 now,
 * ?5/?6 challenge start/end, ?7 the monthly ids among ?3 (JSON array),
 * ?8/?9 first/last date of the challenge week of ?2, ?10 the weekly ids among ?3.
 *
 * Points are computed from the activities as they are at this instant. Nothing is
 * written when the participant is gone, or when another of their dates already holds
 * one of the monthly ids (anywhere in the challenge) or one of the weekly ids (in the
 * same week) — the guard that keeps "once per week" true even if two saves race.
 * Re-saving identical activities leaves `updated_at` alone so the feed does not reshuffle.
 */
export const STORE_CHECKIN_SQL = `
  INSERT INTO checkins (user_id, date, acts, points, daily_count, extra_count, updated_at)
  SELECT ?1, ?2, ?3, score.points, score.daily_count, score.extra_count, ?4
  FROM (
    SELECT COALESCE(SUM(a.points), 0) AS points,
           COALESCE(SUM(a.tier = 'daily'), 0) AS daily_count,
           COALESCE(SUM(a.tier <> 'daily'), 0) AS extra_count
    FROM json_each(?3) logged JOIN activities a ON a.id = logged.value
  ) AS score
  WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)
    AND NOT EXISTS (
      SELECT 1 FROM checkins other, json_each(other.acts) held
      WHERE other.user_id = ?1 AND other.date <> ?2 AND other.date BETWEEN ?5 AND ?6
        AND (held.value IN (SELECT value FROM json_each(?7))
             OR (other.date BETWEEN ?8 AND ?9 AND held.value IN (SELECT value FROM json_each(?10))))
    )
  ON CONFLICT (user_id, date) DO UPDATE SET
    acts = excluded.acts,
    points = excluded.points,
    daily_count = excluded.daily_count,
    extra_count = excluded.extra_count,
    updated_at = CASE WHEN checkins.acts = excluded.acts THEN checkins.updated_at ELSE excluded.updated_at END`;
