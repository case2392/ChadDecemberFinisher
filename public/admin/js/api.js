// The one place that talks to the server. Every failure becomes an ApiError whose
// message is written for a person and can be shown as it is.

const LOGIN_PATH = '/api/admin/login';
const NETWORK_MESSAGE = "Couldn't reach the server. Check your connection and try again.";
const UNREADABLE_MESSAGE = "The server sent an answer this page couldn't read. Try again in a moment.";

export class ApiError extends Error {
  constructor({ status, code, message, field }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.field = field ?? null;
  }
}

let onSessionEnded = () => {};

/** `handler` runs whenever a request is refused because the organizer session is gone. */
export function setSessionEndedHandler(handler) {
  onSessionEnded = handler;
}

async function request(method, path, body) {
  const init = { method, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
  if (method !== 'GET') {
    // The server insists on this header for every change, even one without a body.
    init.headers['Content-Type'] = 'application/json';
    if (body !== undefined) init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError({ status: 0, code: 'network', message: NETWORK_MESSAGE });
  }
  const payload = await response.json().catch(() => null);
  if (response.ok && payload?.ok) return payload;

  const error = new ApiError({
    status: response.status,
    code: payload?.error?.code ?? 'server_error',
    message: payload?.error?.message ?? UNREADABLE_MESSAGE,
    field: payload?.error?.field,
  });
  // A wrong password at the gate is also a 401, but there is no session to end.
  if (response.status === 401 && path !== LOGIN_PATH) onSessionEnded();
  throw error;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  delete: (path) => request('DELETE', path),
  login: (password) => request('POST', LOGIN_PATH, { password }),
};
