// The schema against the databases it has to run on. The live database was created by
// an earlier schema and is marked as version 1. Nothing migrates it but the schema's
// own statements, which run on it once more when the version is raised. So the schema
// may ask nothing new of a table that database already has, anything new has to be a
// table of its own, and that run may add the new tables and the setting rows that are
// missing and change nothing else.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION, VERSION_KEY } from '../../src/schema.js';
import { parseSettings } from '../../src/settings.js';
import { LEGACY_DATABASE_SQL, LEGACY_ONLY, LEGACY_SCHEMA } from '../api/legacy-database.js';
import {
  ACTIVITIES, DELETED_ACTIVITY, NOW, SAVED_SETTINGS, SETTINGS_WITHOUT_ROWS, VERSION_ONE, VERSION_ONE_DATABASE_SQL,
} from '../api/version-one-database.js';
import { NEEDS_SQLITE, SqliteD1 } from './sqlite-d1.js';

/** The tables raising the version has added since the live database was made. */
const ADDED_TABLES = ['avatars'];

function databaseWith(statements) {
  const db = new SqliteD1();
  for (const statement of statements) db.exec(statement);
  return db;
}

/** Every table with its columns, and every index, as SQLite describes them. */
function describeSchema(db) {
  const named = (type) => db.rows("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name", type);
  const tables = {};
  for (const { name } of named('table')) {
    tables[name] = {};
    const columns = db.rows('SELECT name, type, "notnull" AS required, dflt_value AS fallback, pk FROM pragma_table_info(?)', name);
    for (const { name: column, ...definition } of columns) tables[name][column] = definition;
  }
  return { tables, indexes: named('index').map((index) => index.name) };
}

/** Every row of every table, in a fixed order. */
function contents(db) {
  const all = {};
  for (const table of Object.keys(describeSchema(db).tables).concat('sqlite_sequence')) {
    all[table] = db.rows(`SELECT * FROM ${table} ORDER BY 1, 2`);
  }
  return all;
}

// The schema module remembers, for the life of an isolate, that the database is up to
// date. Each import under a new address is a module of its own: a cold isolate.
let isolates = 0;
const coldIsolate = () => import(`../../src/schema.js?isolate=${++isolates}`);

async function upgraded(sql = VERSION_ONE_DATABASE_SQL) {
  const db = databaseWith([sql]);
  await (await coldIsolate()).ensureSchema(db, NOW);
  return db;
}

describe('the schema', NEEDS_SQLITE, () => {
  test('asks nothing new of a table the earlier schema made; anything new is a table of its own', () => {
    const today = describeSchema(databaseWith(SCHEMA_STATEMENTS));
    const earlier = describeSchema(databaseWith(LEGACY_SCHEMA));
    const added = Object.keys(today.tables).filter((table) => !(table in earlier.tables));
    assert.deepEqual(added, ADDED_TABLES);
    for (const [table, columns] of Object.entries(today.tables)) {
      if (added.includes(table)) continue;
      for (const [column, definition] of Object.entries(columns)) {
        assert.deepEqual(earlier.tables[table][column], definition, `${table}.${column}`);
      }
    }
    for (const index of today.indexes) assert.equal(earlier.indexes.includes(index), true, index);
  });

  test('runs on such a database, with rows in it, and only adds the new tables', () => {
    const db = databaseWith([LEGACY_DATABASE_SQL]);
    const before = contents(db);
    const schemaBefore = describeSchema(db);
    for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
    const after = contents(db);
    for (const table of ADDED_TABLES) {
      assert.deepEqual(after[table], [], table);
      delete after[table];
    }
    assert.deepEqual(after, before);
    const schemaAfter = describeSchema(db);
    for (const table of ADDED_TABLES) delete schemaAfter.tables[table];
    assert.deepEqual(schemaAfter, schemaBefore);
  });

  test('gives a new database none of what is no longer used', () => {
    const today = describeSchema(databaseWith(SCHEMA_STATEMENTS));
    const earlier = describeSchema(databaseWith(LEGACY_SCHEMA));
    const tablesGone = Object.keys(earlier.tables).filter((table) => !(table in today.tables));
    assert.deepEqual(tablesGone, LEGACY_ONLY.tables);

    const columnsGone = {};
    for (const [table, columns] of Object.entries(earlier.tables).filter(([name]) => name in today.tables)) {
      const gone = Object.keys(columns).filter((column) => !(column in today.tables[table])).sort();
      if (gone.length > 0) columnsGone[table] = gone;
    }
    assert.deepEqual(columnsGone, LEGACY_ONLY.columns);
  });

  test('a row written without the columns that are no longer used is accepted by both', () => {
    // The leftover columns have defaults, which is what lets an INSERT that does not name them through.
    const insert = `INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, created_at)
                    VALUES ('Sam', 'sam', 'sam@example.com', 'sam@example.com', 'h', 's', '2026-12-01T12:00:00.000Z')`;
    for (const statements of [SCHEMA_STATEMENTS, LEGACY_SCHEMA]) {
      const db = databaseWith(statements);
      db.exec(insert);
      assert.equal(db.rows('SELECT COUNT(*) AS count FROM users')[0].count, 1);
    }
  });
});

describe('raising the version on the live database', NEEDS_SQLITE, () => {
  test('the version is 2, and the live database is at 1', () => {
    assert.deepEqual([SCHEMA_VERSION, VERSION_ONE], [2, 1]);
  });

  test('adds the photos table and the missing setting rows, and leaves everything that was there as it was', async () => {
    const before = contents(databaseWith([VERSION_ONE_DATABASE_SQL]));
    const after = contents(await upgraded());

    assert.deepEqual(after.avatars, []);
    for (const table of Object.keys(before).filter((name) => name !== 'settings')) {
      assert.deepEqual(after[table], before[table], table);
    }
    const marker = (rows) => rows.find((row) => row.key === VERSION_KEY).value;
    assert.deepEqual([marker(before.settings), marker(after.settings)], [String(VERSION_ONE), String(SCHEMA_VERSION)]);

    // Every setting that had a row keeps its value, an emptied prize included; each one
    // without a row gets one holding the default it already read as.
    const unchanged = after.settings.filter((row) => row.key !== VERSION_KEY && before.settings.some((old) => old.key === row.key));
    assert.deepEqual(unchanged, before.settings.filter((row) => row.key !== VERSION_KEY));
    const added = after.settings.filter((row) => !before.settings.some((old) => old.key === row.key));
    assert.deepEqual(added, SETTINGS_WITHOUT_ROWS.map((key) => ({ key, value: JSON.stringify(DEFAULT_SETTINGS[key]) })).sort((a, b) => (a.key < b.key ? -1 : 1)));
    assert.deepEqual(parseSettings(after.settings), parseSettings(before.settings), 'every setting reads as before');
    assert.equal(parseSettings(after.settings).prize_2, '');
    for (const [key, value] of Object.entries(SAVED_SETTINGS)) assert.equal(parseSettings(after.settings)[key], value, key);
  });

  test('brings back none of the default activities the organizer deleted, and keeps the renamed one', async () => {
    const db = await upgraded();
    const activities = db.rows('SELECT id, tier, label, points, sort FROM activities ORDER BY id');
    assert.deepEqual(activities, ACTIVITIES);
    assert.equal(activities.some((activity) => activity.id === DELETED_ACTIVITY.id || activity.label === DELETED_ACTIVITY.label), false);
  });

  test('a second cold start finds it up to date: one question, nothing written', async () => {
    const db = await upgraded();
    const settled = contents(db);
    db.statements.length = 0;
    const isolate = await coldIsolate();
    await isolate.ensureSchema(db, NOW);
    assert.deepEqual(db.statements, ['SELECT value FROM settings WHERE key = ?']);
    assert.deepEqual(contents(db), settled);
    // And once an isolate has seen that, it asks nothing more.
    await isolate.ensureSchema(db, NOW);
    assert.equal(db.statements.length, 1);
  });

  test('two cold requests racing to upgrade leave the database exactly as one does', async () => {
    const once = contents(await upgraded());
    const db = databaseWith([VERSION_ONE_DATABASE_SQL]);
    const [first, second] = await Promise.all([coldIsolate(), coldIsolate()]);
    await Promise.all([first.ensureSchema(db, NOW), second.ensureSchema(db, NOW)]);
    assert.equal(db.statements.filter((sql) => sql.includes('CREATE TABLE IF NOT EXISTS avatars')).length, 2, 'both really ran it');
    assert.deepEqual(contents(db), once);
  });

  test('running it again on an upgraded database, as a Worker of the old version would, changes only the marker', async () => {
    const db = await upgraded();
    const settled = contents(db);
    db.exec(`UPDATE settings SET value = '${VERSION_ONE}' WHERE key = '${VERSION_KEY}'`);
    await (await coldIsolate()).ensureSchema(db, NOW);
    assert.deepEqual(contents(db), settled);
  });

  test('a brand-new database still gets every table, the default settings and the default activities', async () => {
    const db = await upgraded('SELECT 1');
    assert.deepEqual(Object.keys(describeSchema(db).tables), Object.keys(describeSchema(databaseWith(SCHEMA_STATEMENTS)).tables));
    assert.deepEqual(parseSettings(db.rows('SELECT key, value FROM settings')), DEFAULT_SETTINGS);
    assert.deepEqual(db.rows('SELECT tier, label, points, sort FROM activities ORDER BY id'), DEFAULT_ACTIVITIES);
    assert.equal(db.rows('SELECT value FROM settings WHERE key = ?', VERSION_KEY)[0].value, String(SCHEMA_VERSION));
  });
});
