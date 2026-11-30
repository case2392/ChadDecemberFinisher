// Pure helpers for serving the packed static files: reading a `_headers` file, deciding
// which of its rules apply to a path, and turning a request path into a file.
// Nothing here touches Worker or Node APIs, so node:test can import it directly.

/**
 * Parses a `_headers` file in the format Cloudflare uses for static sites:
 *
 *   # comment
 *   /fonts/*
 *     Cache-Control: public, max-age=31536000, immutable
 *     ! X-Robots-Tag
 *
 * A line that starts at the left margin is a path pattern; the indented lines under it
 * are the headers for matching paths. `! Name` removes a header set by an earlier rule.
 * Returns `[{ pattern, set: [[name, value]], unset: [name] }]` in file order.
 */
export function parseHeaderRules(text) {
  const rules = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const indented = /^\s/.test(rawLine);
    if (!indented) {
      current = { pattern: line, set: [], unset: [] };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('!')) {
      const name = line.slice(1).trim();
      if (name) current.unset.push(name);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    current.set.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return rules;
}

/** True when `pathname` matches a `_headers` pattern. `*` matches any run of characters. */
export function patternMatches(pattern, pathname) {
  const expression = pattern
    .split('*')
    .map((literal) => literal.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${expression}$`).test(pathname);
}

/**
 * The headers to add for a path: every matching rule is applied in file order, so a
 * later (usually more specific) rule replaces a header set by an earlier one.
 * Returns a plain object keyed by lower-cased header name.
 */
export function headersForPath(rules, pathname) {
  const headers = {};
  for (const rule of rules) {
    if (!patternMatches(rule.pattern, pathname)) continue;
    for (const name of rule.unset) delete headers[name.toLowerCase()];
    for (const [name, value] of rule.set) headers[name.toLowerCase()] = value;
  }
  return headers;
}

/**
 * Decides what to send for a path, given a `has(path)` lookup over the packed files.
 * Returns one of:
 *   { file: '/admin/index.html' }      serve this file
 *   { redirect: '/admin/' }            a directory asked for without its trailing slash
 *   { notFound: true }
 */
export function resolvePath(pathname, has) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { notFound: true };
  }
  const segments = decoded.split('/');
  const unsafe = decoded.includes('\\') || decoded.includes('\0') || segments.some(
    (segment) => segment === '..' || segment.startsWith('.') || segment.startsWith('_'),
  );
  if (!decoded.startsWith('/') || unsafe) return { notFound: true };

  if (decoded.endsWith('/')) {
    const index = `${decoded}index.html`;
    return has(index) ? { file: index } : { notFound: true };
  }
  if (has(decoded)) return { file: decoded };
  if (has(`${decoded}/index.html`)) return { redirect: `${pathname}/` };
  if (has(`${decoded}.html`)) return { file: `${decoded}.html` };
  return { notFound: true };
}

/** True when an If-None-Match header names this entity tag (weak comparison). */
export function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch) return false;
  if (ifNoneMatch.trim() === '*') return true;
  const strip = (tag) => tag.trim().replace(/^W\//, '');
  return ifNoneMatch.split(',').some((candidate) => strip(candidate) === strip(etag));
}
