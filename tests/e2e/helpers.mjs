// Shared plumbing for the end-to-end tests: a browser page that carries the test clock
// and records everything that goes wrong on it, plus helpers that put the challenge
// into a known state through the API.
//
// The tests drive a real Chromium against a real `wrangler dev` (see scripts/run-e2e.mjs).
// Playwright is not a dependency of the project; the runner makes a global install
// visible to `require`, which is why it is loaded that way here.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  ADMIN_PASSWORD, BASE_URL, CALENDAR, Client, adminClient, expectOk, restoreDefaults,
} from '../api/helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');

export { ADMIN_PASSWORD, BASE_URL, Client, expectOk };
export { CHECKINS_OPEN, KICKOFF, addMinutes, at, idsByTier } from '../api/helpers.js';

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 800 };
export const DEFAULT_PIN = '2468';

export function launchBrowser() {
  return chromium.launch();
}

function randomIp() {
  const octet = () => 1 + Math.floor(Math.random() * 254);
  return `10.${octet()}.${octet()}.${octet()}`;
}

/**
 * Everything a page reported that a healthy page would not: console errors and warnings,
 * script errors, failed requests, error answers, content-security-policy violations and
 * requests to other hosts. A test that provokes an error answer on purpose says so with
 * `expectFailure`; whatever is left over fails the test in `assertClean`.
 */
class PageWatch {
  #problems = [];
  #expected = [];
  #origin;

  constructor(origin) {
    this.#origin = origin;
  }

  attach(page) {
    page.on('console', (message) => {
      if (message.type() !== 'error' && message.type() !== 'warning') return;
      this.#problems.push({ kind: 'console', text: message.text(), url: message.location().url });
    });
    page.on('pageerror', (error) => this.#problems.push({ kind: 'script error', text: error.message }));
    page.on('requestfailed', (request) => {
      this.#problems.push({ kind: 'failed request', text: request.failure()?.errorText ?? '', url: request.url(), method: request.method() });
    });
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(`${this.#origin}/`) && !url.startsWith('data:') && !url.startsWith('blob:')) {
        this.#problems.push({ kind: 'request to another host', url });
      }
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      this.#problems.push({ kind: 'error answer', status: response.status(), url: response.url(), method: response.request().method() });
    });
  }

  reportPolicyViolation(detail) {
    this.#problems.push({ kind: 'content security policy violation', text: detail });
  }

  /**
   * Declares an error answer the test causes on purpose, e.g.
   * `{ status: 401, method: 'POST', path: '/api/login' }`. The browser's own console
   * line for that answer is expected with it. `aborted: true` instead declares a request
   * the test itself cuts off (a simulated lost connection) or a download, which a page
   * sees as an aborted navigation.
   */
  expectFailure({ status, method = 'GET', path, aborted = false }) {
    this.#expected.push({ status, method, path, aborted });
  }

  #isExpected(problem) {
    if (!problem.url) return false;
    const { pathname } = new URL(problem.url);
    return this.#expected.some((expected) => {
      const samePath = expected.path instanceof RegExp ? expected.path.test(pathname) : expected.path === pathname;
      if (!samePath) return false;
      if (expected.aborted) return problem.kind === 'failed request' || (problem.kind === 'console' && /ERR_(FAILED|ABORTED|INTERNET_DISCONNECTED)/.test(problem.text));
      if (problem.kind === 'error answer') return problem.status === expected.status && problem.method === expected.method;
      return problem.kind === 'console' && problem.text.includes(`status of ${expected.status}`);
    });
  }

  problems() {
    return this.#problems.filter((problem) => !this.#isExpected(problem));
  }

  /** Fails with the full list when the page reported anything that was not declared. */
  assertClean() {
    assert.deepEqual(this.problems(), []);
  }
}

/**
 * Opens a browser context and one page on the site.
 *
 * - `now`: the instant every request of this context happens at (the X-Test-Now header).
 * - `viewport`: PHONE (the default, with touch) or DESKTOP.
 * - `baseUrl`: another server than the main one.
 *
 * Returns `{ context, page, watch, setNow(instant), goto(hashOrPath) }`. Each context
 * has its own client address, so the per-address rate limits of one test never trip another.
 */
export async function openSite(browser, { now, viewport = PHONE, baseUrl = BASE_URL, reducedMotion = 'no-preference' } = {}) {
  const isPhone = viewport.width < 600;
  const fixedHeaders = { 'CF-Connecting-IP': randomIp() };
  const headers = (instant) => (instant ? { ...fixedHeaders, 'X-Test-Now': instant } : fixedHeaders);
  const context = await browser.newContext({
    viewport,
    isMobile: isPhone,
    hasTouch: isPhone,
    reducedMotion,
    acceptDownloads: true,
    extraHTTPHeaders: headers(now),
  });
  const watch = new PageWatch(new URL(baseUrl).origin);
  await context.exposeBinding('reportPolicyViolation', (_source, detail) => watch.reportPolicyViolation(detail));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      window.reportPolicyViolation(`${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });
  context.on('page', (page) => watch.attach(page));
  const page = await context.newPage();

  return {
    context,
    page,
    watch,
    /** Moves this browser's clock: every later request happens at `instant`. */
    setNow: (instant) => context.setExtraHTTPHeaders(headers(instant)),
    /**
     * Loads a path of the site ("/", "/#rules", "/admin/") afresh and waits for the app
     * to draw. Going to another hash of the page that is already open would not load
     * anything, so in that case the page is reloaded as well.
     */
    async goto(path = '/') {
      const target = `${baseUrl}${path}`;
      const samePage = page.url().split('#')[0] === target.split('#')[0];
      await page.goto(target);
      if (samePage) await page.reload();
      await page.locator(path.startsWith('/admin') ? '#gate:not([hidden]), #app:not([hidden])' : '.view').first().waitFor();
    },
  };
}

/**
 * Makes the server's clock run for one browser context: every API request carries
 * X-Test-Now = `startInstant` plus the real time that has passed since this call. With it
 * a test can sit just before a moment (the kickoff, say) and watch the page cross it.
 */
export async function runClock(context, startInstant) {
  const startedAt = Date.now();
  const base = Date.parse(startInstant);
  await context.route('**/api/**', (route) => route.continue({
    headers: { ...route.request().headers(), 'x-test-now': new Date(base + Date.now() - startedAt).toISOString() },
  }));
}

/**
 * Puts the database back to the default challenge on the test calendar: nobody in it,
 * default settings and activities. Returns an organizer API client for further set-up.
 * Call it before any browser signs in as the organizer: every organizer sign-in sweeps
 * out expired sessions, and the helper signs in "late" (see tests/api/helpers.js).
 */
export async function resetChallenge() {
  const admin = await adminClient();
  await restoreDefaults(admin);
  expectOk(await admin.put('/api/admin/settings', CALENDAR));
  return admin;
}

/** The public state as an anonymous visitor gets it at `now`. */
export async function fetchState(now) {
  return expectOk(await new Client({ now }).get('/api/state'));
}

/** Joins a participant through the API. Returns `{ client, id, name, email, pin }`. */
export async function joinByApi({ name, now, pin = DEFAULT_PIN }) {
  const client = new Client({ now });
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@example.com`;
  const me = expectOk(await client.post('/api/join', { name, email, pin }), 201);
  return { client, id: me.user.id, name, email, pin };
}

/** Logs `activityIds` for `date` as that participant, at `now`. */
export async function logByApi(person, date, activityIds, now) {
  return expectOk(await person.client.put(`/api/checkins/${date}`, { activities: activityIds }, { now }));
}

/** Gives a browser context the session of a participant who joined or signed in through the API. */
export async function adoptSession(context, person, baseUrl = BASE_URL) {
  await context.addCookies([...person.client.cookies].map(([name, value]) => ({ name, value, url: baseUrl })));
}

/** The participant's own state as the server has it, read with the browser's session. */
export async function fetchMe(context, baseUrl = BASE_URL) {
  const response = await context.request.get(`${baseUrl}/api/me`);
  assert.equal(response.status(), 200, 'the browser is signed in');
  return response.json();
}

/** What the four ticker tiles read, and the same as a number of seconds. */
export async function readTicker(page) {
  const [days, hours, minutes, seconds] = (await page.locator('.tiles .tile b').allInnerTexts()).map(Number);
  return { days, hours, minutes, seconds, totalSeconds: ((days * 24 + hours) * 60 + minutes) * 60 + seconds };
}

/** The ids of the activity rows that are ticked on the Today view right now, ascending. */
export async function tickedOnScreen(page) {
  const ids = await page.locator('.view-today button.act[aria-pressed="true"]').evaluateAll((rows) => rows.map((row) => Number(row.dataset.id)));
  return ids.sort((a, b) => a - b);
}

/** Waits until the Today view says everything is saved. */
export async function waitUntilSaved(page) {
  await page.locator('.save-slot .saved:not(.is-saving):not(.is-error):not(.is-idle)').waitFor();
}

/** Signs in to the organizer panel through its password gate. */
export async function signInAsOrganizer(site) {
  await site.goto('/admin/');
  await site.page.locator('#gate-password').fill(ADMIN_PASSWORD);
  await site.page.locator('#gate-submit').click();
  await site.page.locator('#app:not([hidden])').waitFor();
}

/** True when the page cannot be scrolled sideways. */
export function hasNoSidewaysScroll(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}

/**
 * Makes a browser one on which every member has already answered the one-time "Add a
 * profile photo?" question, as on the phone of someone who has used the app before.
 * Tests about other things call it for a context in which members sign in, so the
 * question never opens over the page they are driving. (The app remembers the answer in
 * localStorage under "df:photo-prompt:<member id>"; this makes every such key read as
 * answered.) Call it before the page loads.
 */
export async function answerPhotoPromptBeforehand(context) {
  await context.addInitScript(() => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItemAnswered(key) {
      const value = getItem.call(this, key);
      return value === null && String(key).startsWith('df:photo-prompt:') ? 'asked' : value;
    };
  });
}
