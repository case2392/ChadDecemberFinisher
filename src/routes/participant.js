// Joining, signing in and out, the participant's own profile, and daily check-ins.

import {
  assertLiveSession, assertPin, endSession, enforceRateLimit, expiredCookie, prepareSession,
  requireUser, sessionTokenHash, unknownNameError,
} from '../auth.js';
import { assertParticipantMayEdit, saveCheckin } from '../checkins.js';
import { hashSecret } from '../crypto.js';
import { HttpError, badRequest, conflict, ok, readJsonObject, unauthenticated } from '../http.js';
import { parseActivityIds } from '../lib/checkin.js';
import { computePhase, isValidDate } from '../lib/dates.js';
import {
  cleanEmail, cleanGoal, cleanJoinCode, cleanName, cleanPin, joinCodesMatch, nameKey, requireKnownFields,
} from '../lib/validate.js';
import { checkinsByDate, ownProfile, streakContext } from '../lib/views.js';
import { parseSettings, settingsQuery } from '../settings.js';
import {
  allActivitiesQuery, isNameTakenError, sessionCheckinsQuery, sessionUserQuery, updateUserStatement,
  userCheckinsQuery, userWithRankQuery,
} from '../store.js';

const nameTaken = () =>
  new HttpError(409, 'name_taken', 'Someone is already using that name. Add a last initial or pick another.', { field: 'name' });

/** The body shared by /api/me and every route that returns the participant's own state. */
function meBody(ctx, user, checkinRows, settings) {
  return {
    user: ownProfile(user, streakContext(settings, ctx.now)),
    checkins: checkinsByDate(checkinRows, settings),
  };
}

function assertJoinAllowed(settings, joinCode) {
  if (settings.join_code !== '' && !joinCodesMatch(joinCode, settings.join_code)) {
    throw new HttpError(403, 'bad_join_code', "That join code isn't right. Ask the organizer for the current one.", { field: 'join_code' });
  }
}

/**
 * Inserts the participant unless the name is taken or the challenge is full, both
 * checked inside the statement so two simultaneous sign-ups cannot both get through.
 * Returns the new id, or null when nothing was inserted.
 */
async function insertUser(ctx, { name, email, goal, pin }, maxParticipants) {
  const { salt, hash } = await hashSecret(pin);
  const created = await ctx.db
    .prepare(
      `INSERT INTO users (name, name_key, email, goal, pin_hash, pin_salt, created_at, last_active_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7
       WHERE (SELECT COUNT(*) FROM users) < ?8
       ON CONFLICT (name_key) DO NOTHING
       RETURNING id`,
    )
    .bind(name, nameKey(name), email, goal, hash, salt, ctx.nowIso, maxParticipants)
    .first();
  return created?.id ?? null;
}

export async function join(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['name', 'pin', 'email', 'goal', 'join_code']);

  const settings = parseSettings((await settingsQuery(ctx.db).all()).results);
  if (!settings.registration_open) {
    throw new HttpError(403, 'registration_closed', 'Sign-ups are closed for this challenge.');
  }
  const profile = {
    name: cleanName(body.name),
    pin: cleanPin(body.pin),
    email: cleanEmail(body.email),
    goal: cleanGoal(body.goal),
  };
  const joinCode = cleanJoinCode(body.join_code);

  // Counted only once the form itself is valid, so typos don't use up the allowance,
  // but before the join code is checked, so the code can't be guessed at speed.
  await enforceRateLimit(ctx, 'join');
  assertJoinAllowed(settings, joinCode);

  const [taken, total] = await ctx.db.batch([
    ctx.db.prepare('SELECT 1 FROM users WHERE name_key = ?').bind(nameKey(profile.name)),
    ctx.db.prepare('SELECT COUNT(*) AS count FROM users'),
  ]);
  const full = () => conflict('This challenge is full, so no more people can join. Ask the organizer to make room.');
  if (taken.results.length > 0) throw nameTaken();
  if (total.results[0].count >= settings.max_participants) throw full();

  const userId = await insertUser(ctx, profile, settings.max_participants);
  if (userId === null) {
    // Lost a race with another sign-up; find out which rule turned this one away.
    const rival = await ctx.db.prepare('SELECT 1 FROM users WHERE name_key = ?').bind(nameKey(profile.name)).first();
    throw rival ? nameTaken() : full();
  }

  const session = await prepareSession(ctx, 'user');
  const [, created] = await ctx.db.batch([session.insertStatement(userId), userWithRankQuery(ctx.db, userId)]);
  return ok(meBody(ctx, created.results[0], [], settings), { status: 201, cookies: [session.cookie] });
}

export async function login(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['name', 'pin']);
  const name = cleanName(body.name);
  const pin = cleanPin(body.pin);

  await enforceRateLimit(ctx, 'login');
  const account = await ctx.db
    .prepare('SELECT id, pin_hash, pin_salt, locked_until FROM users WHERE name_key = ?')
    .bind(nameKey(name))
    .first();
  // No decoy hashing for unknown names: everyone's name is on the public leaderboard
  // anyway, so response timing has nothing left to give away.
  if (!account) throw unknownNameError();
  await assertPin(ctx, account, pin);

  const session = await prepareSession(ctx, 'user');
  const results = await ctx.db.batch([
    updateUserStatement(ctx.db, account.id, { failed_logins: 0, locked_until: null, last_active_at: ctx.nowIso }),
    session.insertStatement(account.id),
    userWithRankQuery(ctx.db, account.id),
    userCheckinsQuery(ctx.db, account.id),
    settingsQuery(ctx.db),
  ]);
  const [user, checkins, settings] = results.slice(2).map((result) => result.results);
  return ok(meBody(ctx, user[0], checkins, parseSettings(settings)), { cookies: [session.cookie] });
}

export async function logout(ctx) {
  await endSession(ctx, 'user');
  return ok({}, { cookies: [expiredCookie(ctx, 'user')] });
}

export async function getMe(ctx) {
  const tokenHash = await sessionTokenHash(ctx, 'user');
  if (!tokenHash) throw unauthenticated();
  const [userResult, checkins, settings] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
    settingsQuery(ctx.db),
  ]);
  const user = userResult.results[0];
  assertLiveSession(ctx, user, user?.session_expires_at);
  return ok(meBody(ctx, user, checkins.results, parseSettings(settings.results)));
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
  await assertPin(ctx, account, body.current_pin, "Your current PIN isn't right.");
  const { salt, hash } = await hashSecret(newPin);
  return { pin_hash: hash, pin_salt: salt, failed_logins: 0, locked_until: null };
}

export async function patchMe(ctx) {
  const user = await requireUser(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['goal', 'email', 'name', 'current_pin', 'new_pin']);

  const changes = {};
  if ('name' in body) {
    changes.name = cleanName(body.name);
    changes.name_key = nameKey(changes.name);
  }
  if ('goal' in body) changes.goal = cleanGoal(body.goal);
  if ('email' in body) changes.email = cleanEmail(body.email);
  const changingPin = 'new_pin' in body || 'current_pin' in body;
  if (changingPin) Object.assign(changes, await pinChange(ctx, user.id, body));
  if (Object.keys(changes).length === 0) {
    throw badRequest('Nothing to change. Send at least one of: goal, email, name, new_pin.');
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
  statements.push(userWithRankQuery(ctx.db, user.id), userCheckinsQuery(ctx.db, user.id), settingsQuery(ctx.db));

  let results;
  try {
    results = await ctx.db.batch(statements);
  } catch (error) {
    if (isNameTakenError(error)) throw nameTaken();
    throw error;
  }
  const [updated, checkins, settings] = results.slice(-3).map((result) => result.results);
  return ok(meBody(ctx, updated[0], checkins, parseSettings(settings)));
}

export async function putCheckin(ctx, { date }) {
  const tokenHash = await sessionTokenHash(ctx, 'user');
  if (!tokenHash) throw unauthenticated();
  const [userResult, checkins, settingsResult, activities] = await ctx.db.batch([
    sessionUserQuery(ctx.db, tokenHash),
    sessionCheckinsQuery(ctx.db, tokenHash),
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
  return ok({ ...meBody(ctx, outcome.user, outcome.checkinRows, settings), saved: outcome.saved });
}
