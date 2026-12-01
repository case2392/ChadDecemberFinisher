// The database of the live site was created by an earlier version of the Worker, which
// also let people upload a file and let the organizer credit points by hand. Both are
// gone, but that database keeps what the earlier schema made: two columns on `users`
// and two tables that nothing reads or writes any more. There is no migration, so the
// Worker has to run on a database of that shape exactly as it does on a new one.
//
// This module is that shape, for the tests: scripts/run-api-tests.mjs loads it into a
// database before the Worker first touches it (legacy-database.test.js then runs the
// main flows there), and tests/unit/schema.test.js compares it with today's schema.

/** The earlier schema, statement for statement as the live database was created. */
export const LEGACY_SCHEMA = [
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

/** What the earlier schema has and today's does not: `{ tables, columns: { table: [names] } }`. */
export const LEGACY_ONLY = {
  tables: ['upload_chunks', 'uploads'],
  columns: { users: ['bonus_note', 'bonus_points'] },
};

/**
 * Keys the earlier version put into its API payloads. None of them may appear anywhere
 * in a response any more, at any depth.
 */
export const REMOVED_KEYS = ['bonus_points', 'bonus_note', 'uploads', 'upload_count', 'upload_limits', 'storage'];

/**
 * A member the earlier version stored, in the worst case for this one: the leftover
 * columns are not at their defaults and the leftover tables are not empty. The live
 * database has only zeroes and empty tables there. Nobody can sign in with this row
 * as it is; the organizer gives the member a new PIN first.
 */
export const LEGACY_MEMBER = {
  name: 'Earlier Member',
  email: 'earlier.member@example.com',
  joinedAt: '2026-11-29T18:00:00.000Z',
  leftoverPoints: 250,
  leftoverNote: 'LEFTOVER-NOTE',
};

const LEGACY_ROWS = [
  `INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, bonus_points, bonus_note, created_at)
   VALUES ('${LEGACY_MEMBER.name}', '${LEGACY_MEMBER.name.toLowerCase()}', '${LEGACY_MEMBER.email}', '${LEGACY_MEMBER.email}',
           'AAAA', 'AAAA', ${LEGACY_MEMBER.leftoverPoints}, '${LEGACY_MEMBER.leftoverNote}', '${LEGACY_MEMBER.joinedAt}')`,
  `INSERT INTO uploads (user_id, filename, size, created_at)
   SELECT id, 'LEFTOVER-FILE.pdf', 5, '2026-11-29T18:05:00.000Z' FROM users`,
  "INSERT INTO upload_chunks (upload_id, seq, data) SELECT id, 0, x'255044462d' FROM uploads",
];

/** One script that makes a brand-new database look like one the earlier version created and used. */
export const LEGACY_DATABASE_SQL = [...LEGACY_SCHEMA, ...LEGACY_ROWS].join(';\n');
