import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import {
  adminPasswordSource, assertAdminConfigured, assertLiveSession, assertPin, expiredCookie, hasSessionCookie,
  hashForStorage, isAdminPassword, prepareSession, unknownEmailError,
} from '../../src/auth.js';
import { hashToken, verifySecret } from '../../src/crypto.js';
import { SCHEMA_STATEMENTS } from '../../src/schema.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without the built-in SQLite module: the lockout suite below is skipped.
}

const NOW = Date.parse('2026-12-10T18:00:00Z');

/** The parts of a request context the functions under test read. */
function context({ env = {}, secure = true, cookie = null } = {}) {
  const statements = [];
  const db = { prepare: (sql) => ({ bind: (...values) => { statements.push({ sql, values }); return { sql, values }; } }) };
  const request = new Request('https://example.test/api/me', { headers: cookie ? { Cookie: cookie } : {} });
  return { env, db, statements, request, now: NOW, nowIso: new Date(NOW).toISOString(), secure, pepper: env.PIN_PEPPER ?? '' };
}

describe('the organizer password', () => {
  test('without a saved password or an ADMIN_PASSWORD secret, sign-in is not configured', () => {
    assert.throws(() => assertAdminConfigured(context(), { admin_password_hash: null }), (error) => {
      assert.deepEqual([error.status, error.code], [503, 'admin_not_configured']);
      assert.match(error.message, /ADMIN_PASSWORD/);
      return true;
    });
    assert.throws(() => assertAdminConfigured(context({ env: { ADMIN_PASSWORD: '' } }), { admin_password_hash: null }), { status: 503 });
    assertAdminConfigured(context({ env: { ADMIN_PASSWORD: 'from-the-environment' } }), { admin_password_hash: null });
    assertAdminConfigured(context(), { admin_password_hash: { salt: 's', hash: 'h' } });
  });

  test('the ADMIN_PASSWORD secret is used until a password is saved from the panel', async () => {
    const ctx = context({ env: { ADMIN_PASSWORD: 'from-the-environment' } });
    const settings = { admin_password_hash: null };
    assert.equal(adminPasswordSource(settings), 'environment');
    assert.equal(await isAdminPassword(ctx, settings, 'from-the-environment'), true);
    assert.equal(await isAdminPassword(ctx, settings, 'from-the-environmenT'), false);
    assert.equal(await isAdminPassword(ctx, settings, ''), false);
  });

  test('a saved password replaces the secret, and is hashed with the pepper', async () => {
    const ctx = context({ env: { ADMIN_PASSWORD: 'from-the-environment', PIN_PEPPER: 'pepper' } });
    const settings = { admin_password_hash: await hashForStorage(ctx, 'saved-in-the-panel') };
    assert.equal(adminPasswordSource(settings), 'database');
    assert.equal(await isAdminPassword(ctx, settings, 'saved-in-the-panel'), true);
    assert.equal(await isAdminPassword(ctx, settings, 'from-the-environment'), false);

    const { salt, hash } = settings.admin_password_hash;
    assert.equal(await verifySecret('saved-in-the-panel', salt, hash, 'pepper'), true);
    assert.equal(await verifySecret('saved-in-the-panel', salt, hash, ''), false);
    // With a different pepper on the server the stored hash no longer matches.
    const otherServer = context({ env: { PIN_PEPPER: 'another pepper' } });
    assert.equal(await isAdminPassword(otherServer, settings, 'saved-in-the-panel'), false);
  });
});

describe('sessions', () => {
  test('a participant session lasts 90 days and stores only the hash of its token', async () => {
    const ctx = context();
    const session = await prepareSession(ctx, 'user');
    const [, token] = /^df_session=([A-Za-z0-9_-]{43}); HttpOnly; Path=\/; SameSite=Lax; Max-Age=7776000; Secure$/.exec(session.cookie);
    assert.equal(session.tokenHash, await hashToken(token));

    const { sql, values } = session.insertStatement(42);
    assert.match(sql, /^INSERT INTO sessions/);
    assert.deepEqual(values, [session.tokenHash, 'user', 42, '2026-12-10T18:00:00.000Z', '2027-03-10T18:00:00.000Z']);
    assert.equal(JSON.stringify(values).includes(token), false);
  });

  test('an organizer session lasts 12 hours and belongs to no participant', async () => {
    const session = await prepareSession(context({ secure: false }), 'admin');
    assert.match(session.cookie, /^df_admin=[A-Za-z0-9_-]{43}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=43200$/);
    assert.deepEqual(session.insertStatement().values.slice(1), ['admin', null, '2026-12-10T18:00:00.000Z', '2026-12-11T06:00:00.000Z']);
  });

  test('a session is live until the instant it expires', () => {
    const ctx = context();
    assertLiveSession(ctx, { id: 1 }, '2026-12-10T18:00:00.001Z');
    for (const [row, expiresAt] of [[{ id: 1 }, '2026-12-10T18:00:00.000Z'], [{ id: 1 }, '2026-12-01T00:00:00.000Z'], [undefined, undefined]]) {
      assert.throws(() => assertLiveSession(ctx, row, expiresAt), { status: 401, code: 'unauthenticated' });
    }
  });

  test('a session that has ended answers 401 and tells the browser to drop its cookie', () => {
    assert.throws(() => assertLiveSession(context(), undefined, undefined), (error) => {
      assert.deepEqual(error.headers, { 'Set-Cookie': 'df_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure' });
      return true;
    });
  });

  test('hasSessionCookie only says whether a cookie of that kind was sent', () => {
    assert.equal(hasSessionCookie(context(), 'user'), false);
    assert.equal(hasSessionCookie(context({ cookie: 'theme=dark; df_admin=abc' }), 'user'), false);
    assert.equal(hasSessionCookie(context({ cookie: 'theme=dark; df_session=anything-at-all' }), 'user'), true);
    assert.equal(hasSessionCookie(context({ cookie: 'df_admin=abc' }), 'admin'), true);
  });

  test('signing out sends a cookie that expires at once', () => {
    assert.equal(expiredCookie(context(), 'user'), 'df_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure');
    assert.equal(expiredCookie(context({ secure: false }), 'admin'), 'df_admin=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  });
});

test('an unknown email is answered exactly like a wrong PIN', async () => {
  const error = await unknownEmailError(context(), '0421');
  assert.deepEqual([error.status, error.code], [401, 'invalid_credentials']);
  assert.match(error.message, /email and PIN/);
});

/** Just enough of D1's interface, over an in-memory SQLite database, for the statements assertPin runs. */
function d1Over(database) {
  const statement = (sql, values = []) => ({
    bind: (...bound) => statement(sql, bound),
    execute() {
      const prepared = database.prepare(sql);
      if (/^\s*SELECT/i.test(sql)) return { results: prepared.all(...values), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(prepared.run(...values).changes) } };
    },
    async run() {
      return this.execute();
    },
  });
  return { prepare: (sql) => statement(sql), batch: async (statements) => statements.map((entry) => entry.execute()) };
}

describe('the PIN lockout', { skip: DatabaseSync ? false : 'node:sqlite is not available in this version of Node' }, () => {
  const PIN = '0421';
  const MINUTE = 60_000;
  let database;
  let ctx;

  beforeEach(async () => {
    database = new DatabaseSync(':memory:');
    for (const statement of SCHEMA_STATEMENTS) database.exec(statement);
    ctx = { ...context(), db: d1Over(database) };
    const { salt, hash } = await hashForStorage(ctx, PIN);
    database
      .prepare("INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, created_at) VALUES ('Sam', 'sam', 's@example.com', 's@example.com', ?, ?, ?)")
      .run(hash, salt, ctx.nowIso);
  });

  /** The account as a route reads it just before it calls assertPin. */
  const readAccount = () => ({ ...database.prepare('SELECT id, pin_hash, pin_salt, locked_until FROM users').get() });
  const stored = () => ({ ...database.prepare('SELECT failed_logins, locked_until FROM users').get() });
  const later = (minutes) => ({ ...ctx, now: NOW + minutes * MINUTE, nowIso: new Date(NOW + minutes * MINUTE).toISOString() });
  const lockEnds = new Date(NOW + 15 * MINUTE).toISOString();

  async function wrongPins(count) {
    for (let attempt = 1; attempt <= count; attempt++) {
      await assert.rejects(assertPin(ctx, readAccount(), '9999'), { status: 401, code: 'invalid_credentials' });
    }
  }

  test('four wrong PINs are counted, the fifth locks the account for 15 minutes', async () => {
    await wrongPins(4);
    assert.deepEqual(stored(), { failed_logins: 4, locked_until: null });
    await assert.rejects(assertPin(ctx, readAccount(), '9999'), (error) => {
      assert.deepEqual([error.status, error.code], [429, 'locked']);
      assert.match(error.message, /15 minutes/);
      return true;
    });
    assert.deepEqual(stored(), { failed_logins: 0, locked_until: lockEnds });

    // While it is locked even the right PIN is refused, and nothing more is counted.
    await assert.rejects(assertPin(later(14), readAccount(), PIN), { code: 'locked', message: /1 minute\b/ });
    assert.deepEqual(stored(), { failed_logins: 0, locked_until: lockEnds });
    // Once the lock has run out the count starts again from one.
    await assert.rejects(assertPin(later(15), readAccount(), '9999'), { code: 'invalid_credentials' });
    assert.deepEqual(stored(), { failed_logins: 1, locked_until: null });
    await assertPin(later(15), readAccount(), PIN);
  });

  test('guesses that arrive together cannot slip past the limit: the sixth is turned away unchecked', async () => {
    // Six requests read the account at the same moment, all before any of them is counted.
    const seenUnlocked = Array.from({ length: 6 }, readAccount);
    for (const account of seenUnlocked.slice(0, 4)) {
      await assert.rejects(assertPin(ctx, account, '9999'), { code: 'invalid_credentials' });
    }
    await assert.rejects(assertPin(ctx, seenUnlocked[4], '9999'), { code: 'locked' });
    // The sixth carries the right PIN and still believes the account is unlocked.
    await assert.rejects(assertPin(ctx, seenUnlocked[5], PIN), { status: 429, code: 'locked', message: /15 minutes/ });
    assert.deepEqual(stored(), { failed_logins: 0, locked_until: lockEnds });
  });

  test('the right PIN as the fifth attempt in a row gets through and leaves no lock behind', async () => {
    await wrongPins(4);
    await assertPin(ctx, readAccount(), PIN);
    // Whatever the caller goes on to write, or fails to write, the account is not locked.
    assert.deepEqual(stored(), { failed_logins: 0, locked_until: null });
  });

  test('the refusal is worded by the caller, and a participant removed meanwhile is simply refused', async () => {
    const wording = { message: "Your current PIN isn't right.", field: 'current_pin' };
    await assert.rejects(assertPin(ctx, readAccount(), '9999', wording), { code: 'invalid_credentials', ...wording });
    const account = readAccount();
    database.exec('DELETE FROM users');
    await assert.rejects(assertPin(ctx, account, PIN), { status: 401, code: 'invalid_credentials' });
  });
});
