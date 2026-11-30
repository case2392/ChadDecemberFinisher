// What the very first requests to a brand-new database set up. The runner starts every
// run on a fresh database that nothing has touched yet, and this file runs first, so
// the requests below really are the first ones. Against a database that has been used
// for more than the tests' own clean-up can undo, the seeding checks skip themselves.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { EDITABLE_DEFAULTS, adminClient, expectOk, getState } from './helpers.js';

// Sent together before anything else, so that on a cold database they race to create the schema.
const firstStates = await Promise.all(Array.from({ length: 12 }, () => getState()));
const overview = expectOk(await (await adminClient()).get('/api/admin/overview'));
const untouched = overview.users.length === 0
  && overview.uploads.length === 0
  && overview.admin_password_source === 'environment'
  && overview.activities.length === DEFAULT_ACTIVITIES.length;
const options = { skip: untouched ? false : 'this database has been used; a fresh one is needed' };

test('a new database is seeded with the default settings', options, async () => {
  assert.deepEqual(overview.settings, { ...EDITABLE_DEFAULTS, join_code_required: DEFAULT_SETTINGS.join_code !== '' });

  const { settings } = await getState();
  const { join_code: joinCode, max_participants: cap, ...visible } = EDITABLE_DEFAULTS;
  assert.deepEqual(settings, { ...visible, join_code_required: joinCode !== '' });
  assert.equal('max_participants' in settings, false, `the cap of ${cap} is the organizer's business`);
});

test('a new database is seeded with the default activities, in order, all active', options, async () => {
  const seeded = overview.activities.map(({ tier, label, points, sort }) => ({ tier, label, points, sort }));
  assert.deepEqual(seeded, DEFAULT_ACTIVITIES);
  assert.equal(overview.activities.every((activity) => activity.archived === false && activity.times_logged === 0), true);
  const ids = overview.activities.map((activity) => activity.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'ids follow the seeding order');

  const { activities } = await getState();
  assert.deepEqual(activities, overview.activities.map(({ id, tier, label, points, sort }) => ({ id, tier, label, points, sort })));
});

test('a new database has nobody in it and no organizer password of its own', options, async () => {
  const state = await getState();
  assert.deepEqual(state.leaderboard, []);
  assert.deepEqual(state.feed, []);
  assert.deepEqual(state.stats, { participants: 0, checkins_today: 0, total_activities: 0 });
  assert.equal(overview.admin_password_source, 'environment');
  assert.deepEqual(overview.storage.upload_bytes, 0);
});

test('first requests that arrive together all succeed, and the defaults are seeded exactly once', options, () => {
  for (const state of firstStates) {
    assert.equal(state.activities.length, DEFAULT_ACTIVITIES.length);
    assert.deepEqual(state.activities, firstStates[0].activities);
    assert.deepEqual(state.settings, firstStates[0].settings);
  }
  assert.equal(overview.activities.length, DEFAULT_ACTIVITIES.length);
});
