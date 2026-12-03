// Turning database rows into the exact JSON shapes of the API. Nothing here reads the
// database or the clock; callers pass in what they loaded.

import { computePhase, dateInZone, isChallengeDay } from './dates.js';
import { topThreeText } from './push-text.js';
import { buildScoring, currentStreak, rankUsers, streakAnchor } from './scoring.js';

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

/** user id → version of their profile photo, from the rows of an avatar versions query. */
export function avatarVersions(rows) {
  return new Map(rows.map((row) => [row.user_id, row.version]));
}

/**
 * `avatar_url` of every shape a participant is drawn from: the address of their photo,
 * or null without one. The version makes a new photo a new address, so the photo can
 * be cached for good (see getAvatar in src/routes/public.js).
 */
export function avatarUrl(userId, versions) {
  const version = versions.get(userId);
  return version === undefined ? null : `/api/avatars/${userId}?v=${version}`;
}

/** Just the streak anchor, for shapes that need nothing else from the phase. */
export function streakContext(settings, nowMs) {
  return { anchor: streakAnchor(dateInZone(nowMs, settings.timezone), settings.end_date) };
}

/** `activities` of /api/state: the active list, built field by field like every other shape. */
export function activityList(activities) {
  return activities.map((activity) => ({
    id: activity.id,
    tier: activity.tier,
    label: activity.label,
    points: activity.points,
    sort: activity.sort,
  }));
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
 * material. `points` is the score, as everywhere in the API. `avatars` here and below
 * is the map from avatarVersions.
 */
export function buildLeaderboard(users, { phase, anchor }, avatars) {
  return rankUsers(users).map((user) => ({
    rank: user.rank,
    id: user.id,
    name: user.name,
    avatar_url: avatarUrl(user.id, avatars),
    goal: user.goal,
    points: user.points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    logged_today: user.last_date === phase.today,
    joined_at: user.created_at,
  }));
}

export function publicProfile(user, { anchor }, avatars) {
  return {
    id: user.id,
    name: user.name,
    avatar_url: avatarUrl(user.id, avatars),
    goal: user.goal,
    points: user.points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
    joined_at: user.created_at,
  };
}

/** A participant's view of their own account: the only non-admin shape that carries an email. */
export function ownProfile(user, { anchor }, avatars) {
  return {
    id: user.id,
    name: user.name,
    avatar_url: avatarUrl(user.id, avatars),
    email: user.email,
    goal: user.goal,
    joined_at: user.created_at,
    points: user.points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
  };
}

/** user id → how many devices have notifications on, from the rows of a device count query. */
export function pushDeviceCounts(rows) {
  return new Map(rows.map((row) => [row.user_id, row.devices]));
}

/** `pushDevices` is the map from pushDeviceCounts. */
export function adminProfile(user, { anchor }, nowIso, avatars, pushDevices = new Map()) {
  return {
    id: user.id,
    name: user.name,
    avatar_url: avatarUrl(user.id, avatars),
    email: user.email,
    goal: user.goal,
    points: user.points,
    days: user.days,
    streak: currentStreak(user, anchor),
    best_streak: user.best_streak,
    rank: user.rank,
    last_date: user.last_date,
    joined_at: user.created_at,
    last_active_at: user.last_active_at,
    locked: isLocked(user, nowIso),
    push_devices: pushDevices.get(user.id) ?? 0,
  };
}

/**
 * `push` of the organizer's overview: whether push is set up, how many members and
 * devices have notifications on, the automatic notifications with how many devices
 * took each today, the newest one-time messages, and what {top_3} would say now, from
 * `users` (everyone's points and days). Never an endpoint or a key.
 */
export function pushOverview({ configured, deviceRows, scheduleRows, sentRows, messageRows, today, users }) {
  const sentToday = new Map(sentRows.filter((row) => row.date === today).map((row) => [row.schedule_id, row.sent]));
  return {
    configured,
    members: deviceRows.length,
    devices: deviceRows.reduce((sum, row) => sum + row.devices, 0),
    top_3: topThreeText(users),
    schedules: scheduleRows.map((row) => ({
      id: row.id,
      time: row.time,
      message: row.message,
      audience: row.audience,
      enabled: row.enabled === 1,
      sent_today: sentToday.get(row.id) ?? 0,
    })),
    messages: messageRows.map((row) => ({
      id: row.id,
      body: row.body,
      created_at: row.created_at,
      total: row.total,
      sent: row.sent,
      failed: row.failed,
      pending: row.pending,
    })),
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
