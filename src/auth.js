// Sessions, rate limits, PIN checks with lockout, and the organizer password.

import { hashSecret, hashToken, randomToken, stringsMatch, verifySecret } from './crypto.js';
import { HttpError, buildCookie, invalidCredentials, readCookie, unauthenticated } from './http.js';
import { sessionUserQuery } from './store.js';
import { RATE_LIMITS } from './lib/limits.js';

const DAY_SECONDS = 86_400;
const SESSIONS = {
  user: { cookie: 'df_session', lifetimeSeconds: 90 * DAY_SECONDS },
  admin: { cookie: 'df_admin', lifetimeSeconds: 12 * 3600 },
};

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const WRONG_PIN_MESSAGE = "That email and PIN don't match. Check both and try again.";

function minutesText(count) {
  return count === 1 ? '1 minute' : `${count} minutes`;
}

/**
 * Prepares a new session: the statement that stores it (only the token's hash is kept)
 * and the cookie that hands the token to the browser. Nothing is written until the
 * caller runs the statement.
 */
export async function prepareSession(ctx, kind) {
  const { cookie, lifetimeSeconds } = SESSIONS[kind];
  const token = randomToken();
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(ctx.now + lifetimeSeconds * 1000).toISOString();
  return {
    tokenHash,
    cookie: buildCookie(cookie, token, { maxAgeSeconds: lifetimeSeconds, secure: ctx.secure }),
    insertStatement: (userId = null) =>
      ctx.db
        .prepare('INSERT INTO sessions (token_hash, kind, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .bind(tokenHash, kind, userId, ctx.nowIso, expiresAt),
  };
}

export function expiredCookie(ctx, kind) {
  return buildCookie(SESSIONS[kind].cookie, '', { maxAgeSeconds: 0, secure: ctx.secure });
}

/** Hash of the session token in the request's cookie, or null when there is no cookie. */
export async function sessionTokenHash(ctx, kind) {
  const token = readCookie(ctx.request, SESSIONS[kind].cookie);
  return token ? hashToken(token) : null;
}

export async function endSession(ctx, kind) {
  const tokenHash = await sessionTokenHash(ctx, kind);
  if (tokenHash) {
    await ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ? AND kind = ?').bind(tokenHash, kind).run();
  }
}

/** True when the request carries a session cookie of this kind. Says nothing about whether it is still valid. */
export function hasSessionCookie(ctx, kind) {
  return readCookie(ctx.request, SESSIONS[kind].cookie) !== null;
}

/** A 401 that also tells the browser to drop the cookie that no longer maps to a session. */
function staleSession(ctx, kind, message) {
  return unauthenticated(message, { 'Set-Cookie': expiredCookie(ctx, kind) });
}

/** Throws 401 unless `row` is a participant session that exists and has not expired. */
export function assertLiveSession(ctx, row, expiresAt) {
  if (!row || expiresAt <= ctx.nowIso) throw staleSession(ctx, 'user');
}

/** The signed-in participant (with rank), or a 401. */
export async function requireUser(ctx) {
  const tokenHash = await sessionTokenHash(ctx, 'user');
  if (!tokenHash) throw unauthenticated();
  const user = await sessionUserQuery(ctx.db, tokenHash).first();
  assertLiveSession(ctx, user, user?.session_expires_at);
  return user;
}

/** Confirms the request carries a live organizer session and returns its token hash. */
export async function requireAdmin(ctx) {
  const message = 'Please sign in with the organizer password.';
  const tokenHash = await sessionTokenHash(ctx, 'admin');
  if (!tokenHash) throw unauthenticated(message);
  const session = await ctx.db
    .prepare("SELECT expires_at FROM sessions WHERE token_hash = ? AND kind = 'admin'")
    .bind(tokenHash)
    .first();
  if (!session || session.expires_at <= ctx.nowIso) throw staleSession(ctx, 'admin', message);
  return tokenHash;
}

/**
 * Counts this request against a fixed-window limit for the caller's network and throws
 * 429 once the limit is passed. The count is kept in one upserted row per network.
 */
export async function enforceRateLimit(ctx, bucket) {
  const { max, windowSeconds } = RATE_LIMITS[bucket];
  const nowSeconds = Math.floor(ctx.now / 1000);
  const windowStart = nowSeconds - (nowSeconds % windowSeconds);
  const row = await ctx.db
    .prepare(
      `INSERT INTO rate_limits (bucket, key, window_start, count) VALUES (?1, ?2, ?3, 1)
       ON CONFLICT (bucket, key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(bucket, ctx.clientKey, windowStart)
    .first();
  if (row.count > max) {
    const secondsLeft = windowStart + windowSeconds - nowSeconds;
    throw new HttpError(
      429,
      'rate_limited',
      `Too many attempts from your network. Please try again in ${minutesText(Math.ceil(secondsLeft / 60))}.`,
      { headers: { 'Retry-After': String(secondsLeft) } },
    );
  }
}

function lockedError(lockedUntil, nowMs) {
  const minutesLeft = Math.max(1, Math.ceil((Date.parse(lockedUntil) - nowMs) / 60_000));
  return new HttpError(
    429,
    'locked',
    `Too many wrong PINs. This account is locked for ${minutesText(minutesLeft)}. If you forgot your PIN, ask the organizer to reset it.`,
  );
}

/** Hashes a PIN or password for storage, mixing in the server-side pepper. */
export function hashForStorage(ctx, secret) {
  return hashSecret(secret, ctx.pepper);
}

/**
 * Counts one PIN attempt against an account, before the PIN is looked at. The statement
 * only goes through while the account is unlocked, and as the fifth attempt in a row it
 * sets the lock itself, so however many guesses arrive together, five at most are ever
 * checked. Resolves to `{ counted, lockedUntil }`: whether this attempt may be checked,
 * and the lock now on the account (null when there is none, or when the participant
 * has just been removed).
 */
async function countPinAttempt(ctx, userId) {
  const lockUntil = new Date(ctx.now + LOCK_MINUTES * 60_000).toISOString();
  const [attempt, account] = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE users SET
           locked_until = CASE WHEN failed_logins + 1 >= ?1 THEN ?2 ELSE NULL END,
           failed_logins = CASE WHEN failed_logins + 1 >= ?1 THEN 0 ELSE failed_logins + 1 END
         WHERE id = ?3 AND (locked_until IS NULL OR locked_until <= ?4)`,
      )
      .bind(MAX_FAILED_LOGINS, lockUntil, userId, ctx.nowIso),
    ctx.db.prepare('SELECT locked_until FROM users WHERE id = ?').bind(userId),
  ]);
  return { counted: attempt.meta.changes > 0, lockedUntil: account.results[0]?.locked_until ?? null };
}

/**
 * Checks a PIN against an account (`{ id, pin_hash, pin_salt, locked_until }`).
 * Throws `locked` while the account is locked, and `invalid_credentials` on a wrong PIN;
 * the fifth wrong PIN in a row locks the account. Every attempt is counted before it is
 * checked (see countPinAttempt), so parallel guesses cannot slip past the limit. A
 * correct PIN leaves its attempt counted: the caller's own write clears the count.
 *
 * `wrongPin` words the refusal: `message`, and the `field` of the form it belongs to
 * (sign-in names no field, because a wrong PIN and an unknown email must look the same).
 */
export async function assertPin(ctx, account, pin, wrongPin = { message: WRONG_PIN_MESSAGE }) {
  if (account.locked_until !== null && account.locked_until > ctx.nowIso) {
    throw lockedError(account.locked_until, ctx.now);
  }
  const { counted, lockedUntil } = await countPinAttempt(ctx, account.id);
  if (counted && (await verifySecret(pin, account.pin_salt, account.pin_hash, ctx.pepper))) {
    // As the fifth attempt in a row this one has just set the lock. The PIN is right,
    // so the lock comes off here rather than with the caller's write, which can still
    // fail (a new PIN sent together with a name somebody else has).
    if (lockedUntil !== null) {
      await ctx.db
        .prepare('UPDATE users SET locked_until = NULL WHERE id = ?1 AND locked_until = ?2')
        .bind(account.id, lockedUntil)
        .run();
    }
    return;
  }
  // A wrong PIN, or an attempt turned away unchecked because a guess that arrived
  // alongside it locked the account after `account` was read.
  if (lockedUntil !== null) throw lockedError(lockedUntil, ctx.now);
  throw invalidCredentials(wrongPin.message, wrongPin.field);
}

/**
 * The error for a sign-in that names an email nobody registered: the very same answer
 * as a wrong PIN. The PIN is hashed anyway so the reply takes as long as a real check
 * and its timing does not reveal which emails have an account.
 */
export async function unknownEmailError(ctx, pin) {
  await hashSecret(pin, ctx.pepper);
  return invalidCredentials(WRONG_PIN_MESSAGE);
}

export function adminPasswordSource(settings) {
  return settings.admin_password_hash ? 'database' : 'environment';
}

/** Throws 503 when there is no organizer password to check against at all. */
export function assertAdminConfigured(ctx, settings) {
  if (!settings.admin_password_hash && !ctx.env.ADMIN_PASSWORD) {
    throw new HttpError(
      503,
      'admin_not_configured',
      'No organizer password has been set up yet. Add the ADMIN_PASSWORD secret to the Worker, then try again.',
    );
  }
}

/**
 * True when `password` is the organizer password. A password saved from the admin
 * panel replaces the ADMIN_PASSWORD secret.
 */
export async function isAdminPassword(ctx, settings, password) {
  const stored = settings.admin_password_hash;
  if (stored) return verifySecret(password, stored.salt, stored.hash, ctx.pepper);
  return stringsMatch(password, ctx.env.ADMIN_PASSWORD);
}
