// Serves the site's pages, styles, scripts and fonts from the module that
// scripts/build-static.mjs packs out of public/. See that script for why the files
// travel inside the Worker instead of using Workers Static Assets.

import { etagMatches, headersForPath, resolvePath } from './lib/static-rules.js';

// Browsers re-check every file on each visit and get a 304 when nothing changed, so a
// new deploy shows up immediately. `_headers` gives fonts a long lifetime instead.
const DEFAULT_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

const decodedBodies = new Map();

function bodyOf(urlPath, entry) {
  if (entry.text !== undefined) return entry.text;
  let bytes = decodedBodies.get(urlPath);
  if (!bytes) {
    bytes = Uint8Array.from(atob(entry.base64), (character) => character.charCodeAt(0));
    decodedBodies.set(urlPath, bytes);
  }
  return bytes;
}

function plainText(status, message, headers) {
  return new Response(message, { status, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
}

/**
 * Answers a request for anything outside /api/.
 * `site` is `{ files: Map<path, { type, etag, text | base64 }>, rules: HeaderRule[] }`.
 */
export function serveStatic(request, url, site) {
  const ruleHeaders = headersForPath(site.rules, url.pathname);
  const isHead = request.method === 'HEAD';
  if (request.method !== 'GET' && !isHead) {
    return plainText(405, 'Method not allowed', { ...ruleHeaders, allow: 'GET, HEAD' });
  }

  const resolved = resolvePath(url.pathname, (candidate) => site.files.has(candidate));
  if (resolved.redirect) {
    return new Response(null, { status: 308, headers: { ...ruleHeaders, location: resolved.redirect + url.search } });
  }

  if (resolved.notFound) {
    const page = site.files.get('/404.html');
    if (!page) return plainText(404, 'Not found', { ...ruleHeaders, 'cache-control': 'no-store' });
    return new Response(isHead ? null : bodyOf('/404.html', page), {
      status: 404,
      headers: { ...ruleHeaders, 'content-type': page.type, 'cache-control': 'no-store' },
    });
  }

  const entry = site.files.get(resolved.file);
  const headers = {
    'cache-control': DEFAULT_CACHE_CONTROL,
    ...ruleHeaders,
    'content-type': entry.type,
    etag: entry.etag,
  };
  if (etagMatches(request.headers.get('If-None-Match'), entry.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(isHead ? null : bodyOf(resolved.file, entry), { status: 200, headers });
}
