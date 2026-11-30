import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES } from '../../src/defaults.js';
import { buildScoring, currentStreak, rankUsers, streakAnchor } from '../../src/lib/scoring.js';

describe('max score', () => {
  test('the default activities over December add up to 820', () => {
    assert.deepEqual(buildScoring(DEFAULT_ACTIVITIES, 31, 5), {
      max_points: 820,
      daily_count: 20,
      weekly_count: 10,
      monthly_count: 10,
      daily_points_per_day: 20,
    });
  });

  test('each tier is multiplied by how often it can count', () => {
    const activities = [
      { tier: 'daily', points: 2 },
      { tier: 'daily', points: 1 },
      { tier: 'weekly', points: 4 },
      { tier: 'monthly', points: 10 },
      { tier: 'monthly', points: 0 },
    ];
    // 3 a day for 10 days + 4 a week for 2 weeks + 10 once.
    assert.equal(buildScoring(activities, 10, 2).max_points, 30 + 8 + 10);
    assert.equal(buildScoring(activities, 10, 2).daily_points_per_day, 3);
    assert.equal(buildScoring(activities, 10, 2).monthly_count, 2);
  });

  test('a short last week still counts as a whole week of weekly points', () => {
    const weekly = [{ tier: 'weekly', points: 3 }];
    assert.equal(buildScoring(weekly, 8, 2).max_points, 6);
  });

  test('no activities means nothing to score', () => {
    assert.deepEqual(buildScoring([], 31, 5), {
      max_points: 0, daily_count: 0, weekly_count: 0, monthly_count: 0, daily_points_per_day: 0,
    });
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
  const user = (id, name, points, days) => ({ id, name, points, days });

  test('orders by points, then days logged, then name without regard to case', () => {
    const ranked = rankUsers([
      user(1, 'zoe', 50, 5),
      user(2, 'Adam', 50, 5),
      user(3, 'Mia', 50, 6),
      user(4, 'Lee', 80, 2),
      user(5, 'bob', 50, 5),
    ]);
    assert.deepEqual(ranked.map((entry) => entry.name), ['Lee', 'Mia', 'Adam', 'bob', 'zoe']);
  });

  test('equal points and days share a rank and the next rank skips', () => {
    const ranked = rankUsers([
      user(1, 'A', 100, 10),
      user(2, 'B', 90, 9),
      user(3, 'C', 90, 9),
      user(4, 'D', 70, 9),
    ]);
    assert.deepEqual(ranked.map((entry) => entry.rank), [1, 2, 2, 4]);
  });

  test('the same points with different days are different ranks', () => {
    const ranked = rankUsers([user(1, 'A', 90, 8), user(2, 'B', 90, 9), user(3, 'C', 90, 9), user(4, 'D', 90, 7)]);
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['B', 1], ['C', 1], ['A', 3], ['D', 4]]);
  });

  test('everyone on zero shares first place', () => {
    const ranked = rankUsers([user(1, 'Cy', 0, 0), user(2, 'Al', 0, 0), user(3, 'Bo', 0, 0)]);
    assert.deepEqual(ranked.map((entry) => [entry.name, entry.rank]), [['Al', 1], ['Bo', 1], ['Cy', 1]]);
  });

  test('keeps the other fields and does not reorder the input', () => {
    const input = [{ ...user(1, 'B', 1, 1), goal: 'x' }, { ...user(2, 'A', 2, 1), goal: 'y' }];
    const ranked = rankUsers(input);
    assert.deepEqual(ranked[0], { id: 2, name: 'A', points: 2, days: 1, goal: 'y', rank: 1 });
    assert.equal(input[0].name, 'B');
    assert.deepEqual(rankUsers([]), []);
  });
});
