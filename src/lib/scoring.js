// Scoring rules that can be worked out without a database: the maximum score, streaks
// at read time, and leaderboard order and ranks. A participant's score is the `points`
// column of their row: the sum of their check-ins' points.

import { addDays } from './dates.js';

export const TIERS = ['daily', 'weekly', 'monthly'];

/**
 * The `scoring` object of the API, from the activities that are currently active.
 * The maximum is given with its three parts so the Rules page can show the working:
 * every daily activity on every day, every weekly one in every challenge week (a short
 * last week still counts as a week), and every monthly one once.
 */
export function buildScoring(activeActivities, totalDays, weekCount) {
  const count = { daily: 0, weekly: 0, monthly: 0 };
  const points = { daily: 0, weekly: 0, monthly: 0 };
  for (const activity of activeActivities) {
    count[activity.tier] += 1;
    points[activity.tier] += activity.points;
  }
  const maxDaily = points.daily * totalDays;
  const maxWeekly = points.weekly * weekCount;
  const maxMonthly = points.monthly;
  return {
    max_points: maxDaily + maxWeekly + maxMonthly,
    daily_count: count.daily,
    weekly_count: count.weekly,
    monthly_count: count.monthly,
    daily_points_per_day: points.daily,
    max_daily: maxDaily,
    max_weekly: maxWeekly,
    max_monthly: maxMonthly,
  };
}

/** Streaks are measured up to today, or to the last challenge day once it is over. */
export function streakAnchor(today, endDate) {
  return today < endDate ? today : endDate;
}

/**
 * Current streak from the stored run ending on the participant's latest logged date.
 * The run still counts when it ends the day before the anchor, so a streak is only
 * lost once a whole day has gone by without a check-in.
 */
export function currentStreak({ last_date: lastDate, run_len: runLength }, anchor) {
  if (!lastDate) return 0;
  return lastDate >= addDays(anchor, -1) ? runLength : 0;
}

function compareStanding(a, b) {
  if (a.points !== b.points) return b.points - a.points;
  if (a.days !== b.days) return b.days - a.days;
  const nameA = a.name.toLowerCase();
  const nameB = b.name.toLowerCase();
  if (nameA !== nameB) return nameA < nameB ? -1 : 1;
  return a.id - b.id;
}

/**
 * Leaderboard order (score, then days logged, then name) with competition ranks:
 * participants level on score and days share a rank and the next rank skips (1, 2, 2, 4).
 */
export function rankUsers(users) {
  const ordered = [...users].sort(compareStanding);
  let rank = 0;
  return ordered.map((user, index) => {
    const previous = ordered[index - 1];
    if (!previous || previous.points !== user.points || previous.days !== user.days) rank = index + 1;
    return { ...user, rank };
  });
}
