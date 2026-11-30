// The site's own pages and files as the Worker serves them: the security headers from
// public/_headers, caching, the not-found page and the files that must never be served.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { BASE_URL } from './helpers.js';

const get = (path, init) => fetch(`${BASE_URL}${path}`, { redirect: 'manual', ...init });

/** A Content-Security-Policy header as `{ directive: [sources] }`. */
function parsePolicy(header) {
  const directives = {};
  for (const part of header.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives[name] = sources;
  }
  return directives;
}

const ANALYTICS_SCRIPT = 'https://static.cloudflareinsights.com';
const ANALYTICS_REPORTS = 'https://cloudflareinsights.com';

describe('the pages', () => {
  test('the home page and the organizer panel are served as HTML with the security headers', async () => {
    for (const path of ['/', '/admin/']) {
      const response = await get(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(response.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
      assert.match(response.headers.get('ETag'), /^"[0-9a-f]{20}"$/);
      assert.match(await response.text(), /^<!doctype html>/i);
    }
  });

  test("the content security policy lets Cloudflare's analytics beacon load and report, and nothing else foreign", async () => {
    for (const path of ['/', '/admin/', '/no-such-page']) {
      const policy = parsePolicy((await get(path)).headers.get('Content-Security-Policy'));
      assert.deepEqual(policy['script-src'], ["'self'", ANALYTICS_SCRIPT], path);
      assert.deepEqual(policy['connect-src'], ["'self'", ANALYTICS_REPORTS], path);
      assert.deepEqual(policy['default-src'], ["'self'"], path);
      assert.deepEqual(policy['frame-ancestors'], ["'none'"], path);

      const foreign = Object.values(policy).flat().filter((source) => /^https?:/.test(source));
      assert.deepEqual(foreign.sort(), [ANALYTICS_REPORTS, ANALYTICS_SCRIPT].sort(), path);
      // No inline or evaluated script is ever allowed.
      assert.equal(policy['script-src'].some((source) => source.startsWith("'unsafe")), false, path);
    }
  });

  test('a file the browser already has is answered with 304', async () => {
    const first = await get('/styles.css');
    assert.equal(first.status, 200);
    const again = await get('/styles.css', { headers: { 'If-None-Match': first.headers.get('ETag') } });
    assert.equal(again.status, 304);
    assert.equal(await again.text(), '');
  });

  test('fonts are cached for a year; they carry the security headers too', async () => {
    const page = await (await get('/tokens.css')).text();
    const fonts = [...page.matchAll(/url\(["']?(\/fonts\/[^"')]+\.woff2)/g)].map((match) => match[1]);
    assert.equal(fonts.length > 0, true, 'tokens.css declares the self-hosted fonts');
    for (const font of fonts) {
      const response = await get(font);
      assert.equal(response.status, 200, font);
      assert.equal(response.headers.get('Content-Type'), 'font/woff2');
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString('latin1'), 'wOF2');
    }
  });

  test('an unknown address gets the not-found page with status 404', async () => {
    const response = await get('/no-such-page');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.match(await response.text(), /<h1/);
  });

  test('configuration files and hidden files are never served', async () => {
    for (const path of ['/_headers', '/.dev.vars', '/admin/_headers', '/../wrangler.jsonc']) {
      assert.equal((await get(path)).status, 404, path);
    }
  });

  test('/admin redirects to /admin/', async () => {
    const response = await get('/admin');
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('Location'), '/admin/');
  });

  test('the manifest and icons are served with their own types', async () => {
    const manifest = await get('/manifest.webmanifest');
    assert.equal(manifest.headers.get('Content-Type'), 'application/manifest+json; charset=utf-8');
    for (const icon of (await manifest.json()).icons) {
      const response = await get(icon.src);
      assert.equal(response.status, 200, icon.src);
      assert.equal(response.headers.get('Content-Type').startsWith(icon.type), true, icon.src);
    }
  });
});
