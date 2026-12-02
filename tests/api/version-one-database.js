// The live database as it stands when version 2 of the schema (profile photos) is
// deployed: day 2 of the challenge, made by the earlier schema (legacy-database.js) and
// marked as version 1, full of what members and the organizer have done since. The
// organizer has deleted one default activity, renamed another and added one, emptied a
// prize, set an announcement and moved the check-in opening. Two of the settings added
// after the database was seeded still have no row.
//
// This module is that state, for the tests: scripts/run-api-tests.mjs loads it into the
// database of a server of its own before the Worker first touches it, and
// version-one-database.test.js makes the first requests there; tests/unit/schema.test.js
// runs the schema upgrade on it directly. The scores are derived by the Worker's own
// scoring SQL, exactly as version 1 stored them.

import { hashSecret, hashToken } from '../../src/crypto.js';
import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { RESCORE_ALL_CHECKINS_SQL, refreshAggregatesSql } from '../../src/lib/sql.js';
import { VERSION_KEY } from '../../src/schema.js';
import { LEGACY_SCHEMA } from './legacy-database.js';

export const VERSION_ONE = 1;
/** When the requests of the test happen: the evening of day 2, Central Time. */
export const NOW = '2026-12-03T02:00:00.000Z';

const sqlText = (text) => `'${String(text).replaceAll("'", "''")}'`;

/** Settings the organizer saved; the other settings hold the values they were seeded with. */
export const SAVED_SETTINGS = {
  checkin_open_time: '08:00',
  announcement: 'Day 2: keep it going!',
  prize_2: '',
};
/** Settings that came after the database was seeded and that nobody has saved: no row. */
export const SETTINGS_WITHOUT_ROWS = ['prize_1', 'prize_3'];
const ADDED_AFTER_SEEDING = ['checkin_open_time', 'prize_1', 'prize_2', 'prize_3'];

const seededSettings = Object.entries({ ...DEFAULT_SETTINGS, [VERSION_KEY]: VERSION_ONE })
  .filter(([key]) => !ADDED_AFTER_SEEDING.includes(key));
const settingRows = Object.entries({ ...Object.fromEntries(seededSettings), ...SAVED_SETTINGS });

/** The activity list as the organizer left it: `{ id, tier, label, points, sort }`. */
const seeded = DEFAULT_ACTIVITIES.map((activity, index) => ({ id: index + 1, ...activity }));
const seededDaily = seeded.filter((activity) => activity.tier === 'daily');
export const DELETED_ACTIVITY = seededDaily[1];
export const RENAMED_ACTIVITY = { ...seededDaily[0], label: 'Renamed by the organizer' };
export const ADDED_ACTIVITY = {
  id: seeded.length + 1, tier: 'daily', label: 'Added by the organizer', points: 2,
  sort: Math.max(...seededDaily.map((activity) => activity.sort)) + 1,
};
export const ACTIVITIES = [
  ...seeded
    .filter((activity) => activity.id !== DELETED_ACTIVITY.id)
    .map((activity) => (activity.id === RENAMED_ACTIVITY.id ? RENAMED_ACTIVITY : activity)),
  ADDED_ACTIVITY,
];

const ids = (tier) => ACTIVITIES.filter((activity) => activity.tier === tier).map((activity) => activity.id);
const [daily, weekly, monthly] = [ids('daily'), ids('weekly'), ids('monthly')];

/**
 * The members, with what each logged on December 1 and 2. The first has a session that
 * is still signed in, under `SESSION_TOKEN`.
 */
export const MEMBERS = [
  {
    name: 'Avery Stone', email: 'avery@example.com', pin: '2580', joined: '2026-11-29T18:00:00.000Z',
    checkins: { '2026-12-01': [...daily.slice(0, 4), weekly[0]], '2026-12-02': [...daily.slice(0, 5), monthly[0]] },
  },
  {
    name: 'Blake Rivers', email: 'blake@example.com', pin: '1357', joined: '2026-11-30T15:30:00.000Z',
    checkins: { '2026-12-01': daily.slice(0, 3), '2026-12-02': [...daily.slice(0, 3), ADDED_ACTIVITY.id, weekly[1]] },
  },
  {
    name: 'Casey Moreau', email: 'casey@example.com', pin: '0864', joined: '2026-12-01T16:00:00.000Z',
    checkins: { '2026-12-02': [daily[0], weekly[0], monthly[1]] },
  },
  {
    name: 'Devon Park', email: 'devon@example.com', pin: '4242', joined: '2026-12-01T22:10:00.000Z',
    checkins: { '2026-12-01': daily.slice(0, 2) },
  },
  { name: 'Emery Lane', email: 'emery@example.com', pin: '9753', joined: '2026-12-02T19:45:00.000Z', checkins: {} },
];
export const SESSION_TOKEN = 'a-session-from-before-the-upgrade-0000000000';

// The dev servers of the tests run without PIN_PEPPER, so PINs are hashed without one.
const hashes = await Promise.all(MEMBERS.map((member) => hashSecret(member.pin, '')));
const sessionHash = await hashToken(SESSION_TOKEN);

const activityRows = seeded.concat(ADDED_ACTIVITY).map((activity) =>
  `(${activity.id}, ${sqlText(activity.tier)}, ${sqlText(activity.label)}, ${activity.points}, ${activity.sort}, '2026-11-28T17:00:00.000Z')`);

const memberRows = MEMBERS.map((member, index) => {
  const values = [
    index + 1, member.name, member.name.toLowerCase(), member.email, member.email.toLowerCase(),
    hashes[index].hash, hashes[index].salt, member.joined, member.joined,
  ];
  return `(${values.map((value) => (typeof value === 'number' ? value : sqlText(value))).join(', ')})`;
});

const checkinRows = MEMBERS.flatMap((member, index) => Object.entries(member.checkins).map(([date, acts]) =>
  `(${index + 1}, '${date}', '${JSON.stringify([...acts].sort((a, b) => a - b))}', 0, 0, 0, '${date}T23:30:00.000Z')`));

const refreshAll = refreshAggregatesSql({ singleUser: false })
  .replace('?1', sqlText(DEFAULT_SETTINGS.start_date))
  .replace('?2', sqlText(DEFAULT_SETTINGS.end_date));

/** One script that makes a brand-new database look like the live one on the day version 2 is deployed. */
export const VERSION_ONE_DATABASE_SQL = [
  ...LEGACY_SCHEMA,
  `INSERT INTO settings (key, value) VALUES ${settingRows.map(([key, value]) => `(${sqlText(key)}, ${sqlText(JSON.stringify(value))})`).join(', ')}`,
  `INSERT INTO activities (id, tier, label, points, sort, created_at) VALUES ${activityRows.join(', ')}`,
  `UPDATE activities SET label = ${sqlText(RENAMED_ACTIVITY.label)} WHERE id = ${RENAMED_ACTIVITY.id}`,
  `DELETE FROM activities WHERE id = ${DELETED_ACTIVITY.id}`,
  `INSERT INTO users (id, name, name_key, email, email_key, pin_hash, pin_salt, created_at, last_active_at) VALUES ${memberRows.join(', ')}`,
  `INSERT INTO checkins (user_id, date, acts, points, daily_count, extra_count, updated_at) VALUES ${checkinRows.join(', ')}`,
  RESCORE_ALL_CHECKINS_SQL,
  refreshAll,
  `INSERT INTO sessions (token_hash, kind, user_id, created_at, expires_at)
   VALUES (${sqlText(sessionHash)}, 'user', 1, '2026-12-01T15:00:00.000Z', '2027-03-01T15:00:00.000Z')`,
  "INSERT INTO rate_limits (bucket, key, window_start, count) VALUES ('login', '10.0.0.1', 1764600000, 3)",
].join(';\n');
