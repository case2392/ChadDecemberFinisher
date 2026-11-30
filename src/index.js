// Worker entry point. Everything under /api/ is answered by the route table; every other
// path is one of the site's static files, packed into the bundle by scripts/build-static.mjs.

import { requireAdmin } from './auth.js';
import { requestNow } from './clock.js';
import { BINARY_TYPE, HttpError, JSON_TYPE, assertTrustedMutation, errorResponse, isMutating, notFound } from './http.js';
import { bareDomainRedirect } from './lib/hosts.js';
import { rateLimitKey } from './lib/ip.js';
import { ValidationError } from './lib/validate.js';
import { findRoute, needsAdminSession } from './router.js';
import { ensureSchema } from './schema.js';
import { serveStatic } from './static.js';
import { FILES, HEADER_RULES } from './generated/static-files.js';

const SITE = { files: FILES, rules: HEADER_RULES };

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
    // The secret mixed into every PIN and password hash; unset in local development.
    pepper: env.PIN_PEPPER ?? '',
    // Cloudflare's edge sets CF-Connecting-IP on every request it forwards and discards
    // any value the client sent, so in production this cannot be forged. Only against a
    // local dev server can a client choose it (the API tests do, to get separate limits).
    clientKey: rateLimitKey(request.headers.get('CF-Connecting-IP')),
  };
}

async function handleApi(request, env, url) {
  const ctx = buildContext(request, env, url);
  const route = findRoute(request.method, url.pathname);
  if (isMutating(request.method)) assertTrustedMutation(request, url, route.rawBody ? BINARY_TYPE : JSON_TYPE);
  await ensureSchema(ctx.db, ctx.nowIso);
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // 308 rather than 301 so that a request keeps its method and body across the redirect.
    const bareDomain = bareDomainRedirect(url);
    if (bareDomain) return Response.redirect(bareDomain, 308);
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return serveStatic(request, url, SITE);
    try {
      return await handleApi(request, env, url);
    } catch (error) {
      return toErrorResponse(error);
    }
  },
};
