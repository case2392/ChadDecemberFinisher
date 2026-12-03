// What a push subscription has to be before it is stored, and again before anything is
// sent to it. Its endpoint is an address the Worker will fetch, chosen by whoever sends
// the subscription, so it is treated as a way in for server-side request forgery: only
// the push services of the browsers people use are accepted, over https on the default
// port, never an address with credentials in it, an IP address or another host.

import { decodeBase64Url } from './base64url.js';
import { AUTH_SECRET_BYTES, PUBLIC_KEY_BYTES } from './webpush.js';
import { ValidationError } from './validate.js';

/**
 * The push services of Chrome, Edge, Firefox and Safari. An endpoint's host must be one
 * of these or a subdomain of one (Safari's is web.push.apple.com, Edge's are
 * wns2-*.notify.windows.com).
 */
export const PUSH_SERVICE_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
/** Real endpoints are a few hundred characters long. */
const MAX_ENDPOINT_LENGTH = 2048;
/** In test mode only, the stand-in push service the tests run on this computer. */
const TEST_HOST = '127.0.0.1';

const UNSUPPORTED = "This browser's notification service isn't supported here. Try Safari, Chrome, Edge or Firefox.";
const DAMAGED = "Your browser's notification details didn't come through properly. Please try turning reminders on again.";

function allowedHost(hostname) {
  return PUSH_SERVICE_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

/**
 * The endpoint as it will be stored and fetched (the parsed URL, written out the
 * standard way), or null when nothing may be sent to it. `testMode` also lets through
 * http://127.0.0.1 on an explicit port.
 */
export function allowedEndpoint(value, { testMode = false } = {}) {
  if (typeof value !== 'string' || value.length > MAX_ENDPOINT_LENGTH) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;
  if (testMode && url.protocol === 'http:' && url.hostname === TEST_HOST && url.port !== '') return url.href;
  // An empty port is the default one: the URL parser drops an explicit :443.
  if (url.protocol !== 'https:' || url.port !== '' || !allowedHost(url.hostname)) return null;
  return url.href;
}

/** The form an endpoint is looked up by: what allowedEndpoint would store, or the text as sent. */
export function endpointKey(value) {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

function keyBytes(value, field, length, check = () => true) {
  const bytes = decodeBase64Url(value);
  if (bytes === null || bytes.length !== length || !check(bytes)) throw new ValidationError(field, DAMAGED);
  return bytes;
}

/**
 * The body of PUT /api/me/push, `{ endpoint, keys: { p256dh, auth } }` (what a
 * browser's PushSubscription.toJSON() gives; its `expirationTime` is allowed and
 * ignored), checked and tidied. Returns `{ endpoint, p256dh, auth, p256dhBytes }`
 * with the keys as base64url. That the public key really is a point on the curve is
 * checked by the caller (isUsablePublicKey), because WebCrypto can only do that
 * asynchronously.
 */
export function cleanSubscription(body, { testMode = false } = {}) {
  if (typeof body.endpoint !== 'string' || body.endpoint === '') throw new ValidationError('endpoint', DAMAGED);
  const endpoint = allowedEndpoint(body.endpoint, { testMode });
  if (endpoint === null) throw new ValidationError('endpoint', UNSUPPORTED);
  const keys = body.keys;
  if (keys === null || typeof keys !== 'object' || Array.isArray(keys)) throw new ValidationError('keys', DAMAGED);
  for (const name of Object.keys(keys)) {
    if (name !== 'p256dh' && name !== 'auth') throw new ValidationError(`keys.${name}`, `"keys.${name}" is not a field this request accepts. Allowed: keys.p256dh, keys.auth.`);
  }
  const p256dhBytes = keyBytes(keys.p256dh, 'keys.p256dh', PUBLIC_KEY_BYTES, (bytes) => bytes[0] === 0x04);
  keyBytes(keys.auth, 'keys.auth', AUTH_SECRET_BYTES);
  return { endpoint, p256dh: keys.p256dh.replace(/=+$/, ''), auth: keys.auth.replace(/=+$/, ''), p256dhBytes };
}
