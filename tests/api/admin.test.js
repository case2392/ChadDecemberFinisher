// The organizer's side: signing in, the overview, settings, activities, participants,
// corrections to check-ins, recomputing and resets.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_POINTS } from '../../src/defaults.js';
import {
  ADMIN_PASSWORD, CALENDAR, CHECKINS_OPEN, Client, EDITABLE_DEFAULTS, KICKOFF, addActivity, addMinutes, adminClient, at,
  expectError, expectOk, getState, joinParticipant, uniquePerson, useTestChallenge,
} from './helpers.js';

const act = {};
const challenge = useTestChallenge(async (admin) => {
  act.dailyA = await addActivity(admin, 'daily', 'Test daily A', 2);
  act.dailyB = await addActivity(admin, 'daily', 'Test daily B', 1);
  act.weekly = await addActivity(admin, 'weekly', 'Test weekly', 4);
  act.monthly = await addActivity(admin, 'monthly', 'Test monthly', 7);
});

const NOW = at('2026-12-10');
const overview = async (client = challenge.admin) => expectOk(await client.get('/api/admin/overview'));
const save = (client, date, ids, options) => client.put(`/api/checkins/${date}`, { activities: ids }, options);
const findUser = (body, id) => body.users.find((user) => user.id === id);

const OVERVIEW_KEYS = [
  'activities', 'admin_password_source', 'ok', 'phase', 'scoring', 'settings', 'stats', 'storage', 'uploads', 'users',
];
const ADMIN_USER_KEYS = [
  'best_streak', 'bonus_note', 'bonus_points', 'days', 'email', 'goal', 'id', 'joined_at', 'last_active_at',
  'last_date', 'locked', 'name', 'points', 'rank', 'streak', 'upload_count',
];

describe('organizer sign-in', () => {
  test('every admin route needs an organizer session', async () => {
    const { client: participant } = await joinParticipant({ label: 'Not Admin' });
    const routes = [
      ['GET', '/api/admin/overview'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/activities'],
      ['PUT', '/api/admin/activities/order'], ['PATCH', '/api/admin/activities/1'], ['DELETE', '/api/admin/activities/1'],
      ['PATCH', '/api/admin/users/1'], ['DELETE', '/api/admin/users/1'], ['GET', '/api/admin/users/1/checkins'],
      ['PUT', '/api/admin/users/1/checkins/2026-12-10'], ['GET', '/api/admin/uploads/1'], ['DELETE', '/api/admin/uploads/1'],
      ['GET', '/api/admin/export?type=leaderboard'], ['POST', '/api/admin/recompute'], ['POST', '/api/admin/reset'],
      ['PUT', '/api/admin/password'], ['GET', '/api/admin/anything-else'],
    ];
    for (const [method, path] of routes) {
      for (const client of [new Client(), participant]) {
        expectError(await client.request(method, path, method === 'GET' ? {} : { json: {} }), 401, 'unauthenticated');
      }
    }
  });

  test('the password opens a 12-hour session', async () => {
    const client = new Client({ now: NOW });
    assert.equal(expectError(await client.post('/api/admin/login', {}), 400, 'bad_request').field, 'password');
    expectError(await client.post('/api/admin/login', { password: `${ADMIN_PASSWORD}x` }), 401, 'invalid_credentials');
    expectError(await client.get('/api/admin/overview'), 401, 'unauthenticated');

    const response = await client.post('/api/admin/login', { password: ADMIN_PASSWORD });
    assert.deepEqual(expectOk(response), { ok: true });
    assert.match(response.headers.getSetCookie()[0], /^df_admin=[A-Za-z0-9_-]{43}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=43200$/);

    expectOk(await client.get('/api/admin/overview', { now: addMinutes(NOW, 12 * 60 - 1) }));
    expectError(await client.get('/api/admin/overview', { now: addMinutes(NOW, 12 * 60) }), 401, 'unauthenticated');
    // An organizer session is not a participant session.
    expectError(await client.get('/api/me'), 401, 'unauthenticated');
  });

  test('signing out ends the session', async () => {
    const client = await adminClient();
    const copy = new Client();
    copy.cookies = new Map(client.cookies);
    const response = await client.post('/api/admin/logout');
    assert.deepEqual(expectOk(response), { ok: true });
    assert.equal(response.headers.getSetCookie()[0], 'df_admin=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
    // A cookie left over from the ended session is refused, and the browser is told to drop it.
    const leftOver = await copy.get('/api/admin/overview');
    expectError(leftOver, 401, 'unauthenticated');
    assert.deepEqual(leftOver.headers.getSetCookie(), ['df_admin=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0']);
    assert.deepEqual((await new Client().get('/api/admin/overview')).headers.getSetCookie(), [], 'no cookie, nothing to drop');
    assert.deepEqual(expectOk(await new Client().post('/api/admin/logout')), { ok: true });
  });

  test('password attempts are limited to 10 per 15 minutes from one address', async () => {
    const ip = '203.0.113.40';
    const window = '2026-12-12T20:00:00.000Z';
    for (let attempt = 1; attempt <= 10; attempt++) {
      expectError(await new Client({ ip, now: window }).post('/api/admin/login', { password: 'wrong-password' }), 401, 'invalid_credentials');
    }
    // Once the limit is reached even the right password has to wait.
    expectError(await new Client({ ip, now: addMinutes(window, 14) }).post('/api/admin/login', { password: ADMIN_PASSWORD }), 429, 'rate_limited');
    expectOk(await new Client({ ip, now: addMinutes(window, 15) }).post('/api/admin/login', { password: ADMIN_PASSWORD }));
  });
});

describe('the overview', () => {
  test('has everything the panel shows, private details included', async () => {
    const person = await joinParticipant({ label: 'Listed', now: at('2026-12-09') });
    expectOk(await save(person.client, '2026-12-09', [act.dailyA.id, act.weekly.id]));
    const body = await overview(await adminClient({ now: NOW }));

    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.deepEqual(body.settings, { ...EDITABLE_DEFAULTS, ...CALENDAR, join_code_required: false });
    assert.equal(['environment', 'database'].includes(body.admin_password_source), true);

    const state = await getState(NOW);
    assert.deepEqual(body.phase, state.phase);
    assert.deepEqual(body.scoring, state.scoring);
    assert.deepEqual(body.stats, state.stats);

    const user = findUser(body, person.id);
    assert.deepEqual(Object.keys(user).sort(), ADMIN_USER_KEYS);
    assert.deepEqual(user, {
      id: person.id, name: person.name, email: person.email, goal: '', points: 6, bonus_points: 0, bonus_note: '',
      days: 1, streak: 1, best_streak: 1, rank: user.rank, last_date: '2026-12-09', joined_at: at('2026-12-09'),
      last_active_at: at('2026-12-09'), locked: false, upload_count: 0,
    });
    assert.deepEqual(body.users.map((entry) => entry.id), state.leaderboard.map((row) => row.id), 'leaderboard order');
    assert.deepEqual(body.users.map((entry) => entry.rank), state.leaderboard.map((row) => row.rank));

    const listed = body.activities.find((activity) => activity.id === act.weekly.id);
    assert.deepEqual(listed, {
      id: act.weekly.id, tier: 'weekly', label: 'Test weekly', points: 4, sort: listed.sort, archived: false, times_logged: 1,
    });
    const activeIds = body.activities.filter((activity) => !activity.archived).map((activity) => activity.id);
    assert.deepEqual(activeIds, state.activities.map((activity) => activity.id));
    assert.equal(JSON.stringify(body).includes('pin_hash'), false);
    assert.equal('admin_password_hash' in body.settings, false);
  });
});

describe('settings', () => {
  const put = (changes) => challenge.admin.put('/api/admin/settings', changes);

  test('any subset can be saved and shows up for everyone at once', async (t) => {
    const { title, announcement, eyebrow, why_text: whyText } = EDITABLE_DEFAULTS;
    t.after(() => put({ title, announcement, eyebrow, why_text: whyText }));
    const body = expectOk(await put({
      title: '  Winter   Finisher ', announcement: 'Kickoff call at 3!', eyebrow: '', why_text: 'One.\r\n\r\n\r\nTwo.',
    }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.deepEqual(
      [body.settings.title, body.settings.announcement, body.settings.eyebrow, body.settings.why_text],
      ['Winter Finisher', 'Kickoff call at 3!', '', 'One.\n\nTwo.'],
    );
    const { settings } = await getState();
    assert.deepEqual(
      [settings.title, settings.announcement, settings.eyebrow, settings.why_text],
      ['Winter Finisher', 'Kickoff call at 3!', '', 'One.\n\nTwo.'],
    );
    assert.equal(settings.tagline, EDITABLE_DEFAULTS.tagline, 'settings that were not sent are untouched');
  });

  test('the settings object from the overview can be sent back as it is', async () => {
    const { settings } = await overview();
    assert.deepEqual(expectOk(await put(settings)).settings, settings);
  });

  test('every value is checked, and the answer names the field', async () => {
    const cases = [
      [{ title: '' }, 'title'], [{ title: 't'.repeat(61) }, 'title'], [{ subtitle: 5 }, 'subtitle'],
      [{ tagline: 't'.repeat(141) }, 'tagline'], [{ why_text: 'w'.repeat(2001) }, 'why_text'],
      [{ start_date: '2026-02-30' }, 'start_date'], [{ end_date: '31/12/2026' }, 'end_date'],
      [{ end_date: '2026-11-30' }, 'end_date'], [{ start_date: '2026-10-01' }, 'end_date'],
      [{ kickoff_time: '3pm' }, 'kickoff_time'], [{ kickoff_time: '24:00' }, 'kickoff_time'],
      [{ checkin_open_time: '8am' }, 'checkin_open_time'], [{ checkin_open_time: '08:60' }, 'checkin_open_time'],
      [{ timezone: 'Central Time' }, 'timezone'], [{ timezone: '-06:00' }, 'timezone'],
      [{ grace_days: 8 }, 'grace_days'], [{ grace_days: -1 }, 'grace_days'], [{ grace_days: 1.5 }, 'grace_days'],
      [{ registration_open: 'yes' }, 'registration_open'], [{ max_participants: 0 }, 'max_participants'],
      [{ join_code: 'c'.repeat(41) }, 'join_code'], [{ announcement: 'a'.repeat(281) }, 'announcement'],
      [{ admin_password_hash: null }, 'admin_password_hash'], [{ host_name: 'Chad' }, 'host_name'], [{ titel: 'x' }, 'titel'],
      [{ toString: 'x' }, 'toString'], [{ constructor: 'x' }, 'constructor'], [{ hasOwnProperty: 'h'.repeat(5000) }, 'hasOwnProperty'],
    ];
    for (const [changes, field] of cases) {
      assert.equal(expectError(await put(changes), 400, 'bad_request').field, field, JSON.stringify(changes));
    }
    expectError(await put({}), 400, 'bad_request');
    // One bad value means nothing is saved, not even the good ones sent with it.
    expectError(await put({ title: 'Half Saved', grace_days: 99 }), 400, 'bad_request');
    assert.deepEqual((await overview()).settings, { ...EDITABLE_DEFAULTS, ...CALENDAR, join_code_required: false });
  });

  test('the kickoff time, the check-in opening time and the timezone move their instants', async (t) => {
    t.after(() => put(CALENDAR));
    const before = (await getState()).phase;
    assert.deepEqual([before.starts_at, before.checkins_open_at], [KICKOFF, CHECKINS_OPEN]);

    const earlierKickoff = expectOk(await put({ kickoff_time: '06:30' })).phase;
    assert.deepEqual([earlierKickoff.starts_at, earlierKickoff.checkins_open_at], ['2026-12-01T12:30:00.000Z', CHECKINS_OPEN]);
    const laterOpening = expectOk(await put({ checkin_open_time: '09:15' })).phase;
    assert.deepEqual([laterOpening.starts_at, laterOpening.checkins_open_at], ['2026-12-01T12:30:00.000Z', '2026-12-01T15:15:00.000Z']);

    const tokyo = expectOk(await put({ timezone: 'asia/tokyo' }));
    assert.equal(tokyo.settings.timezone, 'Asia/Tokyo');
    assert.deepEqual(
      [tokyo.phase.starts_at, tokyo.phase.checkins_open_at, tokyo.phase.ends_at, tokyo.phase.timezone_label],
      ['2026-11-30T21:30:00.000Z', '2026-12-01T00:15:00.000Z', '2026-12-31T15:00:00.000Z', 'Japan Standard Time'],
    );
  });

  test('moving the dates recounts points, days and streaks from the days that are still inside', async (t) => {
    t.after(() => put(CALENDAR));
    const person = await joinParticipant({ label: 'Shifted', now: at('2026-12-08') });
    for (const date of ['2026-12-08', '2026-12-09', '2026-12-10']) {
      expectOk(await save(person.client, date, [act.dailyA.id], { now: at(date) }));
    }
    const standing = (body) => {
      const { points, days, streak, best_streak: best, last_date: last } = findUser(body, person.id);
      return { points, days, streak, best, last };
    };
    const admin = await adminClient({ now: NOW });
    assert.deepEqual(standing(await overview(admin)), { points: 6, days: 3, streak: 3, best: 3, last: '2026-12-10' });

    const later = expectOk(await admin.put('/api/admin/settings', { start_date: '2026-12-10' }));
    assert.deepEqual(standing(later), { points: 2, days: 1, streak: 1, best: 1, last: '2026-12-10' });
    assert.deepEqual(Object.keys(expectOk(await person.client.get('/api/me')).checkins), ['2026-12-10']);

    const shorter = expectOk(await admin.put('/api/admin/settings', { start_date: '2026-12-01', end_date: '2026-12-09' }));
    assert.deepEqual(standing(shorter), { points: 4, days: 2, streak: 2, best: 2, last: '2026-12-09' });
    assert.equal(shorter.phase.status, 'after');

    const restored = expectOk(await admin.put('/api/admin/settings', CALENDAR));
    assert.deepEqual(standing(restored), { points: 6, days: 3, streak: 3, best: 3, last: '2026-12-10' });
  });
});

describe('activities', () => {
  const state = () => getState();

  test('a new activity goes to the end of its tier, with the tier\'s usual points unless told otherwise', async (t) => {
    const created = [];
    t.after(async () => { for (const id of created) await challenge.admin.delete(`/api/admin/activities/${id}`); });

    for (const tier of ['daily', 'weekly', 'monthly']) {
      const body = expectOk(await challenge.admin.post('/api/admin/activities', { tier, label: `  New   ${tier} thing ` }));
      assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
      const ofTier = body.activities.filter((activity) => activity.tier === tier);
      const added = ofTier.at(-1);
      created.push(added.id);
      assert.deepEqual(added, {
        id: added.id, tier, label: `New ${tier} thing`, points: DEFAULT_POINTS[tier], sort: ofTier.at(-2).sort + 1,
        archived: false, times_logged: 0,
      });
      assert.equal((await state()).activities.filter((activity) => activity.tier === tier).at(-1).id, added.id);
    }
    const custom = await addActivity(challenge.admin, 'daily', 'Worth nothing', 0);
    created.push(custom.id);
    assert.equal(custom.points, 0);
  });

  test('labels and points are checked', async () => {
    const post = (body) => challenge.admin.post('/api/admin/activities', body);
    const cases = [
      [{ tier: 'yearly', label: 'Valid label' }, 'tier'], [{ label: 'No tier' }, 'tier'], [{ tier: 'daily' }, 'label'],
      [{ tier: 'daily', label: 'x' }, 'label'], [{ tier: 'daily', label: 'l'.repeat(91) }, 'label'],
      [{ tier: 'daily', label: 'Valid label', points: -1 }, 'points'], [{ tier: 'daily', label: 'Valid label', points: 101 }, 'points'],
      [{ tier: 'daily', label: 'Valid label', points: 1.5 }, 'points'], [{ tier: 'daily', label: 'Valid label', sort: 1 }, 'sort'],
    ];
    for (const [body, field] of cases) {
      assert.equal(expectError(await post(body), 400, 'bad_request').field, field, JSON.stringify(body));
    }
    const patch = (body) => challenge.admin.patch(`/api/admin/activities/${act.dailyB.id}`, body);
    assert.equal(expectError(await patch({ tier: 'weekly' }), 400, 'bad_request').field, 'tier');
    assert.equal(expectError(await patch({ label: '' }), 400, 'bad_request').field, 'label');
    assert.equal(expectError(await patch({ points: 'many' }), 400, 'bad_request').field, 'points');
    assert.equal(expectError(await patch({ archived: 'yes' }), 400, 'bad_request').field, 'archived');
    expectError(await patch({}), 400, 'bad_request');
    expectError(await challenge.admin.patch('/api/admin/activities/99999999', { label: 'Nobody home' }), 404, 'not_found');
  });

  test('changing points rescores every check-in that has the activity, and the maximum score', async (t) => {
    const activity = await addActivity(challenge.admin, 'daily', 'Repriced', 2);
    t.after(() => challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: true }));
    const person = await joinParticipant({ label: 'Repriced', now: at('2026-12-09') });
    expectOk(await save(person.client, '2026-12-09', [activity.id, act.dailyB.id]));
    expectOk(await save(person.client, '2026-12-10', [activity.id], { now: NOW }));
    const maxBefore = (await state()).scoring.max_points;

    const body = expectOk(await challenge.admin.patch(`/api/admin/activities/${activity.id}`, { points: 10, label: 'Repriced up' }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.equal(findUser(body, person.id).points, 10 + 1 + 10);
    assert.equal(body.scoring.max_points, maxBefore + 8 * body.phase.total_days);

    const me = expectOk(await person.client.get('/api/me', { now: NOW }));
    assert.deepEqual([me.checkins['2026-12-09'].points, me.checkins['2026-12-10'].points, me.user.points], [11, 10, 21]);
    const profile = expectOk(await new Client().get(`/api/users/${person.id}`));
    assert.deepEqual(profile.days, { '2026-12-09': { points: 11, daily: 2, extras: 0 }, '2026-12-10': { points: 10, daily: 1, extras: 0 } });
    assert.equal((await state()).activities.find((entry) => entry.id === activity.id).label, 'Repriced up');
  });

  test('an archived activity leaves the list but what was logged keeps counting', async (t) => {
    const activity = await addActivity(challenge.admin, 'weekly', 'Retiring', 6);
    t.after(() => challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: true }));
    const person = await joinParticipant({ label: 'Archivist', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [activity.id, act.dailyA.id]));
    const maxBefore = (await state()).scoring.max_points;

    const body = expectOk(await challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: true }));
    const listed = body.activities.find((entry) => entry.id === activity.id);
    assert.deepEqual([listed.archived, listed.times_logged], [true, 1]);
    assert.equal(findUser(body, person.id).points, 8);
    assert.equal(body.scoring.max_points, maxBefore - 6 * body.phase.weeks.length);
    assert.equal((await state()).activities.some((entry) => entry.id === activity.id), false);

    // The app sends the whole day again with every tap, the entry it no longer shows
    // included: the points stay through that, on the participant's route too.
    const resaved = expectOk(await save(person.client, '2026-12-10', [activity.id, act.dailyA.id, act.dailyB.id]));
    assert.deepEqual(resaved.saved.activities, [activity.id, act.dailyA.id, act.dailyB.id].sort((a, b) => a - b));
    assert.deepEqual(resaved.saved.ignored, []);
    assert.equal(resaved.user.points, 8 + act.dailyB.points);

    // It cannot be logged anywhere new, and once it is taken off the day it cannot come back.
    const yesterday = expectOk(await save(person.client, '2026-12-09', [activity.id]));
    assert.deepEqual(yesterday.saved.ignored, [{ id: activity.id, reason: 'archived' }]);
    const without = expectOk(await save(person.client, '2026-12-10', [act.dailyA.id]));
    assert.equal(without.user.points, act.dailyA.points);
    const again = expectOk(await save(person.client, '2026-12-10', [activity.id, act.dailyA.id]));
    assert.deepEqual(again.saved.ignored, [{ id: activity.id, reason: 'archived' }]);
    assert.equal(again.user.points, act.dailyA.points);

    const restored = expectOk(await challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: false }));
    assert.equal(restored.scoring.max_points, maxBefore);
    assert.equal((await state()).activities.some((entry) => entry.id === activity.id), true);
  });

  test('only an activity that was never logged can be deleted', async () => {
    const unused = await addActivity(challenge.admin, 'monthly', 'Never used', 5);
    const used = await addActivity(challenge.admin, 'monthly', 'Used once', 5);
    const person = await joinParticipant({ label: 'User', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [used.id]));

    const afterDelete = expectOk(await challenge.admin.delete(`/api/admin/activities/${unused.id}`));
    assert.deepEqual(Object.keys(afterDelete).sort(), OVERVIEW_KEYS);
    assert.equal(afterDelete.activities.some((activity) => activity.id === unused.id), false);
    expectError(await challenge.admin.delete(`/api/admin/activities/${unused.id}`), 404, 'not_found');

    assert.match(expectError(await challenge.admin.delete(`/api/admin/activities/${used.id}`), 409, 'conflict').message, /[Aa]rchive/);
    assert.equal((await overview()).activities.some((activity) => activity.id === used.id), true);

    // Once nobody has it logged any more it can go.
    expectOk(await save(person.client, '2026-12-10', []));
    expectOk(await challenge.admin.delete(`/api/admin/activities/${used.id}`));
  });

  test('a tier can be put in a new order', async (t) => {
    const before = (await overview()).activities.filter((activity) => activity.tier === 'daily' && !activity.archived);
    const ids = before.map((activity) => activity.id);
    t.after(() => challenge.admin.put('/api/admin/activities/order', { tier: 'daily', ids }));

    const reversed = [...ids].reverse();
    const body = expectOk(await challenge.admin.put('/api/admin/activities/order', { tier: 'daily', ids: reversed }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.deepEqual(body.activities.filter((activity) => activity.tier === 'daily' && !activity.archived).map((activity) => activity.id), reversed);
    const publicOrder = (await state()).activities.filter((activity) => activity.tier === 'daily').map((activity) => activity.id);
    assert.deepEqual(publicOrder, reversed);

    const order = (body_) => challenge.admin.put('/api/admin/activities/order', body_);
    assert.equal(expectError(await order({ tier: 'daily', ids: ids.slice(1) }), 400, 'bad_request').field, 'ids');
    assert.equal(expectError(await order({ tier: 'daily', ids: [...ids, ids[0]] }), 400, 'bad_request').field, 'ids');
    assert.equal(expectError(await order({ tier: 'daily', ids: [...ids.slice(1), act.weekly.id] }), 400, 'bad_request').field, 'ids');
    assert.equal(expectError(await order({ tier: 'daily', ids: 'reversed' }), 400, 'bad_request').field, 'ids');
    assert.equal(expectError(await order({ tier: 'sometimes', ids }), 400, 'bad_request').field, 'tier');
  });
});

describe('participants', () => {
  const patch = (id, body) => challenge.admin.patch(`/api/admin/users/${id}`, body);

  test('name, email and goal can be corrected', async () => {
    const person = await joinParticipant({ label: 'Typo' });
    const fixed = uniquePerson('Fixed');
    const body = expectOk(await patch(person.id, { name: fixed.name, email: fixed.email, goal: 'Run a 5k' }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    const user = findUser(body, person.id);
    assert.deepEqual([user.name, user.email, user.goal], [fixed.name, fixed.email, 'Run a 5k']);
    expectOk(await new Client().post('/api/login', { email: fixed.email, pin: person.pin }));
    expectError(await new Client().post('/api/login', { email: person.email, pin: person.pin }), 401, 'invalid_credentials');
  });

  test('corrections are checked, and names and emails stay unique', async () => {
    const taken = await joinParticipant({ label: 'Taken' });
    const person = await joinParticipant({ label: 'Changing' });
    assert.equal(expectError(await patch(person.id, { name: taken.name.toUpperCase() }), 409, 'name_taken').field, 'name');
    assert.equal(expectError(await patch(person.id, { email: taken.email.toUpperCase() }), 409, 'email_taken').field, 'email');
    const cases = [
      [{ name: 'X' }, 'name'], [{ email: '' }, 'email'], [{ email: 'nope' }, 'email'], [{ goal: 'g'.repeat(141) }, 'goal'],
      [{ new_pin: '12' }, 'new_pin'], [{ new_pin: 1234 }, 'new_pin'], [{ unlock: 'yes' }, 'unlock'],
      [{ bonus_points: -1 }, 'bonus_points'], [{ bonus_points: 100001 }, 'bonus_points'], [{ bonus_points: 2.5 }, 'bonus_points'],
      [{ bonus_note: 'n'.repeat(141) }, 'bonus_note'], [{ points: 50 }, 'points'], [{ pin: '1234' }, 'pin'],
    ];
    for (const [body, field] of cases) {
      assert.equal(expectError(await patch(person.id, body), 400, 'bad_request').field, field, JSON.stringify(body));
    }
    expectError(await patch(person.id, {}), 400, 'bad_request');
    expectError(await patch(99999999, { goal: 'Nobody' }), 404, 'not_found');
    const user = findUser(await overview(), person.id);
    assert.deepEqual([user.name, user.email, user.bonus_points], [person.name, person.email, 0]);
  });

  test('points from an uploaded tracker are added to the score, with a note', async () => {
    const person = await joinParticipant({ label: 'Paper', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [act.dailyA.id]));
    const body = expectOk(await patch(person.id, { bonus_points: 150, bonus_note: '  From the   PDF tracker ' }));
    const user = findUser(body, person.id);
    assert.deepEqual([user.points, user.bonus_points, user.bonus_note, user.days], [152, 150, 'From the PDF tracker', 1]);
    assert.equal(findUser(expectOk(await patch(person.id, { bonus_points: 100000 })), person.id).points, 100002);
    const cleared = findUser(expectOk(await patch(person.id, { bonus_points: 0, bonus_note: '' })), person.id);
    assert.deepEqual([cleared.points, cleared.bonus_points, cleared.bonus_note], [2, 0, '']);
  });

  test('a new PIN signs the participant out everywhere and replaces the old one', async () => {
    const person = await joinParticipant({ label: 'Forgot', pin: '0421' });
    expectOk(await patch(person.id, { new_pin: '8642' }));
    expectError(await person.client.get('/api/me'), 401, 'unauthenticated');
    expectError(await new Client().post('/api/login', { email: person.email, pin: '0421' }), 401, 'invalid_credentials');
    expectOk(await new Client().post('/api/login', { email: person.email, pin: '8642' }));
  });

  test('a locked account shows as locked and can be unlocked', async () => {
    const person = await joinParticipant({ label: 'Lockedout', pin: '0421', now: NOW });
    for (let wrong = 1; wrong <= 5; wrong++) await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '9999' });
    const admin = await adminClient({ now: NOW });
    assert.equal(findUser(await overview(admin), person.id).locked, true);
    assert.equal(findUser(await overview(await adminClient({ now: addMinutes(NOW, 16) })), person.id).locked, false, 'the lock runs out by itself');

    const body = expectOk(await admin.patch(`/api/admin/users/${person.id}`, { unlock: true }));
    assert.equal(findUser(body, person.id).locked, false);
    expectOk(await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '0421' }));

    // Setting a new PIN unlocks as well.
    for (let wrong = 1; wrong <= 5; wrong++) await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '9999' });
    expectError(await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '0421' }), 429, 'locked');
    expectOk(await admin.patch(`/api/admin/users/${person.id}`, { new_pin: '1357' }));
    expectOk(await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '1357' }));
  });

  test('removing a participant removes their sessions and check-ins', async () => {
    const person = await joinParticipant({ label: 'Removed', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [act.dailyA.id, act.dailyB.id]));
    const before = await getState(NOW);
    const timesLogged = (body_) => body_.activities.find((activity) => activity.id === act.dailyB.id).times_logged;
    const loggedBefore = timesLogged(await overview());

    const body = expectOk(await challenge.admin.delete(`/api/admin/users/${person.id}`));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.equal(findUser(body, person.id), undefined);
    expectError(await person.client.get('/api/me'), 401, 'unauthenticated');
    expectError(await new Client().get(`/api/users/${person.id}`), 404, 'not_found');
    expectError(await new Client().post('/api/login', { email: person.email, pin: person.pin }), 401, 'invalid_credentials');

    const after = await getState(NOW);
    assert.equal(after.stats.participants, before.stats.participants - 1);
    assert.equal(after.stats.total_activities, before.stats.total_activities - 2);
    assert.equal(after.feed.some((item) => item.user_id === person.id), false);
    assert.equal(timesLogged(body), loggedBefore - 1);
    expectError(await challenge.admin.delete(`/api/admin/users/${person.id}`), 404, 'not_found');
    // The name and email are free again.
    expectOk(await new Client().post('/api/join', { name: person.name, email: person.email, pin: '0421' }), 201);
  });
});

describe('correcting check-ins', () => {
  const adminSave = (admin, id, date, ids) => admin.put(`/api/admin/users/${id}/checkins/${date}`, { activities: ids });

  test('the organizer can read a participant\'s month', async () => {
    const person = await joinParticipant({ label: 'Readable', now: NOW });
    const me = expectOk(await save(person.client, '2026-12-10', [act.dailyA.id, act.monthly.id]));
    const body = expectOk(await (await adminClient({ now: NOW })).get(`/api/admin/users/${person.id}/checkins`));
    assert.deepEqual(Object.keys(body).sort(), ['checkins', 'ok', 'uploads', 'user']);
    assert.deepEqual(Object.keys(body.user).sort(), ADMIN_USER_KEYS);
    assert.deepEqual([body.user.id, body.user.email, body.user.points], [person.id, person.email, 9]);
    assert.deepEqual(body.checkins, me.checkins);
    assert.deepEqual(body.uploads, []);
    expectError(await challenge.admin.get('/api/admin/users/99999999/checkins'), 404, 'not_found');
  });

  test('any challenge day up to today can be edited, with the same once-only rules', async () => {
    const person = await joinParticipant({ label: 'Corrected', now: at('2026-12-02') });
    const admin = await adminClient({ now: NOW });

    const first = expectOk(await adminSave(admin, person.id, '2026-12-01', [act.dailyA.id, act.weekly.id, act.monthly.id]));
    assert.deepEqual(Object.keys(first).sort(), ['checkins', 'ok', 'saved', 'user']);
    assert.deepEqual(first.saved, { date: '2026-12-01', activities: [act.dailyA.id, act.weekly.id, act.monthly.id], points: 13, ignored: [] });
    assert.deepEqual([first.user.points, first.user.days, first.user.last_date], [13, 1, '2026-12-01']);
    assert.deepEqual(first.checkins['2026-12-01'], { activities: first.saved.activities, points: 13, daily: 1, extras: 2, updated_at: NOW });

    const second = expectOk(await adminSave(admin, person.id, '2026-12-03', [act.dailyB.id, act.weekly.id, act.monthly.id, 987654]));
    assert.deepEqual(second.saved, {
      date: '2026-12-03',
      activities: [act.dailyB.id],
      points: 1,
      ignored: [
        { id: act.weekly.id, reason: 'weekly_done', on: '2026-12-01' },
        { id: act.monthly.id, reason: 'monthly_done', on: '2026-12-01' },
        { id: 987654, reason: 'unknown' },
      ],
    });
    assert.equal(expectOk(await adminSave(admin, person.id, '2026-12-10', [act.dailyA.id])).user.points, 16);
    assert.deepEqual(Object.keys(expectOk(await person.client.get('/api/me', { now: NOW })).checkins), ['2026-12-01', '2026-12-03', '2026-12-10']);
    // The participant's own window is unchanged.
    expectError(await save(person.client, '2026-12-03', [act.dailyA.id], { now: NOW }), 403, 'closed');

    expectError(await adminSave(admin, person.id, '2026-12-11', [act.dailyA.id]), 403, 'closed');
    expectError(await adminSave(admin, person.id, '2026-11-30', [act.dailyA.id]), 403, 'closed');
    assert.equal(expectError(await adminSave(admin, person.id, '2026-12-99', [act.dailyA.id]), 400, 'bad_request').field, 'date');
    assert.equal(expectError(await admin.put(`/api/admin/users/${person.id}/checkins/2026-12-05`, {}), 400, 'bad_request').field, 'activities');
    expectError(await adminSave(admin, 99999999, '2026-12-05', [act.dailyA.id]), 404, 'not_found');

    const emptied = expectOk(await adminSave(admin, person.id, '2026-12-01', []));
    assert.deepEqual(Object.keys(emptied.checkins), ['2026-12-03', '2026-12-10']);
    assert.equal(emptied.user.points, 3);
  });

  test('not even the organizer can log anything before check-ins open', async () => {
    const person = await joinParticipant({ label: 'Tooearly', now: at('2026-11-28') });
    const early = await adminClient({ now: addMinutes(CHECKINS_OPEN, -1) });
    assert.match(expectError(await adminSave(early, person.id, '2026-12-01', [act.dailyA.id]), 403, 'not_started').message, /8:00 AM/);
    // From the opening on, hours before the kickoff, the first day can be corrected.
    expectOk(await adminSave(await adminClient({ now: CHECKINS_OPEN }), person.id, '2026-12-01', [act.dailyA.id]));
    // After the end every day of the challenge stays open to the organizer.
    expectOk(await adminSave(await adminClient({ now: at('2027-02-01') }), person.id, '2026-12-31', [act.dailyA.id]));
  });

  test('an archived activity already on the day may stay, but cannot be added elsewhere', async (t) => {
    const activity = await addActivity(challenge.admin, 'daily', 'Was here', 3);
    t.after(() => challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: true }));
    const person = await joinParticipant({ label: 'Keeps', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [activity.id]));
    expectOk(await challenge.admin.patch(`/api/admin/activities/${activity.id}`, { archived: true }));

    const admin = await adminClient({ now: NOW });
    const kept = expectOk(await adminSave(admin, person.id, '2026-12-10', [activity.id, act.dailyA.id]));
    assert.deepEqual(kept.saved, { date: '2026-12-10', activities: [act.dailyA.id, activity.id].sort((a, b) => a - b), points: 5, ignored: [] });
    const elsewhere = expectOk(await adminSave(admin, person.id, '2026-12-09', [activity.id, act.dailyB.id]));
    assert.deepEqual(elsewhere.saved.ignored, [{ id: activity.id, reason: 'archived' }]);
    assert.equal(elsewhere.user.points, 6);
  });
});

/** Splits CSV text into rows of cells, undoing the quoting. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (text[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\r' && text[index + 1] === '\n') {
      rows.push([...row, cell]);
      row = [];
      cell = '';
      index += 1;
    } else {
      cell += character;
    }
  }
  return rows;
}

describe('exports', () => {
  const EVENING = at('2026-12-10', '20:00');
  const tricky = {};

  async function exportCsv(type, now = EVENING) {
    const response = await (await adminClient({ now })).get(`/api/admin/export?type=${type}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('Content-Disposition'), `attachment; filename="december-finisher-${type}-2026-12-10.csv"`);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual([...response.body.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'starts with a UTF-8 byte order mark for Excel');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(response.body).slice(1);
    assert.equal(text.endsWith('\r\n'), true);
    return { text, rows: parseCsv(text) };
  }

  // Two participants whose details need care in a spreadsheet: a comma and quotes in
  // one name, and a name and note that a spreadsheet would run as formulas.
  async function joinTricky() {
    if (tricky.comma) return;
    const tag = uniquePerson('x').name.split(' ')[1];
    const join = async (name) => {
      const client = new Client({ now: at('2026-12-09') });
      const me = expectOk(await client.post('/api/join', { name, email: `${tag}.${name.length}@example.com`, pin: '0421' }), 201);
      return { client, id: me.user.id, name, email: me.user.email };
    };
    tricky.comma = await join(`Lee, "Jo" ${tag}`);
    tricky.formula = await join(`=SUM(${tag})`);
    expectOk(await save(tricky.comma.client, '2026-12-09', [act.dailyA.id, act.weekly.id]));
    expectOk(await save(tricky.comma.client, '2026-12-10', [act.dailyB.id, act.dailyA.id], { now: NOW }));
    expectOk(await tricky.comma.client.upload('tracker.pdf', new Uint8Array(40), { now: NOW }));
    expectOk(await challenge.admin.patch(`/api/admin/users/${tricky.formula.id}`, { bonus_points: 30, bonus_note: '+30 from paper, "checked"' }));
  }

  test('the leaderboard export has one row per participant with score, bonus and contact details', async () => {
    await joinTricky();
    const { text, rows } = await exportCsv('leaderboard');
    assert.deepEqual(rows[0], [
      'rank', 'name', 'email', 'score', 'checkin_points', 'bonus_points', 'bonus_note', 'days_logged', 'current_streak',
      'best_streak', 'uploads', 'joined_at', 'last_active_at',
    ]);
    const body = await overview(await adminClient({ now: EVENING }));
    assert.deepEqual(rows.slice(1).map((row) => row[1].replace(/^'/, '')), body.users.map((user) => user.name), 'leaderboard order');

    const comma = findUser(body, tricky.comma.id);
    assert.deepEqual(rows.find((row) => row[1] === tricky.comma.name), [
      String(comma.rank), tricky.comma.name, tricky.comma.email, '9', '9', '0', '', '2', '2', '2', '1', at('2026-12-09'), NOW,
    ]);
    assert.equal(text.includes(`"Lee, ""Jo"" ${tricky.comma.name.split(' ').at(-1)}"`), true, 'commas and quotes are quoted');

    // Cells a spreadsheet would treat as a formula are defused with a leading apostrophe.
    const formula = findUser(body, tricky.formula.id);
    assert.deepEqual(rows.find((row) => row[1] === `'${tricky.formula.name}`), [
      String(formula.rank), `'${tricky.formula.name}`, tricky.formula.email, '30', '0', '30', '\'+30 from paper, "checked"', '0', '0',
      '0', '0', at('2026-12-09'), at('2026-12-09'),
    ]);
  });

  test('the check-ins export has one row per logged activity', async () => {
    await joinTricky();
    const { rows } = await exportCsv('checkins');
    assert.deepEqual(rows[0], ['name', 'date', 'week', 'tier', 'activity', 'points']);
    assert.deepEqual(rows.filter((row) => row[0] === tricky.comma.name), [
      [tricky.comma.name, '2026-12-09', '2', 'daily', 'Test daily A', '2'],
      [tricky.comma.name, '2026-12-09', '2', 'weekly', 'Test weekly', '4'],
      [tricky.comma.name, '2026-12-10', '2', 'daily', 'Test daily A', '2'],
      [tricky.comma.name, '2026-12-10', '2', 'daily', 'Test daily B', '1'],
    ]);
    assert.equal(rows.some((row) => row[0].includes(tricky.formula.name)), false, 'nothing logged, no rows');
    const { stats } = await getState(EVENING);
    assert.equal(rows.length - 1, stats.total_activities);
  });

  test('the daily export is a matrix: a column per challenge date, then bonus and total', async () => {
    await joinTricky();
    const { rows } = await exportCsv('daily');
    const dates = Array.from({ length: 31 }, (_, index) => `2026-12-${String(index + 1).padStart(2, '0')}`);
    assert.deepEqual(rows[0], ['name', ...dates, 'bonus', 'total']);

    const blankMonth = dates.map(() => '');
    const commaDays = [...blankMonth];
    commaDays[8] = '6';
    commaDays[9] = '3';
    assert.deepEqual(rows.find((row) => row[0] === tricky.comma.name), [tricky.comma.name, ...commaDays, '0', '9']);
    assert.deepEqual(rows.find((row) => row[0] === `'${tricky.formula.name}`), [`'${tricky.formula.name}`, ...blankMonth, '30', '30']);
    assert.equal(rows.every((row) => row.length === dates.length + 3), true);
  });

  test('the file is named after the day it was made, in the challenge timezone', async () => {
    const lateEvening = await (await adminClient({ now: '2026-12-11T05:30:00.000Z' })).get('/api/admin/export?type=daily');
    assert.equal(lateEvening.headers.get('Content-Disposition'), 'attachment; filename="december-finisher-daily-2026-12-10.csv"');
  });

  test('an unknown export type is explained', async () => {
    assert.equal(expectError(await challenge.admin.get('/api/admin/export?type=everything'), 400, 'bad_request').field, 'type');
    assert.equal(expectError(await challenge.admin.get('/api/admin/export'), 400, 'bad_request').field, 'type');
  });
});

describe('recompute and resets', () => {
  test('recompute rebuilds every score and changes nothing that was already right', async () => {
    const person = await joinParticipant({ label: 'Stable', now: at('2026-12-09') });
    expectOk(await save(person.client, '2026-12-09', [act.dailyA.id, act.weekly.id]));
    expectOk(await save(person.client, '2026-12-10', [act.dailyA.id, act.monthly.id], { now: NOW }));
    expectOk(await challenge.admin.patch(`/api/admin/users/${person.id}`, { bonus_points: 5 }));
    const admin = await adminClient({ now: NOW });
    const before = await overview(admin);

    const body = expectOk(await admin.post('/api/admin/recompute'));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.deepEqual(body.users, before.users);
    assert.deepEqual(body.activities, before.activities);
    const user = findUser(body, person.id);
    assert.deepEqual([user.points, user.bonus_points, user.days, user.streak], [6 + 9 + 5, 5, 2, 2]);
    assert.deepEqual(expectOk(await person.client.get('/api/me', { now: NOW })).checkins['2026-12-10'].points, 9);
  });

  test('a reset has to be confirmed by typing RESET', async () => {
    const reset = (body) => challenge.admin.post('/api/admin/reset', body);
    assert.equal(expectError(await reset({ scope: 'checkins' }), 400, 'bad_request').field, 'confirm');
    assert.equal(expectError(await reset({ scope: 'checkins', confirm: 'reset' }), 400, 'bad_request').field, 'confirm');
    assert.equal(expectError(await reset({ scope: 'everything', confirm: 'RESET' }), 400, 'bad_request').field, 'scope');
    assert.equal(expectError(await reset({ confirm: 'RESET' }), 400, 'bad_request').field, 'scope');
    assert.equal(expectError(await reset({ scope: 'checkins', confirm: 'RESET', really: true }), 400, 'bad_request').field, 'really');
  });

  test('resetting check-ins clears scores and bonus points but keeps people and their files', async () => {
    const person = await joinParticipant({ label: 'Restart', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [act.dailyA.id, act.weekly.id]));
    expectOk(await person.client.upload('tracker.pdf', new Uint8Array(64)));
    expectOk(await challenge.admin.patch(`/api/admin/users/${person.id}`, { bonus_points: 40, bonus_note: 'Paper' }));
    const admin = await adminClient({ now: NOW });
    const before = await overview(admin);

    const body = expectOk(await admin.post('/api/admin/reset', { scope: 'checkins', confirm: 'RESET' }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.equal(body.users.length, before.users.length);
    for (const user of body.users) {
      assert.deepEqual(
        [user.points, user.bonus_points, user.bonus_note, user.days, user.streak, user.best_streak, user.last_date, user.rank],
        [0, 0, '', 0, 0, 0, null, 1],
        user.name,
      );
    }
    assert.deepEqual(body.uploads, before.uploads);
    assert.deepEqual(body.storage, before.storage);
    assert.equal(findUser(body, person.id).upload_count, 1);
    assert.equal(body.activities.every((activity) => activity.times_logged === 0), true);
    assert.deepEqual(body.stats, { participants: before.users.length, checkins_today: 0, total_activities: 0 });

    const me = expectOk(await person.client.get('/api/me'));
    assert.deepEqual([me.checkins, me.user.points, me.uploads.length], [{}, 0, 1]);
    assert.equal((await getState(NOW)).feed.every((item) => item.type === 'join'), true);
    // The monthly and weekly slots are free again.
    assert.deepEqual(expectOk(await save(person.client, '2026-12-10', [act.weekly.id, act.monthly.id])).saved.ignored, []);
  });

  test('resetting participants removes everyone with their sessions, check-ins and files', async () => {
    const person = await joinParticipant({ label: 'Wiped', now: NOW });
    expectOk(await save(person.client, '2026-12-10', [act.dailyA.id]));
    const [upload] = expectOk(await person.client.upload('tracker.pdf', new Uint8Array(64))).uploads;
    const before = await overview();

    const body = expectOk(await challenge.admin.post('/api/admin/reset', { scope: 'participants', confirm: 'RESET' }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.deepEqual([body.users, body.uploads, body.storage.upload_bytes], [[], [], 0]);
    assert.deepEqual(body.stats, { participants: 0, checkins_today: 0, total_activities: 0 });
    assert.deepEqual(body.settings, before.settings);
    assert.deepEqual(body.activities.map((activity) => activity.id), before.activities.map((activity) => activity.id));
    assert.equal(body.activities.every((activity) => activity.times_logged === 0), true);

    expectError(await person.client.get('/api/me'), 401, 'unauthenticated');
    expectError(await challenge.admin.get(`/api/admin/uploads/${upload.id}`), 404, 'not_found');
    const state = await getState(NOW);
    assert.deepEqual([state.leaderboard, state.feed], [[], []]);
    // The organizer is still signed in, and people can join again under the same name and email.
    expectOk(await challenge.admin.get('/api/admin/overview'));
    expectOk(await new Client().post('/api/join', { name: person.name, email: person.email, pin: '0421' }), 201);
  });
});

describe('the organizer password', () => {
  const NEW_PASSWORD = 'a-brand-new-password';

  test('can be changed from the panel, which signs out every other organizer session', async (t) => {
    const current = await adminClient();
    const elsewhere = await adminClient();
    // Whatever happens, leave the password the way the other tests expect it.
    t.after(async () => {
      for (const password of [NEW_PASSWORD, ADMIN_PASSWORD]) {
        const client = new Client();
        const signedIn = await client.post('/api/admin/login', { password });
        if (signedIn.status === 200) await client.put('/api/admin/password', { new_password: ADMIN_PASSWORD });
      }
      challenge.admin = await adminClient();
    });

    assert.equal(expectError(await current.put('/api/admin/password', { new_password: 'too short' }), 400, 'bad_request').field, 'new_password');
    assert.equal(expectError(await current.put('/api/admin/password', {}), 400, 'bad_request').field, 'new_password');
    assert.equal(expectError(await current.put('/api/admin/password', { new_password: NEW_PASSWORD, old: 'x' }), 400, 'bad_request').field, 'old');

    const body = expectOk(await current.put('/api/admin/password', { new_password: NEW_PASSWORD }));
    assert.deepEqual(Object.keys(body).sort(), OVERVIEW_KEYS);
    assert.equal(body.admin_password_source, 'database');
    assert.equal(JSON.stringify(body).includes('admin_password_hash'), false);

    expectOk(await current.get('/api/admin/overview'));
    expectError(await elsewhere.get('/api/admin/overview'), 401, 'unauthenticated');
    expectError(await new Client().post('/api/admin/login', { password: ADMIN_PASSWORD }), 401, 'invalid_credentials');
    expectOk(await new Client().post('/api/admin/login', { password: NEW_PASSWORD }));

    // Changing it back makes the original password work again; it now lives in the database.
    const restored = expectOk(await current.put('/api/admin/password', { new_password: ADMIN_PASSWORD }));
    assert.equal(restored.admin_password_source, 'database');
    expectError(await new Client().post('/api/admin/login', { password: NEW_PASSWORD }), 401, 'invalid_credentials');
    expectOk(await new Client().post('/api/admin/login', { password: ADMIN_PASSWORD }));
  });
});
