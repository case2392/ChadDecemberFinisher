// Joining, signing in and out, the participant's own profile and photo, and daily check-ins.

import {
  assertLiveSession, assertPin, endSession, enforceRateLimit, expiredCookie, hashForStorage, prepareSession,
  requireUser, sessionTokenHash, unknownEmailError,
} from '../auth.js';
import { assertParticipantMayEdit, saveCheckin } from '../checkins.js';
import { HttpError, badRequest, conflict, ok, readJsonObject, unauthenticated } from '../http.js';
import { AVATAR_FIELD, AVATAR_REQUEST_BYTES, cleanAvatarImage } from '../lib/avatar.js';
import { parseActivityIds } from '../lib/checkin.js';
import { computePhase, isValidDate } from '../lib/dates.js';
import {
  cleanEmail, cleanGoal, cleanJoinCode, cleanName, cleanPin, emailKey, joinCodesMatch, nameKey, requireKnownFields,
} from '../lib/validate.js';
import { avatarVersions, checkinsByDate, ownProfile, streakContext } from '../lib/views.js';
import { parseSettings, settingsQuery } from '../settings.js';
import {
  allActivitiesQuery, clearAvatarStatement, saveAvatarStatement, sessionAvatarQuery, sessionCheckinsQuery,
  sessionUserQuery, takenField, updateUserStatement, userAvatarQuery, userCheckinsQuery, userWithRankQuery,
} from '../store.js';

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

/**
 * The body shared by /api/me and every route that returns the participant's own state.
 * `avatarRows` are the rows of a query for this participant's photo version.
 */
function meBody(ctx, user, checkinRows, settings, avatarRows) {
  return {
    user: ownProfile(user, streakContext(settings, ctx.now), avatarVersions(avatarRows)),
    checkins: checkinsByDate(checkinRows, settings),
  };
}

/** The four reads behind a /api/me body, to append to a batch of writes. */
function meQueries(db, userId) {
  return [userWithRankQuery(db, userId), userCheckinsQuery(db, userId), settingsQuery(db), userAvatarQuery(db, userId)];
}

/** Builds the /api/me body from the last four results of a batch that ended with `meQueries`. */
function meBodyFromBatch(ctx, results) {
  const [users, checkins, settings, avatars] = results.slice(-4).map((result) => result.results);
  if (!users[0]) throw unauthenticated();
  return meBody(ctx, users[0], checkins, parseSettings(settings), avatars);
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
  // Someone who has only just joined has no check-ins and no photo yet.
  return ok(meBody(ctx, created.results[0], [], settings, []), { status: 201, cookies: [session.cookie] });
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
  const [userResult, checkins, settings, avatars] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
    settingsQuery(ctx.db),
    sessionAvatarQuery(ctx.db, tokenHash),
  ]);
  const user = userResult.results[0];
  assertLiveSession(ctx, user, user?.session_expires_at);
  return ok(meBody(ctx, user, checkins.results, parseSettings(settings.results), avatars.results));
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
  const [userResult, checkins, settingsResult, activities, avatars] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
    settingsQuery(ctx.db),
    allActivitiesQuery(ctx.db),
    sessionAvatarQuery(ctx.db, tokenHash),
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
  return ok({ ...meBody(ctx, outcome.user, outcome.checkinRows, settings, avatars.results), saved: outcome.saved });
}

/**
 * PUT /api/me/avatar: the signed-in participant's new profile photo, `{ image }` as
 * base64 (see cleanAvatarImage). There is no address for anybody else's photo: the
 * participant is always the one behind the session.
 */
export async function putAvatar(ctx) {
  const user = await requireUser(ctx);
  const body = await readJsonObject(ctx.request, { maxBytes: AVATAR_REQUEST_BYTES });
  requireKnownFields(body, [AVATAR_FIELD]);
  const image = cleanAvatarImage(body[AVATAR_FIELD]);
  // Counted only once the photo is acceptable, like a join, so a refused one costs nothing.
  await enforceRateLimit(ctx, 'avatar');
  const results = await ctx.db.batch([
    saveAvatarStatement(ctx.db, user.id, image, ctx.nowIso),
    updateUserStatement(ctx.db, user.id, { last_active_at: ctx.nowIso }),
    ...meQueries(ctx.db, user.id),
  ]);
  return ok(meBodyFromBatch(ctx, results));
}

/** DELETE /api/me/avatar: removes the signed-in participant's photo, if they have one. */
export async function deleteAvatar(ctx) {
  const user = await requireUser(ctx);
  const results = await ctx.db.batch([clearAvatarStatement(ctx.db, user.id, ctx.nowIso), ...meQueries(ctx.db, user.id)]);
  return ok(meBodyFromBatch(ctx, results));
}
