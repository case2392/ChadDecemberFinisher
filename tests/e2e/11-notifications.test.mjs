// Notifications in the participant app: what a device can do about them, the one-time
// question about reminders in each of its forms (turning them on right here, the steps
// for an iPhone's Home Screen, Safari for the browser inside another app), the rules for
// when it is asked, the Reminders row of Account settings with everything it does and
// every way that can fail, signing out, sending the subscription again each day, the app
// run from the Home Screen clearing the status bar, and the service worker: its handlers
// in a sandbox, and for real in Chromium, showing a push the server sent and opening the
// app where it points.
//
// Headless Chromium cannot ask a person for the notification permission, and no real
// push service can be reached from here, so the browser's two edges are stood in for
// (see stubNotifications): the permission (Notification.permission and
// requestPermission) and the push subscription (PushManager's getSubscription and
// subscribe), which hands out a device of the stand-in push service
// (tests/support/push-service.mjs). Everything between the edges is real: the service
// worker registration, the app, the server, and the push the server encrypts and signs,
// which the stand-in decrypts to read the very words the phone would show.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { after, before, describe, test } from 'node:test';

import { clockTime } from '../../public/js/format.js';
import {
  PROMPTABLE_STATES, appleDevice, deviceState, iosVersion, isInAppBrowser, settingsPlatform,
} from '../../public/js/push-device.js';
import { TEST_VAPID_PUBLIC_KEY } from '../../scripts/lib/test-vapid.mjs';
import { MockPushService } from '../support/push-service.mjs';
import {
  BASE_URL, Client, DEFAULT_PIN, DESKTOP, PHONE, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchState,
  hasNoSidewaysScroll, joinByApi, launchBrowser, openSite, resetChallenge, waitUntilSaved,
} from './helpers.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

const UNCONFIGURED_URL = process.env.UNCONFIGURED_URL;
const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const JOINED = at('2026-12-02');
const SMALL_PHONE = { width: 320, height: 568 };
/** How long a page is given, after it has drawn, to show a one-time question if it is going to. */
const PROMPT_WAIT_MS = 2_500;
const STATUS_BAR = 47;

const REMINDER_LINE = "Get a reminder at 7:00 PM on days you haven't checked in yet.";
const REMINDER_ON_LINE = "This device gets a reminder at 7:00 PM on days you haven't checked in yet.";
const TEST_BODY = "Notifications are on. You'll get a reminder at 7:00 PM on days you haven't checked in.";

/** What browsers say about themselves. */
const UA = {
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  iPhone164: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1',
  iPhone163: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1',
  iPhoneOld: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  // iOS 26 no longer raises the version in "iPhone OS"; Safari's own version says 26.
  iPhone26: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iPhoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  iPhoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15',
  instagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 323.0.3.21.107 (iPhone15,2; iOS 17_4; en_US; en; scale=3.00; 1179x2556; 581247085)',
  facebook: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0.0.38.108;FBBV/574857452;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.4;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]',
  linkedIn: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 [LinkedInApp]/9.29.8',
  webView: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iPad: 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  // A Mac's Safari, and an iPad asking for desktop sites (the default), which says the same.
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
};

let browser;
let admin;
let push;
let siteTitle;

before(async () => {
  admin = await resetChallenge();
  siteTitle = (await fetchState(NOW)).settings.title;
  push = await MockPushService.start();
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await push?.stop();
});

// ---------------------------------------------------------------- the browser's edges

/**
 * Runs in the page before the app (an init script): stands in for the notification
 * permission and the push subscription, and writes down what the app asked of them.
 *
 * - `permission`: what Notification.permission says at first ('default', 'granted', 'denied');
 * - `answer`: what the person answers when asked ('granted', 'denied', or 'default' for
 *   closing the question without answering);
 * - `subscription`: what subscribing gives (a device's subscription of the stand-in push
 *   service), or null when subscribing fails;
 * - `subscribed`: `{ json, key }`, a subscription the browser holds already, made with
 *   the public key `key` (base64url);
 * - `noPush`: a browser without the Push API.
 *
 * The permission and the subscription last across page loads, like a browser's own.
 * The log (localStorage "test:push-log") records `requestPermission` with the event it
 * was called in and whether the page had a user activation at that moment, `subscribe`
 * with its options, and `unsubscribe`.
 */
function stubNotifications(options) {
  const SUBSCRIPTION = 'test:push-subscription';
  const PERMISSION = 'test:push-permission';
  const SEEDED = 'test:push-seeded';
  const LOG = 'test:push-log';
  const read = (key, fallback) => {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const log = (entry) => write(LOG, [...read(LOG, []), entry]);
  const toBase64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromBase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (character) => character.charCodeAt(0));

  if (localStorage.getItem(SEEDED) === null) {
    localStorage.setItem(SEEDED, '1');
    write(PERMISSION, options.permission);
    if (options.subscribed) write(SUBSCRIPTION, options.subscribed);
  }
  let permission = read(PERMISSION, options.permission);

  const subscriptionFrom = ({ json, key }) => ({
    endpoint: json.endpoint,
    expirationTime: null,
    options: { userVisibleOnly: true, applicationServerKey: key ? fromBase64url(key).buffer : null },
    toJSON: () => json,
    async unsubscribe() {
      log({ call: 'unsubscribe', endpoint: json.endpoint });
      localStorage.removeItem(SUBSCRIPTION);
      return true;
    },
  });

  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => permission });
  Notification.requestPermission = function requestPermission(callback) {
    log({ call: 'requestPermission', during: window.event?.type ?? null, activation: navigator.userActivation?.isActive ?? null });
    // A browser asks only while nothing has been decided; otherwise it answers at once.
    if (permission === 'default') permission = options.answer;
    write(PERMISSION, permission);
    callback?.(permission);
    return Promise.resolve(permission);
  };
  PushManager.prototype.getSubscription = async function getSubscription() {
    const stored = read(SUBSCRIPTION, null);
    return stored ? subscriptionFrom(stored) : null;
  };
  PushManager.prototype.subscribe = async function subscribe(subscribeOptions = {}) {
    const key = toBase64url(subscribeOptions.applicationServerKey);
    log({ call: 'subscribe', userVisibleOnly: subscribeOptions.userVisibleOnly === true, key });
    if (permission !== 'granted') throw new DOMException('Registration failed - permission denied', 'NotAllowedError');
    if (!options.subscription) throw new DOMException('Registration failed - push service error', 'AbortError');
    const stored = { json: options.subscription, key };
    write(SUBSCRIPTION, stored);
    return subscriptionFrom(stored);
  };
  if (options.noPush) delete window.PushManager;
}

/** Runs in the page before the app: the page is the app on the Home Screen (iOS's flag and the display mode). */
function runFromHomeScreen() {
  Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true });
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => (/display-mode:\s*standalone/.test(query)
    ? { matches: true, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }
    : matchMedia(query));
}

/**
 * Opens the site as a particular device:
 *
 * - `userAgent` and `touchPoints`: what the browser says about itself;
 * - `notifications`: the options of stubNotifications;
 * - `standalone`: the app run from the Home Screen; `insetTop`: the status bar's height;
 * - `member`: signed in as that member;
 * - `photoAnswered` (true unless said otherwise): the photo question was answered before;
 * - `asked`: the reminders question was asked before, of `member` on this device in that state.
 */
async function openDevice({
  viewport = PHONE, userAgent = UA.android, touchPoints = 0, notifications = {}, standalone = false, insetTop = 0,
  member = null, photoAnswered = true, asked = null, baseUrl = BASE_URL, on = browser,
} = {}) {
  const site = await openSite(on, { now: NOW, viewport, baseUrl });
  const cdp = await site.context.newCDPSession(site.page);
  await cdp.send('Emulation.setUserAgentOverride', { userAgent });
  if (touchPoints) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: touchPoints });
  if (insetTop) await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: insetTop, bottom: 34, left: 0, right: 0 } });
  await site.context.addInitScript(stubNotifications, { permission: 'default', answer: 'granted', subscription: null, subscribed: null, noPush: false, ...notifications });
  if (standalone) await site.context.addInitScript(runFromHomeScreen);
  if (photoAnswered) await answerPhotoPromptBeforehand(site.context);
  if (member) await adoptSession(site.context, member, baseUrl);
  if (asked) {
    await site.context.addInitScript(([key, value]) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }, [`df:push-prompt:${member.id}`, asked]);
  }
  return site;
}

// ---------------------------------------------------------------- reading the page

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const sheet = (page) => page.locator('dialog.reminders-sheet[open]');
const photoQuestion = (page) => page.locator('dialog.prompt-sheet[open]');
const toast = (page, text) => page.locator('#toasts .toast', { hasText: text });
const row = (page) => page.locator('.reminders-row');
const rowButton = (page, name) => row(page).getByRole('button', { name, exact: true });

/** What the reminders sheet says and offers, once it is open. */
async function readSheet(page) {
  const open = sheet(page);
  await open.waitFor();
  return {
    title: flat(await open.locator('#reminders-title').textContent()),
    text: flat(await open.locator('#reminders-text').textContent()),
    steps: (await open.locator('.steps > li .step-text').allInnerTexts()).map(flat),
    buttons: (await open.getByRole('button').allTextContents()).map(flat),
  };
}

/** Opens Account settings on My December. */
async function openAccount(site) {
  await site.goto('/#me');
  await site.page.getByRole('button', { name: 'Account settings' }).click();
  await site.page.locator('#account-panel:not([hidden])').waitFor();
}

/** What the Reminders row says and offers, once it knows. */
async function readRow(page) {
  await page.waitForFunction(() => {
    const state = document.querySelector('.reminders-row .setting-state');
    return state !== null && !['', 'Checking…'].includes(state.textContent.trim());
  });
  const state = row(page).locator('.setting-state');
  return {
    state: flat(await state.textContent()),
    tone: await state.getAttribute('data-tone'),
    buttons: (await row(page).locator('.setting-actions button:visible').allTextContents()).map(flat),
    hint: flat(await row(page).locator('.hint').textContent()),
  };
}

const pushLog = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('test:push-log') ?? '[]'));
const asked = (page, member) => page.evaluate((id) => localStorage.getItem(`df:push-prompt:${id}`), member.id);
const syncRecord = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('df:push-sync')));

/** The requests about this device's notifications, and signing out, in the order the page sent them. */
function recordRequests(page) {
  const sent = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/me/push') && path !== '/api/logout') return;
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postData();
    }
    sent.push({ method: request.method(), path, body });
  });
  return sent;
}

const isRequest = (method, path) => (response) => response.request().method() === method && new URL(response.url()).pathname === path;

/** How many devices the server has notifications on for `member`. */
async function devicesOf(member) {
  const overview = expectOk(await admin.get('/api/admin/overview', { now: NOW }));
  return overview.users.find((user) => user.id === member.id).push_devices;
}

/** A subscription the browser holds already, made with the server's key. */
const heldSubscription = (device) => ({ json: device.subscription, key: TEST_VAPID_PUBLIC_KEY });

/** Waits for every animation in the sheet (it slides in) to finish. */
const settled = (locator) => locator.evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)));

// ---------------------------------------------------------------- what a device can do

describe('what a device can do about notifications', () => {
  const FULL = { serviceWorker: true, pushManager: true, notification: true };
  // Safari on an iPhone has the Push API only in the app added to the Home Screen.
  const IOS_BROWSER = { serviceWorker: true, pushManager: false, notification: false };

  test('tells an iPhone and an iPad from what the browser says, an iPad that calls itself a Mac included', () => {
    assert.equal(appleDevice(UA.iPhone, 5), 'iPhone');
    assert.equal(appleDevice(UA.instagram, 5), 'iPhone');
    assert.equal(appleDevice(UA.iPad, 5), 'iPad');
    assert.equal(appleDevice(UA.mac, 5), 'iPad', 'a "Mac" with a touch screen');
    assert.equal(appleDevice(UA.mac, 0), null, 'a Mac');
    assert.equal(appleDevice(UA.android, 5), null);
    assert.equal(appleDevice(UA.desktopChrome, 0), null);
  });

  test('reads the iOS version from a phone, from an iPad asking for desktop sites, and from iOS 26', () => {
    assert.deepEqual(iosVersion(UA.iPhone), [17, 4]);
    assert.deepEqual(iosVersion(UA.iPad), [17, 4]);
    assert.deepEqual(iosVersion(UA.mac), [17, 4]);
    assert.deepEqual(iosVersion(UA.iPhoneOld), [16, 0]);
    assert.deepEqual(iosVersion(UA.iPhone26), [18, 6]);
    assert.equal(iosVersion(UA.android), null);
  });

  test("tells another app's built-in browser from Safari and from browsers of their own", () => {
    for (const userAgent of [UA.instagram, UA.facebook, UA.linkedIn, UA.webView]) assert.equal(isInAppBrowser(userAgent), true, userAgent);
    for (const userAgent of [UA.iPhone, UA.iPhoneChrome, UA.iPhoneFirefox, UA.iPad, UA.iPhone26]) assert.equal(isInAppBrowser(userAgent), false, userAgent);
  });

  test('decides the state of every kind of device', () => {
    const cases = [
      ['an Android phone', { userAgent: UA.android, ...FULL }, 'ready'],
      ['an Android phone with them on', { userAgent: UA.android, ...FULL, permission: 'granted' }, 'ready'],
      ['an Android phone that blocked them', { userAgent: UA.android, ...FULL, permission: 'denied' }, 'denied'],
      ['Chrome on a desktop', { userAgent: UA.desktopChrome, ...FULL }, 'ready'],
      ['Firefox on a desktop', { userAgent: UA.firefox, ...FULL }, 'ready'],
      ['Safari on a Mac', { userAgent: UA.mac, ...FULL }, 'ready'],
      ['a browser without the Push API', { userAgent: UA.desktopChrome, serviceWorker: true, notification: true }, 'unsupported'],
      ['a browser without service workers', { userAgent: UA.android, pushManager: true, notification: true }, 'unsupported'],
      ['an iPhone in Safari', { userAgent: UA.iPhone, ...IOS_BROWSER }, 'ios-home-screen'],
      ['an iPhone in Chrome', { userAgent: UA.iPhoneChrome, ...IOS_BROWSER }, 'ios-home-screen'],
      ['an iPhone in Firefox', { userAgent: UA.iPhoneFirefox, ...IOS_BROWSER }, 'ios-home-screen'],
      ['an iPhone on iOS 26 in Safari', { userAgent: UA.iPhone26, ...IOS_BROWSER }, 'ios-home-screen'],
      ['an iPhone in the app on its Home Screen', { userAgent: UA.iPhone, standalone: true, ...FULL }, 'ready'],
      ['the same, with them on', { userAgent: UA.iPhone, standalone: true, ...FULL, permission: 'granted' }, 'ready'],
      ['the same, blocked in Settings', { userAgent: UA.iPhone, standalone: true, ...FULL, permission: 'denied' }, 'denied'],
      ['the same, with Push switched off in Safari\'s settings', { userAgent: UA.iPhone, standalone: true, serviceWorker: true }, 'unsupported'],
      ['an iPhone on iOS 16.4 in the app on its Home Screen', { userAgent: UA.iPhone164, standalone: true, ...FULL }, 'ready'],
      ['an iPhone on iOS 16.3 in the app on its Home Screen', { userAgent: UA.iPhone163, standalone: true, ...FULL }, 'ios-too-old'],
      ['an iPhone on iOS 16.0 in Safari', { userAgent: UA.iPhoneOld, ...IOS_BROWSER }, 'ios-too-old'],
      ['an iPad in Safari', { userAgent: UA.iPad, ...IOS_BROWSER }, 'ios-home-screen'],
      ['an iPad asking for desktop sites', { userAgent: UA.mac, maxTouchPoints: 5, ...IOS_BROWSER }, 'ios-home-screen'],
      ['the same in the app on its Home Screen', { userAgent: UA.mac, maxTouchPoints: 5, standalone: true, ...FULL }, 'ready'],
      ['Instagram on an iPhone', { userAgent: UA.instagram, ...IOS_BROWSER }, 'ios-in-app'],
      ['Facebook on an iPhone', { userAgent: UA.facebook, ...IOS_BROWSER }, 'ios-in-app'],
      ['LinkedIn on an iPhone', { userAgent: UA.linkedIn, ...IOS_BROWSER }, 'ios-in-app'],
      ["another app's plain web view", { userAgent: UA.webView, ...IOS_BROWSER }, 'ios-in-app'],
    ];
    for (const [label, device, expected] of cases) assert.equal(deviceState(device), expected, label);
  });

  test('knows where the setting that allows them lives', () => {
    assert.equal(settingsPlatform(UA.iPhone, 5), 'ios');
    assert.equal(settingsPlatform(UA.mac, 5), 'ios');
    assert.equal(settingsPlatform(UA.android, 5), 'android');
    assert.equal(settingsPlatform(UA.desktopChrome, 0), 'desktop');
    assert.equal(settingsPlatform(UA.mac, 0), 'desktop');
  });

  test('asks only where something can be done', () => {
    assert.deepEqual([...PROMPTABLE_STATES].sort(), ['ios-home-screen', 'ios-in-app', 'ready']);
  });

  test('writes a reminder time the way people read it, in plain characters', () => {
    assert.equal(clockTime('19:00'), '7:00 PM');
    assert.equal(clockTime('00:05'), '12:05 AM');
    assert.equal(clockTime('09:15'), '9:15 AM');
    assert.equal(clockTime('12:30'), '12:30 PM');
    assert.match(clockTime('23:59'), /^11:59 PM$/);
  });
});

// ---------------------------------------------------------------- the service worker, in a sandbox

describe('the service worker, in a sandbox', () => {
  const SOURCE = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
  const ORIGIN = 'https://finisher.test';
  /** Values made in the sandbox, as plain values of this realm. */
  const plain = (value) => JSON.parse(JSON.stringify(value));

  /** A window of the site: `{ url, calls, focus(), navigate(url), postMessage(message) }`. */
  function windowAt(path, { navigateFails = false } = {}) {
    const client = {
      url: `${ORIGIN}${path}`,
      calls: [],
      async focus() {
        client.calls.push(['focus']);
        return client;
      },
      async navigate(url) {
        client.calls.push(['navigate', url]);
        if (navigateFails) throw new TypeError('This client is not controlled by the service worker.');
        client.url = url;
        return client;
      },
      postMessage(message) {
        client.calls.push(['postMessage', plain(message)]);
      },
    };
    return client;
  }

  /** Loads sw.js with a stand-in `self`. Returns its listeners, what it did, and `dispatch(type, fields)`. */
  function loadWorker({ windows = [], state = { push: { enabled: true, public_key: TEST_VAPID_PUBLIC_KEY } }, subscription = null, offline = false } = {}) {
    const listeners = new Map();
    const did = { shown: [], opened: [], fetched: [], subscribed: [], matched: [], skipWaiting: 0, claimed: 0 };
    const self = {
      location: { origin: ORIGIN },
      addEventListener(type, listener) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      skipWaiting() {
        did.skipWaiting += 1;
        return Promise.resolve();
      },
      registration: {
        async showNotification(title, options) {
          did.shown.push(plain({ title, options }));
        },
        pushManager: {
          async subscribe(options) {
            did.subscribed.push({ userVisibleOnly: options.userVisibleOnly, key: Buffer.from(new Uint8Array(options.applicationServerKey)).toString('base64url') });
            if (!subscription) throw new Error('The push service refused.');
            return subscription;
          },
        },
      },
      clients: {
        async matchAll(options) {
          did.matched.push(plain(options));
          return windows;
        },
        async openWindow(url) {
          did.opened.push(url);
          return null;
        },
        async claim() {
          did.claimed += 1;
        },
      },
    };
    const fetch = async (url, init = {}) => {
      did.fetched.push({ url, method: init.method ?? 'GET', body: init.body === undefined ? null : JSON.parse(init.body) });
      if (offline) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => state };
    };
    vm.runInNewContext(SOURCE, { self, fetch, atob, URL }, { filename: 'public/sw.js' });

    async function dispatch(type, fields = {}) {
      const waiting = [];
      const event = { ...fields, waitUntil: (promise) => waiting.push(promise) };
      for (const listener of listeners.get(type) ?? []) listener(event);
      await Promise.all(waiting);
      return event;
    }
    return { listeners, did, dispatch };
  }

  const pushOf = (payload) => ({ data: { json: () => payload } });
  const tapOn = (url) => {
    const notification = { data: { url }, closed: false, close() { notification.closed = true; } };
    return { notification };
  };
  const newSubscription = (endpoint) => ({
    endpoint,
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'BPublicKeyOfTheDevice', auth: 'AuthSecret' } }),
  });

  test('handles installing, taking over, pushes, taps and renewed subscriptions, and has no fetch handler', async () => {
    const { listeners, did, dispatch } = loadWorker();
    assert.deepEqual([...listeners.keys()].sort(), ['activate', 'install', 'notificationclick', 'push', 'pushsubscriptionchange']);
    assert.equal(listeners.has('fetch'), false, 'every page and file comes from the network');
    assert.doesNotMatch(SOURCE, /\bcaches\s*\./, 'nothing is cached (the Cache API is not used)');
    await dispatch('install');
    assert.equal(did.skipWaiting, 1, 'a new version does not wait for old pages to close');
    await dispatch('activate');
    assert.equal(did.claimed, 1, 'and takes over the open pages');
  });

  test('shows every push as a notification with the icon, the badge, the tag and where it leads', async () => {
    const { did, dispatch } = loadWorker();
    await dispatch('push', pushOf({ title: 'December Finisher', body: "Ada, you haven't checked in today.", url: '/#today', tag: 'auto-3' }));
    assert.deepEqual(did.shown, [{
      title: 'December Finisher',
      options: {
        body: "Ada, you haven't checked in today.",
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: { url: '/#today' },
        tag: 'auto-3',
        renotify: true,
      },
    }]);
  });

  test('always shows something, also for a push without words or with words it cannot read', async () => {
    const fallback = { title: 'December Finisher', options: { body: "Open the app to see what's new.", icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', data: { url: '/' } } };
    const unreadable = { data: { json: () => { throw new SyntaxError('Unexpected token'); } } };
    for (const [label, event] of [
      ['no data', { data: null }],
      ['data that is not JSON', unreadable],
      ['JSON that is not an object', pushOf('Hello')],
      ['an empty object', pushOf({})],
      ['blank words', pushOf({ title: '  ', body: '', tag: ' ' })],
      ['words of the wrong kind', pushOf({ title: 42, body: ['x'], url: 7, tag: {} })],
    ]) {
      const { did, dispatch } = loadWorker();
      await dispatch('push', event);
      assert.deepEqual(did.shown, [fallback], label);
    }
    const { did, dispatch } = loadWorker();
    await dispatch('push', pushOf({ title: 'Only a title' }));
    assert.equal(did.shown[0].title, 'Only a title');
    assert.equal(did.shown[0].options.body, '', 'a title alone is enough');
  });

  test('leads only to pages of this site', async () => {
    for (const [url, expected] of [
      ['/#today', '/#today'],
      ['/?from=push#me', '/?from=push#me'],
      [`${ORIGIN}/#rules`, '/#rules'],
      ['https://elsewhere.example/#today', '/'],
      ['//elsewhere.example/phish', '/'],
      ['javascript:alert(1)', '/'],
      ['', '/'],
    ]) {
      const { did, dispatch } = loadWorker();
      await dispatch('push', pushOf({ title: 'T', body: 'B', url }));
      assert.equal(did.shown[0].options.data.url, expected, url);
    }
  });

  test('a tap brings the open app to the front and sends it where the notification points', async () => {
    const app = windowAt('/#board');
    const { did, dispatch } = loadWorker({ windows: [app] });
    const event = tapOn('/#today');
    await dispatch('notificationclick', event);
    assert.equal(event.notification.closed, true, 'the notification goes away');
    assert.deepEqual(did.matched, [{ type: 'window', includeUncontrolled: true }]);
    assert.deepEqual(app.calls, [['focus'], ['navigate', `${ORIGIN}/#today`]]);
    assert.deepEqual(did.opened, []);
  });

  test('a tap opens the app when no window of it is open; the organizer panel is never used for it', async () => {
    for (const windows of [[], [windowAt('/admin/#notifications')]]) {
      const { did, dispatch } = loadWorker({ windows });
      await dispatch('notificationclick', tapOn('/#today'));
      assert.deepEqual(did.opened, [`${ORIGIN}/#today`]);
      for (const panel of windows) assert.deepEqual(panel.calls, [], 'the panel is left alone');
    }
    const panel = windowAt('/admin/');
    const app = windowAt('/#rules');
    const { did, dispatch } = loadWorker({ windows: [panel, app] });
    await dispatch('notificationclick', tapOn('/'));
    assert.deepEqual(app.calls, [['focus'], ['navigate', `${ORIGIN}/`]]);
    assert.deepEqual(panel.calls, []);
    assert.deepEqual(did.opened, []);
  });

  test('a tap on a window already where it points only brings it to the front; one it cannot move is asked to move itself', async () => {
    const there = windowAt('/#today');
    const first = loadWorker({ windows: [there] });
    await first.dispatch('notificationclick', tapOn('/#today'));
    assert.deepEqual(there.calls, [['focus']]);

    const uncontrolled = windowAt('/#board', { navigateFails: true });
    const second = loadWorker({ windows: [uncontrolled] });
    await second.dispatch('notificationclick', tapOn('/#today'));
    assert.deepEqual(uncontrolled.calls, [
      ['focus'],
      ['navigate', `${ORIGIN}/#today`],
      ['postMessage', { type: 'open', url: `${ORIGIN}/#today` }],
    ]);

    // A notification that says nowhere opens the home page.
    const board = windowAt('/#board');
    const nowhere = loadWorker({ windows: [board] });
    await nowhere.dispatch('notificationclick', { notification: { data: undefined, close() {} } });
    assert.deepEqual(board.calls, [['focus'], ['navigate', `${ORIGIN}/`]]);
  });

  test('a subscription the browser renewed is sent to the server in place of the old one', async () => {
    const renewed = newSubscription('https://fcm.googleapis.com/fcm/send/renewed');
    const { did, dispatch } = loadWorker();
    await dispatch('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/old' }, newSubscription: renewed });
    assert.deepEqual(did.fetched, [
      { url: '/api/me/push', method: 'PUT', body: renewed.toJSON() },
      { url: '/api/me/push', method: 'DELETE', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/old' } },
    ]);
    assert.deepEqual(did.subscribed, []);
  });

  test('a subscription the browser dropped is made again, with the old key or else the server\'s', async () => {
    const remade = newSubscription('https://fcm.googleapis.com/fcm/send/remade');
    const oldKey = Uint8Array.from(Buffer.from(TEST_VAPID_PUBLIC_KEY, 'base64url'));
    const withOldKey = loadWorker({ subscription: remade });
    await withOldKey.dispatch('pushsubscriptionchange', {
      oldSubscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/old', options: { applicationServerKey: oldKey.buffer } },
      newSubscription: null,
    });
    assert.deepEqual(withOldKey.did.subscribed, [{ userVisibleOnly: true, key: TEST_VAPID_PUBLIC_KEY }]);
    assert.deepEqual(withOldKey.did.fetched.map(({ method, body }) => [method, body]), [
      ['PUT', remade.toJSON()],
      ['DELETE', { endpoint: 'https://fcm.googleapis.com/fcm/send/old' }],
    ]);

    const withServerKey = loadWorker({ subscription: remade });
    await withServerKey.dispatch('pushsubscriptionchange', {});
    assert.deepEqual(withServerKey.did.fetched.map(({ url, method }) => [url, method]), [['/api/state', 'GET'], ['/api/me/push', 'PUT']]);
    assert.deepEqual(withServerKey.did.subscribed, [{ userVisibleOnly: true, key: TEST_VAPID_PUBLIC_KEY }]);
  });

  test('renewing is best effort: push switched off, the browser refusing or no network end it quietly', async () => {
    const switchedOff = loadWorker({ state: { push: { enabled: false, public_key: null } }, subscription: newSubscription('https://x.test/1') });
    await switchedOff.dispatch('pushsubscriptionchange', {});
    assert.deepEqual(switchedOff.did.subscribed, []);
    assert.deepEqual(switchedOff.did.fetched.map(({ url }) => url), ['/api/state']);

    const refused = loadWorker({ subscription: null });
    await refused.dispatch('pushsubscriptionchange', {});
    assert.equal(refused.did.subscribed.length, 1);
    assert.deepEqual(refused.did.fetched.map(({ url }) => url), ['/api/state'], 'nothing is sent after a refusal');

    const offline = loadWorker({ offline: true });
    await offline.dispatch('pushsubscriptionchange', { newSubscription: newSubscription('https://x.test/2') });
    assert.equal(offline.did.fetched.length, 1);
  });
});

// ---------------------------------------------------------------- the files of an app

describe('the site as an app on the Home Screen', () => {
  test('has a manifest, icons and a monochrome badge, and serves the service worker uncached', async () => {
    const manifestResponse = await fetch(`${BASE_URL}/manifest.webmanifest`);
    assert.equal(manifestResponse.status, 200);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.id, '/');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.short_name, 'Finisher');
    for (const size of ['192x192', '512x512']) {
      const icon = manifest.icons.find((candidate) => candidate.sizes === size && candidate.type === 'image/png');
      assert.ok(icon, `a ${size} icon`);
      const response = await fetch(`${BASE_URL}${icon.src}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), 'image/png');
    }

    const page = await (await fetch(`${BASE_URL}/`)).text();
    const appTitle = /<meta name="apple-mobile-web-app-title" content="([^"]+)">/.exec(page)?.[1];
    assert.equal(appTitle, manifest.short_name, 'the name under the icon is the one in Settings > Notifications');
    assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(page, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png">/);
    assert.match(page, /viewport-fit=cover/, 'the page can reach under the status bar, and clears it itself');

    const worker = await fetch(`${BASE_URL}/sw.js`);
    assert.equal(worker.status, 200);
    assert.match(worker.headers.get('Content-Type'), /^(text|application)\/javascript\b/);
    assert.equal(worker.headers.get('Cache-Control'), 'no-cache');

    const badge = await fetch(`${BASE_URL}/icons/badge-96.png`);
    assert.equal(badge.status, 200);
    assert.equal(badge.headers.get('Content-Type'), 'image/png');
    const png = Buffer.from(await badge.arrayBuffer());
    assert.equal(png.readUInt32BE(16), 96, 'width');
    assert.equal(png.readUInt32BE(20), 96, 'height');
    assert.equal(png[25], 6, 'with transparency (RGBA), which is all Android draws of it');
  });
});

// ---------------------------------------------------------------- turning reminders on

describe('turning reminders on from the one-time question', () => {
  test('one tap asks the browser, subscribes with the server\'s key, tells the server, and the test notification arrives', async () => {
    const member = await joinByApi({ name: 'Tara Tapper', now: JOINED });
    const device = push.newDevice();
    const site = await openDevice({ member, notifications: { subscription: device.subscription } });
    const { page } = site;
    const sent = recordRequests(page);
    await site.goto('/#today');

    assert.deepEqual(await readSheet(page), { title: 'Turn on reminders?', text: REMINDER_LINE, steps: [], buttons: ['Turn on reminders', 'Not now'] });
    assert.equal(await page.evaluate(() => document.querySelector('dialog.reminders-sheet').contains(document.activeElement)), true, 'focus moves in');
    assert.equal(await hasNoSidewaysScroll(page), true);
    assert.equal(await asked(page, member), 'ready', 'remembered the moment it shows');
    assert.deepEqual(await pushLog(page), [], 'nothing is asked of the browser before the tap');
    assert.deepEqual(sent, []);

    const tested = page.waitForResponse(isRequest('POST', '/api/me/push/test'));
    await sheet(page).getByRole('button', { name: 'Turn on reminders' }).click();
    await toast(page, 'Reminders are on.').waitFor();
    await sheet(page).waitFor({ state: 'detached' });
    assert.equal((await tested).status(), 200);

    // The permission was asked for inside the tap itself (during the click, before
    // anything was awaited, with the page's user activation), then the browser subscribed.
    assert.deepEqual(await pushLog(page), [
      { call: 'requestPermission', during: 'click', activation: true },
      { call: 'subscribe', userVisibleOnly: true, key: TEST_VAPID_PUBLIC_KEY },
    ]);
    // Then the server got the subscription, and then sent the test notification to it.
    assert.deepEqual(sent, [
      { method: 'PUT', path: '/api/me/push', body: device.subscription },
      { method: 'POST', path: '/api/me/push/test', body: { endpoint: device.endpoint } },
    ]);
    assert.equal(await devicesOf(member), 1);
    // What the phone shows, decrypted by the stand-in push service.
    assert.deepEqual(push.notifications(device), [{ title: siteTitle, body: TEST_BODY, url: '/', tag: 'test' }]);
    assert.deepEqual(push.received({ device }).flatMap((received) => received.problems), []);

    const record = await syncRecord(page);
    assert.deepEqual({ member: record.member, endpoint: record.endpoint }, { member: member.id, endpoint: device.endpoint });

    await openAccount(site);
    assert.deepEqual(await readRow(page), { state: 'On', tone: 'on', buttons: ['Turn off', 'Send a test notification'], hint: REMINDER_ON_LINE });
    site.watch.assertClean();
    await site.context.close();
  });

  test('the same in the app on an iPhone\'s Home Screen, which the home page points to when signed out', async () => {
    const member = await joinByApi({ name: 'Hana Home', now: JOINED });
    const device = push.newDevice();
    const site = await openDevice({ userAgent: UA.iPhone, standalone: true, notifications: { subscription: device.subscription } });
    const { page } = site;
    await site.goto('/');
    const note = page.locator('.cta-note');
    assert.equal(flat(await note.textContent()), 'Sign in to finish setting up reminders.');
    await note.getByRole('link', { name: 'Sign in' }).click();
    await page.locator('#signin-email').fill(member.email);
    await page.locator('#signin-pin').fill(member.pin);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/#today$/);

    // Signing in is how someone arrives in the app they have just added: it asks then.
    assert.equal((await readSheet(page)).title, 'Turn on reminders?');
    await sheet(page).getByRole('button', { name: 'Turn on reminders' }).click();
    await toast(page, 'Reminders are on.').waitFor();
    assert.deepEqual(push.notifications(device), [{ title: siteTitle, body: TEST_BODY, url: '/', tag: 'test' }]);
    assert.deepEqual((await pushLog(page)).map(({ call }) => call), ['requestPermission', 'subscribe']);

    await site.goto('/#board');
    assert.equal(await page.locator('.cta-note').count(), 0, 'nothing is left to do');
    site.watch.assertClean();
    await site.context.close();
  });

  test('a refusal turns the question into the steps for allowing them', async () => {
    const member = await joinByApi({ name: 'Rene Refuser', now: JOINED });
    const site = await openDevice({ member, notifications: { answer: 'denied', subscription: push.newDevice().subscription } });
    const { page } = site;
    const sent = recordRequests(page);
    await site.goto('/#today');
    await readSheet(page);
    await sheet(page).getByRole('button', { name: 'Turn on reminders' }).click();
    await page.locator('dialog.reminders-sheet[open] #reminders-title', { hasText: 'Notifications are blocked' }).waitFor();
    assert.deepEqual(await readSheet(page), {
      title: 'Notifications are blocked',
      text: 'This browser is set not to show notifications from this site. To get reminders, allow them:',
      steps: [
        'Tap the icon to the left of the address, then “Permissions”. In the app on your Home Screen: touch and hold its icon, then tap “App info”.',
        'Allow “Notifications”.',
        'Come back here and turn reminders on.',
      ],
      buttons: ['Got it'],
    });
    assert.deepEqual((await pushLog(page)).map(({ call }) => call), ['requestPermission'], 'no subscription without the permission');
    assert.deepEqual(sent, []);
    await sheet(page).getByRole('button', { name: 'Got it' }).click();
    await sheet(page).waitFor({ state: 'detached' });
    site.watch.assertClean();
    await site.context.close();
  });

  test('closing the browser\'s question without an answer leaves the question open with a way to try again', async () => {
    const member = await joinByApi({ name: 'Dora Dismiss', now: JOINED });
    const site = await openDevice({ member, notifications: { answer: 'default', subscription: push.newDevice().subscription } });
    const { page } = site;
    await site.goto('/#today');
    await readSheet(page);
    await sheet(page).getByRole('button', { name: 'Turn on reminders' }).click();
    const notice = sheet(page).locator('[role="alert"]:not([hidden])');
    await notice.waitFor();
    assert.equal(flat(await notice.textContent()), 'Notifications weren\'t turned on. Tap “Turn on reminders” to try again.');
    assert.equal(await sheet(page).getByRole('button', { name: 'Turn on reminders' }).isEnabled(), true);
    assert.deepEqual((await pushLog(page)).map(({ call }) => call), ['requestPermission']);
    await sheet(page).getByRole('button', { name: 'Not now' }).click();
    await sheet(page).waitFor({ state: 'detached' });
    assert.equal(await devicesOf(member), 0);
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- the question on each kind of device

describe('the one-time question on each kind of device', () => {
  test('an iPhone in Safari gets the steps for the Home Screen, and the app there still asks', async () => {
    const member = await joinByApi({ name: 'Iris Iphone', now: JOINED });
    const site = await openDevice({ member, userAgent: UA.iPhone, notifications: { subscription: push.newDevice().subscription } });
    const { page } = site;
    await site.goto('/#today');
    const view = await readSheet(page);
    assert.equal(view.title, 'Get reminders on your iPhone');
    assert.equal(view.text, 'On an iPhone they come to the app on your Home Screen. Set it up once:');
    assert.match(view.steps[0], /^Tap the Share button ?\. Don't see it\? Tap ••• first\.$/);
    assert.deepEqual(view.steps.slice(1), [
      'Choose “Add to Home Screen”, then “Add”.',
      'Open December Finisher from your Home Screen and sign in with your email and PIN.',
      'Tap “Turn on reminders”.',
    ]);
    assert.equal(await sheet(page).locator('.steps > li').first().locator('svg use').getAttribute('href'), '#i-share', 'the Share icon as Safari draws it');
    assert.equal(await sheet(page).locator('.step-no').first().getAttribute('aria-hidden'), 'true', 'the list numbers itself for a screen reader');
    assert.deepEqual(view.buttons, ['Got it']);
    await sheet(page).getByRole('button', { name: 'Got it' }).click();
    await sheet(page).waitFor({ state: 'detached' });
    assert.equal(await asked(page, member), 'ios-home-screen');
    assert.deepEqual(await pushLog(page), [], 'Safari is asked for nothing it cannot do');

    // Where Safari and the Home Screen app share storage, the steps do not stop the app asking.
    await site.context.addInitScript(runFromHomeScreen);
    await site.goto('/#today');
    assert.equal((await readSheet(page)).title, 'Turn on reminders?');
    assert.equal(await asked(page, member), 'ready');
    await sheet(page).getByRole('button', { name: 'Not now' }).click();
    site.watch.assertClean();
    await site.context.close();
  });

  test('an iPad that asks for desktop sites, and so calls itself a Mac, is told about its iPad', async () => {
    const member = await joinByApi({ name: 'Ivo Ipad', now: JOINED });
    const site = await openDevice({ member, viewport: DESKTOP, userAgent: UA.mac, touchPoints: 5 });
    await site.goto('/#today');
    const view = await readSheet(site.page);
    assert.equal(view.title, 'Get reminders on your iPad');
    assert.equal(view.text, 'On an iPad they come to the app on your Home Screen. Set it up once:');
    assert.equal(view.steps.length, 4);
    await sheet(site.page).getByRole('button', { name: 'Got it' }).click();
    site.watch.assertClean();
    await site.context.close();
  });

  test('the browser inside another app is sent to Safari, with the address to copy', async () => {
    const member = await joinByApi({ name: 'Inga Insta', now: JOINED });
    const site = await openDevice({ member, userAgent: UA.instagram });
    const { page } = site;
    await site.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
    await site.goto('/#today');
    assert.deepEqual(await readSheet(page), {
      title: 'Open this page in Safari',
      text: "Reminders need this page added to your Home Screen from Safari, and the browser inside this app can't do that.",
      steps: [],
      buttons: ['Copy link', 'Got it'],
    });
    assert.equal(await sheet(page).locator('.link-text').textContent(), new URL(BASE_URL).host);
    assert.equal(flat(await sheet(page).locator('.link-hint').textContent()), 'Copy the link, open Safari and paste it into the address bar.');
    await sheet(page).getByRole('button', { name: 'Copy link' }).click();
    await sheet(page).getByRole('button', { name: 'Copied' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${BASE_URL}/`);
    assert.equal(await sheet(page).locator('[aria-live="polite"]').textContent(), 'Link copied.', 'said to a screen reader too');
    await sheet(page).getByRole('button', { name: 'Got it' }).click();
    await sheet(page).waitFor({ state: 'detached' });
    assert.equal(await asked(page, member), 'ios-in-app');
    site.watch.assertClean();
    await site.context.close();
  });

  test('is not asked where nothing can be done, nor where they are on already: the photo question comes instead', async () => {
    const member = await joinByApi({ name: 'Nora Notasked', now: JOINED });
    const on = push.newDevice();
    expectOk(await member.client.put('/api/me/push', on.subscription, { now: NOW }));
    const cases = [
      ['an iPhone before iOS 16.4', { userAgent: UA.iPhoneOld }],
      ['a browser that has blocked notifications', { notifications: { permission: 'denied' } }],
      ['a browser without the Push API', { notifications: { noPush: true } }],
      ['a device with reminders on', { notifications: { permission: 'granted', subscribed: heldSubscription(on) } }],
    ];
    for (const [label, device] of cases) {
      const site = await openDevice({ member, photoAnswered: false, ...device });
      await site.goto('/#today');
      await photoQuestion(site.page).waitFor();
      assert.equal(await sheet(site.page).count(), 0, label);
      assert.equal(await asked(site.page, member), null, label);
      await photoQuestion(site.page).getByRole('button', { name: 'Not now' }).click();
      assert.deepEqual((await pushLog(site.page)).filter(({ call }) => call !== 'unsubscribe'), [], `${label}: the browser is asked for nothing`);
      site.watch.assertClean();
      await site.context.close();
    }
  });
});

// ---------------------------------------------------------------- when it is asked

describe('when the question is asked', () => {
  test('once per member on a device, remembered the moment it shows; the photo question waits for the next visit', async () => {
    const member = await joinByApi({ name: 'Una Once', now: JOINED });
    const other = await joinByApi({ name: 'Otto Other', now: JOINED });
    const site = await openDevice({ member, photoAnswered: false, notifications: { subscription: push.newDevice().subscription } });
    const { page } = site;
    await site.goto('/#today');
    await readSheet(page);
    assert.equal(await asked(page, member), 'ready');
    await sheet(page).getByRole('button', { name: 'Not now' }).click();
    await sheet(page).waitFor({ state: 'detached' });
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await photoQuestion(page).count(), 0, 'one question opens by itself per page load');

    await site.goto('/#today');
    await photoQuestion(page).waitFor();
    assert.equal(await sheet(page).count(), 0, 'not asked again');
    await photoQuestion(page).getByRole('button', { name: 'Not now' }).click();
    await site.goto('/#board');
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await page.locator('dialog[open]').count(), 0, 'both answered');

    // Someone else signing in on this device is asked for themselves; leaving without an answer counts.
    await adoptSession(site.context, other);
    await site.goto('/#today');
    await readSheet(page);
    assert.equal(await asked(page, other), 'ready');
    await site.goto('/#today');
    await photoQuestion(page).waitFor();
    assert.equal(await sheet(page).count(), 0);
    await photoQuestion(page).getByRole('button', { name: 'Not now' }).click();
    assert.deepEqual(await pushLog(page), []);
    site.watch.assertClean();
    await site.context.close();
  });

  test('is not asked in the page load in which someone joined, but is on their next visit', async () => {
    const site = await openDevice({ notifications: { subscription: push.newDevice().subscription } });
    const { page } = site;
    await site.goto('/#join');
    await page.locator('#join-name').fill('Jade Joiner');
    await page.locator('#join-email').fill('jade.joiner@example.com');
    await page.locator('#join-pin').fill(DEFAULT_PIN);
    await page.locator('#join-pin-confirm').fill(DEFAULT_PIN);
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.waitForURL(/#me$/);
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await sheet(page).count(), 0, 'My December is the welcome');
    await site.goto('/#today');
    assert.equal((await readSheet(page)).title, 'Turn on reminders?');
    await sheet(page).getByRole('button', { name: 'Not now' }).click();
    site.watch.assertClean();
    await site.context.close();
  });

  test('does not open over another sheet, and is asked next time', async () => {
    const member = await joinByApi({ name: 'Sheila Sheet', now: JOINED });
    const site = await openDevice({ member, notifications: { subscription: push.newDevice().subscription } });
    const { page } = site;
    await site.goto('/#board');
    // The profile opens without a tap or a key press, which would put the question off by themselves.
    await page.locator(`.board [data-user-id="${member.id}"]`).first().evaluate((entry) => entry.click());
    await page.locator('dialog.sheet[open] .cal').waitFor();
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await page.locator('dialog[open]').count(), 1, 'only the profile is open');
    assert.equal(await asked(page, member), null, 'not asked, so it can be asked next time');
    await page.keyboard.press('Escape');
    await site.goto('/#board');
    assert.equal((await readSheet(page)).title, 'Turn on reminders?');
    site.watch.assertClean();
    await site.context.close();
  });

  test('does not open while a check-in is being saved', async () => {
    const member = await joinByApi({ name: 'Sami Saver', now: JOINED });
    const site = await openDevice({ member, notifications: { subscription: push.newDevice().subscription } });
    const { page } = site;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/checkins/**', async (route) => {
      await held;
      await route.continue();
    });
    await site.goto('/#today');
    // A tick made without a tap or a key press (which would put the question off by itself), saved slowly.
    await page.locator('.view-today button.act').first().evaluate((button) => button.click());
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await sheet(page).count(), 0, 'the check-in comes first');
    assert.equal(await asked(page, member), null);
    release();
    await waitUntilSaved(page);
    await page.unroute('**/api/checkins/**');
    await site.goto('/#today');
    assert.equal((await readSheet(page)).title, 'Turn on reminders?', 'asked on the next visit');
    site.watch.assertClean();
    await site.context.close();
  });

  test('where the site has no notifications set up, nothing about reminders shows', async () => {
    assert.ok(UNCONFIGURED_URL, 'This test needs UNCONFIGURED_URL, a server without push keys. Run it with: npm run test:e2e');
    const client = new Client({ now: JOINED, baseUrl: UNCONFIGURED_URL });
    const me = expectOk(await client.post('/api/join', { name: 'Nell Nopush', email: 'nell.nopush@example.com', pin: DEFAULT_PIN }), 201);
    const member = { client, id: me.user.id };
    const site = await openDevice({ baseUrl: UNCONFIGURED_URL, userAgent: UA.iPhone, standalone: true, photoAnswered: false });
    const { page } = site;
    await site.goto('/');
    assert.equal(await page.locator('.view-board').count(), 1);
    assert.equal(await page.locator('.cta-note').count(), 0, 'nothing to finish setting up');
    await adoptSession(site.context, member, UNCONFIGURED_URL);
    await site.goto('/#today');
    await photoQuestion(page).waitFor();
    assert.equal(await sheet(page).count(), 0);
    await photoQuestion(page).getByRole('button', { name: 'Not now' }).click();
    await openAccount(site);
    assert.equal(await row(page).isHidden(), true, 'no Reminders row');
    assert.deepEqual(await pushLog(page), []);
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- the Reminders row

describe('the Reminders row in Account settings', () => {
  test('says what this device can do, on every kind of device', async () => {
    const member = await joinByApi({ name: 'Rowan Rows', now: JOINED });
    const cases = [
      ['a phone that can, with reminders off', { asked: 'ready' },
        { state: 'Off', tone: 'off', buttons: ['Turn on'], hint: REMINDER_LINE }],
      ['a phone with reminders on', { notifications: { permission: 'granted', subscribed: heldSubscription(push.newDevice()) } },
        { state: 'On', tone: 'on', buttons: ['Turn off', 'Send a test notification'], hint: REMINDER_ON_LINE }],
      ['an iPhone in Safari', { userAgent: UA.iPhone, asked: 'ios-home-screen' },
        { state: 'Off', tone: 'off', buttons: ['How to turn on'], hint: 'On an iPhone, reminders come to the app on your Home Screen.' }],
      ['an iPad asking for desktop sites', { viewport: DESKTOP, userAgent: UA.mac, touchPoints: 5, asked: 'ios-home-screen' },
        { state: 'Off', tone: 'off', buttons: ['How to turn on'], hint: 'On an iPad, reminders come to the app on your Home Screen.' }],
      ["another app's browser", { userAgent: UA.instagram, asked: 'ios-in-app' },
        { state: 'Off', tone: 'off', buttons: ['How to turn on'], hint: "Reminders can't be turned on in this app's browser. Open the page in Safari." }],
      ['a browser that blocked them', { viewport: DESKTOP, userAgent: UA.desktopChrome, notifications: { permission: 'denied' } },
        { state: 'Blocked', tone: 'blocked', buttons: ['How to allow'], hint: 'This browser is set not to show notifications from this site.' }],
      ['the app on an iPhone, blocked in Settings', { userAgent: UA.iPhone, standalone: true, notifications: { permission: 'denied' } },
        { state: 'Blocked', tone: 'blocked', buttons: ['How to allow'], hint: 'This iPhone is set not to show notifications from this app.' }],
      ['an iPhone before iOS 16.4', { userAgent: UA.iPhoneOld },
        { state: 'Not available', tone: 'off', buttons: [], hint: 'Reminders need iOS 16.4 or later. Update your iPhone in Settings > General > Software Update.' }],
      ['a browser without the Push API', { notifications: { noPush: true } },
        { state: 'Not available', tone: 'off', buttons: [], hint: "This browser can't show notifications from websites. Try Safari, Chrome, Edge or Firefox." }],
    ];
    for (const [label, device, expected] of cases) {
      const site = await openDevice({ member, ...device });
      await openAccount(site);
      assert.deepEqual(await readRow(site.page), expected, label);
      assert.equal(await site.page.getByRole('group', { name: 'Reminders on this device:' }).count(), 1, `${label}: the row is named`);
      assert.equal(await hasNoSidewaysScroll(site.page), true, label);
      site.watch.assertClean();
      await site.context.close();
    }
  });

  test('"How to turn on" and "How to allow" open the steps this device needs, and give focus back', async () => {
    const member = await joinByApi({ name: 'Hugo Howto', now: JOINED });
    const allowAgain = 'Come back here and turn reminders on.';
    const cases = [
      ['an iPhone in Safari', { userAgent: UA.iPhone, asked: 'ios-home-screen' }, 'How to turn on',
        { title: 'Get reminders on your iPhone', text: 'On an iPhone they come to the app on your Home Screen. Set it up once:', steps: 4 }],
      ["another app's browser", { userAgent: UA.instagram, asked: 'ios-in-app' }, 'How to turn on',
        { title: 'Open this page in Safari', steps: [] }],
      ['the app on an iPhone, blocked', { userAgent: UA.iPhone, standalone: true, notifications: { permission: 'denied' } }, 'How to allow',
        {
          title: 'Notifications are blocked',
          text: 'This iPhone is set not to show notifications from this app. To get reminders, allow them:',
          steps: ['Open Settings > Notifications > Finisher.', 'Turn on “Allow Notifications”.', allowAgain],
        }],
      ['an Android phone, blocked', { notifications: { permission: 'denied' } }, 'How to allow',
        {
          title: 'Notifications are blocked',
          text: 'This browser is set not to show notifications from this site. To get reminders, allow them:',
          steps: [
            'Tap the icon to the left of the address, then “Permissions”. In the app on your Home Screen: touch and hold its icon, then tap “App info”.',
            'Allow “Notifications”.',
            allowAgain,
          ],
        }],
      ['a desktop browser, blocked', { viewport: DESKTOP, userAgent: UA.desktopChrome, notifications: { permission: 'denied' } }, 'How to allow',
        {
          title: 'Notifications are blocked',
          text: 'This browser is set not to show notifications from this site. To get reminders, allow them:',
          steps: ['Click the icon to the left of the address.', 'Allow notifications for this site.', `Reload the page. ${allowAgain}`],
        }],
    ];
    for (const [label, device, action, expected] of cases) {
      const site = await openDevice({ member, ...device });
      const { page } = site;
      await openAccount(site);
      await readRow(page);
      await rowButton(page, action).click();
      const view = await readSheet(page);
      assert.equal(view.title, expected.title, label);
      if (expected.text) assert.equal(view.text, expected.text, label);
      if (typeof expected.steps === 'number') assert.equal(view.steps.length, expected.steps, label);
      else assert.deepEqual(view.steps, expected.steps, label);
      await sheet(page).getByRole('button', { name: 'Got it' }).click();
      await sheet(page).waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), action, `${label}: focus is back on the button`);
      assert.deepEqual(await pushLog(page), [], `${label}: nothing is asked of the browser`);
      site.watch.assertClean();
      await site.context.close();
    }
  });

  test('Turn on, Send a test notification and Turn off do what they say, in the browser and at the server', async () => {
    const member = await joinByApi({ name: 'Theo Toggle', now: JOINED });
    const device = push.newDevice();
    const site = await openDevice({ member, viewport: DESKTOP, userAgent: UA.desktopChrome, asked: 'ready', notifications: { subscription: device.subscription } });
    const { page } = site;
    const sent = recordRequests(page);
    await openAccount(site);
    assert.equal((await readRow(page)).state, 'Off');

    await rowButton(page, 'Turn on').click();
    await toast(page, 'Reminders are on.').waitFor();
    assert.deepEqual(await readRow(page), { state: 'On', tone: 'on', buttons: ['Turn off', 'Send a test notification'], hint: REMINDER_ON_LINE });
    assert.deepEqual(await pushLog(page), [
      { call: 'requestPermission', during: 'click', activation: true },
      { call: 'subscribe', userVisibleOnly: true, key: TEST_VAPID_PUBLIC_KEY },
    ]);
    assert.equal(await devicesOf(member), 1);
    assert.equal(push.notifications(device).length, 1);

    await rowButton(page, 'Send a test notification').click();
    await toast(page, 'Test notification sent. It should arrive in a moment.').waitFor();
    assert.deepEqual(push.notifications(device), [
      { title: siteTitle, body: TEST_BODY, url: '/', tag: 'test' },
      { title: siteTitle, body: TEST_BODY, url: '/', tag: 'test' },
    ]);

    await rowButton(page, 'Turn off').click();
    await toast(page, 'Reminders are off on this device.').waitFor();
    assert.deepEqual(await readRow(page), { state: 'Off', tone: 'off', buttons: ['Turn on'], hint: REMINDER_LINE });
    assert.deepEqual(sent, [
      { method: 'PUT', path: '/api/me/push', body: device.subscription },
      { method: 'POST', path: '/api/me/push/test', body: { endpoint: device.endpoint } },
      { method: 'POST', path: '/api/me/push/test', body: { endpoint: device.endpoint } },
      { method: 'DELETE', path: '/api/me/push', body: { endpoint: device.endpoint } },
    ]);
    assert.deepEqual((await pushLog(page)).at(-1), { call: 'unsubscribe', endpoint: device.endpoint });
    assert.equal(await devicesOf(member), 0);
    assert.equal(await syncRecord(page), null);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a refused permission shows how to allow it, and the row then says Blocked', async () => {
    const member = await joinByApi({ name: 'Bea Blocked', now: JOINED });
    const site = await openDevice({ member, asked: 'ready', notifications: { answer: 'denied', subscription: push.newDevice().subscription } });
    const { page } = site;
    await openAccount(site);
    await readRow(page);
    await rowButton(page, 'Turn on').click();
    assert.equal((await readSheet(page)).title, 'Notifications are blocked');
    await sheet(page).getByRole('button', { name: 'Got it' }).click();
    assert.deepEqual(await readRow(page), { state: 'Blocked', tone: 'blocked', buttons: ['How to allow'], hint: 'This browser is set not to show notifications from this site.' });
    assert.deepEqual((await pushLog(page)).map(({ call }) => call), ['requestPermission']);
    site.watch.assertClean();
    await site.context.close();
  });

  test('every way turning on can fail is told in plain words, and leaves nothing half done', async () => {
    const member = await joinByApi({ name: 'Fay Failing', now: JOINED });
    const alert = (page) => row(page).locator('[role="alert"]:not([hidden])');

    // Closed without an answer.
    let site = await openDevice({ member, asked: 'ready', notifications: { answer: 'default', subscription: push.newDevice().subscription } });
    await openAccount(site);
    await readRow(site.page);
    await rowButton(site.page, 'Turn on').click();
    await alert(site.page).waitFor();
    assert.equal(flat(await alert(site.page).textContent()), 'Notifications weren\'t turned on. Tap “Turn on” to try again.');
    assert.equal((await readRow(site.page)).state, 'Off');
    site.watch.assertClean();
    await site.context.close();

    // The browser cannot subscribe.
    site = await openDevice({ member, asked: 'ready', notifications: { subscription: null } });
    let sent = recordRequests(site.page);
    await openAccount(site);
    await readRow(site.page);
    await rowButton(site.page, 'Turn on').click();
    await alert(site.page).waitFor();
    assert.equal(flat(await alert(site.page).textContent()), "This browser couldn't turn on notifications. Please try again in a moment.");
    assert.deepEqual(sent, [], 'nothing is sent');
    assert.equal((await readRow(site.page)).state, 'Off');
    site.watch.assertClean();
    await site.context.close();

    // The server refuses the subscription: a push service it does not send to.
    const foreign = { ...push.newDevice().subscription, endpoint: 'https://push.example.net/send/abc' };
    site = await openDevice({ member, asked: 'ready', notifications: { subscription: foreign } });
    site.watch.expectFailure({ status: 400, method: 'PUT', path: '/api/me/push' });
    sent = recordRequests(site.page);
    await openAccount(site);
    await readRow(site.page);
    const refused = site.page.waitForResponse(isRequest('PUT', '/api/me/push'));
    await rowButton(site.page, 'Turn on').click();
    const { error } = await (await refused).json();
    await alert(site.page).waitFor();
    assert.equal(flat(await alert(site.page).textContent()), error.message);
    assert.deepEqual((await pushLog(site.page)).map(({ call }) => call), ['requestPermission', 'subscribe', 'unsubscribe'], 'the browser lets the subscription go');
    assert.deepEqual(sent.map(({ method, path }) => `${method} ${path}`), ['PUT /api/me/push'], 'no test notification');
    assert.equal((await readRow(site.page)).state, 'Off');
    assert.equal(await devicesOf(member), 0);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the test notification: a push service that fails says to try again; a device it has dropped turns off', async () => {
    const member = await joinByApi({ name: 'Gil Gone', now: JOINED });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription, { now: NOW }));
    const site = await openDevice({ member, notifications: { permission: 'granted', subscribed: heldSubscription(device) } });
    const { page } = site;
    const alert = row(page).locator('[role="alert"]:not([hidden])');
    await openAccount(site);
    assert.equal((await readRow(page)).state, 'On');

    push.respondWith(500, device);
    site.watch.expectFailure({ status: 502, method: 'POST', path: '/api/me/push/test' });
    await rowButton(page, 'Send a test notification').click();
    await alert.waitFor();
    assert.equal(flat(await alert.textContent()), "The notification service didn't take the test notification. Please try again in a moment.");
    assert.equal((await readRow(page)).state, 'On', 'still on: it may well work next time');

    push.respondWith(410, device);
    site.watch.expectFailure({ status: 410, method: 'POST', path: '/api/me/push/test' });
    await rowButton(page, 'Send a test notification').click();
    await page.locator('.reminders-row .setting-state', { hasText: 'Off' }).waitFor();
    assert.equal(flat(await alert.textContent()), 'This device stopped accepting notifications. Turn reminders off and on again.');
    assert.deepEqual(await readRow(page), { state: 'Off', tone: 'off', buttons: ['Turn on'], hint: REMINDER_LINE });
    assert.deepEqual((await pushLog(page)).at(-1), { call: 'unsubscribe', endpoint: device.endpoint });
    assert.equal(await devicesOf(member), 0, 'the server forgot it too');
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- signing out, and keeping the server in step

describe('signing out', () => {
  test('turns this device off first, at the server and in the browser', async () => {
    const member = await joinByApi({ name: 'Seb Signout', now: JOINED });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription, { now: NOW }));
    const site = await openDevice({ member, notifications: { permission: 'granted', subscribed: heldSubscription(device) } });
    const { page } = site;
    const sent = recordRequests(page);
    const synced = page.waitForResponse(isRequest('PUT', '/api/me/push'));
    await site.goto('/#me');
    await synced;
    await page.getByRole('button', { name: 'Sign out' }).click();
    await toast(page, 'You are signed out.').waitFor();
    assert.deepEqual(sent.slice(1), [
      { method: 'DELETE', path: '/api/me/push', body: { endpoint: device.endpoint } },
      { method: 'POST', path: '/api/logout', body: null },
    ]);
    assert.deepEqual((await pushLog(page)).at(-1), { call: 'unsubscribe', endpoint: device.endpoint });
    assert.equal(await devicesOf(member), 0);
    assert.equal(await syncRecord(page), null);
    site.watch.assertClean();
    await site.context.close();
  });

  test('on a device without reminders, only signs out', async () => {
    const member = await joinByApi({ name: 'Sol Signout', now: JOINED });
    const site = await openDevice({ member, asked: 'ready' });
    const sent = recordRequests(site.page);
    await site.goto('/#me');
    await site.page.getByRole('button', { name: 'Sign out' }).click();
    await toast(site.page, 'You are signed out.').waitFor();
    assert.deepEqual(sent, [{ method: 'POST', path: '/api/logout', body: null }]);
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('keeping the server in step', () => {
  test('a device with reminders on sends its subscription again once a day, and to whoever signs in on it', async () => {
    const first = await joinByApi({ name: 'Ruth Resync', now: JOINED });
    const second = await joinByApi({ name: 'Remy Resync', now: JOINED });
    const device = push.newDevice();
    const site = await openDevice({ member: first, notifications: { permission: 'granted', subscribed: heldSubscription(device) } });
    const { page } = site;
    const sent = recordRequests(page);
    const sync = async (path) => {
      const synced = page.waitForResponse(isRequest('PUT', '/api/me/push'));
      await site.goto(path);
      assert.equal((await synced).status(), 200);
    };

    await sync('/#board');
    assert.deepEqual(sent, [{ method: 'PUT', path: '/api/me/push', body: device.subscription }]);
    assert.equal(await devicesOf(first), 1);
    assert.deepEqual(await pushLog(page), [], 'without asking or subscribing anew');
    const record = await syncRecord(page);
    assert.deepEqual({ member: record.member, endpoint: record.endpoint }, { member: first.id, endpoint: device.endpoint });

    await site.goto('/#today');
    await page.waitForTimeout(1_500);
    assert.equal(sent.length, 1, 'not again on the same day');

    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('df:push-sync'));
      localStorage.setItem('df:push-sync', JSON.stringify({ ...stored, at: stored.at - 25 * 3_600_000 }));
    });
    await sync('/#today');
    assert.equal(sent.length, 2, 'again a day later');

    // Whoever signs in on a phone gets its notifications.
    await adoptSession(site.context, second);
    await sync('/#today');
    assert.equal(sent.length, 3);
    assert.equal(await devicesOf(first), 0);
    assert.equal(await devicesOf(second), 1);
    assert.equal((await syncRecord(page)).member, second.id);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a subscription made for keys the server no longer uses is replaced with a new one', async () => {
    const member = await joinByApi({ name: 'Kai Keys', now: JOINED });
    const old = push.newDevice();
    const renewed = push.newDevice();
    const site = await openDevice({
      member,
      notifications: { permission: 'granted', subscribed: { json: old.subscription, key: old.subscription.keys.p256dh }, subscription: renewed.subscription },
    });
    const { page } = site;
    const synced = page.waitForResponse(isRequest('PUT', '/api/me/push'));
    await site.goto('/#board');
    assert.deepEqual((await synced).request().postDataJSON(), renewed.subscription);
    assert.deepEqual(await pushLog(page), [
      { call: 'unsubscribe', endpoint: old.endpoint },
      { call: 'subscribe', userVisibleOnly: true, key: TEST_VAPID_PUBLIC_KEY },
    ]);
    assert.equal(await devicesOf(member), 1);
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- the app on the Home Screen

describe('the app on the Home Screen', () => {
  test('clears the status bar, also while the page scrolls; in the browser there is nothing to clear', async () => {
    const member = await joinByApi({ name: 'Stella Status', now: JOINED });
    for (const standalone of [true, false]) {
      const label = standalone ? 'from the Home Screen' : 'in Safari';
      const site = await openDevice({ userAgent: UA.iPhone, standalone, insetTop: STATUS_BAR, notifications: { subscription: push.newDevice().subscription } });
      const { page } = site;
      await site.goto('/#board');
      assert.equal(await page.locator('.cta-note').count(), standalone ? 1 : 0, `${label}: only the app has something left to set up`);

      await adoptSession(site.context, member);
      await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`df:push-prompt:${member.id}`, standalone ? 'ready' : 'ios-home-screen']);
      await site.goto('/#today');
      const clearance = standalone ? STATUS_BAR : 0;
      const measured = await page.evaluate(() => ({
        standalone: document.documentElement.classList.contains('is-standalone'),
        padding: getComputedStyle(document.body).paddingTop,
        strip: getComputedStyle(document.body, '::before').height,
        mainTop: document.querySelector('main').getBoundingClientRect().top,
      }));
      assert.equal(measured.standalone, standalone, label);
      assert.equal(measured.padding, `${clearance}px`, label);
      assert.equal(measured.strip, `${clearance}px`, `${label}: the status bar has the page's paper behind it`);
      assert.ok(measured.mainTop >= clearance, `${label}: the page starts below the status bar`);

      await page.evaluate(() => window.scrollTo(0, 600));
      await page.waitForFunction(() => window.scrollY > 0);
      const barTop = await page.locator('.today-bar').evaluate((bar) => bar.getBoundingClientRect().top);
      assert.equal(Math.round(barTop), clearance, `${label}: the day bar sticks just below the status bar`);
      assert.equal(await hasNoSidewaysScroll(page), true, label);
      site.watch.assertClean();
      await site.context.close();
    }
  });
});

// ---------------------------------------------------------------- every size

describe('every form of the reminders sheet fits every screen', () => {
  const SIZES = [['a small phone (320×568)', SMALL_PHONE], ['a phone (390×844)', PHONE], ['a desktop screen (1280×800)', DESKTOP]];
  let member;
  before(async () => {
    member = await joinByApi({ name: 'Fitz Fitting', now: JOINED });
  });

  /** The sheet is on the screen, nothing in it is wider than it, and each of its buttons can be reached and read. */
  async function assertFits(page, viewport, label) {
    const open = sheet(page);
    await settled(open);
    assert.equal(await hasNoSidewaysScroll(page), true, `${label}: no sideways scrolling`);
    const box = await open.boundingBox();
    assert.ok(box.x >= -0.5 && box.x + box.width <= viewport.width + 0.5, `${label}: no wider than the screen`);
    assert.ok(box.y >= -0.5 && box.y + box.height <= viewport.height + 0.5, `${label}: no taller than the screen`);
    assert.equal(await open.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth), true, `${label}: nothing in it sticks out`);
    for (const button of await open.getByRole('button').all()) {
      const name = flat(await button.textContent());
      assert.notEqual(name, '', `${label}: every button has a name`);
      await button.scrollIntoViewIfNeeded();
      const place = await button.boundingBox();
      assert.ok(place.x >= 0 && place.x + place.width <= viewport.width + 0.5 && place.y >= 0 && place.y + place.height <= viewport.height + 0.5,
        `${label}: "${name}" can be reached`);
    }
  }

  for (const [size, viewport] of SIZES) {
    test(`on ${size}`, async () => {
      const variants = [
        ['the question', { userAgent: viewport.width > 600 ? UA.desktopChrome : UA.android }, 'Turn on reminders?'],
        ['the steps for the Home Screen', { userAgent: viewport.width > 600 ? UA.mac : UA.iPhone, touchPoints: 5 }, null],
        ['the way to Safari', { userAgent: UA.instagram }, 'Open this page in Safari'],
        ['how to allow them', { userAgent: UA.iPhone, standalone: true, notifications: { permission: 'denied' } }, 'Notifications are blocked'],
      ];
      for (const [label, device, title] of variants) {
        const site = await openDevice({ member, viewport, ...device });
        const { page } = site;
        if (title === 'Notifications are blocked') {
          await openAccount(site);
          await readRow(page);
          await rowButton(page, 'How to allow').click();
        } else {
          await site.goto('/#today');
        }
        const view = await readSheet(page);
        if (title) assert.equal(view.title, title, label);
        else assert.match(view.title, /^Get reminders on your (iPhone|iPad)$/, label);
        await assertFits(page, viewport, `${label} on ${size}`);
        site.watch.assertClean();
        await site.context.close();
      }
    });
  }
});

// ---------------------------------------------------------------- the service worker in Chromium

describe('the service worker in Chromium', () => {
  // The headless shell the other tests use always says no to notifications; Chromium
  // itself can be given the permission, and takes pushes through its DevTools protocol.
  let chromiumBrowser;
  before(async () => {
    chromiumBrowser = await chromium.launch({ channel: 'chromium' });
  });
  after(() => chromiumBrowser?.close());

  /** The site with notifications allowed and the service worker running, and ways to push to it and see what it shows. */
  async function openWithWorker() {
    const site = await openSite(chromiumBrowser, { now: NOW });
    const { page, context } = site;
    await context.grantPermissions(['notifications'], { origin: BASE_URL });
    const cdp = await context.newCDPSession(page);
    const registrations = new Map();
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations: updated }) => {
      for (const registration of updated) registrations.set(registration.registrationId, registration);
    });
    await cdp.send('ServiceWorker.enable');
    await site.goto('/#board');
    const registration = await page.evaluate(async () => {
      const ready = await navigator.serviceWorker.ready;
      return { scope: ready.scope, updateViaCache: ready.updateViaCache, script: ready.active.scriptURL };
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    let registrationId = null;
    for (let attempt = 0; attempt < 50 && registrationId === null; attempt++) {
      registrationId = [...registrations.values()].find((candidate) => candidate.scopeURL === `${BASE_URL}/` && !candidate.isDeleted)?.registrationId ?? null;
      if (registrationId === null) await page.waitForTimeout(100);
    }
    assert.notEqual(registrationId, null, 'DevTools knows the registration');
    const deliver = (data) => cdp.send('ServiceWorker.deliverPushMessage', { origin: BASE_URL, registrationId, data });
    const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications())
      .map((note) => ({ title: note.title, body: note.body, tag: note.tag, data: note.data, icon: note.icon, badge: note.badge, renotify: note.renotify })));
    /** What is shown once `done(list)` holds (or after five seconds). */
    const shownOnce = async (done) => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const list = await shown();
        if (done(list)) return list;
        await page.waitForTimeout(100);
      }
      return shown();
    };
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    return { site, registration, deliver, shown, shownOnce, worker };
  }

  test('registers for the whole site, shows the reminder the server sent, and a tap opens the check-in', async () => {
    const member = await joinByApi({ name: 'Wren Worker', now: JOINED });
    const device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription, { now: NOW }));
    // The evening reminder, sent by the server through the stand-in push service, which decrypts it.
    const evening = at('2026-12-12', '19:05');
    expectOk(await new Client({ now: evening }).post('/api/test/tick', {}));
    const [reminder] = push.notifications(device);
    assert.equal(reminder.url, '/#today');
    assert.match(reminder.tag, /^auto-\d+$/);
    assert.match(reminder.body, /^Wren, you haven't checked in today\./);

    const { site, registration, deliver, shownOnce, worker } = await openWithWorker();
    assert.deepEqual(registration, { scope: `${BASE_URL}/`, updateViaCache: 'none', script: `${BASE_URL}/sw.js` });
    await deliver(JSON.stringify(reminder));
    assert.deepEqual(await shownOnce((list) => list.length > 0), [{
      title: reminder.title,
      body: reminder.body,
      tag: reminder.tag,
      data: { url: '/#today' },
      icon: `${BASE_URL}/icons/icon-192.png`,
      badge: `${BASE_URL}/icons/badge-96.png`,
      renotify: true,
    }]);

    // A tap (dispatched in the worker, as no person can tap here) sends the open page to the check-in.
    await worker.evaluate(async () => {
      const [notification] = await self.registration.getNotifications();
      self.dispatchEvent(new NotificationEvent('notificationclick', { notification }));
    });
    await site.page.waitForURL(`${BASE_URL}/#today`);
    assert.deepEqual(await shownOnce((list) => list.length === 0), [], 'the notification goes away');
    site.watch.assertClean();
    await site.context.close();
  });

  test('shows something for a push without words, and a newer push with the same tag replaces the older', async () => {
    const { site, deliver, shownOnce } = await openWithWorker();
    await deliver('');
    const [fallback] = await shownOnce((list) => list.length > 0);
    assert.deepEqual(fallback, {
      title: 'December Finisher', body: "Open the app to see what's new.", tag: '', data: { url: '/' },
      icon: `${BASE_URL}/icons/icon-192.png`, badge: `${BASE_URL}/icons/badge-96.png`, renotify: false,
    });

    await deliver(JSON.stringify({ title: siteTitle, body: 'First news', url: '/#board', tag: 'message-1' }));
    await deliver(JSON.stringify({ title: siteTitle, body: 'Newer news', url: 'https://elsewhere.example/', tag: 'message-1' }));
    const list = await shownOnce((shown) => shown.some((note) => note.body === 'Newer news'));
    const tagged = list.filter((note) => note.tag === 'message-1');
    assert.equal(tagged.length, 1, 'one notification per tag');
    assert.equal(tagged[0].body, 'Newer news');
    assert.deepEqual(tagged[0].data, { url: '/' }, 'only pages of this site are opened');
    site.watch.assertClean();
    await site.context.close();
  });
});
