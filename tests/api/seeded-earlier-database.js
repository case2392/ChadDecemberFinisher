// A database that is up to date with the schema but was seeded before the newest
// settings existed: it has every table, a row for every setting of that time, and the
// marker that says seeding is done, so nothing will ever add the missing rows. A
// setting without a row has to read as its default. (That is how the live database
// stood between the prizes being added and the schema reaching version 2, whose
// upgrade writes the missing rows; any setting added later without raising the version
// is in the same position.)
//
// This module is that state, for the tests: scripts/run-api-tests.mjs loads it into the
// database of a server of its own before the Worker first touches it, and
// seeded-earlier-database.test.js makes the first requests there.

import { DEFAULT_SETTINGS } from '../../src/defaults.js';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION, VERSION_KEY } from '../../src/schema.js';
import { LEGACY_SCHEMA } from './legacy-database.js';

/** Settings that were added after this database was seeded, so it has no rows for them. */
export const SETTINGS_WITHOUT_ROWS = ['prize_1', 'prize_2', 'prize_3'];

const sqlText = (text) => `'${text.replaceAll("'", "''")}'`;

const SETTING_ROWS = Object.entries({ ...DEFAULT_SETTINGS, [VERSION_KEY]: SCHEMA_VERSION })
  .filter(([key]) => !SETTINGS_WITHOUT_ROWS.includes(key))
  .map(([key, value]) => `(${sqlText(key)}, ${sqlText(JSON.stringify(value))})`);

/** One script that makes a brand-new database look like one that was seeded before those settings existed. */
export const SEEDED_EARLIER_SQL = [
  // The live database's tables, then whatever the current schema has added to them since.
  ...LEGACY_SCHEMA,
  ...SCHEMA_STATEMENTS,
  `INSERT INTO settings (key, value) VALUES ${SETTING_ROWS.join(', ')}`,
].join(';\n');
