import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { buildWeeks, computePhase } from '../../src/lib/dates.js';
import { buildScoring, currentStreak, rankUsers, scoreOf, streakAnchor } from '../../src/lib/scoring.js';

const partsOf = ({ max_daily: daily, max_weekly: weekly, max_monthly: monthly }) => [daily, weekly, monthly];
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

describe('max score', () => {
  test('the default activities: every daily each day, every weekly each week, every monthly once', () => {
    const ofTier = (tier) => DEFAULT_ACTIVITIES.filter((activity) => activity.tier === tier);
    const pointsOf = (tier) => sum(ofTier(tier).map((activity) => activity.points));
    const days = 31;
    const weeks = 5;
    const scoring = buildScoring(DEFAULT_ACTIVITIES, days, weeks);
    assert.deepEqual(scoring, {
      max_points: pointsOf('daily') * days + pointsOf('weekly') * weeks + pointsOf('monthly'),
      daily_count: ofTier('daily').length,
      weekly_count: ofTier('weekly').length,
      monthly_count: ofTier('monthly').length,
      daily_points_per_day: pointsOf('daily'),
      max_daily: pointsOf('daily') * days,
      max_weekly: pointsOf('weekly') * weeks,
      max_monthly: pointsOf('monthly'),
    });
    assert.equal(sum(partsOf(scoring)), scoring.max_points);
  });

  test('the default list over the default dates: the three parts are worked out from the real calendar', () => {
    const { total_days: days, weeks } = computePhase(DEFAULT_SETTINGS, Date.parse(`${DEFAULT_SETTINGS.start_date}T12:00:00Z`));
    const scoring = buildScoring(DEFAULT_ACTIVITIES, days, weeks.length);
    const worked = { daily: 0, weekly: 0, monthly: 0 };
    for (const { tier, points } of DEFAULT_ACTIVITIES) {
      worked[tier] += points * { daily: days, weekly: weeks.length, monthly: 1 }[tier];
    }
    assert.deepEqual(partsOf(scoring), [worked.daily, worked.weekly, worked.monthly]);
    assert.equal(scoring.max_points, worked.daily + worked.weekly + worked.monthly);
  });

  test('each tier is multiplied by how often it can count, also when its activities are worth different amounts', () => {
    const activities = [
      { tier: 'daily', points: 2 },
      { tier: 'daily', points: 1 },
      { tier: 'weekly', points: 4 },
      { tier: 'weekly', points: 1 },
      { tier: 'monthly', points: 10 },
      { tier: 'monthly', points: 0 },
    ];
    // 3 a day for 10 days + 5 a week for 2 weeks + 10 once.
    const scoring = buildScoring(activities, 10, 2);
    assert.deepEqual(partsOf(scoring), [30, 10, 10]);
    assert.equal(scoring.max_points, 50);
    assert.equal(scoring.daily_points_per_day, 3);
    assert.equal(scoring.monthly_count, 2);
  });

  test('a short last week still counts as a whole week of weekly points', () => {
    const weekly = [{ tier: 'weekly', points: 3 }];
    // Eight days are one full week and one single-day week.
    assert.equal(buildWeeks('2026-12-01', '2026-12-08').length, 2);
    const scoring = buildScoring(weekly, 8, 2);
    assert.equal(scoring.max_weekly, 6);
    assert.equal(scoring.max_points, 6);
  });

  test('an empty tier adds nothing and the parts still add up', () => {
    const withoutWeekly = [{ tier: 'daily', points: 1 }, { tier: 'monthly', points: 5 }];
    const scoring = buildScoring(withoutWeekly, 31, 5);
    assert.deepEqual(partsOf(scoring), [31, 0, 5]);
    assert.equal(scoring.weekly_count, 0);
    assert.equal(scoring.max_points, 36);
  });

  test('no activities means nothing to score', () => {
    assert.deepEqual(buildScoring([], 31, 5), {
      max_points: 0, daily_count: 0, weekly_count: 0, monthly_count: 0, daily_points_per_day: 0,
      max_daily: 0, max_weekly: 0, max_monthly: 0,
    });
  });

  test('the parts always sum to the maximum', () => {
    const tiers = ['daily', 'weekly', 'monthly'];
    for (let seed = 1; seed <= 40; seed++) {
      const activities = Array.from({ length: seed % 9 }, (_, index) => ({
        tier: tiers[(seed + index) % 3], points: (seed * (index + 3)) % 11,
      }));
      const days = 1 + (seed * 7) % 62;
      const scoring = buildScoring(activities, days, Math.ceil(days / 7));
      assert.equal(sum(partsOf(scoring)), scoring.max_points, `seed ${seed}`);
    }
  });
});

describe('current streak', () => {
  const streak = (lastDate, runLength, anchor) => currentStreak({ last_date: lastDate, run_len: runLength }, anchor);

  test('counts when the run ends today', () => {
    assert.equal(streak('2026-12-10', 4, '2026-12-10'), 4);
  });

  test('still counts when the run ended yesterday (today is not over yet)', () => {
    assert.equal(streak('2026-12-09', 4, '2026-12-10'), 4);
  });

  test('is lost once a whole day was missed', () => {
    assert.equal(streak('2026-12-08', 4, '2026-12-10'), 0);
    assert.equal(streak('2026-12-01', 1, '2026-12-31'), 0);
  });

  test('is zero for someone who has never logged', () => {
    assert.equal(streak(null, 0, '2026-12-10'), 0);
  });

  test('the anchor stops at the end date, so a streak to the last day is kept forever', () => {
    assert.equal(streakAnchor('2026-12-10', '2026-12-31'), '2026-12-10');
    assert.equal(streakAnchor('2026-12-31', '2026-12-31'), '2026-12-31');
    assert.equal(streakAnchor('2027-03-01', '2026-12-31'), '2026-12-31');
    assert.equal(streak('2026-12-31', 9, streakAnchor('2027-03-01', '2026-12-31')), 9);
    assert.equal(streak('2026-12-30', 9, streakAnchor('2027-03-01', '2026-12-31')), 9);
    assert.equal(streak('2026-12-29', 9, streakAnchor('2027-03-01', '2026-12-31')), 0);
  });
});

describe('leaderboard order and ranks', () => {
  const user = (id, name, points, days, bonusPoints = 0) => ({ id, name, points, days, bonus_points: bonusPoints });

  test('the score is check-in points plus bonus points', () => {
    assert.equal(scoreOf(user(1, 'A', 40, 4)), 40);
    assert.equal(scoreOf(user(1, 'A', 40, 4, 25)), 65);
    assert.equal(scoreOf(user(1, 'A', 0, 0, 300)), 300);
  });

  test('orders by score, then days logged, then name without regard to case', () => {
    const ranked = rankUsers([
      user(1, 'zoe', 50, 5),
      user(2, 'Adam', 50, 5),
      user(3, 'Mia', 50, 6),
      user(4, 'Lee', 80, 2),
      user(5, 'bob', 50, 5),
    ]);
    assert.deepEqual(ranked.map((entry) => entry.name), ['Lee', 'Mia', 'Adam', 'bob', 'zoe']);
  });

  test('equal score and days share a rank and the next rank skips', () => {
    const ranked = rankUsers([
      user(1, 'A', 100, 10),
      user(2, 'B', 90, 9),
      user(3, 'C', 90, 9),
      user(4, 'D', 70, 9),
    ]);
    assert.deepEqual(ranked.map((entry) => entry.rank), [1, 2, 2, 4]);
  });

  test('the same score with different days are different ranks', () => {
    const ranked = rankUsers([user(1, 'A', 90, 8), user(2, 'B', 90, 9), user(3, 'C', 90, 9), user(4, 'D', 90, 7)]);
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['B', 1], ['C', 1], ['A', 3], ['D', 4]]);
  });

  test('bonus points lift a participant past people with more check-in points', () => {
    const ranked = rankUsers([
      user(1, 'Online', 120, 10),
      user(2, 'Paper', 0, 0, 150),
      user(3, 'Mixed', 60, 5, 50),
    ]);
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['Paper', 1], ['Online', 2], ['Mixed', 3]]);
  });

  test('a tie is decided on the score, however it is made up', () => {
    const ranked = rankUsers([
      user(1, 'Cy', 100, 7),
      user(2, 'Bo', 70, 7, 30),
      user(3, 'Al', 40, 6, 60),
      user(4, 'Di', 99, 7),
    ]);
    // Bo and Cy are level on score and days; Al has the same score from fewer days.
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['Bo', 1], ['Cy', 1], ['Al', 3], ['Di', 4]]);
  });

  test('everyone on zero shares first place', () => {
    const ranked = rankUsers([user(1, 'Cy', 0, 0), user(2, 'Al', 0, 0), user(3, 'Bo', 0, 0)]);
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['Al', 1], ['Bo', 1], ['Cy', 1]]);
  });

  test('keeps the other fields and does not reorder the input', () => {
    const input = [{ ...user(1, 'B', 1, 1), goal: 'x' }, { ...user(2, 'A', 2, 1), goal: 'y' }];
    const ranked = rankUsers(input);
    assert.deepEqual(ranked[0], { id: 2, name: 'A', points: 2, days: 1, bonus_points: 0, goal: 'y', rank: 1 });
    assert.equal(input[0].name, 'B');
    assert.deepEqual(rankUsers([]), []);
  });
});
