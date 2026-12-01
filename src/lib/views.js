// Turning database rows into the exact JSON shapes of the API. Nothing here reads the
// database or the clock; callers pass in what they loaded.

import { computePhase, dateInZone, isChallengeDay } from './dates.js';
import { buildScoring, currentStreak, rankUsers, scoreOf, streakAnchor } from './scoring.js';
import { MAX_TOTAL_UPLOAD_BYTES } from './uploads.js';

const FEED_LENGTH = 20;

/** Phase, scoring and the streak anchor: the context every user-facing shape needs. */
export function buildChallenge(settings, activeActivities, nowMs) {
  const phase = computePhase(settings, nowMs);
  return {
    settings,
    phase,
    scoring: buildScoring(activeActivities, phase.total_days, phase.weeks.length),
    anchor: streakAnchor(phase.today, settings.end_date),
  };
}

/** Just the streak anchor, for shapes that need nothing else from the phase. */
export function streakContext(settings, nowMs) {
  return { anchor: streakAnchor(dateInZone(nowMs, settings.timezone), settings.end_date) };
}

export function buildStats(users, today) {
  return {
    participants: users.length,
    checkins_today: users.filter((user) => user.last_date === today).length,
    total_activities: users.reduce((sum, user) => sum + user.total_acts, 0),
  };
}

/**
 * Ranked public leaderboard rows. Deliberately built field by field: no email, no PIN
 * material. `points` is the score (check-in points plus bonus), as everywhere in the API.
 */
export function buildLeaderboard(users, { phase, anchor }) {
  return rankUsers(users).map((user) => ({
    rank: user.rank,
    id: user.id,
    name: user.name,
    goal: user.goal,
    points: scoreOf(user),
    bonus_points: user.bonus_points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    logged_today: user.last_date === phase.today,
    joined_at: user.created_at,
  }));
}

export function publicProfile(user, { anchor }) {
  return {
    id: user.id,
    name: user.name,
    goal: user.goal,
    points: scoreOf(user),
    bonus_points: user.bonus_points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
    joined_at: user.created_at,
  };
}

/** A participant's view of their own account: the only non-admin shape that carries an email. */
export function ownProfile(user, { anchor }) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    goal: user.goal,
    joined_at: user.created_at,
    points: scoreOf(user),
    bonus_points: user.bonus_points,
    bonus_note: user.bonus_note,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
  };
}

export function adminProfile(user, { anchor }, nowIso) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    goal: user.goal,
    points: scoreOf(user),
    bonus_points: user.bonus_points,
    bonus_note: user.bonus_note,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
    last_date: user.last_date,
    joined_at: user.created_at,
    last_active_at: user.last_active_at,
    locked: isLocked(user, nowIso),
    upload_count: user.upload_count,
  };
}

export function isLocked(user, nowIso) {
  return user.locked_until !== null && user.locked_until > nowIso;
}

function insideChallenge(rows, settings) {
  return rows.filter((row) => isChallengeDay(row.date, settings));
}

/** `checkins` of /api/me: date → what was logged. Days outside the challenge dates never count. */
export function checkinsByDate(rows, settings) {
  const byDate = {};
  for (const row of insideChallenge(rows, settings)) {
    byDate[row.date] = {
      activities: JSON.parse(row.acts),
      points: row.points,
      daily: row.daily_count,
      extras: row.extra_count,
      updated_at: row.updated_at,
    };
  }
  return byDate;
}

/** `days` of a public profile: date → totals only, for the heatmap. */
export function daysByDate(rows, settings) {
  const byDate = {};
  for (const row of insideChallenge(rows, settings)) {
    byDate[row.date] = { points: row.points, daily: row.daily_count, extras: row.extra_count };
  }
  return byDate;
}

/** `uploads` of /api/me: a participant's own files, in the order given (newest first). */
export function uploadList(rows) {
  return rows.map((row) => ({ id: row.id, filename: row.filename, size: row.size, created_at: row.created_at }));
}

/** `uploads` and `storage` of the admin overview. */
export function adminUploads(rows) {
  return {
    uploads: rows.map((row) => ({
      id: row.id,
      user_id: row.user_id,
      user_name: row.user_name,
      filename: row.filename,
      size: row.size,
      created_at: row.created_at,
    })),
    storage: {
      upload_bytes: rows.reduce((sum, row) => sum + row.size, 0),
      upload_limit_bytes: MAX_TOTAL_UPLOAD_BYTES,
    },
  };
}

function checkinFeedItem(row, name, activeDailyIds) {
  const logged = new Set(JSON.parse(row.acts));
  // Counted against the list as it is now. The stored daily_count also holds daily
  // activities archived since, which would read as "11 of 10 daily".
  const daily = activeDailyIds.filter((id) => logged.has(id)).length;
  return {
    type: 'checkin',
    user_id: row.user_id,
    name,
    date: row.date,
    daily,
    daily_total: activeDailyIds.length,
    extras: row.extra_count,
    points: row.points,
    perfect: activeDailyIds.length > 0 && daily === activeDailyIds.length,
    at: row.updated_at,
  };
}

/** The most recent check-ins and joins merged into one list, newest first. */
export function buildFeed(recentCheckins, users, activeActivities, settings) {
  const names = new Map(users.map((user) => [user.id, user.name]));
  const activeDailyIds = activeActivities.filter((activity) => activity.tier === 'daily').map((activity) => activity.id);

  const checkins = insideChallenge(recentCheckins, settings)
    .filter((row) => names.has(row.user_id))
    .map((row) => checkinFeedItem(row, names.get(row.user_id), activeDailyIds));
  const joins = users.map((user) => ({ type: 'join', user_id: user.id, name: user.name, at: user.created_at }));

  return [...checkins, ...joins]
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, FEED_LENGTH);
}
