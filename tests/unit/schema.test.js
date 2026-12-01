// The schema against the one the live database was created with. Nothing migrates that
// database, so everything today's schema asks for has to be in it already, and the
// schema has to run on it without changing anything.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SCHEMA_STATEMENTS } from '../../src/schema.js';
import { LEGACY_DATABASE_SQL, LEGACY_ONLY, LEGACY_SCHEMA } from '../api/legacy-database.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without the built-in SQLite module: the suite below is skipped.
}

function databaseWith(statements) {
  const db = new DatabaseSync(':memory:');
  for (const statement of statements) db.exec(statement);
  return db;
}

/** Every table with its columns, and every index, as SQLite describes them. */
function describeSchema(db) {
  const named = (type) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type);
  const tables = {};
  for (const { name } of named('table')) {
    tables[name] = {};
    const columns = db.prepare('SELECT name, type, "notnull" AS required, dflt_value AS fallback, pk FROM pragma_table_info(?)').all(name);
    for (const { name: column, ...definition } of columns) tables[name][column] = { ...definition };
  }
  return { tables, indexes: named('index').map((index) => index.name) };
}

describe('the schema', { skip: DatabaseSync ? false : 'node:sqlite is not available in this version of Node' }, () => {
  test('asks for nothing that a database made by the earlier schema lacks', () => {
    const today = describeSchema(databaseWith(SCHEMA_STATEMENTS));
    const earlier = describeSchema(databaseWith(LEGACY_SCHEMA));
    for (const [table, columns] of Object.entries(today.tables)) {
      for (const [column, definition] of Object.entries(columns)) {
        assert.deepEqual(earlier.tables[table]?.[column], definition, `${table}.${column}`);
      }
    }
    for (const index of today.indexes) assert.equal(earlier.indexes.includes(index), true, index);
  });

  test('runs on such a database, with rows in it, and changes nothing', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(LEGACY_DATABASE_SQL);
    const snapshot = () => JSON.stringify([
      describeSchema(db),
      db.prepare('SELECT * FROM users').all(),
      db.prepare('SELECT COUNT(*) AS count FROM upload_chunks').get(),
    ]);
    const before = snapshot();
    for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
    assert.equal(snapshot(), before);
  });

  test('gives a new database none of what is no longer used', () => {
    const today = describeSchema(databaseWith(SCHEMA_STATEMENTS));
    const earlier = describeSchema(databaseWith(LEGACY_SCHEMA));
    const tablesGone = Object.keys(earlier.tables).filter((table) => !(table in today.tables));
    assert.deepEqual(tablesGone, LEGACY_ONLY.tables);

    const columnsGone = {};
    for (const [table, columns] of Object.entries(today.tables)) {
      const gone = Object.keys(earlier.tables[table]).filter((column) => !(column in columns)).sort();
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
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
    }
  });
});
