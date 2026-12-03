// The site's service worker. It does three things and nothing else:
//
// - shows a notification for every push message that arrives (always: iOS takes the
//   permission away from a site that receives a push without showing anything);
// - opens the app where a tapped notification points, in a window of the site that is
//   already open when there is one;
// - hands the server a renewed subscription when the browser replaces one.
//
// It has no fetch handler and caches nothing, so every page and file keeps coming fresh
// from the network. The app registers it on every load (public/js/reminders.js), and it
// is served with "Cache-Control: no-cache" (public/_headers), so a new version is picked
// up on the next visit and takes over at once.

const ICON = '/icons/icon-192.png';
/** Android draws this small in the status bar, from its transparency alone. */
const BADGE = '/icons/badge-96.png';
const FALLBACK_TITLE = 'December Finisher';
const FALLBACK_BODY = "Open the app to see what's new.";

/** The message's JSON ({ title, body, url, tag }), or an empty object when it has none. */
function readPayload(data) {
  if (!data) return {};
  try {
    const payload = data.json();
    return payload && typeof payload === 'object' ? payload : {};
  } catch {
    return {};
  }
}

/** A path on this site to open, or "/" for anything that is not one. */
function pathOnSite(url) {
  try {
    const target = new URL(typeof url === 'string' && url ? url : '/', self.location.origin);
    if (target.origin === self.location.origin) return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    // Not a URL at all.
  }
  return '/';
}

/** What `showNotification` is called with for a push carrying `payload`. */
function notificationFor(payload) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const title = text(payload.title) || FALLBACK_TITLE;
  const body = text(payload.body) || (text(payload.title) ? '' : FALLBACK_BODY);
  const options = { body, icon: ICON, badge: BADGE, data: { url: pathOnSite(payload.url) } };
  const tag = text(payload.tag);
  if (tag) {
    // A newer notification with the same tag takes the place of the old one, and still
    // makes itself heard: tomorrow's reminder replaces today's instead of piling up.
    options.tag = tag;
    options.renotify = true;
  }
  return { title, options };
}

/**
 * Brings the app to the front at `url`: a window of the site that is already open is
 * focused and sent there, otherwise a new one opens. The organizer panel is never reused.
 */
async function openApp(url) {
  const target = new URL(pathOnSite(url), self.location.origin).href;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const app = windows.find((client) => !new URL(client.url).pathname.startsWith('/admin'));
  if (!app) {
    await self.clients.openWindow(target);
    return;
  }
  const focused = (await app.focus().catch(() => null)) ?? app;
  if (focused.url === target) return;
  try {
    await focused.navigate(target);
  } catch {
    // A page this worker does not control yet cannot be navigated from here; it moves itself.
    focused.postMessage({ type: 'open', url: target });
  }
}

function decodeKey(base64url) {
  const text = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/** The server's public key, for subscribing again when the old subscription does not say. */
async function serverKey() {
  const response = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' });
  const body = await response.json();
  return body?.push?.enabled && body.push.public_key ? decodeKey(body.push.public_key) : null;
}

function sendToServer(method, json) {
  return fetch('/api/me/push', {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(json),
  });
}

/**
 * The browser replaced (or dropped) this device's subscription. As far as possible the
 * new one replaces the old on the server; whatever fails here, the app sends the
 * subscription again on its next visit.
 */
async function renewSubscription(event) {
  try {
    let subscription = event.newSubscription ?? null;
    if (!subscription) {
      const key = event.oldSubscription?.options?.applicationServerKey ?? await serverKey();
      if (!key) return;
      subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    await sendToServer('PUT', subscription.toJSON());
    if (event.oldSubscription?.endpoint && event.oldSubscription.endpoint !== subscription.endpoint) {
      await sendToServer('DELETE', { endpoint: event.oldSubscription.endpoint });
    }
  } catch {
    // Best effort only: signed out, offline, or the browser refused.
  }
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  const { title, options } = notificationFor(readPayload(event.data));
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data?.url));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(renewSubscription(event));
});
