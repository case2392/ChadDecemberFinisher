// CSV downloads for the organizer.

import { badRequest, fileResponse } from '../http.js';
import { toCsv } from '../lib/csv.js';
import { computePhase, listDates, weekIndexOf } from '../lib/dates.js';
import { currentStreak, rankUsers, scoreOf, streakAnchor } from '../lib/scoring.js';
import { parseSettings, settingsQuery } from '../settings.js';
import { TIER_ORDER, allUsersQuery } from '../store.js';

function leaderboardRows(users, anchor) {
  const header = [
    'rank', 'name', 'email', 'score', 'checkin_points', 'bonus_points', 'bonus_note', 'days_logged',
    'current_streak', 'best_streak', 'uploads', 'joined_at', 'last_active_at',
  ];
  const rows = rankUsers(users).map((user) => [
    user.rank, user.name, user.email, scoreOf(user), user.points, user.bonus_points, user.bonus_note, user.days,
    currentStreak(user, anchor), user.best_streak, user.upload_count, user.created_at, user.last_active_at,
  ]);
  return [header, ...rows];
}

/** Long format: one row per logged activity, with the challenge week numbered from 1. */
function checkinRows(loggedActivities, settings) {
  const header = ['name', 'date', 'week', 'tier', 'activity', 'points'];
  const rows = loggedActivities.map((row) => [
    row.name, row.date, weekIndexOf(row.date, settings.start_date) + 1, row.tier, row.label, row.points,
  ]);
  return [header, ...rows];
}

/**
 * Matrix: one row per participant with a column per challenge date holding that day's
 * points (blank = not logged), then the bonus points and the total score.
 */
function dailyRows(users, dayPoints, settings) {
  const dates = listDates(settings.start_date, settings.end_date);
  const pointsByUser = new Map();
  for (const { user_id: userId, date, points } of dayPoints) {
    if (!pointsByUser.has(userId)) pointsByUser.set(userId, new Map());
    pointsByUser.get(userId).set(date, points);
  }
  const rows = rankUsers(users).map((user) => {
    const days = pointsByUser.get(user.id) ?? new Map();
    return [user.name, ...dates.map((date) => days.get(date) ?? ''), user.bonus_points, scoreOf(user)];
  });
  return [['name', ...dates, 'bonus', 'total'], ...rows];
}

function loggedActivitiesQuery(db, settings) {
  return db
    .prepare(
      `SELECT u.name, c.date, a.tier, a.label, a.points
       FROM checkins c
       JOIN users u ON u.id = c.user_id
       JOIN json_each(c.acts) logged
       JOIN activities a ON a.id = logged.value
       WHERE c.date BETWEEN ? AND ?
       ORDER BY u.name_key, c.date, ${TIER_ORDER}, a.sort, a.id`,
    )
    .bind(settings.start_date, settings.end_date);
}

function dayPointsQuery(db, settings) {
  return db
    .prepare('SELECT user_id, date, points FROM checkins WHERE date BETWEEN ? AND ?')
    .bind(settings.start_date, settings.end_date);
}

async function buildRows(ctx, type, settings, today) {
  const db = ctx.db;
  if (type === 'leaderboard') {
    const users = (await allUsersQuery(db).all()).results;
    return leaderboardRows(users, streakAnchor(today, settings.end_date));
  }
  if (type === 'checkins') {
    return checkinRows((await loggedActivitiesQuery(db, settings).all()).results, settings);
  }
  const [users, dayPoints] = await db.batch([allUsersQuery(db), dayPointsQuery(db, settings)]);
  return dailyRows(users.results, dayPoints.results, settings);
}

export async function exportCsv(ctx) {
  const type = ctx.url.searchParams.get('type');
  if (!['leaderboard', 'checkins', 'daily'].includes(type)) {
    throw badRequest('Choose what to export with ?type=leaderboard, ?type=checkins or ?type=daily.', 'type');
  }
  const settings = parseSettings((await settingsQuery(ctx.db).all()).results);
  const { today } = computePhase(settings, ctx.now);
  const rows = await buildRows(ctx, type, settings, today);
  return fileResponse(toCsv(rows), 'text/csv; charset=utf-8', `december-finisher-${type}-${today}.csv`);
}
