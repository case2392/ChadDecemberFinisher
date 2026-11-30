// The database creates and seeds itself the first time the Worker touches it.

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from './defaults.js';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'schema_version';

/** Every table and index, each safe to run again on a database that already has it. */
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS activities (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     tier TEXT NOT NULL CHECK (tier IN ('daily', 'weekly', 'monthly')),
     label TEXT NOT NULL,
     points INTEGER NOT NULL,
     sort INTEGER NOT NULL,
     archived INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE,
     email TEXT NOT NULL,
     email_key TEXT NOT NULL UNIQUE,
     goal TEXT NOT NULL DEFAULT '',
     pin_hash TEXT NOT NULL,
     pin_salt TEXT NOT NULL,
     failed_logins INTEGER NOT NULL DEFAULT 0,
     locked_until TEXT,
     bonus_points INTEGER NOT NULL DEFAULT 0,
     bonus_note TEXT NOT NULL DEFAULT '',
     points INTEGER NOT NULL DEFAULT 0,
     days INTEGER NOT NULL DEFAULT 0,
     total_acts INTEGER NOT NULL DEFAULT 0,
     last_date TEXT,
     run_len INTEGER NOT NULL DEFAULT 0,
     best_streak INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     last_active_at TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS checkins (
     user_id INTEGER NOT NULL,
     date TEXT NOT NULL,
     acts TEXT NOT NULL,
     points INTEGER NOT NULL,
     daily_count INTEGER NOT NULL,
     extra_count INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (user_id, date)
   )`,
  'CREATE INDEX IF NOT EXISTS checkins_updated_at ON checkins (updated_at)',
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('user', 'admin')),
     user_id INTEGER,
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions (user_id)',
  `CREATE TABLE IF NOT EXISTS rate_limits (
     bucket TEXT NOT NULL,
     key TEXT NOT NULL,
     window_start INTEGER NOT NULL,
     count INTEGER NOT NULL,
     PRIMARY KEY (bucket, key)
   )`,
  `CREATE TABLE IF NOT EXISTS uploads (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     filename TEXT NOT NULL,
     size INTEGER NOT NULL,
     created_at TEXT NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS uploads_user_id ON uploads (user_id)',
  `CREATE TABLE IF NOT EXISTS upload_chunks (
     upload_id INTEGER NOT NULL,
     seq INTEGER NOT NULL,
     data BLOB NOT NULL,
     PRIMARY KEY (upload_id, seq)
   )`,
];

// Set once this isolate has seen an up-to-date database. A plain flag rather than a
// shared promise: awaiting another request's I/O is unreliable in Workers, and letting
// two cold requests both run the (idempotent) setup is harmless.
let schemaReady = false;

async function isCurrent(db) {
  try {
    const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(VERSION_KEY).first();
    return row !== null && JSON.parse(row.value) === SCHEMA_VERSION;
  } catch {
    return false; // The settings table does not exist yet.
  }
}

/**
 * One atomic batch, safe to run from two racing requests: tables are created only when
 * missing, default activities are inserted only while the version marker is absent
 * (so an organizer who deletes them all never sees them come back), and the marker is
 * written last inside the same transaction.
 */
async function createAndSeed(db, nowIso) {
  const settingRows = Object.entries(DEFAULT_SETTINGS).map(([key, value]) => [key, JSON.stringify(value)]);
  await db.batch([
    ...SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)),
    db.prepare(
      `INSERT OR IGNORE INTO settings (key, value)
       SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)`,
    ).bind(JSON.stringify(settingRows)),
    db.prepare(
      `INSERT INTO activities (tier, label, points, sort, created_at)
       SELECT json_extract(value, '$.tier'), json_extract(value, '$.label'),
              json_extract(value, '$.points'), json_extract(value, '$.sort'), ?2
       FROM json_each(?1)
       WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = ?3)
       ORDER BY key`,
    ).bind(JSON.stringify(DEFAULT_ACTIVITIES), nowIso, VERSION_KEY),
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(VERSION_KEY, JSON.stringify(SCHEMA_VERSION)),
  ]);
}

/** Makes sure the tables and default data exist. Costs nothing once this isolate is warm. */
export async function ensureSchema(db, nowIso) {
  if (schemaReady) return;
  if (!(await isCurrent(db))) await createAndSeed(db, nowIso);
  schemaReady = true;
}
