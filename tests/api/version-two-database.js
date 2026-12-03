// The live database as it stands when version 3 of the schema (push notifications) is
// deployed: the version-one database (version-one-database.js) after the upgrade to
// version 2 (profile photos), a day later. Day 3 of the challenge, early in the evening
// in Central Time: two members have checked in today, three have not. One member has a
// photo they have changed once, another took theirs down. Two members are signed in.
//
// This module is that state, for the tests: scripts/run-api-tests.mjs loads it into the
// database of a server of its own (with the test VAPID keys, so push is on) before the
// Worker first touches it, and version-two-database.test.js makes the first requests
// there; tests/unit/schema.test.js runs the schema upgrade on it directly. Version 2
// added exactly one table and the setting rows that were missing, so that is what the
// script adds to the version-one database, with the statement version 2 ran.

import { readFileSync } from 'node:fs';

import { hashToken } from '../../src/crypto.js';
import { DEFAULT_SETTINGS } from '../../src/defaults.js';
import { RESCORE_ALL_CHECKINS_SQL, refreshAggregatesSql } from '../../src/lib/sql.js';
import { VERSION_KEY } from '../../src/schema.js';
import { ACTIVITIES, MEMBERS, SETTINGS_WITHOUT_ROWS, VERSION_ONE_DATABASE_SQL } from './version-one-database.js';

export const VERSION_TWO = 2;
/** When the requests of the test begin: 18:30 on December 3, Central Time, half an hour before the reminder. */
export const NOW = '2026-12-04T00:30:00.000Z';
export const TODAY = '2026-12-03';

const sqlText = (text) => `'${String(text).replaceAll("'", "''")}'`;

/** The one table version 2 added, exactly as version 2 created it. */
const VERSION_TWO_AVATARS = `CREATE TABLE IF NOT EXISTS avatars (
     user_id INTEGER PRIMARY KEY,
     version INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     data TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`;

export const PHOTO = readFileSync(new URL('../fixtures/avatars/clean-256.jpg', import.meta.url));
/** Member 1 has a photo, changed once (version 2); member 3 took theirs down (the row stays, emptied). */
export const PHOTOS = { 1: '/api/avatars/1?v=2', 3: null };

const ids = (tier) => ACTIVITIES.filter((activity) => activity.tier === tier).map((activity) => activity.id);
const [daily, weekly] = [ids('daily'), ids('weekly')];

/** What was logged today, December 3: by members 1 and 2 only. */
export const TODAYS_CHECKINS = { 1: [...daily.slice(0, 6)], 2: [daily[0], daily[2], weekly[2]] };
/** Who has not checked in today, by member number. */
export const NOT_CHECKED_IN = [3, 4, 5];

/** Signed in before the upgrade: member 1 since version 1 (see version-one-database.js), member 2 since version 2. */
export const SECOND_SESSION_TOKEN = 'a-session-from-version-two-000000000000000';
const secondSessionHash = await hashToken(SECOND_SESSION_TOKEN);

const refreshAll = refreshAggregatesSql({ singleUser: false })
  .replace('?1', sqlText(DEFAULT_SETTINGS.start_date))
  .replace('?2', sqlText(DEFAULT_SETTINGS.end_date));

/** One script that makes a brand-new database look like the live one on the day version 3 is deployed. */
export const VERSION_TWO_DATABASE_SQL = [
  VERSION_ONE_DATABASE_SQL,
  // What the upgrade to version 2 did: the photos table, a row for each setting that had none, the marker.
  VERSION_TWO_AVATARS,
  `INSERT OR IGNORE INTO settings (key, value) VALUES ${SETTINGS_WITHOUT_ROWS.map((key) => `(${sqlText(key)}, ${sqlText(JSON.stringify(DEFAULT_SETTINGS[key]))})`).join(', ')}`,
  `UPDATE settings SET value = ${sqlText(JSON.stringify(VERSION_TWO))} WHERE key = ${sqlText(VERSION_KEY)}`,
  // What members did since.
  `INSERT INTO avatars (user_id, version, bytes, data, updated_at) VALUES
     (1, 2, ${PHOTO.length}, ${sqlText(PHOTO.toString('base64'))}, '2026-12-03T15:00:00.000Z'),
     (3, 1, 0, '', '2026-12-03T16:00:00.000Z')`,
  `INSERT INTO checkins (user_id, date, acts, points, daily_count, extra_count, updated_at) VALUES
     ${Object.entries(TODAYS_CHECKINS).map(([id, acts]) => `(${id}, '${TODAY}', '${JSON.stringify([...acts].sort((a, b) => a - b))}', 0, 0, 0, '${TODAY}T23:00:00.000Z')`).join(',\n     ')}`,
  RESCORE_ALL_CHECKINS_SQL,
  refreshAll,
  `INSERT INTO sessions (token_hash, kind, user_id, created_at, expires_at)
   VALUES (${sqlText(secondSessionHash)}, 'user', 2, '2026-12-02T15:00:00.000Z', '2027-03-02T15:00:00.000Z')`,
].join(';\n');

export { MEMBERS };
