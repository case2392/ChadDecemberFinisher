// JSON responses, error types, request-body parsing and cookies.

export const JSON_TYPE = 'application/json';
export const BINARY_TYPE = 'application/octet-stream';

const MAX_JSON_BYTES = 16 * 1024;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/** An error that maps directly onto an API failure response. */
export class HttpError extends Error {
  constructor(status, code, message, { field, headers } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.field = field;
    this.headers = headers;
  }
}

export const badRequest = (message, field) => new HttpError(400, 'bad_request', message, { field });
export const unauthenticated = (message = 'Please sign in to continue.', headers = undefined) =>
  new HttpError(401, 'unauthenticated', message, { headers });
export const invalidCredentials = (message, field) => new HttpError(401, 'invalid_credentials', message, { field });
export const forbidden = (message) => new HttpError(403, 'forbidden', message);
export const notFound = (message = "We couldn't find that.") => new HttpError(404, 'not_found', message);
export const conflict = (message) => new HttpError(409, 'conflict', message);
const tooLarge = (message) => new HttpError(413, 'too_large', message);

function jsonResponse(body, { status = 200, headers } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': `${JSON_TYPE}; charset=utf-8`, ...headers },
  });
}

/** A success response: `{ ok: true, ...data }`. `cookies` are Set-Cookie values to attach. */
export function ok(data = {}, { status = 200, cookies = [] } = {}) {
  const response = jsonResponse({ ok: true, ...data }, { status });
  for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
  return response;
}

export function errorResponse(error) {
  const detail = { code: error.code, message: error.message };
  if (error.field) detail.field = error.field;
  return jsonResponse({ ok: false, error: detail }, { status: error.status, headers: error.headers });
}

/** Headers of a file download: never cached, never sniffed, saved rather than shown. */
export function downloadHeaders(contentType, contentDisposition) {
  return { ...BASE_HEADERS, 'Content-Type': contentType, 'Content-Disposition': contentDisposition };
}

/** A download. `filename` must be plain ASCII without quotes; the callers build it that way. */
export function fileResponse(content, contentType, filename) {
  return new Response(content, { headers: downloadHeaders(contentType, `attachment; filename="${filename}"`) });
}

export function isMutating(method) {
  return MUTATING_METHODS.has(method);
}

/**
 * The cross-site request forgery guard for every request that changes something.
 * Requiring a content type that an HTML form cannot send (JSON, or raw bytes for the
 * file upload) means another site cannot make the request without a CORS preflight,
 * which is never granted; and a browser-supplied Origin has to be this site itself.
 */
export function assertTrustedMutation(request, url, expectedType) {
  const contentType = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== expectedType) {
    throw new HttpError(415, 'bad_request', `This request must be sent with Content-Type: ${expectedType}.`);
  }
  const origin = request.headers.get('Origin');
  if (origin !== null && !originMatchesHost(origin, url.host)) {
    throw forbidden('This request came from a different website, so it was blocked.');
  }
}

function originMatchesHost(origin, host) {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Reads the whole request body, refusing with `tooLargeMessage` (413) as soon as it is
 * known to be over `maxBytes`: up front when Content-Length says so, and again while
 * reading, because that header can be missing or wrong.
 */
export async function readBody(request, maxBytes, tooLargeMessage) {
  if (Number(request.headers.get('Content-Length') ?? 0) > maxBytes) throw tooLarge(tooLargeMessage);
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const parts = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw tooLarge(tooLargeMessage);
    }
    parts.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return body;
}

/** Parses the request body as a JSON object. An empty body counts as `{}`. */
export async function readJsonObject(request) {
  const text = new TextDecoder().decode(await readBody(request, MAX_JSON_BYTES, 'That request is too large.'));
  if (text.trim() === '') return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest("The request body isn't valid JSON.");
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('The request body must be a JSON object.');
  }
  return value;
}

export function readCookie(request, name) {
  const header = request.headers.get('Cookie') ?? '';
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=');
    if (separator !== -1 && pair.slice(0, separator).trim() === name) {
      return pair.slice(separator + 1).trim();
    }
  }
  return null;
}

/** A Set-Cookie value. `maxAgeSeconds: 0` tells the browser to drop the cookie. */
export function buildCookie(name, value, { maxAgeSeconds, secure }) {
  const attributes = [`${name}=${value}`, 'HttpOnly', 'Path=/', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}
