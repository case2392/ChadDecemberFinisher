import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { etagMatches, headersForPath, parseHeaderRules, patternMatches, resolvePath } from '../../src/lib/static-rules.js';
import { serveStatic } from '../../src/static.js';

const HEADERS_FILE = `
# Security headers for every page
/*
  X-Content-Type-Options: nosniff
  Content-Security-Policy: default-src 'self'; img-src 'self' data:
  X-Robots-Tag: noindex

/fonts/*
  Cache-Control: public, max-age=31536000, immutable
  ! X-Robots-Tag
`;

describe('parseHeaderRules', () => {
  it('reads patterns, headers and removals in file order', () => {
    assert.deepEqual(parseHeaderRules(HEADERS_FILE), [
      {
        pattern: '/*',
        set: [
          ['X-Content-Type-Options', 'nosniff'],
          ['Content-Security-Policy', "default-src 'self'; img-src 'self' data:"],
          ['X-Robots-Tag', 'noindex'],
        ],
        unset: [],
      },
      { pattern: '/fonts/*', set: [['Cache-Control', 'public, max-age=31536000, immutable']], unset: ['X-Robots-Tag'] },
    ]);
  });

  it('keeps colons that are part of a header value', () => {
    const [rule] = parseHeaderRules('/*\n  Link: <https://example.com/a:b>; rel=preload\n');
    assert.deepEqual(rule.set, [['Link', '<https://example.com/a:b>; rel=preload']]);
  });

  it('ignores header lines that come before any pattern, and Windows line endings', () => {
    assert.deepEqual(parseHeaderRules('  X-Stray: 1\r\n/a\r\n  X-Kept: 2\r\n'), [
      { pattern: '/a', set: [['X-Kept', '2']], unset: [] },
    ]);
  });

  it('returns nothing for an empty file', () => {
    assert.deepEqual(parseHeaderRules(''), []);
  });
});

describe('patternMatches', () => {
  it('treats * as any run of characters and everything else literally', () => {
    assert.equal(patternMatches('/*', '/'), true);
    assert.equal(patternMatches('/*', '/admin/index.html'), true);
    assert.equal(patternMatches('/fonts/*', '/fonts/a.woff2'), true);
    assert.equal(patternMatches('/fonts/*', '/fontsy/a.woff2'), false);
    assert.equal(patternMatches('/app.js', '/app.js'), true);
    assert.equal(patternMatches('/app.js', '/appxjs'), false);
    assert.equal(patternMatches('/*.css', '/admin/admin.css'), true);
  });
});

describe('headersForPath', () => {
  const rules = parseHeaderRules(HEADERS_FILE);

  it('applies every matching rule, later rules winning', () => {
    assert.deepEqual(headersForPath(rules, '/index.html'), {
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; img-src 'self' data:",
      'x-robots-tag': 'noindex',
    });
    assert.deepEqual(headersForPath(rules, '/fonts/a.woff2'), {
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; img-src 'self' data:",
      'cache-control': 'public, max-age=31536000, immutable',
    });
  });
});

describe('resolvePath', () => {
  const files = new Set(['/index.html', '/app.js', '/admin/index.html', '/about.html', '/icons/a b.png']);
  const has = (candidate) => files.has(candidate);

  it('serves exact files and directory indexes', () => {
    assert.deepEqual(resolvePath('/', has), { file: '/index.html' });
    assert.deepEqual(resolvePath('/app.js', has), { file: '/app.js' });
    assert.deepEqual(resolvePath('/admin/', has), { file: '/admin/index.html' });
    assert.deepEqual(resolvePath('/index.html', has), { file: '/index.html' });
  });

  it('redirects a directory asked for without its slash, keeping the path as sent', () => {
    assert.deepEqual(resolvePath('/admin', has), { redirect: '/admin/' });
  });

  it('serves page.html for /page', () => {
    assert.deepEqual(resolvePath('/about', has), { file: '/about.html' });
  });

  it('decodes percent-encoding', () => {
    assert.deepEqual(resolvePath('/icons/a%20b.png', has), { file: '/icons/a b.png' });
  });

  it('refuses traversal, hidden files, configuration files and broken encodings', () => {
    for (const bad of ['/../secret', '/admin/../../x', '/%2e%2e/x', '/.env', '/_headers', '/admin/_x.js', '/a\\b', '/%E0%A4%A', '/missing', '/missing/']) {
      assert.deepEqual(resolvePath(bad, has), { notFound: true }, bad);
    }
  });
});

describe('etagMatches', () => {
  it('compares against each listed tag, ignoring weakness', () => {
    assert.equal(etagMatches('"abc"', '"abc"'), true);
    assert.equal(etagMatches('W/"abc"', '"abc"'), true);
    assert.equal(etagMatches('"x", "abc"', '"abc"'), true);
    assert.equal(etagMatches('*', '"abc"'), true);
    assert.equal(etagMatches('"abd"', '"abc"'), false);
    assert.equal(etagMatches(null, '"abc"'), false);
  });
});

describe('serveStatic', () => {
  const site = {
    files: new Map([
      ['/index.html', { type: 'text/html; charset=utf-8', etag: '"home1"', text: '<h1>Home</h1>' }],
      ['/admin/index.html', { type: 'text/html; charset=utf-8', etag: '"admin1"', text: '<h1>Admin</h1>' }],
      ['/404.html', { type: 'text/html; charset=utf-8', etag: '"nf1"', text: '<h1>Lost</h1>' }],
      ['/fonts/a.woff2', { type: 'font/woff2', etag: '"font1"', base64: Buffer.from([0, 1, 2, 250, 255]).toString('base64') }],
    ]),
    rules: parseHeaderRules(HEADERS_FILE),
  };
  const get = (path, init) => {
    const url = new URL(path, 'https://example.test');
    return serveStatic(new Request(url, init), url, site);
  };

  it('serves a page with its type, validator, default caching and the rule headers', async () => {
    const response = get('/');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('etag'), '"home1"');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), '<h1>Home</h1>');
  });

  it('serves binary files byte for byte and lets a rule set the cache lifetime', async () => {
    const response = get('/fonts/a.woff2');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(response.headers.get('x-robots-tag'), null);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 1, 2, 250, 255]);
  });

  it('answers 304 with no body when the browser already has the file', async () => {
    const response = get('/', { headers: { 'If-None-Match': '"home1"' } });
    assert.equal(response.status, 304);
    assert.equal(response.headers.get('etag'), '"home1"');
    assert.equal(await response.text(), '');
  });

  it('answers HEAD without a body', async () => {
    const response = get('/', { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
  });

  it('redirects /admin to /admin/ and keeps the query string', () => {
    const response = get('/admin?x=1');
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), '/admin/?x=1');
  });

  it('shows the not-found page with a 404 status, the rule headers and no caching', async () => {
    const response = get('/nope');
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await response.text(), '<h1>Lost</h1>');
  });

  it('falls back to plain text when there is no not-found page', async () => {
    const url = new URL('/nope', 'https://example.test');
    const response = serveStatic(new Request(url), url, { files: new Map(), rules: [] });
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Not found');
  });

  it('refuses anything but GET and HEAD', () => {
    const response = get('/', { method: 'POST' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET, HEAD');
  });
});
