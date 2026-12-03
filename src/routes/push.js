// A member's own devices: turning notifications on and off, and the test notification
// that confirms a device is set up. Also the test-only route that runs the cron's work
// at the test clock's time.

import { enforceRateLimit, requireUser } from '../auth.js';
import { HttpError, badRequest, notFound, ok, readJsonObject } from '../http.js';
import { cleanSubscription, endpointKey } from '../lib/push-subscription.js';
import { testNotification } from '../lib/push-text.js';
import { ValidationError, requireKnownFields } from '../lib/validate.js';
import { isUsablePublicKey } from '../lib/webpush.js';
import { PUSH_PER_RUN, PUSH_TTL, runPushTick, sendPush } from '../push.js';
import { parseSettings, settingsQuery } from '../settings.js';
import { reminderTimesQuery } from '../store.js';

/** How many devices one member can have notifications on at once; a new one replaces the oldest. */
export const MAX_DEVICES_PER_MEMBER = 10;

const DAMAGED_KEY = "Your browser's notification details didn't come through properly. Please try turning reminders on again.";

/** The push configuration, or 503 when the VAPID secrets are not set up. */
export function requirePush(ctx) {
  const config = ctx.push ?? null;
  if (config === null) {
    throw new HttpError(503, 'push_not_configured', "Notifications aren't set up on this site yet.");
  }
  return config;
}

/** `endpoint` of a request body, as the subscription is looked up by. */
function requestedEndpoint(body) {
  if (typeof body.endpoint !== 'string' || body.endpoint === '') {
    throw badRequest("Your browser's notification details didn't come through properly.", 'endpoint');
  }
  return endpointKey(body.endpoint);
}

/**
 * PUT /api/me/push: turns notifications on for this device, `{ endpoint, keys: {
 * p256dh, auth } }` as the browser's PushSubscription.toJSON() gives it. Stored once per
 * endpoint: sent again, it is the same device, and from another member's account it
 * moves to them (whoever signs in on a phone gets its notifications).
 */
export async function putPush(ctx) {
  const user = await requireUser(ctx);
  const config = requirePush(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['endpoint', 'keys', 'expirationTime']);
  const subscription = cleanSubscription(body, { testMode: config.testMode });
  if (!(await isUsablePublicKey(subscription.p256dhBytes))) throw new ValidationError('keys.p256dh', DAMAGED_KEY);
  // Counted only once the subscription is acceptable, so a refused one costs nothing.
  await enforceRateLimit(ctx, 'push');
  await ctx.db.batch([
    ctx.db.prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)
       ON CONFLICT (endpoint) DO UPDATE SET
         created_at = CASE WHEN push_subscriptions.user_id = excluded.user_id
                           THEN push_subscriptions.created_at ELSE excluded.created_at END,
         user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`,
    ).bind(user.id, subscription.endpoint, subscription.p256dh, subscription.auth, ctx.nowIso),
    // Past the limit, the device that has had notifications on longest goes.
    ctx.db.prepare(
      `DELETE FROM push_subscriptions WHERE id IN (
         SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?2)`,
    ).bind(user.id, MAX_DEVICES_PER_MEMBER),
  ]);
  return ok();
}

/**
 * DELETE /api/me/push `{ endpoint }`: turns notifications off for this device. Only the
 * member's own; one that is not there is already off, so the answer is the same.
 * Works when push is not set up too, so a device can always be switched off.
 */
export async function deletePush(ctx) {
  const user = await requireUser(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['endpoint']);
  const endpoint = requestedEndpoint(body);
  await ctx.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(endpoint, user.id).run();
  return ok();
}

/**
 * POST /api/me/push/test `{ endpoint }`: sends this device the notification that says
 * it is set up. 404 when the device does not have notifications on for this member,
 * 410 (and the device is forgotten) when its push service says it no longer exists,
 * 502 when the push service did not take it.
 */
export async function testPush(ctx) {
  const user = await requireUser(ctx);
  const config = requirePush(ctx);
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['endpoint']);
  const endpoint = requestedEndpoint(body);
  const [settingsResult, timesResult, deviceResult] = await ctx.db.batch([
    settingsQuery(ctx.db),
    reminderTimesQuery(ctx.db),
    ctx.db.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').bind(endpoint, user.id),
  ]);
  const device = deviceResult.results[0];
  if (!device) throw notFound("This device doesn't have notifications on. Turn them on again.");
  await enforceRateLimit(ctx, 'push_test');

  const settings = parseSettings(settingsResult.results);
  const notification = testNotification(settings.title, timesResult.results.map((row) => row.time));
  const result = await sendPush(config, device, notification, { ttl: PUSH_TTL.test, fetcher: ctx.fetcher });
  if (result === 'gone') {
    await ctx.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(device.id).run();
    throw new HttpError(410, 'push_gone', 'This device stopped accepting notifications. Turn reminders off and on again.');
  }
  if (result === 'failed') {
    throw new HttpError(502, 'push_failed', "The notification service didn't take the test notification. Please try again in a moment.");
  }
  await ctx.db.prepare('UPDATE push_subscriptions SET failures = 0, last_success_at = ? WHERE id = ?').bind(ctx.nowIso, device.id).run();
  return ok({ sent: true });
}

/**
 * POST /api/test/tick, only in test mode: does what the cron trigger does, at the test
 * clock's time (X-Test-Now). Answers with what it sent. `limit` (optional, 1 to 25)
 * lowers the most pushes the run may send, so a test can cross it with a few devices.
 */
export async function testTick(ctx) {
  const body = await readJsonObject(ctx.request);
  requireKnownFields(body, ['limit']);
  const config = ctx.push ?? null;
  if (config === null) return ok({ configured: false, attempted: 0, sent: 0, failed: 0, removed: 0, automatic: 0, messages: 0 });
  const limit = body.limit ?? PUSH_PER_RUN;
  if (!Number.isInteger(limit) || limit < 1 || limit > PUSH_PER_RUN) {
    throw badRequest(`The limit must be a whole number from 1 to ${PUSH_PER_RUN}.`, 'limit');
  }
  const counts = await runPushTick({ db: ctx.db, config, nowMs: ctx.now, fetcher: ctx.fetcher, limit });
  return ok({ configured: true, ...counts });
}
