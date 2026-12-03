// The organizer's notifications: the automatic ones (add, change, switch off, delete)
// and one-time messages to everyone who has notifications on. Every change answers
// with the whole overview, like the rest of the panel.

import { enforceRateLimit } from '../auth.js';
import { badRequest, conflict, notFound, ok, readJsonObject } from '../http.js';
import { MAX_SCHEDULES } from '../lib/push-schedule.js';
import {
  cleanAudience, cleanBoolean, cleanPushMessage, cleanReminderTime, requireKnownFields,
} from '../lib/validate.js';
import { runPushTick } from '../push.js';
import { writeThenOverview } from './admin.js';
import { requirePush } from './push.js';

const SCHEDULE_FIELDS = ['time', 'message', 'audience', 'enabled'];

const nobodyToSendTo = () => conflict('Nobody has notifications on yet, so there is no one to send this to.');

/** POST /api/admin/push/schedules `{ time, message, audience, enabled? }`: a new automatic notification. */
export async function createSchedule(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, SCHEDULE_FIELDS);
  const time = cleanReminderTime(body.time);
  const message = cleanPushMessage(body.message);
  const audience = cleanAudience(body.audience);
  const enabled = body.enabled === undefined ? true : cleanBoolean(body.enabled, 'enabled', 'Enabled');

  const insert = ctx.db.prepare(
    `INSERT INTO push_schedules (time, message, audience, enabled, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE (SELECT COUNT(*) FROM push_schedules) < ?6`,
  ).bind(time, message, audience, enabled ? 1 : 0, ctx.nowIso, MAX_SCHEDULES);
  const { writeResults, overview } = await writeThenOverview(ctx, [insert]);
  if (writeResults[0].meta.changes === 0) {
    throw conflict(`You can have at most ${MAX_SCHEDULES} automatic notifications. Delete one you no longer need first.`);
  }
  return ok(overview);
}

function scheduleChanges(body) {
  requireKnownFields(body, SCHEDULE_FIELDS);
  const changes = {};
  if ('time' in body) changes.time = cleanReminderTime(body.time);
  if ('message' in body) changes.message = cleanPushMessage(body.message);
  if ('audience' in body) changes.audience = cleanAudience(body.audience);
  if ('enabled' in body) changes.enabled = cleanBoolean(body.enabled, 'enabled', 'Enabled') ? 1 : 0;
  if (Object.keys(changes).length === 0) {
    throw badRequest(`Nothing to change. Send at least one of: ${SCHEDULE_FIELDS.join(', ')}.`);
  }
  return changes;
}

/**
 * PATCH /api/admin/push/schedules/:id: changes an automatic notification. A device that
 * has had it today does not get it again, whatever changes; one with a new time, a
 * new audience or switched back on is looked at again for the devices that have not.
 */
export async function patchSchedule(ctx, { id }) {
  const changes = scheduleChanges(await readJsonObject(ctx.request));
  const columns = Object.keys(changes);
  const assignments = columns.map((column) => `${column} = ?`);
  if (['time', 'audience', 'enabled'].some((column) => column in changes)) assignments.push('done_on = NULL');
  const update = ctx.db
    .prepare(`UPDATE push_schedules SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...columns.map((column) => changes[column]), ctx.nowIso, id);
  const { writeResults, overview } = await writeThenOverview(ctx, [update]);
  if (writeResults[0].meta.changes === 0) throw notFound("We couldn't find that notification.");
  return ok(overview);
}

/** DELETE /api/admin/push/schedules/:id: it is not sent again, from now on. */
export async function deleteSchedule(ctx, { id }) {
  const { writeResults, overview } = await writeThenOverview(ctx, [
    ctx.db.prepare('DELETE FROM push_schedules WHERE id = ?').bind(id),
    ctx.db.prepare('DELETE FROM push_schedule_sends WHERE schedule_id = ?').bind(id),
  ]);
  if (writeResults[0].meta.changes === 0) throw notFound("We couldn't find that notification.");
  return ok(overview);
}

/**
 * POST /api/admin/push/messages `{ message }`: a one-time notification to every device
 * that has notifications on now. The first few go out straight after the answer; the
 * cron run sends the rest, a minute at a time. A device that turns notifications on
 * later never gets it.
 */
export async function createMessage(ctx) {
  const config = requirePush(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['message']);
  const message = cleanPushMessage(body.message);
  // Refused before it is counted, like any other refusal.
  const anyone = await ctx.db.prepare('SELECT EXISTS (SELECT 1 FROM push_subscriptions) AS anyone').first();
  if (anyone.anyone === 0) throw nobodyToSendTo();
  await enforceRateLimit(ctx, 'admin_push');

  const insert = ctx.db.prepare(
    `INSERT INTO push_messages (body, created_at, last_subscription_id, total)
     SELECT ?1, ?2, MAX(id), COUNT(*) FROM push_subscriptions HAVING COUNT(*) > 0`,
  ).bind(message, ctx.nowIso);
  const { writeResults, overview } = await writeThenOverview(ctx, [insert]);
  if (writeResults[0].meta.changes === 0) throw nobodyToSendTo();
  ctx.waitUntil?.(
    runPushTick({ db: ctx.db, config, nowMs: ctx.now, fetcher: ctx.fetcher, automatic: false })
      .catch((error) => console.error('Sending a one-time message failed', String(error?.message ?? error))),
  );
  return ok(overview);
}
