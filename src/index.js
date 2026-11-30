// Worker entry point. Static files are served by the assets binding; everything under
// /api/ is answered here.

import { requireAdmin } from './auth.js';
import { requestNow } from './clock.js';
import { HttpError, assertTrustedMutation, errorResponse, isMutating, notFound } from './http.js';
import { rateLimitKey } from './lib/ip.js';
import { ValidationError } from './lib/validate.js';
import { findRoute, needsAdminSession } from './router.js';
import { ensureSchema } from './schema.js';

function buildContext(request, env, url) {
  const now = requestNow(request, env);
  return {
    request,
    env,
    url,
    db: env.DB,
    now,
    nowIso: new Date(now).toISOString(),
    secure: url.protocol === 'https:',
    // Cloudflare sets CF-Connecting-IP itself in production, so clients cannot forge it.
    clientKey: rateLimitKey(request.headers.get('CF-Connecting-IP')),
  };
}

async function handleApi(request, env, url) {
  const ctx = buildContext(request, env, url);
  if (isMutating(request.method)) assertTrustedMutation(request, url);
  await ensureSchema(ctx.db, ctx.nowIso);
  if (needsAdminSession(url.pathname)) ctx.adminTokenHash = await requireAdmin(ctx);

  const route = findRoute(request.method, url.pathname);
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url);
    } catch (error) {
      return toErrorResponse(error);
    }
  },
};
