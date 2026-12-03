// Notifications on this device: the service worker, the browser's push subscription, and
// keeping the server in step with it. No drawing happens here; the views ask what the
// device can do (`deviceNow`), whether it is on (`status`), and call the actions.
//
// The server knows a device by its subscription's endpoint (PUT /api/me/push stores it,
// DELETE removes it). This device counts as "on" while the browser holds a subscription
// for this site and may show notifications.

import { ApiError, api } from './api.js';
import { PROMPTABLE_STATES, deviceState } from './push-device.js';

const SERVICE_WORKER = '/sw.js';
const READY_TIMEOUT_MS = 10_000;
/** The subscription is sent again at most this often, so the server follows a browser that replaced it. */
const RESYNC_EVERY_MS = 24 * 3_600_000;
const SYNC_KEY = 'df:push-sync';

const SUBSCRIBE_FAILED = "This browser couldn't turn on notifications. Please try again in a moment.";
const NOT_READY = "This browser isn't ready for notifications yet. Reload the page and try again.";

/** Thrown for a failure on this device rather than an answer from the server. */
export class DeviceError extends Error {}

/** What the views show: whether the subscription has been looked up yet, and whether there is one. */
export const status = { known: false, subscribed: false };

const listeners = new Set();
let registration = null;

export function onRemindersChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSubscribed(subscribed) {
  status.known = true;
  status.subscribed = subscribed;
  for (const listener of [...listeners]) listener();
}

// ---------------------------------------------------------------- what the device can do

/** True when the page runs as an app from the Home Screen (or an installed app elsewhere). */
export function isStandalone() {
  return navigator.standalone === true
    || window.matchMedia('(display-mode: standalone)').matches
    || window.matchMedia('(display-mode: fullscreen)').matches;
}

/** This device's state right now: see public/js/push-device.js. */
export function deviceNow() {
  const hasNotification = 'Notification' in window;
  return deviceState({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: isStandalone(),
    serviceWorker: 'serviceWorker' in navigator,
    pushManager: 'PushManager' in window,
    notification: hasNotification,
    permission: hasNotification ? Notification.permission : 'default',
  });
}

/** True when the one-time question about reminders is worth asking on this device. */
export const isPromptable = (state) => PROMPTABLE_STATES.has(state);

// ---------------------------------------------------------------- the service worker

/**
 * Registers the service worker; the app calls it on every load. It is checked for a
 * new version each time (`updateViaCache: 'none'`), and it never caches anything itself.
 */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || registration) return;
  registration = navigator.serviceWorker.register(SERVICE_WORKER, { scope: '/', updateViaCache: 'none' }).catch(() => null);
  // A page the worker does not control yet is asked to go where a tapped notification points.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type !== 'open' || typeof event.data.url !== 'string') return;
    const target = new URL(event.data.url, location.href);
    if (target.origin === location.origin) location.assign(target.href);
  });
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms); })]);
}

/** The registration, once it has an active worker (needed to subscribe), or null. */
async function activeRegistration() {
  registerServiceWorker();
  if (!(await registration)) return null;
  return withTimeout(navigator.serviceWorker.ready, READY_TIMEOUT_MS);
}

/** This device's subscription for the site, or null. Never throws. */
async function findSubscription() {
  try {
    registerServiceWorker();
    const found = await registration;
    return found && 'pushManager' in found ? await found.pushManager.getSubscription() : null;
  } catch {
    return null;
  }
}

/** Looks the subscription up again and tells the views. */
export async function refreshStatus() {
  const subscription = 'PushManager' in window ? await findSubscription() : null;
  const subscribed = subscription !== null && 'Notification' in window && Notification.permission === 'granted';
  setSubscribed(subscribed);
  return subscribed;
}

// ---------------------------------------------------------------- keeping the server in step

function decodeKey(base64url) {
  const text = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

/** True when `subscription` was made for `publicKey` (or the browser does not say). */
function madeFor(subscription, publicKey) {
  const key = subscription.options?.applicationServerKey;
  if (!key) return true;
  const ours = decodeKey(publicKey);
  const theirs = new Uint8Array(key);
  return theirs.length === ours.length && theirs.every((byte, index) => byte === ours[index]);
}

function readSync() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY)) ?? null;
  } catch {
    return null;
  }
}

function rememberSync(memberId, endpoint) {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify({ member: memberId, endpoint, at: Date.now() }));
  } catch {
    // Without storage the subscription is simply sent again on the next visit.
  }
}

function forgetSync() {
  try {
    localStorage.removeItem(SYNC_KEY);
  } catch {
    // Nothing was stored.
  }
}

async function subscribe(found, publicKey) {
  let subscription = await found.pushManager.getSubscription();
  // A subscription made for another key (the server's keys were replaced) cannot be used.
  if (subscription && !madeFor(subscription, publicKey)) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }
  if (subscription) return subscription;
  try {
    return await found.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });
  } catch {
    throw new DeviceError(SUBSCRIBE_FAILED);
  }
}

/**
 * Sends this device's subscription to the server again when the browser holds one, the
 * permission stands, and it has not been sent for this member in the last day (or the
 * browser has replaced it since). Quiet: whatever goes wrong, the next visit tries again.
 */
export async function resyncSubscription(memberId, publicKey) {
  if (!('PushManager' in window) || !('Notification' in window) || Notification.permission !== 'granted') return;
  const existing = await findSubscription();
  if (!existing) return;
  const last = readSync();
  const fresh = last && last.member === memberId && last.endpoint === existing.endpoint && Date.now() - last.at < RESYNC_EVERY_MS;
  if (fresh && madeFor(existing, publicKey)) return;
  try {
    const found = await activeRegistration();
    if (!found) return;
    const subscription = await subscribe(found, publicKey);
    await api('PUT', '/api/me/push', { json: subscription.toJSON() });
    rememberSync(memberId, subscription.endpoint);
    setSubscribed(true);
  } catch {
    // Signed out meanwhile, offline, push switched off, or the browser refused.
  }
}

// ---------------------------------------------------------------- turning on and off

/**
 * Asks for the permission. It has to be called straight from a tap, before anything is
 * awaited: Safari on iOS only shows its question in answer to one. Older browsers take
 * a callback instead of returning a promise.
 */
function askPermission() {
  return new Promise((resolve) => {
    const answer = Notification.requestPermission(resolve);
    if (answer) answer.then(resolve, () => resolve('default'));
  });
}

/**
 * Turns notifications on for this device. MUST be called synchronously from a tap.
 * Resolves to `{ outcome }`: 'on' (with `testError`, an ApiError, when the test
 * notification could not be sent although reminders are on), 'denied' (the person or the
 * browser refused), or 'dismissed' (the question was closed without an answer). Rejects
 * with an ApiError (the server's own sentence) or a DeviceError.
 */
export function turnOn({ memberId, publicKey }) {
  if (!('Notification' in window)) return Promise.reject(new DeviceError(NOT_READY));
  return askPermission().then(async (permission) => {
    if (permission === 'denied') return { outcome: 'denied' };
    if (permission !== 'granted') return { outcome: 'dismissed' };
    const found = await activeRegistration();
    if (!found) throw new DeviceError(NOT_READY);
    const subscription = await subscribe(found, publicKey);
    try {
      await api('PUT', '/api/me/push', { json: subscription.toJSON() });
    } catch (error) {
      // The server did not take it, so this device is not on: leave nothing half done.
      await subscription.unsubscribe().catch(() => {});
      throw error;
    }
    rememberSync(memberId, subscription.endpoint);
    setSubscribed(true);
    try {
      await sendTest(subscription);
      return { outcome: 'on', testError: null };
    } catch (error) {
      if (!status.subscribed) throw error;
      return { outcome: 'on', testError: error };
    }
  });
}

/** Errors after which the server no longer has this device, so neither should the browser. */
const isDeviceGone = (error) => error instanceof ApiError && (error.code === 'push_gone' || error.code === 'not_found');

async function dropLocally(subscription) {
  await subscription?.unsubscribe().catch(() => {});
  forgetSync();
  setSubscribed(false);
}

/** Sends the test notification to this device. Rejects with the server's sentence. */
export async function sendTest(subscription = null) {
  const current = subscription ?? await findSubscription();
  if (!current) {
    setSubscribed(false);
    throw new DeviceError("This device doesn't have notifications on. Turn them on again.");
  }
  try {
    await api('POST', '/api/me/push/test', { json: { endpoint: current.endpoint } });
  } catch (error) {
    if (isDeviceGone(error)) await dropLocally(current);
    throw error;
  }
}

/**
 * Turns notifications off for this device: the server forgets it, then the browser.
 * When the server cannot be reached nothing changes, and the error says so.
 */
export async function turnOff() {
  const subscription = await findSubscription();
  if (subscription) {
    try {
      await api('DELETE', '/api/me/push', { json: { endpoint: subscription.endpoint } });
    } catch (error) {
      // Signed out already (401) leaves nothing on the server to remove for this member.
      if (error.isTransient) throw error;
    }
  }
  await dropLocally(subscription);
}

/**
 * Before signing out: a device with notifications on stops getting them, because they
 * would be the signed-out member's. Does nothing on a device without a subscription.
 */
export async function forgetBeforeSignOut() {
  if (!('PushManager' in window) || !(await findSubscription())) return;
  await turnOff();
}
