// JSON responses, error types, request-body parsing and cookies.

const MAX_BODY_BYTES = 16 * 1024;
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
export const unauthenticated = (message = 'Please sign in to continue.') => new HttpError(401, 'unauthenticated', message);
export const invalidCredentials = (message) => new HttpError(401, 'invalid_credentials', message);
export const forbidden = (message) => new HttpError(403, 'forbidden', message);
export const notFound = (message = "We couldn't find that.") => new HttpError(404, 'not_found', message);
export const conflict = (message) => new HttpError(409, 'conflict', message);

export function jsonResponse(body, { status = 200, headers } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...headers },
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

export function fileResponse(content, contentType, filename) {
  return new Response(content, {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

export function isMutating(method) {
  return MUTATING_METHODS.has(method);
}

/**
 * The cross-site request forgery guard for every request that changes something.
 * Requiring a JSON content type means another site cannot send the request with a plain
 * HTML form, and a browser-supplied Origin has to be this site itself.
 */
export function assertTrustedMutation(request, url) {
  const contentType = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new HttpError(415, 'bad_request', 'Requests that change something must be sent with Content-Type: application/json.');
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

async function readLimitedText(request) {
  const tooLarge = () => new HttpError(413, 'bad_request', 'That request is too large.');
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) throw tooLarge();
  if (!request.body) return '';

  // Count bytes while reading so an oversized body is abandoned instead of buffered.
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** Parses the request body as a JSON object. An empty body counts as `{}`. */
export async function readJsonObject(request) {
  const text = await readLimitedText(request);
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
