// The prizes on a database that is up to date with the schema but was seeded before the
// three prize settings existed, so it has no rows for them and never will until the
// organizer saves one (see seeded-earlier-database.js). The runner gives this file a
// server of its own.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_SETTINGS } from '../../src/defaults.js';
import { Client, EDITABLE_DEFAULTS, adminClient, expectOk } from './helpers.js';
import { SETTINGS_WITHOUT_ROWS } from './seeded-earlier-database.js';

const { SEEDED_EARLIER_URL } = process.env;
if (!SEEDED_EARLIER_URL) throw new Error('This file needs SEEDED_EARLIER_URL. Run it with: npm run test:api');

const onServer = { baseUrl: SEEDED_EARLIER_URL };
const getState = async () => expectOk(await new Client(onServer).get('/api/state'));
const only = (settings) => Object.fromEntries(SETTINGS_WITHOUT_ROWS.map((key) => [key, settings[key]]));
const DEFAULTS = only(DEFAULT_SETTINGS);

test('a setting the database has no row for reads as its default, for everyone and for the organizer', async () => {
  const state = await getState();
  // The marker was there, so the Worker seeded nothing: no activities, and no rows for the settings above.
  assert.deepEqual(state.activities, [], 'this file needs the database that scripts/run-api-tests.mjs prepares');
  assert.deepEqual(only(state.settings), DEFAULTS);
  for (const prize of Object.values(DEFAULTS)) assert.equal(typeof prize, 'string');

  const admin = await adminClient(onServer);
  const overview = expectOk(await admin.get('/api/admin/overview'));
  assert.deepEqual(overview.settings, { ...EDITABLE_DEFAULTS, join_code_required: DEFAULT_SETTINGS.join_code !== '' });
});

test('saving one of them stores that one, and the others keep reading as their defaults', async () => {
  const admin = await adminClient(onServer);
  const put = (changes) => admin.put('/api/admin/settings', changes);

  assert.equal(expectOk(await put({ prize_2: '  Dinner   for two ' })).settings.prize_2, 'Dinner for two');
  assert.deepEqual(only((await getState()).settings), { ...DEFAULTS, prize_2: 'Dinner for two' });

  // An emptied prize is stored as empty: it does not fall back to the default.
  expectOk(await put({ prize_2: '' }));
  assert.deepEqual(only((await getState()).settings), { ...DEFAULTS, prize_2: '' });

  expectOk(await put({ prize_2: DEFAULTS.prize_2 }));
  assert.deepEqual(only((await getState()).settings), DEFAULTS);
});
