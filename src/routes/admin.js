// The organizer's panel: sign-in, the overview, and every change an organizer can make.

import {
  adminPasswordSource, assertAdminConfigured, endSession, enforceRateLimit, expiredCookie, hashForStorage,
  isAdminPassword, prepareSession,
} from '../auth.js';
import { assertAdminMayEdit, saveCheckin } from '../checkins.js';
import { DEFAULT_POINTS } from '../defaults.js';
import { HttpError, badRequest, conflict, invalidCredentials, notFound, ok, readJsonObject } from '../http.js';
import { parseActivityIds } from '../lib/checkin.js';
import { computePhase, isValidDate } from '../lib/dates.js';
import { rankUsers } from '../lib/scoring.js';
import {
  cleanActivityLabel, cleanActivityPoints, cleanAdminPassword, cleanBonusNote, cleanBonusPoints, cleanBoolean,
  cleanEmail, cleanGoal, cleanName, cleanPin, cleanSettingsPatch, cleanTier, emailKey, nameKey, parseIdList,
  requireKnownFields,
} from '../lib/validate.js';
import {
  adminProfile, adminUploads, buildChallenge, buildStats, checkinsByDate, streakContext, uploadList,
} from '../lib/views.js';
import { adminSettings, parseSettings, saveSettingsStatement, settingsQuery } from '../settings.js';
import {
  allActivitiesQuery, allUploadsQuery, allUsersQuery, refreshAggregatesStatement, rescoreAllCheckinsStatement,
  takenField, timesLoggedQuery, updateUserStatement, userCheckinsQuery, userUploadsQuery, userWithRankQuery,
} from '../store.js';
import {
  deleteAllUploadsStatements, deleteUploadStatements, deleteUserUploadsStatements, downloadResponse,
} from '../uploads.js';

const MAX_ACTIVITIES_PER_TIER = 100;
const DAY_SECONDS = 86_400;

const TAKEN_ERRORS = {
  name: () => new HttpError(409, 'name_taken', 'Another participant already has that name.', { field: 'name' }),
  email: () => new HttpError(409, 'email_taken', 'Another participant already uses that email.', { field: 'email' }),
};

function overviewQueries(db) {
  return [settingsQuery(db), allActivitiesQuery(db), allUsersQuery(db), timesLoggedQuery(db), allUploadsQuery(db)];
}

function buildOverview(ctx, [settingsResult, activitiesResult, usersResult, timesResult, uploadsResult]) {
  const settings = parseSettings(settingsResult.results);
  const activities = activitiesResult.results;
  const users = usersResult.results;
  const challenge = buildChallenge(settings, activities.filter((activity) => !activity.archived), ctx.now);
  const timesLogged = new Map(timesResult.results.map((row) => [row.id, row.times]));
  return {
    settings: adminSettings(settings),
    admin_password_source: adminPasswordSource(settings),
    phase: challenge.phase,
    scoring: challenge.scoring,
    stats: buildStats(users, challenge.phase.today),
    activities: activities.map((activity) => ({
      id: activity.id,
      tier: activity.tier,
      label: activity.label,
      points: activity.points,
      sort: activity.sort,
      archived: activity.archived === 1,
      times_logged: timesLogged.get(activity.id) ?? 0,
    })),
    users: rankUsers(users).map((user) => adminProfile(user, challenge, ctx.nowIso)),
    ...adminUploads(uploadsResult.results),
  };
}

/**
 * Runs `writes` and the overview queries as one transaction. Returns the write results
 * and the overview as it stands after them, so every change answers with fresh data.
 */
async function writeThenOverview(ctx, writes) {
  const results = await ctx.db.batch([...writes, ...overviewQueries(ctx.db)]);
  return {
    writeResults: results.slice(0, writes.length),
    overview: buildOverview(ctx, results.slice(writes.length)),
  };
}

async function loadSettings(db) {
  return parseSettings((await settingsQuery(db).all()).results);
}

/** Both statements of a full recompute: every check-in's score, then everyone's totals and streaks. */
function recomputeStatements(db, settings) {
  return [rescoreAllCheckinsStatement(db), refreshAggregatesStatement(db, settings)];
}

export async function adminLogin(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['password']);
  if (typeof body.password !== 'string' || body.password === '') {
    throw badRequest('Enter the organizer password.', 'password');
  }
  const settings = await loadSettings(ctx.db);
  assertAdminConfigured(ctx, settings);
  await enforceRateLimit(ctx, 'admin_login');
  if (!(await isAdminPassword(ctx, settings, body.password))) {
    throw invalidCredentials("That password isn't right.");
  }

  const session = await prepareSession(ctx, 'admin');
  const nowSeconds = Math.floor(ctx.now / 1000);
  await ctx.db.batch([
    session.insertStatement(),
    // Housekeeping rides along with this rare, trusted write: drop sessions that have
    // expired and rate-limit counters whose window ended long ago.
    ctx.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(ctx.nowIso),
    ctx.db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(nowSeconds - DAY_SECONDS),
  ]);
  return ok({}, { cookies: [session.cookie] });
}

export async function adminLogout(ctx) {
  await endSession(ctx, 'admin');
  return ok({}, { cookies: [expiredCookie(ctx, 'admin')] });
}

export async function getOverview(ctx) {
  return ok(buildOverview(ctx, await ctx.db.batch(overviewQueries(ctx.db))));
}

export async function putSettings(ctx) {
  const body = await readJsonObject(ctx.request);
  const current = await loadSettings(ctx.db);
  const changes = cleanSettingsPatch(body, current);
  if (Object.keys(changes).length === 0) throw badRequest('Nothing to change. Send at least one setting.');

  const writes = [saveSettingsStatement(ctx.db, changes)];
  const calendarChanged = ['start_date', 'end_date', 'timezone'].some((key) => key in changes);
  // Only check-ins inside the challenge dates count, so moving the dates changes totals and streaks.
  if (calendarChanged) writes.push(refreshAggregatesStatement(ctx.db, { ...current, ...changes }));
  return ok((await writeThenOverview(ctx, writes)).overview);
}

export async function createActivity(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['tier', 'label', 'points']);
  const tier = cleanTier(body.tier);
  const label = cleanActivityLabel(body.label);
  const points = body.points === undefined || body.points === null ? DEFAULT_POINTS[tier] : cleanActivityPoints(body.points);

  const insert = ctx.db
    .prepare(
      `INSERT INTO activities (tier, label, points, sort, created_at)
       SELECT ?1, ?2, ?3, COALESCE(MAX(sort), 0) + 1, ?4 FROM activities WHERE tier = ?1
       HAVING COUNT(*) < ?5`,
    )
    .bind(tier, label, points, ctx.nowIso, MAX_ACTIVITIES_PER_TIER);
  const { writeResults, overview } = await writeThenOverview(ctx, [insert]);
  if (writeResults[0].meta.changes === 0) {
    throw conflict(`A tier can hold at most ${MAX_ACTIVITIES_PER_TIER} activities. Delete one you no longer need first.`);
  }
  return ok(overview);
}

function activityChanges(body) {
  if ('tier' in body) {
    throw badRequest("An activity's tier can't be changed. Archive it and add a new one in the other tier instead.", 'tier');
  }
  requireKnownFields(body, ['label', 'points', 'archived']);
  const changes = {};
  if ('label' in body) changes.label = cleanActivityLabel(body.label);
  if ('points' in body) changes.points = cleanActivityPoints(body.points);
  if ('archived' in body) changes.archived = cleanBoolean(body.archived, 'archived', 'Archived') ? 1 : 0;
  if (Object.keys(changes).length === 0) {
    throw badRequest('Nothing to change. Send at least one of: label, points, archived.');
  }
  return changes;
}

export async function patchActivity(ctx, { id }) {
  const changes = activityChanges(await readJsonObject(ctx.request));
  const columns = Object.keys(changes);
  const writes = [
    ctx.db
      .prepare(`UPDATE activities SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`)
      .bind(...columns.map((column) => changes[column]), id),
  ];
  if ('points' in changes || 'archived' in changes) {
    writes.push(...recomputeStatements(ctx.db, await loadSettings(ctx.db)));
  }
  const { writeResults, overview } = await writeThenOverview(ctx, writes);
  if (writeResults[0].meta.changes === 0) throw notFound("We couldn't find that activity.");
  return ok(overview);
}

export async function deleteActivity(ctx, { id }) {
  const remove = ctx.db
    .prepare(
      `DELETE FROM activities
       WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM checkins c, json_each(c.acts) logged WHERE logged.value = ?1)`,
    )
    .bind(id);
  const { writeResults, overview } = await writeThenOverview(ctx, [remove]);
  if (writeResults[0].meta.changes === 0) {
    if (!overview.activities.some((activity) => activity.id === id)) throw notFound("We couldn't find that activity.");
    throw conflict("This activity has already been logged, so it can't be deleted. Archive it instead to hide it from the list.");
  }
  return ok(overview);
}

/**
 * The complete new order of a tier. `ids` must name every active activity of the tier
 * exactly once; archived ones may be left out and then keep their order after the rest.
 */
function completeOrder(tierActivities, ids) {
  const known = new Set(tierActivities.map((activity) => activity.id));
  const listed = new Set(ids);
  if (listed.size !== ids.length) throw badRequest('The new order lists an activity more than once.', 'ids');
  if (ids.some((id) => !known.has(id))) {
    throw badRequest('The new order includes an activity that is not in this tier.', 'ids');
  }
  if (tierActivities.some((activity) => !activity.archived && !listed.has(activity.id))) {
    throw badRequest('The new order must include every active activity of the tier.', 'ids');
  }
  return [...ids, ...tierActivities.filter((activity) => !listed.has(activity.id)).map((activity) => activity.id)];
}

export async function putActivityOrder(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['tier', 'ids']);
  const tier = cleanTier(body.tier);
  const ids = parseIdList(body.ids, 'ids');

  const activities = (await allActivitiesQuery(ctx.db).all()).results;
  const order = completeOrder(activities.filter((activity) => activity.tier === tier), ids);
  const reorder = ctx.db
    .prepare(
      `UPDATE activities SET sort = (SELECT key + 1 FROM json_each(?1) WHERE value = activities.id)
       WHERE tier = ?2 AND id IN (SELECT value FROM json_each(?1))`,
    )
    .bind(JSON.stringify(order), tier);
  return ok((await writeThenOverview(ctx, [reorder])).overview);
}

const USER_FIELDS = ['name', 'email', 'goal', 'new_pin', 'unlock', 'bonus_points', 'bonus_note'];

async function userChanges(ctx, body) {
  requireKnownFields(body, USER_FIELDS);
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
  if ('bonus_points' in body) changes.bonus_points = cleanBonusPoints(body.bonus_points);
  if ('bonus_note' in body) changes.bonus_note = cleanBonusNote(body.bonus_note);
  const unlock = 'unlock' in body && cleanBoolean(body.unlock, 'unlock', 'Unlock');
  if ('new_pin' in body) {
    const { salt, hash } = await hashForStorage(ctx, cleanPin(body.new_pin, 'new_pin', 'new PIN'));
    Object.assign(changes, { pin_hash: hash, pin_salt: salt });
  }
  // A fresh PIN is no use on a locked account, so resetting it unlocks too.
  if (unlock || 'new_pin' in body) Object.assign(changes, { failed_logins: 0, locked_until: null });
  if (Object.keys(changes).length === 0) {
    throw badRequest(`Nothing to change. Send at least one of: ${USER_FIELDS.join(', ')}.`);
  }
  return changes;
}

export async function patchUser(ctx, { id }) {
  const body = await readJsonObject(ctx.request);
  const writes = [updateUserStatement(ctx.db, id, await userChanges(ctx, body))];
  if ('new_pin' in body) {
    // Whoever held the old PIN is signed out everywhere.
    writes.push(ctx.db.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'user'").bind(id));
  }
  let outcome;
  try {
    outcome = await writeThenOverview(ctx, writes);
  } catch (error) {
    const taken = takenField(error);
    if (taken) throw TAKEN_ERRORS[taken]();
    throw error;
  }
  if (outcome.writeResults[0].meta.changes === 0) throw notFound("We couldn't find that participant.");
  return ok(outcome.overview);
}

export async function deleteUser(ctx, { id }) {
  const { writeResults, overview } = await writeThenOverview(ctx, [
    ctx.db.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ctx.db.prepare('DELETE FROM checkins WHERE user_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    ...deleteUserUploadsStatements(ctx.db, id),
  ]);
  if (writeResults[0].meta.changes === 0) throw notFound("We couldn't find that participant.");
  return ok(overview);
}

function userCheckinsBody(ctx, user, checkinRows, settings) {
  return {
    user: adminProfile(user, streakContext(settings, ctx.now), ctx.nowIso),
    checkins: checkinsByDate(checkinRows, settings),
  };
}

export async function getUserCheckins(ctx, { id }) {
  const [settingsResult, userResult, checkins, uploads] = await ctx.db.batch([
    settingsQuery(ctx.db),
    userWithRankQuery(ctx.db, id),
    userCheckinsQuery(ctx.db, id),
    userUploadsQuery(ctx.db, id),
  ]);
  const user = userResult.results[0];
  if (!user) throw notFound("We couldn't find that participant.");
  return ok({
    ...userCheckinsBody(ctx, user, checkins.results, parseSettings(settingsResult.results)),
    uploads: uploadList(uploads.results),
  });
}

export async function putUserCheckin(ctx, { id, date }) {
  const [settingsResult, userResult, activities, checkins] = await ctx.db.batch([
    settingsQuery(ctx.db),
    userWithRankQuery(ctx.db, id),
    allActivitiesQuery(ctx.db),
    userCheckinsQuery(ctx.db, id),
  ]);
  if (!userResult.results[0]) throw notFound("We couldn't find that participant.");
  if (!isValidDate(date)) {
    throw badRequest("That date isn't valid. Dates are written as YYYY-MM-DD, for example 2026-12-01.", 'date');
  }
  const settings = parseSettings(settingsResult.results);
  assertAdminMayEdit(date, settings, computePhase(settings, ctx.now));

  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['activities']);
  const outcome = await saveCheckin(
    ctx,
    { userId: id, date, requestedIds: parseActivityIds(body.activities), settings, asAdmin: true },
    { activities: activities.results, checkinRows: checkins.results },
  );
  return ok({ ...userCheckinsBody(ctx, outcome.user, outcome.checkinRows, settings), saved: outcome.saved });
}

export async function recompute(ctx) {
  const writes = recomputeStatements(ctx.db, await loadSettings(ctx.db));
  return ok((await writeThenOverview(ctx, writes)).overview);
}

/** What each reset removes. Clearing check-ins also clears hand-entered bonus points; uploaded files stay. */
function resetStatements(db, scope) {
  if (scope === 'checkins') {
    return [
      db.prepare('DELETE FROM checkins'),
      db.prepare(
        `UPDATE users SET points = 0, days = 0, total_acts = 0, last_date = NULL, run_len = 0, best_streak = 0,
                          bonus_points = 0, bonus_note = ''`,
      ),
    ];
  }
  return [
    db.prepare('DELETE FROM checkins'),
    db.prepare('DELETE FROM users'),
    db.prepare("DELETE FROM sessions WHERE kind = 'user'"),
    ...deleteAllUploadsStatements(db),
  ];
}

export async function reset(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['scope', 'confirm']);
  if (body.scope !== 'checkins' && body.scope !== 'participants') {
    throw badRequest('Choose what to reset: "checkins" or "participants".', 'scope');
  }
  if (body.confirm !== 'RESET') throw badRequest('Type RESET to confirm.', 'confirm');
  return ok((await writeThenOverview(ctx, resetStatements(ctx.db, body.scope))).overview);
}

export async function putPassword(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['new_password']);
  const { salt, hash } = await hashForStorage(ctx, cleanAdminPassword(body.new_password));
  const { overview } = await writeThenOverview(ctx, [
    saveSettingsStatement(ctx.db, { admin_password_hash: { salt, hash } }),
    // Anyone else signed in with the old password is signed out; this session stays.
    ctx.db.prepare("DELETE FROM sessions WHERE kind = 'admin' AND token_hash <> ?").bind(ctx.adminTokenHash),
  ]);
  return ok(overview);
}

export async function downloadUpload(ctx, { id }) {
  const upload = await ctx.db
    .prepare('SELECT id, filename, size FROM uploads WHERE id = ? AND size > 0')
    .bind(id)
    .first();
  if (!upload) throw notFound("We couldn't find that file.");
  return downloadResponse(ctx.db, upload);
}

export async function deleteUploadAsAdmin(ctx, { id }) {
  const removal = deleteUploadStatements(ctx.db, id);
  const { writeResults, overview } = await writeThenOverview(ctx, removal);
  if (writeResults.at(-1).meta.changes === 0) throw notFound("We couldn't find that file.");
  return ok(overview);
}
