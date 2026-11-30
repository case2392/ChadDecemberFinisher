// The daily check-in: saving, the once-per-week and once-per-challenge rules, and the
// window of dates a participant may still edit.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  CALENDAR, CHECKINS_OPEN, Client, KICKOFF, addActivity, addMinutes, at, expectError, expectOk, getState,
  joinParticipant, useTestChallenge,
} from './helpers.js';

// The tests log their own activities, with points that differ from one another, so they
// do not depend on what the organizer's default list happens to contain.
const act = {};
const challenge = useTestChallenge(async (admin) => {
  act.dailyA = await addActivity(admin, 'daily', 'Test daily A', 2);
  act.dailyB = await addActivity(admin, 'daily', 'Test daily B', 1);
  act.weeklyA = await addActivity(admin, 'weekly', 'Test weekly A', 4);
  act.weeklyB = await addActivity(admin, 'weekly', 'Test weekly B', 3);
  act.monthly = await addActivity(admin, 'monthly', 'Test monthly', 7);
});

const save = (client, date, ids, options) => client.put(`/api/checkins/${date}`, { activities: ids }, options);

describe('saving a check-in', () => {
  test('stores the day, scores it and returns the /api/me body plus what was saved', async () => {
    const now = at('2026-12-10');
    const { client, id } = await joinParticipant({ label: 'Logger', now });
    const requested = [act.monthly.id, act.dailyB.id, act.weeklyA.id, act.dailyA.id, act.dailyA.id];
    const body = expectOk(await save(client, '2026-12-10', requested));

    const activities = [act.dailyA.id, act.dailyB.id, act.weeklyA.id, act.monthly.id];
    const points = 2 + 1 + 4 + 7;
    assert.deepEqual(Object.keys(body).sort(), ['checkins', 'ok', 'saved', 'uploads', 'user']);
    assert.deepEqual(body.saved, { date: '2026-12-10', activities, points, ignored: [] });
    assert.deepEqual(body.checkins, { '2026-12-10': { activities, points, daily: 2, extras: 2, updated_at: now } });
    assert.deepEqual(
      [body.user.id, body.user.points, body.user.days, body.user.streak, body.user.best_streak],
      [id, points, 1, 1, 1],
    );

    const { saved, ...me } = body;
    assert.deepEqual(expectOk(await client.get('/api/me')), me);
  });

  test('a later save replaces the day, and an empty save removes it', async () => {
    const { client } = await joinParticipant({ label: 'Rewriter', now: at('2026-12-10') });
    expectOk(await save(client, '2026-12-10', [act.dailyA.id, act.dailyB.id]));

    const replaced = expectOk(await save(client, '2026-12-10', [act.dailyB.id], { now: at('2026-12-10', '13:00') }));
    assert.deepEqual(replaced.checkins['2026-12-10'], {
      activities: [act.dailyB.id], points: 1, daily: 1, extras: 0, updated_at: at('2026-12-10', '13:00'),
    });
    assert.equal(replaced.user.points, 1);

    // Saving the same thing again is not a change, so the time of the entry stays.
    const same = expectOk(await save(client, '2026-12-10', [act.dailyB.id], { now: at('2026-12-10', '14:00') }));
    assert.equal(same.checkins['2026-12-10'].updated_at, at('2026-12-10', '13:00'));

    const cleared = expectOk(await save(client, '2026-12-10', []));
    assert.deepEqual(cleared.saved, { date: '2026-12-10', activities: [], points: 0, ignored: [] });
    assert.deepEqual(cleared.checkins, {});
    assert.deepEqual([cleared.user.points, cleared.user.days, cleared.user.streak], [0, 0, 0]);
  });

  test('needs a session and a well-formed request', async () => {
    expectError(await save(new Client(), '2026-12-10', [act.dailyA.id]), 401, 'unauthenticated');

    const { client } = await joinParticipant({ label: 'Sloppy', now: at('2026-12-10') });
    for (const date of ['2026-13-01', '2026-12-32', '12-10-2026', 'today']) {
      assert.equal(expectError(await save(client, date, []), 400, 'bad_request').field, 'date', date);
    }
    for (const body of [{}, { activities: 'all' }, { activities: [1.5] }, { activities: [0] }, { activities: ['x'] }, { activities: null }]) {
      const error = expectError(await client.put('/api/checkins/2026-12-10', body), 400, 'bad_request');
      assert.equal(error.field, 'activities', JSON.stringify(body));
    }
    assert.equal(expectError(await client.put('/api/checkins/2026-12-10', { activities: [], note: 'hi' }), 400, 'bad_request').field, 'note');
    assert.deepEqual(expectOk(await client.get('/api/me')).checkins, {});
  });

  test('ids sent as digit strings are accepted', async () => {
    const { client } = await joinParticipant({ label: 'Stringy', now: at('2026-12-10') });
    const body = expectOk(await save(client, '2026-12-10', [String(act.dailyA.id)]));
    assert.deepEqual(body.saved.activities, [act.dailyA.id]);
  });
});

describe('once per week and once per challenge', () => {
  test('a weekly activity logged on another day of the same week is dropped and reported; the rest is saved', async () => {
    const { client } = await joinParticipant({ label: 'Weekly', now: at('2026-12-09') });
    expectOk(await save(client, '2026-12-09', [act.dailyA.id, act.weeklyA.id]));

    client.setNow(at('2026-12-10'));
    const body = expectOk(await save(client, '2026-12-10', [act.dailyA.id, act.weeklyA.id, act.weeklyB.id]));
    assert.deepEqual(body.saved, {
      date: '2026-12-10',
      activities: [act.dailyA.id, act.weeklyB.id],
      points: 2 + 3,
      ignored: [{ id: act.weeklyA.id, reason: 'weekly_done', on: '2026-12-09' }],
    });
    assert.equal(body.user.points, (2 + 4) + (2 + 3));

    // The day that holds it can be saved again with it.
    const resaved = expectOk(await save(client, '2026-12-09', [act.weeklyA.id]));
    assert.deepEqual(resaved.saved.ignored, []);
    assert.deepEqual(resaved.saved.activities, [act.weeklyA.id]);
  });

  test('the same weekly activity counts again in the next challenge week', async () => {
    // Week 1 ends on the 14th: weeks are counted from the start date, not from Monday.
    const { client } = await joinParticipant({ label: 'Nextweek', now: at('2026-12-14') });
    expectOk(await save(client, '2026-12-14', [act.weeklyA.id]));
    client.setNow(at('2026-12-15'));
    const body = expectOk(await save(client, '2026-12-15', [act.weeklyA.id]));
    assert.deepEqual(body.saved.ignored, []);
    assert.equal(body.user.points, 4 + 4);
  });

  test('a weekly activity can be moved to another day by unticking it first', async () => {
    const { client } = await joinParticipant({ label: 'Mover', now: at('2026-12-09') });
    expectOk(await save(client, '2026-12-09', [act.weeklyA.id]));
    client.setNow(at('2026-12-10'));
    expectOk(await save(client, '2026-12-09', []));
    const body = expectOk(await save(client, '2026-12-10', [act.weeklyA.id]));
    assert.deepEqual(body.saved.ignored, []);
    assert.deepEqual(Object.keys(body.checkins), ['2026-12-10']);
  });

  test('a monthly activity counts once in the whole challenge', async () => {
    const { client } = await joinParticipant({ label: 'Monthly', now: at('2026-12-09') });
    expectOk(await save(client, '2026-12-09', [act.monthly.id]));

    client.setNow(at('2026-12-10'));
    const nextDay = expectOk(await save(client, '2026-12-10', [act.monthly.id]));
    assert.deepEqual(nextDay.saved, {
      date: '2026-12-10', activities: [], points: 0, ignored: [{ id: act.monthly.id, reason: 'monthly_done', on: '2026-12-09' }],
    });
    assert.deepEqual(Object.keys(nextDay.checkins), ['2026-12-09'], 'a save with nothing left stores no day');

    client.setNow(at('2026-12-28'));
    const weeksLater = expectOk(await save(client, '2026-12-28', [act.dailyB.id, act.monthly.id]));
    assert.deepEqual(weeksLater.saved.ignored, [{ id: act.monthly.id, reason: 'monthly_done', on: '2026-12-09' }]);
    assert.equal(weeksLater.user.points, 7 + 1);
  });

  test('unknown and archived activities are dropped and reported', async (t) => {
    const retired = await addActivity(challenge.admin, 'daily', 'Test retired', 5);
    expectOk(await challenge.admin.patch(`/api/admin/activities/${retired.id}`, { archived: true }));
    t.after(() => challenge.admin.patch(`/api/admin/activities/${retired.id}`, { archived: false }));

    const { client } = await joinParticipant({ label: 'Hopeful', now: at('2026-12-10') });
    const body = expectOk(await save(client, '2026-12-10', [act.dailyA.id, retired.id, 987654]));
    assert.deepEqual(body.saved, {
      date: '2026-12-10',
      activities: [act.dailyA.id],
      points: 2,
      ignored: [{ id: retired.id, reason: 'archived' }, { id: 987654, reason: 'unknown' }],
    });
    assert.equal((await getState()).activities.some((activity) => activity.id === retired.id), false);
  });

  test('two saves racing for the same weekly activity cannot both count it', async () => {
    const { client } = await joinParticipant({ label: 'Racer', now: at('2026-12-10') });
    const [first, second] = await Promise.all([
      save(client, '2026-12-09', [act.weeklyA.id]),
      save(client, '2026-12-10', [act.weeklyA.id]),
    ]);
    const outcomes = [expectOk(first), expectOk(second)];
    assert.equal(outcomes.filter((body) => body.saved.activities.length === 1).length, 1);
    const me = expectOk(await client.get('/api/me'));
    assert.equal(me.user.points, 4);
    assert.equal(Object.keys(me.checkins).length, 1);
  });
});

describe('which dates can be edited', () => {
  test('today and yesterday, but not two days ago or tomorrow', async () => {
    const { client } = await joinParticipant({ label: 'Window', now: at('2026-12-10') });
    expectOk(await save(client, '2026-12-10', [act.dailyA.id]));
    expectOk(await save(client, '2026-12-09', [act.dailyA.id]));
    expectError(await save(client, '2026-12-08', [act.dailyA.id]), 403, 'closed');
    expectError(await save(client, '2026-12-11', [act.dailyA.id]), 403, 'closed');
    expectError(await save(client, '2026-11-30', [act.dailyA.id]), 403, 'closed');
    expectError(await save(client, '2027-01-01', [act.dailyA.id]), 403, 'closed');
    assert.deepEqual(Object.keys(expectOk(await client.get('/api/me')).checkins), ['2026-12-09', '2026-12-10']);
    assert.deepEqual((await getState(at('2026-12-10'))).phase.editable_dates, ['2026-12-09', '2026-12-10']);
  });

  test('"today" is the date in the challenge timezone, not in UTC', async () => {
    // 05:30 UTC on the 11th is still 11:30 pm on the 10th in Chicago.
    const lateEvening = '2026-12-11T05:30:00.000Z';
    const { client } = await joinParticipant({ label: 'Nightowl', now: lateEvening });
    expectError(await save(client, '2026-12-11', [act.dailyA.id]), 403, 'closed');
    expectOk(await save(client, '2026-12-10', [act.dailyA.id]));
    client.setNow('2026-12-11T06:00:00.000Z');
    expectOk(await save(client, '2026-12-11', [act.dailyA.id]));
  });

  test('nothing can be logged until check-ins open on the first morning; from that instant the first day is open', async () => {
    const minuteBefore = addMinutes(CHECKINS_OPEN, -1);
    const { client } = await joinParticipant({ label: 'Eager', now: at('2026-11-25') });

    const dayBefore = expectError(await save(client, '2026-12-01', [act.dailyA.id], { now: at('2026-11-30') }), 403, 'not_started');
    assert.match(dayBefore.message, /open December 1 at 8:00 AM Central Time/);
    // Just after midnight the start date is already day 1, but check-ins are not open yet.
    expectError(await save(client, '2026-12-01', [act.dailyA.id], { now: at('2026-12-01', '00:05') }), 403, 'not_started');
    expectError(await save(client, '2026-12-01', [act.dailyA.id], { now: minuteBefore }), 403, 'not_started');
    const closedPhase = (await getState(minuteBefore)).phase;
    assert.deepEqual(
      [closedPhase.status, closedPhase.checkins_open, closedPhase.day_number, closedPhase.editable_dates],
      ['before', false, 1, []],
    );
    assert.equal(closedPhase.checkins_open_at, CHECKINS_OPEN);

    const atOpening = expectOk(await save(client, '2026-12-01', [act.dailyA.id], { now: CHECKINS_OPEN }));
    assert.deepEqual(atOpening.saved.activities, [act.dailyA.id]);
    const openPhase = (await getState(CHECKINS_OPEN)).phase;
    assert.deepEqual(
      [openPhase.status, openPhase.checkins_open, openPhase.day_number, openPhase.editable_dates],
      ['before', true, 1, ['2026-12-01']],
    );
    // The day before the start date never opens.
    expectError(await save(client, '2026-11-30', [act.dailyA.id], { now: CHECKINS_OPEN }), 403, 'closed');
  });

  test('between the opening and the kickoff a check-in works in full and scores, while the phase is still "before"', async () => {
    const midday = at('2026-12-01', '12:00');
    const { client, id } = await joinParticipant({ label: 'Morning', now: midday });
    assert.equal((await getState(midday)).phase.status, 'before');

    const logged = [act.dailyA, act.weeklyA, act.monthly];
    const points = logged.reduce((sum, activity) => sum + activity.points, 0);
    const saved = expectOk(await save(client, '2026-12-01', logged.map((activity) => activity.id), { now: midday }));
    assert.deepEqual(saved.saved.activities, logged.map((activity) => activity.id));
    assert.equal(saved.saved.points, points);
    assert.deepEqual([saved.user.points, saved.user.days, saved.user.streak], [points, 1, 1]);

    const state = await getState(addMinutes(KICKOFF, -1));
    assert.equal(state.phase.status, 'before');
    const row = state.leaderboard.find((entry) => entry.id === id);
    assert.deepEqual([row.points, row.days, row.logged_today], [points, 1, true]);
    assert.equal(state.feed.some((item) => item.type === 'checkin' && item.user_id === id), true);

    // The kickoff changes the phase and nothing about the check-in.
    const afterKickoff = await getState(KICKOFF);
    assert.deepEqual([afterKickoff.phase.status, afterKickoff.phase.editable_dates], ['live', ['2026-12-01']]);
    const more = expectOk(await save(client, '2026-12-01', [...logged, act.dailyB].map((activity) => activity.id), { now: KICKOFF }));
    assert.equal(more.user.points, points + act.dailyB.points);
  });

  test('the opening time follows the setting, also when it is later than the kickoff', async (t) => {
    t.after(() => challenge.admin.put('/api/admin/settings', { checkin_open_time: CALENDAR.checkin_open_time }));
    const { client } = await joinParticipant({ label: 'Latecomer', now: at('2026-11-25') });

    const moved = expectOk(await challenge.admin.put('/api/admin/settings', { checkin_open_time: '18:30' }));
    assert.equal(moved.settings.checkin_open_time, '18:30');
    assert.equal(moved.phase.checkins_open_at, '2026-12-02T00:30:00.000Z');

    const evening = at('2026-12-01', '18:00');
    const live = (await getState(evening)).phase;
    assert.deepEqual([live.status, live.checkins_open, live.editable_dates], ['live', false, []]);
    const refused = expectError(await save(client, '2026-12-01', [act.dailyA.id], { now: evening }), 403, 'not_started');
    assert.match(refused.message, /6:30 PM/);
    expectOk(await save(client, '2026-12-01', [act.dailyA.id], { now: at('2026-12-01', '18:30') }));
  });

  test('the last day stays open through the grace day after the end, then everything closes', async () => {
    const { client } = await joinParticipant({ label: 'Finisher', now: at('2026-12-31') });
    expectOk(await save(client, '2026-12-31', [act.dailyA.id]));

    client.setNow(at('2027-01-01'));
    expectOk(await save(client, '2026-12-31', [act.dailyA.id, act.dailyB.id]));
    expectError(await save(client, '2026-12-30', [act.dailyA.id]), 403, 'closed');
    expectError(await save(client, '2027-01-01', [act.dailyA.id]), 403, 'closed');
    assert.deepEqual((await getState(at('2027-01-01'))).phase.editable_dates, ['2026-12-31']);

    client.setNow(at('2027-01-02'));
    expectError(await save(client, '2026-12-31', [act.dailyA.id]), 403, 'closed');
    assert.deepEqual((await getState(at('2027-01-02'))).phase.editable_dates, []);
    assert.equal(expectOk(await client.get('/api/me')).user.points, 2 + 1);
  });

  test('the grace period follows the setting', async (t) => {
    t.after(() => challenge.admin.put('/api/admin/settings', { grace_days: CALENDAR.grace_days }));
    const { client } = await joinParticipant({ label: 'Graceful', now: at('2026-12-10') });

    expectOk(await challenge.admin.put('/api/admin/settings', { grace_days: 0 }));
    expectOk(await save(client, '2026-12-10', [act.dailyA.id]));
    expectError(await save(client, '2026-12-09', [act.dailyA.id]), 403, 'closed');

    expectOk(await challenge.admin.put('/api/admin/settings', { grace_days: 3 }));
    expectOk(await save(client, '2026-12-07', [act.dailyA.id]));
    expectError(await save(client, '2026-12-06', [act.dailyA.id]), 403, 'closed');
    assert.deepEqual((await getState(at('2026-12-10'))).phase.editable_dates, ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  });
});
