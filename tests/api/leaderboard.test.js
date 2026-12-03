// What everyone can see: the challenge state, the leaderboard with its ranks and
// streaks, public profiles, the feed — and nothing private.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CALENDAR, CHECKINS_OPEN, Client, EDITABLE_DEFAULTS, KICKOFF, addActivity, addMinutes, at, expectError, expectOk,
  getState, idsByTier, joinParticipant, useTestChallenge,
} from './helpers.js';

const act = {};
const people = {};

/** Logs `ids` for each date, each one on its own day at noon. */
async function logDays(person, dates, ids) {
  for (const date of dates) {
    expectOk(await person.client.put(`/api/checkins/${date}`, { activities: ids }, { now: at(date) }));
  }
}

// A small league, as it stands on December 10 (each logged day is worth 3 points):
//   Ann  logged the 8th, 9th and 10th        → 9 points, streak 3
//   Ben  logged the 8th and 10th             → 6 points, streak 1, best 1
//   Cal  logged the 8th and 9th              → 6 points, streak 2 (yesterday still counts)
//   Dee  logged the 7th and 8th              → 6 points, streak 0, best 2
//   Eve  joined and logged nothing
const challenge = useTestChallenge(async (admin) => {
  act.dailyA = await addActivity(admin, 'daily', 'Test daily A', 2);
  act.dailyB = await addActivity(admin, 'daily', 'Test daily B', 1);
  const day = [act.dailyA.id, act.dailyB.id];
  for (const label of ['Ann', 'Ben', 'Cal', 'Dee', 'Eve']) {
    people[label] = await joinParticipant({ label, now: at('2026-12-05') });
  }
  await logDays(people.Ann, ['2026-12-08', '2026-12-09', '2026-12-10'], day);
  await logDays(people.Ben, ['2026-12-08', '2026-12-10'], day);
  await logDays(people.Cal, ['2026-12-08', '2026-12-09'], day);
  await logDays(people.Dee, ['2026-12-07', '2026-12-08'], day);
});

const DEC_10_EVENING = at('2026-12-10', '20:00');
const standings = (state) => state.leaderboard.map((row) => [row.rank, row.name, row.points, row.days, row.streak, row.best_streak]);

describe('the leaderboard', () => {
  test('is ordered by score, then days, then name; equal score and days share a rank', async () => {
    const state = await getState(DEC_10_EVENING);
    assert.deepEqual(standings(state), [
      [1, people.Ann.name, 9, 3, 3, 3],
      [2, people.Ben.name, 6, 2, 1, 1],
      [2, people.Cal.name, 6, 2, 2, 2],
      [2, people.Dee.name, 6, 2, 0, 2],
      [5, people.Eve.name, 0, 0, 0, 0],
    ]);
    assert.deepEqual(state.leaderboard.map((row) => row.logged_today), [true, true, false, false, false]);
    assert.deepEqual(state.stats, { participants: 5, checkins_today: 2, total_activities: 18 });
  });

  test('each row has exactly the public fields', async () => {
    const [first] = (await getState(DEC_10_EVENING)).leaderboard;
    assert.deepEqual(first, {
      rank: 1, id: people.Ann.id, name: people.Ann.name, avatar_url: null, goal: '', points: 9, days: 3, streak: 3,
      best_streak: 3, logged_today: true, joined_at: at('2026-12-05'),
    });
  });

  test('level on score, the days logged decide, on the leaderboard and in the rank a profile shows', async (t) => {
    // Six points like Ben, Cal and Dee, but from three days instead of two.
    const steady = await joinParticipant({ label: 'Fay', now: at('2026-12-05') });
    t.after(() => challenge.admin.delete(`/api/admin/users/${steady.id}`));
    await logDays(steady, ['2026-12-08', '2026-12-09', '2026-12-10'], [act.dailyA.id]);

    const state = await getState(DEC_10_EVENING);
    assert.deepEqual(standings(state).map(([rank, name, points, days]) => [rank, name, points, days]), [
      [1, people.Ann.name, 9, 3], [2, steady.name, 6, 3], [3, people.Ben.name, 6, 2], [3, people.Cal.name, 6, 2],
      [3, people.Dee.name, 6, 2], [6, people.Eve.name, 0, 0],
    ]);
    assert.equal(expectOk(await steady.client.get('/api/me', { now: DEC_10_EVENING })).user.rank, 2);
    for (const [person, rank] of [[steady, 2], [people.Ben, 3], [people.Eve, 6]]) {
      const profile = expectOk(await new Client({ now: DEC_10_EVENING }).get(`/api/users/${person.id}`));
      assert.equal(profile.user.rank, rank, person.name);
    }
  });

  test('a streak survives until a whole day is missed, and the best streak is remembered', async () => {
    // On the 11th nobody has logged yet: runs that reached the 10th still count.
    const nextDay = await getState(at('2026-12-11'));
    assert.deepEqual(standings(nextDay).map(([, name, , , streak, best]) => [name, streak, best]), [
      [people.Ann.name, 3, 3], [people.Ben.name, 1, 1], [people.Cal.name, 0, 2], [people.Dee.name, 0, 2], [people.Eve.name, 0, 0],
    ]);
    assert.equal(nextDay.stats.checkins_today, 0);

    const twoDaysOn = await getState(at('2026-12-12'));
    assert.deepEqual(twoDaysOn.leaderboard.map((row) => row.streak), [0, 0, 0, 0, 0]);
    assert.deepEqual(twoDaysOn.leaderboard.map((row) => row.best_streak), [3, 1, 2, 2, 0]);
  });

  test('a streak that reaches the last day is kept after the challenge ends', async (t) => {
    const closer = await joinParticipant({ label: 'Zed', now: at('2026-12-29') });
    t.after(() => challenge.admin.delete(`/api/admin/users/${closer.id}`));
    await logDays(closer, ['2026-12-29', '2026-12-30', '2026-12-31'], [act.dailyB.id]);

    const afterwards = await getState(at('2027-02-01'));
    const row = afterwards.leaderboard.find((entry) => entry.id === closer.id);
    assert.deepEqual([row.streak, row.best_streak, row.days, row.logged_today], [3, 3, 3, false]);
    assert.equal(afterwards.phase.status, 'after');
  });

  test('rank on /api/me and on the public profile agree with the leaderboard', async () => {
    const state = await getState(DEC_10_EVENING);
    for (const row of state.leaderboard) {
      const person = Object.values(people).find((entry) => entry.id === row.id);
      const me = expectOk(await person.client.get('/api/me', { now: DEC_10_EVENING }));
      assert.deepEqual(
        [me.user.rank, me.user.points, me.user.days, me.user.streak, me.user.best_streak],
        [row.rank, row.points, row.days, row.streak, row.best_streak],
        row.name,
      );
      const profile = expectOk(await new Client({ now: DEC_10_EVENING }).get(`/api/users/${row.id}`));
      assert.equal(profile.user.rank, row.rank, row.name);
    }
  });
});

describe('public profiles', () => {
  test('show the standing and the month, day by day', async () => {
    const profile = expectOk(await new Client({ now: DEC_10_EVENING }).get(`/api/users/${people.Dee.id}`));
    assert.deepEqual(profile, {
      ok: true,
      user: {
        id: people.Dee.id, name: people.Dee.name, avatar_url: null, goal: '', points: 6, days: 2, streak: 0,
        best_streak: 2, rank: 2, joined_at: at('2026-12-05'),
      },
      days: {
        '2026-12-07': { points: 3, daily: 2, extras: 0 },
        '2026-12-08': { points: 3, daily: 2, extras: 0 },
      },
    });
  });

  test('an unknown participant is a 404', async () => {
    const client = new Client();
    expectError(await client.get('/api/users/99999999'), 404, 'not_found');
    expectError(await client.get('/api/users/0'), 404, 'not_found');
    expectError(await client.get('/api/users/abc'), 404, 'not_found');
  });
});

describe('the feed', () => {
  test('lists the latest check-ins and joins, newest first, at most 20', async () => {
    const { feed } = await getState(DEC_10_EVENING);
    assert.equal(feed.length <= 20, true);
    assert.deepEqual(feed.map((item) => item.at), feed.map((item) => item.at).sort().reverse());

    const { activities } = await getState();
    const dailyTotal = idsByTier(activities).daily.length;
    assert.deepEqual(feed[0], {
      type: 'checkin', user_id: feed[0].user_id, name: feed[0].name, date: '2026-12-10', daily: 2, daily_total: dailyTotal,
      extras: 0, points: 3, perfect: false, at: at('2026-12-10'),
    });
    assert.deepEqual([people.Ann.id, people.Ben.id].includes(feed[0].user_id), true);
    assert.deepEqual(feed.at(-1), { type: 'join', user_id: feed.at(-1).user_id, name: feed.at(-1).name, at: at('2026-12-05') });
    assert.equal(feed.filter((item) => item.type === 'join').length, 5);
    assert.equal(feed.filter((item) => item.type === 'checkin').length, 9);
  });

  test('marks a day with every daily activity done as perfect', async (t) => {
    const star = await joinParticipant({ label: 'Star', now: at('2026-12-10', '21:00') });
    t.after(() => challenge.admin.delete(`/api/admin/users/${star.id}`));
    const { activities } = await getState();
    const everyDaily = idsByTier(activities).daily;
    expectOk(await star.client.put('/api/checkins/2026-12-10', { activities: everyDaily }, { now: at('2026-12-10', '21:30') }));

    const { feed } = await getState(at('2026-12-10', '22:00'));
    assert.deepEqual(
      [feed[0].type, feed[0].user_id, feed[0].daily, feed[0].daily_total, feed[0].perfect],
      ['checkin', star.id, everyDaily.length, everyDaily.length, true],
    );
  });
});

describe('phase and scoring', () => {
  test('the phase follows the clock: before the kickoff, live, and after the end', async () => {
    const dayBefore = await getState(at('2026-11-30'));
    assert.deepEqual(
      [dayBefore.phase.status, dayBefore.phase.day_number, dayBefore.phase.checkins_open],
      ['before', 0, false],
    );

    const before = await getState(addMinutes(KICKOFF, -1));
    assert.equal(before.server_time, addMinutes(KICKOFF, -1));
    assert.deepEqual(
      [before.phase.status, before.phase.today, before.phase.day_number, before.phase.week_index, before.phase.checkins_open],
      ['before', '2026-12-01', 1, 0, true],
    );

    const live = await getState(KICKOFF);
    assert.deepEqual([live.phase.status, live.phase.today, live.phase.day_number], ['live', '2026-12-01', 1]);

    const midway = await getState(at('2026-12-16'));
    assert.deepEqual(midway.phase, {
      status: 'live',
      today: '2026-12-16',
      day_number: 16,
      total_days: 31,
      week_index: 2,
      weeks: [
        { index: 0, start: '2026-12-01', end: '2026-12-07' },
        { index: 1, start: '2026-12-08', end: '2026-12-14' },
        { index: 2, start: '2026-12-15', end: '2026-12-21' },
        { index: 3, start: '2026-12-22', end: '2026-12-28' },
        { index: 4, start: '2026-12-29', end: '2026-12-31' },
      ],
      starts_at: KICKOFF,
      ends_at: '2027-01-01T06:00:00.000Z',
      checkins_open_at: CHECKINS_OPEN,
      checkins_open: true,
      editable_dates: ['2026-12-15', '2026-12-16'],
      timezone_label: 'Central Time',
    });

    const lastMinute = await getState('2027-01-01T05:59:00.000Z');
    assert.deepEqual([lastMinute.phase.status, lastMinute.phase.day_number, lastMinute.phase.week_index], ['live', 31, 4]);
    const after = await getState('2027-01-01T06:00:00.000Z');
    assert.deepEqual([after.phase.status, after.phase.day_number, after.phase.week_index], ['after', 31, 4]);
  });

  test('the state has exactly the documented sections and settings', async () => {
    const state = await getState();
    assert.deepEqual(Object.keys(state).sort(), [
      'activities', 'feed', 'leaderboard', 'ok', 'phase', 'push', 'scoring', 'server_time', 'session_hint', 'settings', 'stats',
    ]);
    assert.deepEqual(Object.keys(state.push).sort(), ['enabled', 'public_key', 'reminder_times']);
    assert.deepEqual(Object.keys(state.settings).sort(), [
      'announcement', 'checkin_open_time', 'end_date', 'eyebrow', 'grace_days', 'join_code_required', 'kickoff_time',
      'prize_1', 'prize_2', 'prize_3', 'registration_open', 'start_date', 'subtitle', 'tagline', 'timezone', 'title',
      'why_text',
    ]);
    for (const [key, value] of Object.entries(CALENDAR)) assert.equal(state.settings[key], value, key);
    for (const activity of state.activities) {
      assert.deepEqual(Object.keys(activity).sort(), ['id', 'label', 'points', 'sort', 'tier']);
    }
  });

  test('the maximum score is every daily each day, every weekly each week and every monthly once', async () => {
    const { activities, scoring, phase } = await getState();
    const byTier = (tier) => activities.filter((activity) => activity.tier === tier);
    const pointsOf = (tier) => byTier(tier).reduce((sum, activity) => sum + activity.points, 0);
    const parts = {
      max_daily: pointsOf('daily') * phase.total_days,
      max_weekly: pointsOf('weekly') * phase.weeks.length,
      max_monthly: pointsOf('monthly'),
    };
    assert.deepEqual(scoring, {
      max_points: parts.max_daily + parts.max_weekly + parts.max_monthly,
      daily_count: byTier('daily').length,
      weekly_count: byTier('weekly').length,
      monthly_count: byTier('monthly').length,
      daily_points_per_day: pointsOf('daily'),
      ...parts,
    });
    // Listed by tier, then in the organizer's order.
    const tiers = activities.map((activity) => activity.tier);
    assert.deepEqual(tiers, [...byTier('daily'), ...byTier('weekly'), ...byTier('monthly')].map((activity) => activity.tier));
    for (const tier of ['daily', 'weekly', 'monthly']) {
      const sorts = byTier(tier).map((activity) => activity.sort);
      assert.deepEqual(sorts, [...sorts].sort((a, b) => a - b), tier);
    }
  });
});

describe('privacy', () => {
  test('public payloads carry no email, PIN material or join code', async (t) => {
    expectOk(await challenge.admin.put('/api/admin/settings', { join_code: 'SECRET-CODE' }));
    t.after(async () => {
      expectOk(await challenge.admin.put('/api/admin/settings', { join_code: EDITABLE_DEFAULTS.join_code }));
    });

    const visitor = new Client({ now: DEC_10_EVENING });
    const payloads = [expectOk(await visitor.get('/api/state'))];
    for (const person of Object.values(people)) payloads.push(expectOk(await visitor.get(`/api/users/${person.id}`)));

    const text = JSON.stringify(payloads);
    for (const person of Object.values(people)) {
      assert.equal(text.toLowerCase().includes(person.email.toLowerCase()), false, 'an email leaked');
    }
    assert.equal(/@example\.com|SECRET-CODE/i.test(text), false);
    const privateKeys = [
      'email', 'email_key', 'pin', 'pin_hash', 'pin_salt', 'join_code', 'locked', 'locked_until', 'last_active_at',
      'admin_password_hash',
    ];
    for (const key of privateKeys) assert.equal(text.includes(`"${key}"`), false, `${key} is in a public payload`);
  });

  test('a signed-in participant sees their own email and nobody else\'s', async () => {
    const me = expectOk(await people.Ann.client.get('/api/me'));
    assert.equal(me.user.email, people.Ann.email);
    const state = expectOk(await people.Ann.client.get('/api/state'));
    const profile = expectOk(await people.Ann.client.get(`/api/users/${people.Ben.id}`));
    const text = JSON.stringify([me, state, profile]);
    assert.equal(text.split('@example.com').length - 1, 1);
  });
});
