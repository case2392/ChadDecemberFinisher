// Worker entry point. Everything under /api/ is answered by the route table; every other
// path is one of the site's static files, packed into the bundle by scripts/build-static.mjs.

import { requireAdmin } from './auth.js';
import { requestNow } from './clock.js';
import { HttpError, assertTrustedMutation, errorResponse, isMutating, notFound } from './http.js';
import { bareDomainRedirect } from './lib/hosts.js';
import { rateLimitKey } from './lib/ip.js';
import { ValidationError } from './lib/validate.js';
import { loadPushConfig, runPushTick } from './push.js';
import { findRoute, needsAdminSession } from './router.js';
import { ensureSchema } from './schema.js';
import { serveStatic } from './static.js';
import { FILES, HEADER_RULES } from './generated/static-files.js';

const SITE = { files: FILES, rules: HEADER_RULES };

function buildContext(request, env, url, executionContext) {
  const now = requestNow(request, env);
  return {
    request,
    env,
    url,
    db: env.DB,
    now,
    nowIso: new Date(now).toISOString(),
    secure: url.protocol === 'https:',
    // The secret mixed into every PIN and password hash; unset in local development.
    pepper: env.PIN_PEPPER ?? '',
    // Cloudflare's edge sets CF-Connecting-IP on every request it forwards and discards
    // any value the client sent, so in production this cannot be forged. Only against a
    // local dev server can a client choose it (the API tests do, to get separate limits).
    clientKey: rateLimitKey(request.headers.get('CF-Connecting-IP')),
    // Work that may finish after the answer has gone (the first part of a one-time message).
    waitUntil: (promise) => executionContext?.waitUntil(promise),
  };
}

async function handleApi(request, env, url, executionContext) {
  const ctx = buildContext(request, env, url, executionContext);
  const route = findRoute(request.method, url.pathname, { testMode: env.TEST_MODE === '1' });
  if (isMutating(request.method)) assertTrustedMutation(request, url);
  await ensureSchema(ctx.db, ctx.nowIso);
  // The VAPID keys, or null when push is not set up. Imported once per isolate.
  ctx.push = await loadPushConfig(env);
  if (needsAdminSession(url.pathname)) ctx.adminTokenHash = await requireAdmin(ctx);

  if (route.handler) return route.handler(ctx, route.params);
  if (route.allowed.length > 0) {
    throw new HttpError(405, 'bad_request', `This address doesn't accept ${request.method} requests.`, {
      headers: { Allow: route.allowed.join(', ') },
    });
  }
  throw notFound("That API address doesn't exist.");
}

function toErrorResponse(error) {
  if (error instanceof HttpError) return errorResponse(error);
  if (error instanceof ValidationError) {
    return errorResponse(new HttpError(400, 'bad_request', error.message, { field: error.field }));
  }
  console.error('Unhandled error', error?.stack ?? error);
  return errorResponse(new HttpError(500, 'server_error', 'Something went wrong on our side. Please try again in a moment.'));
}

/**
 * The cron trigger, every minute: sends the automatic notifications that are due and
 * the rest of a one-time message. Without the VAPID keys it does nothing at all.
 */
async function scheduled(controller, env) {
  const config = await loadPushConfig(env);
  if (config === null) return;
  try {
    const nowMs = Date.now();
    await ensureSchema(env.DB, new Date(nowMs).toISOString());
    await runPushTick({ db: env.DB, config, nowMs });
  } catch (error) {
    // The message only: a database error names the statement, never a device.
    console.error('Push run failed:', String(error?.message ?? error));
  }
}

export default {
  scheduled,
  async fetch(request, env, executionContext) {
    const url = new URL(request.url);
    // 308 rather than 301 so that a request keeps its method and body across the redirect.
    const bareDomain = bareDomainRedirect(url);
    if (bareDomain) return Response.redirect(bareDomain, 308);
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return serveStatic(request, url, SITE);
    try {
      return await handleApi(request, env, url, executionContext);
    } catch (error) {
      return toErrorResponse(error);
    }
  },
};
