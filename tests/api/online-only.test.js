// People take part on the website and nowhere else. An earlier version also handed out
// a blank tracker to print, took uploaded files, and let the organizer credit points by
// hand. These tests keep all of that gone: the addresses no longer exist, every request
// that changes something is JSON again, no payload carries what those features showed,
// and the exports have exactly the columns that are left.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { listDates } from '../../src/lib/dates.js';
import {
  Client, addActivity, adminClient, at, expectError, expectOk, getState, joinParticipant, keysIn, uniquePerson,
  useTestChallenge,
} from './helpers.js';
import { REMOVED_KEYS } from './legacy-database.js';

const act = {};
const challenge = useTestChallenge(async (admin) => {
  act.daily = await addActivity(admin, 'daily', 'Test daily', 2);
  act.weekly = await addActivity(admin, 'weekly', 'Test weekly', 4);
});

const NOW = at('2026-12-10');
const JSON_TYPE = 'application/json; charset=utf-8';

function assertNotFound(response, what) {
  expectError(response, 404, 'not_found');
  assert.equal(response.headers.get('Content-Type'), JSON_TYPE, what);
}

describe('addresses that no longer exist', () => {
  test('the tracker downloads are gone', async () => {
    for (const client of [new Client(), (await joinParticipant({ label: 'Downloader' })).client, await adminClient()]) {
      for (const path of ['/api/tracker.pdf', '/api/tracker.xlsx']) assertNotFound(await client.get(path), path);
    }
  });

  test('nothing can be uploaded, and there is no uploaded file to delete', async () => {
    for (const client of [new Client(), (await joinParticipant({ label: 'Uploader' })).client]) {
      assertNotFound(await client.put('/api/uploads?name=finished.pdf', {}), 'PUT /api/uploads');
      assertNotFound(await client.put('/api/uploads', {}), 'PUT /api/uploads');
      assertNotFound(await client.delete('/api/uploads/1'), 'DELETE /api/uploads/1');
      assertNotFound(await client.get('/api/uploads'), 'GET /api/uploads');
    }
  });

  test('the organizer has no uploaded files to download or delete either', async () => {
    assertNotFound(await challenge.admin.get('/api/admin/uploads/1'), 'GET /api/admin/uploads/1');
    assertNotFound(await challenge.admin.delete('/api/admin/uploads/1'), 'DELETE /api/admin/uploads/1');
    // Like every address under /api/admin/, they tell a visitor nothing but "sign in".
    expectError(await new Client().get('/api/admin/uploads/1'), 401, 'unauthenticated');
  });
});

describe('requests that change something', () => {
  test('are refused as raw bytes on every address: a file is not JSON', async () => {
    const { client } = await joinParticipant({ label: 'Sender', now: NOW });
    const file = { body: new Uint8Array(64), headers: { 'Content-Type': 'application/octet-stream' } };
    expectError(await client.request('PUT', '/api/uploads?name=finished.pdf', file), 415, 'bad_request');
    expectError(await client.request('DELETE', '/api/uploads/1', file), 415, 'bad_request');
    expectError(await challenge.admin.request('DELETE', '/api/admin/uploads/1', file), 415, 'bad_request');

    // The same on an address that does exist, where the bytes even spell valid JSON.
    const day = { body: JSON.stringify({ activities: [act.daily.id] }), headers: { 'Content-Type': 'application/octet-stream' } };
    const refused = await client.request('PUT', '/api/checkins/2026-12-10', day);
    assert.match(expectError(refused, 415, 'bad_request').message, /application\/json/);
    assert.deepEqual(expectOk(await client.get('/api/me')).checkins, {});
  });
});

describe('payloads', () => {
  function assertClean(body, where) {
    const keys = keysIn(body);
    for (const key of REMOVED_KEYS) assert.equal(keys.has(key), false, `"${key}" is in ${where}`);
    return body;
  }

  test('none of them, at any depth, has a key of the features that are gone', async () => {
    const joined = new Client({ now: NOW });
    const person = { ...uniquePerson('Clean'), pin: '0421' };
    const me = assertClean(expectOk(await joined.post('/api/join', person), 201), 'POST /api/join');
    const saved = await joined.put('/api/checkins/2026-12-10', { activities: [act.daily.id, act.weekly.id] });
    assertClean(expectOk(saved), 'PUT /api/checkins/:date');
    assertClean(expectOk(await joined.patch('/api/me', { goal: 'Finish strong' })), 'PATCH /api/me');
    assertClean(expectOk(await joined.get('/api/me')), 'GET /api/me');
    assertClean(expectOk(await new Client().post('/api/login', { email: person.email, pin: person.pin })), 'POST /api/login');

    const state = assertClean(expectOk(await new Client({ now: NOW }).get('/api/state')), 'GET /api/state');
    assert.equal(state.leaderboard.some((row) => row.id === me.user.id), true, 'the leaderboard has rows to look through');
    assert.equal(state.feed.some((item) => item.type === 'checkin'), true, 'the feed has a check-in to look through');
    assertClean(expectOk(await new Client({ now: NOW }).get(`/api/users/${me.user.id}`)), 'GET /api/users/:id');

    const admin = await adminClient({ now: NOW });
    const overview = assertClean(expectOk(await admin.get('/api/admin/overview')), 'GET /api/admin/overview');
    assert.equal(overview.users.some((user) => user.id === me.user.id), true);
    assertClean(expectOk(await admin.get(`/api/admin/users/${me.user.id}/checkins`)), 'GET /api/admin/users/:id/checkins');
    const corrected = await admin.put(`/api/admin/users/${me.user.id}/checkins/2026-12-09`, { activities: [act.daily.id] });
    assertClean(expectOk(corrected), 'PUT /api/admin/users/:id/checkins/:date');
    assertClean(expectOk(await admin.patch(`/api/admin/users/${me.user.id}`, { goal: 'Corrected' })), 'PATCH /api/admin/users/:id');
    assertClean(expectOk(await admin.post('/api/admin/recompute')), 'POST /api/admin/recompute');
  });

  test('a score is the points of the check-ins and nothing else', async () => {
    const { client, id } = await joinParticipant({ label: 'Scorer', now: NOW });
    expectOk(await client.put('/api/checkins/2026-12-10', { activities: [act.daily.id, act.weekly.id] }));
    expectOk(await client.put('/api/checkins/2026-12-09', { activities: [act.daily.id] }));
    const me = expectOk(await client.get('/api/me'));
    const logged = Object.values(me.checkins).reduce((sum, day) => sum + day.points, 0);
    assert.equal(logged, act.daily.points * 2 + act.weekly.points);

    const row = (await getState(NOW)).leaderboard.find((entry) => entry.id === id);
    const profile = expectOk(await new Client({ now: NOW }).get(`/api/users/${id}`));
    const listed = expectOk(await challenge.admin.get('/api/admin/overview')).users.find((user) => user.id === id);
    assert.deepEqual([me.user.points, row.points, profile.user.points, listed.points], [logged, logged, logged, logged]);
  });
});

describe('points credited by hand', () => {
  test('are not a field the organizer can send: they are refused like any unknown one', async () => {
    const { client, id } = await joinParticipant({ label: 'Credited', now: NOW });
    const patch = (body) => challenge.admin.patch(`/api/admin/users/${id}`, body);
    for (const [body, field] of [
      [{ bonus_points: 25 }, 'bonus_points'], [{ bonus_points: 0 }, 'bonus_points'], [{ bonus_note: 'By hand' }, 'bonus_note'],
      [{ bonus_note: '' }, 'bonus_note'], [{ goal: 'Sneaked in', bonus_points: 25 }, 'bonus_points'],
    ]) {
      const error = expectError(await patch(body), 400, 'bad_request');
      assert.equal(error.field, field, JSON.stringify(body));
      assert.match(error.message, /is not a field this request accepts/);
      assert.equal(error.message.includes('Allowed: name, email, goal, new_pin, unlock.'), true, error.message);
    }
    // Nothing of a refused request is applied, and a participant cannot send them either.
    assert.equal(expectError(await client.patch('/api/me', { bonus_points: 25 }), 400, 'bad_request').field, 'bonus_points');
    const me = expectOk(await client.get('/api/me'));
    assert.deepEqual([me.user.goal, me.user.points], ['', 0]);
  });
});

describe('the exports', () => {
  async function headerRow(type) {
    const response = await (await adminClient({ now: NOW })).get(`/api/admin/export?type=${type}`);
    assert.equal(response.status, 200);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(response.body).slice(1);
    return text.split('\r\n')[0];
  }

  test('have exactly these columns', async () => {
    assert.equal(
      await headerRow('leaderboard'),
      'rank,name,email,score,days_logged,current_streak,best_streak,joined_at,last_active_at',
    );
    const { settings } = await getState(NOW);
    const dates = listDates(settings.start_date, settings.end_date);
    assert.equal(await headerRow('daily'), ['name', ...dates, 'total'].join(','));
    assert.equal(await headerRow('checkins'), 'name,date,week,tier,activity,points');
  });
});
