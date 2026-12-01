// Runs the production scoring SQL against an in-memory SQLite database: the same
// statements D1 executes, with the same schema.

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { addDays, weekIndexOf } from '../../src/lib/dates.js';
import { rankUsers } from '../../src/lib/scoring.js';
import { RESCORE_ALL_CHECKINS_SQL, STORE_CHECKIN_SQL, refreshAggregatesSql } from '../../src/lib/sql.js';
import { SCHEMA_STATEMENTS } from '../../src/schema.js';
import { publicUserQuery, timesLoggedQuery, userWithRankQuery } from '../../src/store.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without the built-in SQLite module: the suite below is skipped.
}

const START = '2026-12-01';
const END = '2026-12-31';
const NOW = '2026-12-10T18:00:00.000Z';
// The activities every test starts with, in id order: three daily, two weekly, one monthly.
const ACTIVITIES = [
  { tier: 'daily', points: 1 }, { tier: 'daily', points: 1 }, { tier: 'daily', points: 1 },
  { tier: 'weekly', points: 3 }, { tier: 'weekly', points: 3 },
  { tier: 'monthly', points: 5 },
];
const DAILY = [1, 2, 3];
const WEEKLY_A = 4;
const WEEKLY_B = 5;
const MONTHLY_A = 6;
const UNKNOWN = 9999;

describe('scoring SQL', { skip: DatabaseSync ? false : 'node:sqlite is not available in this version of Node' }, () => {
  let db;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
    const insertActivity = db.prepare('INSERT INTO activities (tier, label, points, sort, created_at) VALUES (?, ?, ?, ?, ?)');
    ACTIVITIES.forEach((activity, index) => {
      insertActivity.run(activity.tier, `Activity ${index + 1}`, activity.points, index + 1, NOW);
    });
    addUser('Sam');
    addUser('Alex');
  });

  function addUser(name) {
    const result = db
      .prepare(
        `INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, created_at)
         VALUES (?1, lower(?1), ?2, lower(?2), 'h', 's', ?3)`,
      )
      .run(name, `${name}@example.com`, NOW);
    return Number(result.lastInsertRowid);
  }

  /** Stores a check-in the way the Worker does; returns the number of rows written (0 = turned away). */
  function store(userId, date, ids, updatedAt = NOW) {
    const tierOf = (id) => db.prepare('SELECT tier FROM activities WHERE id = ?').get(id)?.tier;
    const weekStart = addDays(START, weekIndexOf(date, START) * 7);
    const result = db.prepare(STORE_CHECKIN_SQL).run(
      userId, date, JSON.stringify(ids), updatedAt, START, END,
      JSON.stringify(ids.filter((id) => tierOf(id) === 'monthly')),
      weekStart, addDays(weekStart, 6),
      JSON.stringify(ids.filter((id) => tierOf(id) === 'weekly')),
    );
    return Number(result.changes);
  }

  const checkin = (userId, date) => db.prepare('SELECT * FROM checkins WHERE user_id = ? AND date = ?').get(userId, date);
  const user = (userId) => db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const refreshAll = () => db.prepare(refreshAggregatesSql({ singleUser: false })).run(START, END);
  const refreshOne = (userId) => db.prepare(refreshAggregatesSql({ singleUser: true })).run(START, END, userId);

  function aggregates(userId) {
    const { points, days, total_acts, last_date, run_len, best_streak } = user(userId);
    return { points, days, total_acts, last_date, run_len, best_streak };
  }

  describe('storing a check-in', () => {
    test('scores it from the activities: 1 per daily, 3 per weekly, 5 per monthly', () => {
      assert.equal(store(1, '2026-12-03', [...DAILY, WEEKLY_A, MONTHLY_A]), 1);
      const row = checkin(1, '2026-12-03');
      assert.equal(row.acts, JSON.stringify([...DAILY, WEEKLY_A, MONTHLY_A]));
      assert.equal(row.points, 3 + 3 + 5);
      assert.equal(row.daily_count, 3);
      assert.equal(row.extra_count, 2);
      assert.equal(row.updated_at, NOW);
    });

    test('replaces the previous check-in for the same date', () => {
      store(1, '2026-12-03', [...DAILY, WEEKLY_A]);
      store(1, '2026-12-03', [1], '2026-12-10T19:00:00.000Z');
      const row = checkin(1, '2026-12-03');
      assert.deepEqual([row.acts, row.points, row.daily_count, row.extra_count], ['[1]', 1, 1, 0]);
      assert.equal(row.updated_at, '2026-12-10T19:00:00.000Z');
    });

    test('saving the same activities again keeps the original timestamp', () => {
      store(1, '2026-12-03', DAILY, '2026-12-03T12:00:00.000Z');
      assert.equal(store(1, '2026-12-03', DAILY, '2026-12-03T20:00:00.000Z'), 1);
      assert.equal(checkin(1, '2026-12-03').updated_at, '2026-12-03T12:00:00.000Z');
    });

    test('is turned away when another date in the same week already holds the weekly activity', () => {
      store(1, '2026-12-02', [WEEKLY_A]);
      assert.equal(store(1, '2026-12-05', [1, WEEKLY_A]), 0);
      assert.equal(checkin(1, '2026-12-05'), undefined);
      // A different weekly activity, the next week, or another participant are all fine.
      assert.equal(store(1, '2026-12-05', [1, WEEKLY_B]), 1);
      assert.equal(store(1, '2026-12-08', [WEEKLY_A]), 1);
      assert.equal(store(2, '2026-12-05', [WEEKLY_A]), 1);
    });

    test('week boundaries follow the start date, including the short last week', () => {
      store(1, '2026-12-07', [WEEKLY_A]);
      assert.equal(store(1, '2026-12-01', [WEEKLY_A]), 0);
      assert.equal(store(1, '2026-12-08', [WEEKLY_A]), 1);
      store(1, '2026-12-28', [WEEKLY_B]);
      assert.equal(store(1, '2026-12-29', [WEEKLY_B]), 1);
      assert.equal(store(1, '2026-12-31', [WEEKLY_B]), 0);
    });

    test('is turned away when any other date already holds the monthly activity', () => {
      store(1, '2026-12-02', [MONTHLY_A]);
      assert.equal(store(1, '2026-12-30', [1, MONTHLY_A]), 0);
      assert.equal(store(1, '2026-12-30', [1]), 1);
    });

    test('the date that holds a weekly or monthly activity can itself be re-saved', () => {
      store(1, '2026-12-02', [WEEKLY_A, MONTHLY_A]);
      assert.equal(store(1, '2026-12-02', [1, WEEKLY_A, MONTHLY_A]), 1);
      assert.equal(checkin(1, '2026-12-02').points, 9);
    });

    test('check-ins dated outside the challenge do not block anything', () => {
      db.prepare("INSERT INTO checkins VALUES (1, '2026-11-30', ?, 5, 0, 1, ?)").run(JSON.stringify([MONTHLY_A]), NOW);
      assert.equal(store(1, '2026-12-02', [MONTHLY_A]), 1);
    });

    test('nothing is stored for a participant who no longer exists', () => {
      assert.equal(store(99, '2026-12-02', DAILY), 0);
      assert.equal(checkin(99, '2026-12-02'), undefined);
    });
  });

  describe('participant aggregates and streaks', () => {
    const logDays = (userId, dates, ids = DAILY) => dates.forEach((date) => store(userId, date, ids));

    test('totals, days and activity count', () => {
      store(1, '2026-12-01', [...DAILY, WEEKLY_A]);
      store(1, '2026-12-02', [1, MONTHLY_A]);
      refreshOne(1);
      assert.deepEqual(aggregates(1), {
        points: 6 + 6, days: 2, total_acts: 6, last_date: '2026-12-02', run_len: 2, best_streak: 2,
      });
    });

    test('one unbroken run is both the current run and the best streak', () => {
      logDays(1, ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
      refreshOne(1);
      assert.deepEqual(aggregates(1), {
        points: 12, days: 4, total_acts: 12, last_date: '2026-12-04', run_len: 4, best_streak: 4,
      });
    });

    test('after a gap the current run restarts while the best streak is remembered', () => {
      logDays(1, ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06', '2026-12-08']);
      refreshOne(1);
      const { last_date, run_len, best_streak, days } = aggregates(1);
      assert.deepEqual({ last_date, run_len, best_streak, days }, { last_date: '2026-12-08', run_len: 1, best_streak: 3, days: 6 });
    });

    test('the latest run can also be the best one', () => {
      logDays(1, ['2026-12-01', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
      refreshOne(1);
      const { run_len, best_streak } = aggregates(1);
      assert.deepEqual({ run_len, best_streak }, { run_len: 5, best_streak: 5 });
    });

    test('a single logged day is a streak of one', () => {
      logDays(1, ['2026-12-15']);
      refreshOne(1);
      const { run_len, best_streak, last_date } = aggregates(1);
      assert.deepEqual({ run_len, best_streak, last_date }, { run_len: 1, best_streak: 1, last_date: '2026-12-15' });
    });

    test('a run that spans the whole month counts every day', () => {
      const allDays = Array.from({ length: 31 }, (_, index) => addDays(START, index));
      logDays(1, allDays, [1]);
      refreshOne(1);
      const { run_len, best_streak, days } = aggregates(1);
      assert.deepEqual({ run_len, best_streak, days }, { run_len: 31, best_streak: 31, days: 31 });
    });

    test('removing the middle day splits a streak', () => {
      logDays(1, ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
      db.prepare("DELETE FROM checkins WHERE user_id = 1 AND date = '2026-12-03'").run();
      refreshOne(1);
      const { run_len, best_streak, days } = aggregates(1);
      assert.deepEqual({ run_len, best_streak, days }, { run_len: 2, best_streak: 2, days: 4 });
    });

    test('removing every check-in zeroes the participant', () => {
      logDays(1, ['2026-12-01', '2026-12-02']);
      refreshOne(1);
      db.prepare('DELETE FROM checkins WHERE user_id = 1').run();
      refreshOne(1);
      assert.deepEqual(aggregates(1), { points: 0, days: 0, total_acts: 0, last_date: null, run_len: 0, best_streak: 0 });
    });

    test('the single-participant form leaves everyone else untouched', () => {
      logDays(1, ['2026-12-01']);
      logDays(2, ['2026-12-01', '2026-12-02']);
      refreshOne(1);
      assert.equal(aggregates(1).days, 1);
      assert.equal(aggregates(2).days, 0);
    });

    test('the everyone form recomputes each participant separately', () => {
      logDays(1, ['2026-12-01', '2026-12-02', '2026-12-04']);
      logDays(2, ['2026-12-02', '2026-12-03', '2026-12-04'], [1, 2]);
      const idle = addUser('Idle');
      db.prepare('UPDATE users SET points = 999, days = 9, run_len = 9, best_streak = 9 WHERE id = ?').run(idle);
      refreshAll();
      assert.deepEqual(aggregates(1), { points: 9, days: 3, total_acts: 9, last_date: '2026-12-04', run_len: 1, best_streak: 2 });
      assert.deepEqual(aggregates(2), { points: 6, days: 3, total_acts: 6, last_date: '2026-12-04', run_len: 3, best_streak: 3 });
      assert.deepEqual(aggregates(idle), { points: 0, days: 0, total_acts: 0, last_date: null, run_len: 0, best_streak: 0 });
    });

    test('bonus points entered by the organizer are left alone', () => {
      logDays(1, ['2026-12-01']);
      db.prepare("UPDATE users SET bonus_points = 40, bonus_note = 'Paper tracker' WHERE id = 1").run();
      refreshOne(1);
      refreshAll();
      const { points, bonus_points: bonusPoints, bonus_note: bonusNote } = user(1);
      assert.deepEqual({ points, bonusPoints, bonusNote }, { points: 3, bonusPoints: 40, bonusNote: 'Paper tracker' });
    });

    test('only check-ins dated inside the challenge count', () => {
      logDays(1, ['2026-12-01', '2026-12-02']);
      db.prepare("INSERT INTO checkins VALUES (1, '2026-11-30', '[1,2,3]', 3, 3, 0, ?)").run(NOW);
      db.prepare("INSERT INTO checkins VALUES (1, '2027-01-01', '[1,2,3]', 3, 3, 0, ?)").run(NOW);
      refreshOne(1);
      assert.deepEqual(aggregates(1), { points: 6, days: 2, total_acts: 6, last_date: '2026-12-02', run_len: 2, best_streak: 2 });

      // Narrowing the challenge dates drops the days that fall outside.
      db.prepare(refreshAggregatesSql({ singleUser: false })).run('2026-12-02', END);
      assert.deepEqual(aggregates(1), { points: 3, days: 1, total_acts: 3, last_date: '2026-12-02', run_len: 1, best_streak: 1 });
    });
  });

  describe('rescoring every check-in', () => {
    test('follows a change of points and feeds the new totals', () => {
      store(1, '2026-12-01', [1, 2, WEEKLY_A]);
      store(2, '2026-12-01', [2, 3]);
      db.prepare('UPDATE activities SET points = 10 WHERE id = 1').run();
      db.prepare('UPDATE activities SET points = 0 WHERE id = ?').run(WEEKLY_A);
      db.prepare(RESCORE_ALL_CHECKINS_SQL).run();
      refreshAll();
      assert.equal(checkin(1, '2026-12-01').points, 11);
      assert.equal(checkin(2, '2026-12-01').points, 2);
      assert.equal(aggregates(1).points, 11);
      assert.equal(aggregates(2).points, 2);
    });

    test('an archived activity that was logged keeps counting', () => {
      store(1, '2026-12-01', [1, 2]);
      db.prepare('UPDATE activities SET archived = 1 WHERE id = 2').run();
      db.prepare(RESCORE_ALL_CHECKINS_SQL).run();
      const row = checkin(1, '2026-12-01');
      assert.deepEqual([row.points, row.daily_count], [2, 2]);
    });

    test('writes only the check-ins whose figures change', () => {
      const rescore = () => Number(db.prepare(RESCORE_ALL_CHECKINS_SQL).run().changes);
      store(1, '2026-12-01', [1, 2, WEEKLY_A]);
      store(1, '2026-12-02', [2, 3]);
      store(2, '2026-12-01', [2, 3]);
      assert.equal(rescore(), 0, 'nothing to correct, nothing written');

      db.prepare('UPDATE activities SET archived = 1 WHERE id = 2').run();
      assert.equal(rescore(), 0, 'archiving changes no score');

      db.prepare('UPDATE activities SET points = 10 WHERE id = 1').run();
      assert.equal(rescore(), 1, 'only the one check-in that holds the re-pointed activity');
      assert.equal(checkin(1, '2026-12-01').points, 14);

      // A row whose counts are off is put right even when its points happen to be correct.
      db.prepare("UPDATE checkins SET daily_count = 0, extra_count = 2 WHERE user_id = 2 AND date = '2026-12-01'").run();
      assert.equal(rescore(), 1);
      const fixed = checkin(2, '2026-12-01');
      assert.deepEqual([fixed.points, fixed.daily_count, fixed.extra_count], [2, 2, 0]);
    });

    test('tier counts are rebuilt and an id with no activity scores nothing', () => {
      const mixed = JSON.stringify([1, WEEKLY_A, MONTHLY_A, UNKNOWN]);
      db.prepare("INSERT INTO checkins VALUES (1, '2026-12-01', ?, 0, 0, 0, ?)").run(mixed, NOW);
      db.prepare("INSERT INTO checkins VALUES (1, '2026-12-02', ?, 7, 7, 7, ?)").run(JSON.stringify([UNKNOWN]), NOW);
      db.prepare(RESCORE_ALL_CHECKINS_SQL).run();
      const first = checkin(1, '2026-12-01');
      assert.deepEqual([first.points, first.daily_count, first.extra_count], [9, 1, 2]);
      const second = checkin(1, '2026-12-02');
      assert.deepEqual([second.points, second.daily_count, second.extra_count], [0, 0, 0]);
    });
  });

  describe('how often each activity was logged', () => {
    // The statement as the Worker prepares it, run against the in-memory database.
    const timesLogged = () =>
      Object.fromEntries(db.prepare(timesLoggedQuery({ prepare: (sql) => sql })).all().map((row) => [row.id, row.times]));
    const insert = (userId, date, ids) =>
      db.prepare('INSERT INTO checkins VALUES (?, ?, ?, 0, 0, 0, ?)').run(userId, date, JSON.stringify(ids), NOW);

    test('nothing logged gives no counts at all', () => {
      assert.deepEqual(timesLogged(), {});
    });

    test('counts every check-in of every participant, and lists activities nobody logged with 0', () => {
      insert(1, '2026-12-01', [1, 2, WEEKLY_A]);
      insert(1, '2026-12-02', [1]);
      insert(2, '2026-12-01', [1, 2, MONTHLY_A]);
      assert.deepEqual(timesLogged(), { 1: 3, 2: 2, 3: 0, [WEEKLY_A]: 1, [WEEKLY_B]: 0, [MONTHLY_A]: 1 });
    });

    test('agrees with unpacking every list, for ids of any length and any mix of days', () => {
      const insertActivity = db.prepare("INSERT INTO activities (tier, label, points, sort, created_at) VALUES ('daily', ?, 1, ?, ?)");
      // Ids such as 1, 11, 111 and 21 must never be mistaken for one another.
      for (let extra = ACTIVITIES.length + 1; extra <= 130; extra++) insertActivity.run(`Activity ${extra}`, extra, NOW);
      const everyId = db.prepare('SELECT id FROM activities ORDER BY id').all().map((row) => row.id);
      // A fixed pseudo-random sequence, so a failure can be reproduced.
      let seed = 20261201;
      const random = () => {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      };
      for (const userId of [1, 2, addUser('Third'), addUser('Fourth')]) {
        for (let day = 1; day <= 31; day++) {
          const share = random();
          const ids = everyId.filter(() => random() < share * 0.6);
          if (ids.length > 0) insert(userId, `2026-12-${String(day).padStart(2, '0')}`, ids);
        }
      }

      const unpacked = db
        .prepare('SELECT logged.value AS id, COUNT(*) AS times FROM checkins c, json_each(c.acts) logged GROUP BY logged.value')
        .all();
      const expected = Object.fromEntries(everyId.map((id) => [id, 0]));
      for (const row of unpacked) expected[row.id] = row.times;
      assert.ok(unpacked.length > 100 && unpacked.some((row) => row.times > 30), 'the sample should be a busy month');
      assert.deepEqual(timesLogged(), expected);
    });

    test('an id that is no longer an activity is not counted against another', () => {
      insert(1, '2026-12-01', [1, UNKNOWN]);
      insert(2, '2026-12-01', [UNKNOWN]);
      assert.equal(timesLogged()[1], 1);
      assert.equal(UNKNOWN in timesLogged(), false);
    });
  });

  describe('rank', () => {
    // Runs a statement built for D1 against the in-memory database.
    const capture = { prepare: (sql) => ({ bind: (...values) => ({ sql, values }) }) };
    const rankFrom = (query) => db.prepare(query.sql).get(...query.values).rank;

    test('the rank a profile shows matches the leaderboard, with ties and bonus points', () => {
      const standings = [
        // name, check-in points, days, bonus points
        ['Ann', 100, 10, 0], ['Ben', 90, 9, 10], ['Cal', 100, 10, 0], ['Dee', 40, 9, 60], ['Eve', 0, 0, 150], ['Fay', 0, 0, 0],
      ];
      const setStanding = db.prepare('UPDATE users SET points = ?, days = ?, bonus_points = ? WHERE id = ?');
      for (const [name, points, days, bonusPoints] of standings) setStanding.run(points, days, bonusPoints, addUser(name));

      const everyone = db.prepare('SELECT id, name, points, days, bonus_points FROM users').all();
      const expected = rankUsers(everyone);
      assert.deepEqual(
        expected.map((entry) => [entry.name, entry.rank]),
        [['Eve', 1], ['Ann', 2], ['Cal', 2], ['Ben', 4], ['Dee', 4], ['Alex', 6], ['Fay', 6], ['Sam', 6]],
      );
      for (const entry of expected) {
        assert.equal(rankFrom(publicUserQuery(capture, entry.id)), entry.rank, `public rank of ${entry.name}`);
        assert.equal(rankFrom(userWithRankQuery(capture, entry.id)), entry.rank, `own rank of ${entry.name}`);
      }
    });
  });
});
