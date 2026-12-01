// One place that talks to /api: JSON in, JSON out, errors as ApiError with the server's
// own sentence in `message` (it is written to be shown to people as it is).

const TIMEOUT_MS = 20_000;
const NETWORK_MESSAGE = "Can't reach the server. Check your connection and try again.";
const UNREADABLE_MESSAGE = 'Something went wrong on our side. Please try again in a moment.';

export class ApiError extends Error {
  /** `status` is 0 when no answer arrived at all (offline, timed out). */
  constructor(status, code, message, field) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.field = field;
  }

  /**
   * True when trying again later could work: no connection, the server stumbled, the
   * request was turned away for now (408, 429), or the answer was not this API's at all
   * (an error or challenge page from the network in front of it).
   */
  get isTransient() {
    return this.status === 0 || this.status >= 500 || this.status === 408 || this.status === 429
      || this.code === 'conflict' || this.code === 'unreadable';
  }
}

function errorFromBody(status, body) {
  const detail = body?.error;
  if (!detail?.message) return new ApiError(status, 'unreadable', UNREADABLE_MESSAGE);
  return new ApiError(status, detail.code, detail.message, detail.field);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Calls the API and returns the parsed body of a successful answer.
 * `keepalive` lets a save finish even if the page is being closed.
 */
export async function api(method, path, { json, keepalive = false } = {}) {
  const headers = {};
  if (method !== 'GET') headers['Content-Type'] = 'application/json';

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      credentials: 'same-origin',
      cache: 'no-store',
      keepalive,
      signal: abort.signal,
    });
  } catch {
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  } finally {
    clearTimeout(timer);
  }

  const body = await readJson(response);
  if (!response.ok || !body?.ok) throw errorFromBody(response.status, body);
  return body;
}

/**
 * Sends a file as the raw request body and reports progress as a fraction from 0 to 1.
 * XMLHttpRequest is used because fetch cannot report how much of an upload has gone out.
 */
export function uploadFile(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', path);
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener('load', () => {
      let body = null;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        body = null;
      }
      if (request.status >= 200 && request.status < 300 && body?.ok) resolve(body);
      else reject(errorFromBody(request.status, body));
    });
    const failed = () => reject(new ApiError(0, 'network', NETWORK_MESSAGE));
    request.addEventListener('error', failed);
    request.addEventListener('abort', failed);
    request.addEventListener('timeout', failed);
    request.send(file);
  });
}
