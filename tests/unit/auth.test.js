import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  adminPasswordSource, assertAdminConfigured, assertLiveSession, expiredCookie, hasSessionCookie, hashForStorage,
  isAdminPassword, prepareSession, unknownEmailError,
} from '../../src/auth.js';
import { hashToken, verifySecret } from '../../src/crypto.js';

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
