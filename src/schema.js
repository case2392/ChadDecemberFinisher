// The database creates and seeds itself the first time the Worker touches it.

import { DEFAULT_ACTIVITIES, DEFAULT_PUSH_SCHEDULE, DEFAULT_SETTINGS } from './defaults.js';

// Raised whenever a statement below is added, so that a database marked with an older
// version runs the whole list again once and gets it. Version 2 added `avatars`,
// version 3 the four push notification tables.
export const SCHEMA_VERSION = 3;
export const VERSION_KEY = 'schema_version';
/**
 * Marks that the default automatic notification has been created. It is a marker of its
 * own because the push tables arrive on databases that are already seeded: on those the
 * version marker is there, and the default still has to be added, once.
 */
export const PUSH_SEED_KEY = 'push_schedules_seeded';

/**
 * Every table and index, each safe to run again on a database that already has it.
 *
 * A database that an earlier version of this code created keeps the tables and columns
 * that version made, including ones no longer listed here: nothing is ever altered or
 * dropped. So that such a database keeps working, every INSERT names its columns and
 * every SELECT names what it reads. Something new can only be a table of its own (a
 * `CREATE TABLE IF NOT EXISTS` reaches an existing database when the version is
 * raised); a new column on an existing table would never reach one.
 */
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
  // One profile photo per participant: `data` is the JPEG as base64 text, because D1
  // spends CPU in proportion to a BLOB's size to bind it, and text costs far less.
  // `version` counts the photos a participant has had; it is part of the photo's
  // address, so a new photo always gets an address no browser has cached. Removing a
  // photo empties `data` and sets `bytes` to 0 but keeps the row, so that the count
  // goes on (see src/store.js). `version` and `bytes` come before `data`, so reading
  // them never touches the pages that hold the photo; `updated_at`, after it, is
  // written and never read.
  `CREATE TABLE IF NOT EXISTS avatars (
     user_id INTEGER PRIMARY KEY,
     version INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     data TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  // Push notifications (version 3). One row per device that has them on: `endpoint` is
  // the push service address the browser handed out, `p256dh` and `auth` its keys
  // (base64url). None of the three ever leaves the server. `message_id` is the newest
  // one-time message this device has been sent (or skipped), `failures` how many sends
  // in a row have failed (five remove the device), `last_success_at` the last accepted one.
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     endpoint TEXT NOT NULL UNIQUE,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     created_at TEXT NOT NULL,
     message_id INTEGER NOT NULL DEFAULT 0,
     failures INTEGER NOT NULL DEFAULT 0,
     last_success_at TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS push_subscriptions_user_id ON push_subscriptions (user_id)',
  // The organizer's automatic notifications: `time` is HH:MM in the challenge timezone.
  // `done_on` is the last date on which every device it was due for has had it, so that
  // the cron stops looking for more; an edit of the time, audience or switch clears it.
  `CREATE TABLE IF NOT EXISTS push_schedules (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     time TEXT NOT NULL,
     message TEXT NOT NULL,
     audience TEXT NOT NULL CHECK (audience IN ('not_checked_in', 'everyone')),
     enabled INTEGER NOT NULL DEFAULT 1,
     done_on TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  // One row per automatic notification, device and day: inserted (claimed) before the
  // push is sent, so that each reaches each device at most once a day however many
  // cron runs overlap. `claim` names the run that claimed it, `result` is what the push
  // service answered ('sent', 'failed' or 'gone'). Rows older than yesterday are removed.
  `CREATE TABLE IF NOT EXISTS push_schedule_sends (
     date TEXT NOT NULL,
     schedule_id INTEGER NOT NULL,
     subscription_id INTEGER NOT NULL,
     claim TEXT NOT NULL,
     result TEXT,
     PRIMARY KEY (date, schedule_id, subscription_id)
   )`,
  // One-time messages from the organizer. It goes to the devices whose id is at most
  // `last_subscription_id`, the newest one when it was written, so never to a device
  // that turned notifications on afterwards. `finished_at` is set once no device is
  // left to send it to.
  `CREATE TABLE IF NOT EXISTS push_messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     body TEXT NOT NULL,
     created_at TEXT NOT NULL,
     last_subscription_id INTEGER NOT NULL,
     total INTEGER NOT NULL,
     sent INTEGER NOT NULL DEFAULT 0,
     failed INTEGER NOT NULL DEFAULT 0,
     finished_at TEXT
   )`,
  // The cron asks every minute for the oldest message still being sent: with this, that
  // reads one row however many messages there have been.
  'CREATE INDEX IF NOT EXISTS push_messages_unfinished ON push_messages (id) WHERE finished_at IS NULL',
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
 *
 * On a database marked with an older version it runs once more, and then it only adds:
 * the tables that version lacked, and a row for each setting that has none yet, holding
 * the default it already read as. A setting that has a row keeps its value, an empty
 * one included (INSERT OR IGNORE), and the activities are left alone, because the
 * marker is there. A second run, or one racing it, finds nothing left to add.
 *
 * The default automatic notification has a marker of its own (PUSH_SEED_KEY), written
 * in the same batch: it is created the first time any version of this batch that knows
 * it runs, on a new database and on an older one alike, and never again, so one the
 * organizer deleted does not come back.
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
    db.prepare(
      `INSERT INTO push_schedules (time, message, audience, enabled, created_at, updated_at)
       SELECT ?1, ?2, ?3, 1, ?4, ?4 WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = ?5)`,
    ).bind(DEFAULT_PUSH_SCHEDULE.time, DEFAULT_PUSH_SCHEDULE.message, DEFAULT_PUSH_SCHEDULE.audience, nowIso, PUSH_SEED_KEY),
    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').bind(PUSH_SEED_KEY, JSON.stringify(true)),
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(VERSION_KEY, JSON.stringify(SCHEMA_VERSION)),
  ]);
}

/** Makes sure the tables and default data exist. Costs nothing once this isolate is warm. */
export async function ensureSchema(db, nowIso) {
  if (schemaReady) return;
  if (!(await isCurrent(db))) await createAndSeed(db, nowIso);
  schemaReady = true;
}
