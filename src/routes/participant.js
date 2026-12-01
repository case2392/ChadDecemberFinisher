// Joining, signing in and out, the participant's own profile, daily check-ins and
// uploaded tracker files.

import {
  assertLiveSession, assertPin, endSession, enforceRateLimit, expiredCookie, hashForStorage, prepareSession,
  requireUser, sessionTokenHash, unknownEmailError,
} from '../auth.js';
import { assertParticipantMayEdit, saveCheckin } from '../checkins.js';
import { HttpError, badRequest, conflict, notFound, ok, readJsonObject, unauthenticated } from '../http.js';
import { parseActivityIds } from '../lib/checkin.js';
import { computePhase, isValidDate } from '../lib/dates.js';
import { cleanFileName } from '../lib/uploads.js';
import {
  cleanEmail, cleanGoal, cleanJoinCode, cleanName, cleanPin, emailKey, joinCodesMatch, nameKey, requireKnownFields,
} from '../lib/validate.js';
import { checkinsByDate, ownProfile, streakContext, uploadList } from '../lib/views.js';
import { parseSettings, settingsQuery } from '../settings.js';
import {
  allActivitiesQuery, sessionCheckinsQuery, sessionUploadsQuery, sessionUserQuery, takenField, updateUserStatement,
  userCheckinsQuery, userUploadsQuery, userWithRankQuery,
} from '../store.js';
import { deleteOwnUploadStatements, readUploadedFile, storeUpload } from '../uploads.js';

const TAKEN_ERRORS = {
  name: () =>
    new HttpError(409, 'name_taken', 'Someone is already using that name. Add a last initial or pick another.', { field: 'name' }),
  email: () =>
    new HttpError(409, 'email_taken', 'That email is already registered. Choose "I\'ve joined" to sign in.', { field: 'email' }),
};

// The same clashes for someone editing their own account. They are signed in already,
// so the join form's advice to sign in instead would make no sense to them.
const EDIT_TAKEN_ERRORS = {
  ...TAKEN_ERRORS,
  email: () =>
    new HttpError(409, 'email_taken', 'That email belongs to another account. Use a different one.', { field: 'email' }),
};

/** The body shared by /api/me and every route that returns the participant's own state. */
function meBody(ctx, user, checkinRows, uploadRows, settings) {
  return {
    user: ownProfile(user, streakContext(settings, ctx.now)),
    checkins: checkinsByDate(checkinRows, settings),
    uploads: uploadList(uploadRows),
  };
}

/** The four reads behind a /api/me body, to append to a batch of writes. */
function meQueries(db, userId) {
  return [userWithRankQuery(db, userId), userCheckinsQuery(db, userId), userUploadsQuery(db, userId), settingsQuery(db)];
}

/** Builds the /api/me body from the last four results of a batch that ended with `meQueries`. */
function meBodyFromBatch(ctx, results) {
  const [users, checkins, uploads, settings] = results.slice(-4).map((result) => result.results);
  if (!users[0]) throw unauthenticated();
  return meBody(ctx, users[0], checkins, uploads, parseSettings(settings));
}

function assertJoinAllowed(settings, joinCode) {
  if (settings.join_code !== '' && !joinCodesMatch(joinCode, settings.join_code)) {
    throw new HttpError(403, 'bad_join_code', "That join code isn't right. Ask the organizer for the current one.", { field: 'join_code' });
  }
}

/**
 * Inserts the participant unless the name or email is taken or the challenge is full,
 * all checked inside the statement so two simultaneous sign-ups cannot both get through.
 * Returns the new id, or null when nothing was inserted.
 */
async function insertUser(ctx, { name, email, pin }, maxParticipants) {
  const { salt, hash } = await hashForStorage(ctx, pin);
  const created = await ctx.db
    .prepare(
      `INSERT INTO users (name, name_key, email, email_key, pin_hash, pin_salt, created_at, last_active_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7
       WHERE (SELECT COUNT(*) FROM users) < ?8
       ON CONFLICT DO NOTHING
       RETURNING id`,
    )
    .bind(name, nameKey(name), email, emailKey(email), hash, salt, ctx.nowIso, maxParticipants)
    .first();
  return created?.id ?? null;
}

/** The error for a sign-up that was turned away: which rule stopped it. */
async function joinRefusal(ctx, { name, email }) {
  const [emailRow, nameRow] = await ctx.db.batch([
    ctx.db.prepare('SELECT 1 FROM users WHERE email_key = ?').bind(emailKey(email)),
    ctx.db.prepare('SELECT 1 FROM users WHERE name_key = ?').bind(nameKey(name)),
  ]);
  // The email is checked first: someone signing up twice needs to hear "sign in instead".
  if (emailRow.results.length > 0) return TAKEN_ERRORS.email();
  if (nameRow.results.length > 0) return TAKEN_ERRORS.name();
  return conflict('This challenge is full, so no more people can join. Ask the organizer to make room.');
}

export async function join(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['name', 'email', 'pin', 'join_code']);

  const settings = parseSettings((await settingsQuery(ctx.db).all()).results);
  if (!settings.registration_open) {
    throw new HttpError(403, 'registration_closed', 'Sign-ups are closed for this challenge.');
  }
  const profile = { name: cleanName(body.name), email: cleanEmail(body.email), pin: cleanPin(body.pin) };
  const joinCode = cleanJoinCode(body.join_code);

  // Counted only once the form itself is valid, so typos don't use up the allowance,
  // but before the join code is checked, so the code can't be guessed at speed.
  await enforceRateLimit(ctx, 'join');
  assertJoinAllowed(settings, joinCode);

  const userId = await insertUser(ctx, profile, settings.max_participants);
  if (userId === null) throw await joinRefusal(ctx, profile);

  const session = await prepareSession(ctx, 'user');
  const [, created] = await ctx.db.batch([session.insertStatement(userId), userWithRankQuery(ctx.db, userId)]);
  return ok(meBody(ctx, created.results[0], [], [], settings), { status: 201, cookies: [session.cookie] });
}

export async function login(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['email', 'pin']);
  const email = cleanEmail(body.email);
  const pin = cleanPin(body.pin);

  await enforceRateLimit(ctx, 'login');
  const account = await ctx.db
    .prepare('SELECT id, pin_hash, pin_salt, locked_until FROM users WHERE email_key = ?')
    .bind(emailKey(email))
    .first();
  if (!account) throw await unknownEmailError(ctx, pin);
  await assertPin(ctx, account, pin);

  const session = await prepareSession(ctx, 'user');
  const results = await ctx.db.batch([
    updateUserStatement(ctx.db, account.id, { failed_logins: 0, locked_until: null, last_active_at: ctx.nowIso }),
    session.insertStatement(account.id),
    ...meQueries(ctx.db, account.id),
  ]);
  return ok(meBodyFromBatch(ctx, results), { cookies: [session.cookie] });
}

export async function logout(ctx) {
  await endSession(ctx, 'user');
  return ok({}, { cookies: [expiredCookie(ctx, 'user')] });
}

export async function getMe(ctx) {
  const tokenHash = await sessionTokenHash(ctx, 'user');
  if (!tokenHash) throw unauthenticated();
  const [userResult, checkins, uploads, settings] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
    sessionUploadsQuery(ctx.db, tokenHash),
    settingsQuery(ctx.db),
  ]);
  const user = userResult.results[0];
  assertLiveSession(ctx, user, user?.session_expires_at);
  return ok(meBody(ctx, user, checkins.results, uploads.results, parseSettings(settings.results)));
}

/** Verifies the current PIN and returns the columns that store the new one. */
async function pinChange(ctx, userId, body) {
  const newPin = cleanPin(body.new_pin, 'new_pin', 'new PIN');
  if (typeof body.current_pin !== 'string' || body.current_pin === '') {
    throw badRequest('Enter your current PIN to choose a new one.', 'current_pin');
  }
  const account = await ctx.db
    .prepare('SELECT id, pin_hash, pin_salt, locked_until FROM users WHERE id = ?')
    .bind(userId)
    .first();
  await assertPin(ctx, account, body.current_pin, { message: "Your current PIN isn't right.", field: 'current_pin' });
  const { salt, hash } = await hashForStorage(ctx, newPin);
  return { pin_hash: hash, pin_salt: salt, failed_logins: 0, locked_until: null };
}

export async function patchMe(ctx) {
  const user = await requireUser(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['name', 'email', 'goal', 'current_pin', 'new_pin']);

  const changes = {};
  if ('name' in body) {
    changes.name = cleanName(body.name);
    changes.name_key = nameKey(changes.name);
  }
  if ('email' in body) {
    changes.email = cleanEmail(body.email);
    changes.email_key = emailKey(changes.email);
  }
  if ('goal' in body) changes.goal = cleanGoal(body.goal);
  const changingPin = 'new_pin' in body || 'current_pin' in body;
  if (changingPin) Object.assign(changes, await pinChange(ctx, user.id, body));
  if (Object.keys(changes).length === 0) {
    throw badRequest('Nothing to change. Send at least one of: name, email, goal, new_pin.');
  }

  const statements = [updateUserStatement(ctx.db, user.id, { ...changes, last_active_at: ctx.nowIso })];
  if (changingPin) {
    // A new PIN signs out every other device; this one stays signed in.
    statements.push(
      ctx.db
        .prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user' AND token_hash <> ?")
        .bind(user.id, await sessionTokenHash(ctx, 'user')),
    );
  }

  let results;
  try {
    results = await ctx.db.batch([...statements, ...meQueries(ctx.db, user.id)]);
  } catch (error) {
    const taken = takenField(error);
    if (taken) throw EDIT_TAKEN_ERRORS[taken]();
    throw error;
  }
  return ok(meBodyFromBatch(ctx, results));
}

export async function putCheckin(ctx, { date }) {
  const tokenHash = await sessionTokenHash(ctx, 'user');
  if (!tokenHash) throw unauthenticated();
  const [userResult, checkins, uploads, settingsResult, activities] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
    sessionUploadsQuery(ctx.db, tokenHash),
    settingsQuery(ctx.db),
    allActivitiesQuery(ctx.db),
  ]);
  const user = userResult.results[0];
  assertLiveSession(ctx, user, user?.session_expires_at);

  if (!isValidDate(date)) {
    throw badRequest("That date isn't valid. Dates are written as YYYY-MM-DD, for example 2026-12-01.", 'date');
  }
  const settings = parseSettings(settingsResult.results);
  assertParticipantMayEdit(date, settings, computePhase(settings, ctx.now));

  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['activities']);
  const outcome = await saveCheckin(
    ctx,
    { userId: user.id, date, requestedIds: parseActivityIds(body.activities), settings, asAdmin: false },
    { activities: activities.results, checkinRows: checkins.results },
  );
  return ok({ ...meBody(ctx, outcome.user, outcome.checkinRows, uploads.results, settings), saved: outcome.saved });
}

export async function putUpload(ctx) {
  const user = await requireUser(ctx);
  const filename = cleanFileName(ctx.url.searchParams.get('name'));
  await enforceRateLimit(ctx, 'uploads');
  const bytes = await readUploadedFile(ctx.request);
  await storeUpload(ctx, user.id, filename, bytes);
  return ok(meBodyFromBatch(ctx, await ctx.db.batch(meQueries(ctx.db, user.id))));
}

export async function deleteUpload(ctx, { id }) {
  const user = await requireUser(ctx);
  const removal = deleteOwnUploadStatements(ctx.db, id, user.id);
  const results = await ctx.db.batch([...removal, ...meQueries(ctx.db, user.id)]);
  if (results[removal.length - 1].meta.changes === 0) throw notFound("We couldn't find that file among your uploads.");
  return ok(meBodyFromBatch(ctx, results));
}
