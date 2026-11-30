// Checks on the files of the site itself rather than on any one function: what is in
// public/ can be packed and loads without a missing file, the security policy allows
// what it has to and nothing more, and no source file hides an invisible character.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { MAX_PACKED_BYTES, STATIC_FILE_TYPES, headersForPath, parseHeaderRules } from '../../src/lib/static-rules.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = path.join(ROOT, 'public');
// The site's public address, which the link-preview tags have to spell out in full.
const SITE_ORIGIN = 'https://decemberfinisher.com';

function filesUnder(directory, skip = () => false) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (skip(entry)) return [];
    return entry.isDirectory() ? filesUnder(full, skip) : [full];
  });
}

const read = (file) => readFileSync(file, 'utf8');
const relative = (file) => path.relative(ROOT, file);
/** Files the pack script treats as content: everything but dotfiles and `_` configuration files. */
const servedFiles = filesUnder(PUBLIC, (entry) => entry.name.startsWith('.') || entry.name.startsWith('_'));
const urlPathOf = (file) => `/${path.relative(PUBLIC, file).split(path.sep).join('/')}`;
const served = new Set(servedFiles.map(urlPathOf));

/** The file a site-relative URL is answered with, the way the Worker resolves it. */
function resolves(urlPath) {
  const clean = urlPath.split(/[?#]/)[0];
  return served.has(clean) || served.has(`${clean}index.html`);
}

describe('public/ as the Worker packs it', () => {
  test('every file has a type the pack script knows, so nothing is silently left out', () => {
    const unknown = servedFiles.filter((file) => !(path.extname(file).toLowerCase() in STATIC_FILE_TYPES));
    assert.deepEqual(unknown.map(relative), []);
  });

  test('together the files fit inside the Worker', () => {
    const total = servedFiles.reduce((sum, file) => sum + statSync(file).size, 0);
    assert.equal(total <= MAX_PACKED_BYTES, true, `public/ is ${total} bytes`);
  });

  test('every local address a page, stylesheet or manifest points at exists', () => {
    const references = [];
    for (const file of servedFiles) {
      const extension = path.extname(file);
      const text = ['.html', '.css', '.webmanifest'].includes(extension) ? read(file) : '';
      const patterns = {
        '.html': /(?:href|src)="(\/[^"#]*)"/g,
        '.css': /url\(["']?(\/[^"')]+)["']?\)/g,
        '.webmanifest': /"(?:src|start_url|scope)":\s*"(\/[^"]*)"/g,
      }[extension];
      if (!patterns) continue;
      for (const match of text.matchAll(patterns)) references.push([relative(file), match[1]]);
    }
    assert.equal(references.length > 0, true);
    assert.deepEqual(references.filter(([, target]) => !resolves(target)), []);
  });

  test('nothing is loaded from another host', () => {
    const foreign = [];
    const loadable = ['.html', '.css', '.js', '.mjs', '.svg', '.webmanifest'];
    for (const file of servedFiles.filter((entry) => loadable.includes(path.extname(entry)))) {
      for (const match of read(file).matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
        // XML namespaces are names, not addresses anything is fetched from.
        if (match[0].startsWith('http://www.w3.org/')) continue;
        // Link-preview tags must carry absolute addresses, so the home page names the
        // site's own public address. That is this site, not another host.
        if (match[0].startsWith(`${SITE_ORIGIN}/`)) continue;
        foreign.push([relative(file), match[0]]);
      }
    }
    assert.deepEqual(foreign, []);
  });

  test('the link preview names a title, a description and an image the Worker serves', () => {
    const home = read(path.join(PUBLIC, 'index.html'));
    const property = (name) => home.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];
    assert.equal(Boolean(property('og:title')), true);
    assert.equal(Boolean(property('og:description')), true);
    assert.equal(property('og:url'), `${SITE_ORIGIN}/`);
    assert.equal(property('twitter:card'), 'summary_large_image');

    // Messaging apps fetch the image from the address in the tag, so it has to be absolute,
    // on this site, and one of the packed files.
    const image = property('og:image');
    assert.equal(image.startsWith(`${SITE_ORIGIN}/`), true, image);
    assert.equal(property('twitter:image'), image);
    const imagePath = image.slice(SITE_ORIGIN.length);
    assert.equal(resolves(imagePath), true, `${imagePath} is not in public/`);

    // A PNG states its size in its header; the tags must not claim a different one.
    const png = readFileSync(path.join(PUBLIC, imagePath));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    assert.equal(String(png.readUInt32BE(16)), property('og:image:width'));
    assert.equal(String(png.readUInt32BE(20)), property('og:image:height'));
  });
});

/** The modules a module imports, as site paths. */
function importsOf(urlPath) {
  const source = read(path.join(PUBLIC, urlPath));
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  return specifiers.map((specifier) => path.posix.join(path.posix.dirname(urlPath), specifier));
}

/** Every module reachable from `entry`, the entry itself excluded. */
function moduleGraph(entry) {
  const seen = new Set();
  const visit = (urlPath) => {
    for (const next of importsOf(urlPath)) {
      if (seen.has(next)) continue;
      seen.add(next);
      visit(next);
    }
  };
  visit(entry);
  seen.delete(entry);
  return [...seen].sort();
}

describe('the pages and their modules', () => {
  test('the participant page preloads exactly the modules its entry script goes on to import', () => {
    const page = read(path.join(PUBLIC, 'index.html'));
    const entry = /<script type="module" src="([^"]+)">/.exec(page)[1];
    const preloaded = [...page.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((match) => match[1]).sort();
    assert.deepEqual(preloaded, moduleGraph(entry));
  });

  test('every module either page imports exists', () => {
    for (const pageFile of ['index.html', 'admin/index.html']) {
      const entry = /<script type="module" src="([^"]+)">/.exec(read(path.join(PUBLIC, pageFile)))[1];
      for (const module of [entry, ...moduleGraph(entry)]) assert.equal(served.has(module), true, `${pageFile} needs ${module}`);
    }
  });

  test('neither page has an inline script or an inline event handler, which the policy would block', () => {
    for (const file of servedFiles.filter((entry) => entry.endsWith('.html'))) {
      const page = read(file);
      assert.equal(/<script(?![^>]*\ssrc=)[^>]*>/i.test(page), false, `${relative(file)} has an inline script`);
      assert.equal(/\son[a-z]+\s*=/i.test(page), false, `${relative(file)} has an inline event handler`);
    }
  });
});

describe('the security headers in public/_headers', () => {
  const rules = parseHeaderRules(read(path.join(PUBLIC, '_headers')));
  const policyFor = (urlPath) => {
    const directives = {};
    for (const part of headersForPath(rules, urlPath)['content-security-policy'].split(';')) {
      const [name, ...sources] = part.trim().split(/\s+/);
      directives[name] = sources;
    }
    return directives;
  };

  test("the policy for every page allows Cloudflare's analytics beacon to load and to report", () => {
    for (const urlPath of ['/', '/admin/', '/404.html']) {
      const policy = policyFor(urlPath);
      assert.deepEqual(policy['script-src'], ["'self'", 'https://static.cloudflareinsights.com'], urlPath);
      assert.deepEqual(policy['connect-src'], ["'self'", 'https://cloudflareinsights.com'], urlPath);
    }
  });

  test('those two are the only foreign origins, and scripts can never be inline or evaluated', () => {
    const policy = policyFor('/');
    const foreign = Object.values(policy).flat().filter((source) => !source.startsWith("'") && source !== 'data:');
    assert.deepEqual(foreign.sort(), ['https://cloudflareinsights.com', 'https://static.cloudflareinsights.com']);
    assert.deepEqual(policy['default-src'], ["'self'"]);
    assert.deepEqual(policy['frame-ancestors'], ["'none'"]);
    assert.equal(policy['script-src'].some((source) => source.startsWith("'unsafe")), false);
  });

  test('every path also gets nosniff and a referrer policy; fonts get a long cache lifetime', () => {
    const page = headersForPath(rules, '/');
    assert.equal(page['x-content-type-options'], 'nosniff');
    assert.equal(page['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.equal('cache-control' in page, false);
    const font = headersForPath(rules, urlPathOf(servedFiles.find((file) => file.endsWith('.woff2'))));
    assert.equal(font['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(font['x-content-type-options'], 'nosniff');
  });
});

describe('source text', () => {
  // Zero-width characters, byte order marks, text-direction marks, non-breaking spaces and
  // control characters cannot be seen in review and some editors strip them: they are
  // always written as \u escapes.
  const INVISIBLE = /[\p{Cf}\u00A0\u2000-\u200A\u202F\u205F\u3000\u2028\u2029]|[^\P{Cc}\t\n\r]/u;
  const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.html', '.json', '.jsonc', '.webmanifest', '.svg', '.md', '.txt', '']);
  const sources = ['src', 'public', 'tests', 'scripts', 'docs']
    .flatMap((directory) => filesUnder(path.join(ROOT, directory), (entry) => entry.name === 'generated' || entry.name === 'design'))
    .concat(['package.json', 'wrangler.jsonc', 'README.md'].map((name) => path.join(ROOT, name)))
    .filter((file) => TEXT_EXTENSIONS.has(path.extname(file)) && existsSync(file));

  test('no file contains an invisible or ambiguous character written literally', () => {
    const offenders = [];
    for (const file of sources) {
      read(file).split('\n').forEach((line, index) => {
        const found = INVISIBLE.exec(line);
        if (found) offenders.push(`${relative(file)}:${index + 1} U+${found[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
      });
    }
    assert.deepEqual(offenders, []);
  });
});
