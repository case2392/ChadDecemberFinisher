// Saving a check-in: shared by the participant route and the admin correction route.

import { HttpError, conflict, notFound } from './http.js';
import { resolveCheckin } from './lib/checkin.js';
import { addDays, describeCheckinOpening, describeDate, isAdminEditable, isChallengeDay, weekIndexOf } from './lib/dates.js';
import { STORE_CHECKIN_SQL } from './lib/sql.js';
import { allActivitiesQuery, refreshAggregatesStatement, userCheckinsQuery, userWithRankQuery } from './store.js';

const MAX_SAVE_ATTEMPTS = 3;

const closed = (message) => new HttpError(403, 'closed', message);
const notStarted = (settings) =>
  new HttpError(403, 'not_started', `Check-ins aren't open yet. They open ${describeCheckinOpening(settings)}.`);

function graceDescription(graceDays) {
  if (graceDays === 0) return 'You can only log today.';
  if (graceDays === 1) return 'You can only log today and yesterday.';
  return `You can only log today and the ${graceDays} days before it.`;
}

/** Throws unless a participant may still log or change `date`. */
export function assertParticipantMayEdit(date, settings, phase) {
  if (!phase.checkins_open) throw notStarted(settings);
  if (phase.editable_dates.includes(date)) return;
  if (!isChallengeDay(date, settings)) throw closed("That date isn't part of the challenge.");
  if (date > phase.today) throw closed("You can't log a day that hasn't happened yet.");
  if (phase.editable_dates.length === 0) throw closed('The challenge is over and check-ins are closed.');
  if (phase.status === 'after') {
    const stillOpen = phase.editable_dates.map(describeDate).join(' and ');
    throw closed(`The challenge has ended. Only ${stillOpen} can still be logged.`);
  }
  throw closed(`${describeDate(date)} is closed. ${graceDescription(settings.grace_days)}`);
}

/** Throws unless an organizer may correct `date`: any challenge day up to today, once check-ins have opened. */
export function assertAdminMayEdit(date, settings, phase) {
  if (!phase.checkins_open) throw notStarted(settings);
  if (!isAdminEditable(date, settings, phase.today)) {
    throw closed('You can only edit challenge days up to today.');
  }
}

/** The activities and existing check-ins a save is decided against. */
async function loadCheckinSnapshot(db, userId) {
  const [activities, checkins] = await db.batch([allActivitiesQuery(db), userCheckinsQuery(db, userId)]);
  return { activities: activities.results, checkinRows: checkins.results };
}

function decide({ activities, checkinRows }, { date, requestedIds, settings }) {
  const activitiesById = new Map(activities.map((activity) => [activity.id, activity]));
  const loggedDays = checkinRows
    .filter((row) => isChallengeDay(row.date, settings))
    .map((row) => ({ date: row.date, activities: JSON.parse(row.acts) }));
  const alreadyOnThisDate = loggedDays.find((day) => day.date === date)?.activities ?? [];

  const { accepted, ignored } = resolveCheckin({
    requestedIds,
    date,
    startDate: settings.start_date,
    activitiesById,
    loggedDays,
    // The app sends the whole day on every tap, hidden archived entries included, so
    // dropping them here would take points away from anyone who ticks something else.
    keepArchived: new Set(alreadyOnThisDate),
  });
  const idsOfTier = (tier) => accepted.filter((id) => activitiesById.get(id).tier === tier);
  return { accepted, ignored, weeklyIds: idsOfTier('weekly'), monthlyIds: idsOfTier('monthly') };
}

/** The statement that stores the decided check-in, or removes it when nothing is left. */
function writeStatement(ctx, { userId, date, settings }, { accepted, weeklyIds, monthlyIds }) {
  if (accepted.length === 0) {
    return ctx.db.prepare('DELETE FROM checkins WHERE user_id = ? AND date = ?').bind(userId, date);
  }
  const weekStart = addDays(settings.start_date, weekIndexOf(date, settings.start_date) * 7);
  return ctx.db
    .prepare(STORE_CHECKIN_SQL)
    .bind(
      userId, date, JSON.stringify(accepted), ctx.nowIso,
      settings.start_date, settings.end_date, JSON.stringify(monthlyIds),
      weekStart, addDays(weekStart, 6), JSON.stringify(weeklyIds),
    );
}

function wasStored(row, accepted) {
  return accepted.length === 0 ? row === undefined : row?.acts === JSON.stringify(accepted);
}

/**
 * Replaces one participant's check-in for `date` and refreshes their leaderboard
 * columns in the same transaction.
 *
 * `request` is `{ userId, date, requestedIds, settings, asAdmin }`; `snapshot` is what
 * the caller already loaded (see loadCheckinSnapshot). The write is guarded (see
 * STORE_CHECKIN_SQL); if it is turned away because a parallel save changed things, the
 * decision is redone on fresh data.
 *
 * Returns `{ saved, user, checkinRows }` read back after the write.
 */
export async function saveCheckin(ctx, request, snapshot) {
  const { userId, date, settings, asAdmin } = request;
  let current = snapshot;
  for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
    const decision = decide(current, request);
    const statements = [writeStatement(ctx, request, decision), refreshAggregatesStatement(ctx.db, settings, userId)];
    if (!asAdmin) {
      statements.push(ctx.db.prepare('UPDATE users SET last_active_at = ? WHERE id = ?').bind(ctx.nowIso, userId));
    }
    statements.push(userWithRankQuery(ctx.db, userId), userCheckinsQuery(ctx.db, userId));

    const results = await ctx.db.batch(statements);
    const user = results.at(-2).results[0];
    const checkinRows = results.at(-1).results;
    if (!user) throw notFound('That participant no longer exists.');

    const storedRow = checkinRows.find((row) => row.date === date);
    if (wasStored(storedRow, decision.accepted)) {
      const saved = { date, activities: decision.accepted, points: storedRow?.points ?? 0, ignored: decision.ignored };
      return { saved, user, checkinRows };
    }
    current = await loadCheckinSnapshot(ctx.db, userId);
  }
  throw conflict('Your check-in was changed from somewhere else at the same moment. Please try again.');
}
