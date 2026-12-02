// The first day: before check-ins open, between the opening and the kickoff, and after
// the kickoff. A visitor joins before anything is open and is carried through all three.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, CHECKINS_OPEN, DEFAULT_PIN, DESKTOP, KICKOFF, addMinutes, adoptSession, answerPhotoPromptBeforehand, at,
  fetchMe, fetchState, idsByTier, joinByApi, launchBrowser, openSite, readTicker, resetChallenge, runClock,
  signInAsOrganizer, waitUntilSaved,
} from './helpers.mjs';

const BEFORE_OPENING = addMinutes(CHECKINS_OPEN, -1);
const MID_MORNING = at('2026-12-01', '10:30');
const FIRST_DAY = '2026-12-01';

let browser;
let state;

before(async () => {
  await resetChallenge();
  state = await fetchState(BEFORE_OPENING);
  browser = await launchBrowser();
});
after(() => browser?.close());

/** "Tue, Dec 1" and "3:00 PM" for an instant, in the challenge's timezone, as the screens word it. */
function wording(instant) {
  const timeZone = state.settings.timezone;
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(instant));
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(instant));
  return { day, time, zone: state.phase.timezone_label };
}

const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Asserts a "Kicks off …" or "Check-ins open …" block words `instant` in full. */
async function assertStartLine(locator, lead, instant) {
  const { day, time, zone } = wording(instant);
  assert.equal(flat(await locator.innerText()), flat(`${lead} ${day} at ${time} ${zone}`));
}

describe('the first day, as one new participant lives it', () => {
  let site;
  const person = { name: 'Riley Opening', email: 'riley.opening@example.com' };

  before(async () => {
    site = await openSite(browser, { now: BEFORE_OPENING });
    await answerPhotoPromptBeforehand(site.context);
  });
  after(() => site.context.close());

  test('before check-ins open, a visitor sees when it kicks off and why, with nothing counting down', async () => {
    await site.goto('/');
    const { page } = site;
    // The browser's clock is the test clock, for the page's requests and the test's own alike.
    assert.equal((await (await site.context.request.get(`${BASE_URL}/api/state`)).json()).server_time, BEFORE_OPENING);

    await assertStartLine(page.locator('.hero .startline'), 'Kicks off', state.phase.starts_at);
    assert.equal(await page.locator('.tiles').count(), 0, 'no ticker before the kickoff');
    assert.equal(await page.locator('.openline').count(), 0, 'check-ins are not announced as open yet');

    const firstParagraph = state.settings.why_text.split('\n\n')[0];
    await page.getByRole('heading', { name: 'Why we do this' }).waitFor();
    assert.equal((await page.locator('.why').innerText()).includes(firstParagraph), true);

    // Nothing on the page counts down: no such wording, and the text stands still.
    const textBefore = await page.locator('#main').innerText();
    assert.equal(/count\s?down|to go\b|remaining|starts in\b|\bleft\b/i.test(textBefore), false);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#main').innerText(), textBefore);
    site.watch.assertClean();
  });

  test('joining takes name, email and PIN, and lands on a welcome: "My December"', async () => {
    const { page } = site;
    await page.locator('.hero .cta .btn-primary').click();
    await page.locator('#join-name').fill(person.name);
    await page.locator('#join-email').fill(person.email);
    await page.locator('#join-pin').fill(DEFAULT_PIN);
    await page.locator('#join-pin-confirm').fill(DEFAULT_PIN);
    assert.equal(await page.locator('#join-code').isVisible(), false, 'no join code is asked for unless one is set');
    await page.getByRole('button', { name: 'Join the challenge' }).click();

    await page.waitForURL(/#me$/);
    const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(`${state.settings.start_date}T00:00:00Z`));
    assert.equal(flat(await page.locator('.view-me .page-title').innerText()), flat(`My ${monthName}`));
    assert.equal(await page.locator('.view-me .ident strong').innerText(), person.name);
    assert.equal((await page.locator('.view-me .ident').innerText()).includes(person.email), true);
    assert.match(await page.locator('.view-me .status').innerText(), /^You're in! Your calendar fills in as you check in each day\.$/);

    const tiles = (await page.locator('.view-me .stats-4 dt').allInnerTexts()).map(flat);
    assert.deepEqual(tiles, ['points', 'rank', 'days', 'streak']);
    assert.equal(await page.locator('.view-me .cal .day[data-date]').count(), state.phase.total_days);
    assert.deepEqual(await page.locator('.view-me .cal .wd').allInnerTexts(), ['S', 'M', 'T', 'W', 'T', 'F', 'S']);

    // Where the check-in button will be: the static line saying when check-ins open.
    await assertStartLine(page.locator('.view-me .me-opens .startline'), 'Check-ins open', state.phase.checkins_open_at);
    assert.equal(await page.getByRole('link', { name: /Check in for today/ }).count(), 0);
    site.watch.assertClean();
  });

  test('the check-in says when it opens, shows the list as a preview, and the server refuses a save', async () => {
    const { page } = site;
    await page.locator('.tab[data-tab="today"]').click();
    await assertStartLine(page.locator('.view-today .startline'), 'Check-ins open', state.phase.checkins_open_at);
    assert.equal(await page.locator('.view-today .act.is-preview').count(), state.activities.length);
    assert.equal(await page.locator('.view-today button.act').count(), 0, 'preview rows cannot be tapped');

    const refused = await site.context.request.put(`${BASE_URL}/api/checkins/${FIRST_DAY}`, {
      data: { activities: [state.activities[0].id] },
    });
    assert.equal(refused.status(), 403);
    const { error } = await refused.json();
    assert.equal(error.code, 'not_started');
    assert.equal(error.message.includes(wording(state.phase.checkins_open_at).time), true, error.message);
    site.watch.assertClean();
  });

  test('between the opening and the kickoff the check-in works and scores; the hero still says "Kicks off" and adds "Check-ins are open."', async () => {
    const { page } = site;
    await site.setNow(MID_MORNING);
    await page.reload();
    await page.locator('.view-today button.act').first().waitFor();

    const { daily, weekly } = idsByTier(state.activities);
    for (const id of [daily[0], daily[1], weekly[0]]) await page.locator(`button.act[data-id="${id}"]`).click();
    await waitUntilSaved(page);

    const pointsOf = (ids) => state.activities.filter((activity) => ids.includes(activity.id)).reduce((sum, activity) => sum + activity.points, 0);
    const expectedPoints = pointsOf([daily[0], daily[1], weekly[0]]);
    const me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[FIRST_DAY].activities, [daily[0], daily[1], weekly[0]].sort((a, b) => a - b));
    assert.deepEqual([me.user.points, me.user.days], [expectedPoints, 1]);
    assert.equal(flat(await page.locator('.today-pts').innerText()), flat(`+${expectedPoints} pts today`));

    await page.locator('.tab[data-tab="board"]').click();
    const current = await fetchState(MID_MORNING);
    assert.deepEqual([current.phase.status, current.phase.checkins_open], ['before', true]);
    await assertStartLine(page.locator('.hero .startline'), 'Kicks off', state.phase.starts_at);
    assert.equal(flat(await page.locator('.hero .openline').innerText()), 'check-ins are open.');
    assert.equal(await page.locator('.tiles').count(), 0, 'still no ticker');
    assert.equal(flat(await page.locator(`.board [data-user-id="${me.user.id}"] .rank-pts`).innerText()), String(expectedPoints));
    site.watch.assertClean();
  });

  test('after the kickoff the hero shows TIME ELAPSED, equal to now minus the kickoff, and it keeps running', async () => {
    const { page } = site;
    const sinceKickoff = { hours: 1, minutes: 2, seconds: 3 };
    const elapsedAtLoad = (sinceKickoff.hours * 60 + sinceKickoff.minutes) * 60 + sinceKickoff.seconds;
    await site.setNow(new Date(Date.parse(KICKOFF) + elapsedAtLoad * 1000).toISOString());
    const loadedAt = Date.now();
    await page.reload();
    await page.locator('.tiles').waitFor();

    assert.equal(flat(await page.locator('.elapsed-head .caps').innerText()), 'time elapsed');
    assert.deepEqual((await page.locator('.tiles .tile span').allInnerTexts()).map(flat), ['days', 'hrs', 'min', 'sec']);
    assert.equal(await page.locator('.hero .startline').count(), 0);

    const first = await readTicker(page);
    const realSecondsSinceLoad = (Date.now() - loadedAt) / 1000;
    assert.equal(first.totalSeconds >= elapsedAtLoad, true, JSON.stringify(first));
    assert.equal(first.totalSeconds <= elapsedAtLoad + realSecondsSinceLoad + 2, true, JSON.stringify(first));
    assert.deepEqual([first.days, first.hours, first.minutes], [0, sinceKickoff.hours, sinceKickoff.minutes]);

    await page.waitForTimeout(2100);
    const later = await readTicker(page);
    const advanced = later.totalSeconds - first.totalSeconds;
    assert.equal(advanced >= 2 && advanced <= 6, true, `advanced ${advanced} s in a little over 2 s`);

    const { phase } = await fetchState(addMinutes(KICKOFF, 62));
    assert.equal(flat(await page.locator('.dayline-label').innerText()), flat(`Day ${phase.day_number} of ${phase.total_days}`));
    site.watch.assertClean();
  });
});

describe('a page that is open when a moment passes', () => {
  test('the check-in unlocks by itself when check-ins open', async () => {
    const person = await joinByApi({ name: 'Waiting Wren', now: BEFORE_OPENING });
    const site = await openSite(browser);
    await adoptSession(site.context, person);
    await answerPhotoPromptBeforehand(site.context);
    await runClock(site.context, new Date(Date.parse(CHECKINS_OPEN) - 4000).toISOString());
    await site.goto('/#today');
    assert.equal(await site.page.locator('.view-today .act.is-preview').count(), state.activities.length);

    const marker = await site.page.evaluate(() => { window.neverReloaded = true; return window.neverReloaded; });
    await site.page.locator('.view-today button.act').first().waitFor({ timeout: 15_000 });
    assert.equal(await site.page.evaluate(() => window.neverReloaded), marker, 'the page updated without reloading');
    assert.equal(await site.page.locator('.view-today .startline').count(), 0);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the ticker appears by itself at the kickoff', async () => {
    const site = await openSite(browser);
    await runClock(site.context, new Date(Date.parse(KICKOFF) - 4000).toISOString());
    await site.goto('/');
    assert.equal(await site.page.locator('.tiles').count(), 0);
    await site.page.locator('.hero .startline').waitFor();

    await site.page.evaluate(() => { window.neverReloaded = true; });
    await site.page.locator('.tiles').waitFor({ timeout: 15_000 });
    assert.equal(await site.page.evaluate(() => window.neverReloaded), true, 'the page updated without reloading');
    const ticker = await readTicker(site.page);
    assert.equal(ticker.totalSeconds <= 8, true, `the ticker starts from zero: ${JSON.stringify(ticker)}`);
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('a form that is being filled in when a moment passes', () => {
  test('joining as check-ins open: the note under the form changes, and the box being typed in keeps the keyboard', async () => {
    const visitor = await openSite(browser);
    await runClock(visitor.context, new Date(Date.parse(CHECKINS_OPEN) - 3000).toISOString());
    await visitor.goto('/#today');
    const { page } = visitor;
    const note = page.locator('.view-auth .join-note');
    assert.match(await note.innerText(), /^Check-ins open /);

    const pin = page.locator('#join-pin');
    await pin.click();
    await page.keyboard.type('24');
    await page.locator('.view-auth .join-note', { hasText: /^Join anytime/ }).waitFor({ timeout: 15_000 });
    assert.equal(await pin.evaluate((box) => box === document.activeElement), true, 'focus is still in the PIN box');
    await page.keyboard.type('68');
    assert.equal(await pin.inputValue(), '2468', 'nothing typed across the moment is lost');
    visitor.watch.assertClean();
    await visitor.context.close();
  });

  test('signing in as the kickoff passes: the email being typed is not interrupted', async () => {
    const visitor = await openSite(browser);
    await runClock(visitor.context, new Date(Date.parse(KICKOFF) - 3000).toISOString());
    await visitor.goto('/#me');
    const { page } = visitor;
    const email = page.locator('#signin-email');
    await email.click();
    await page.keyboard.type('kick');

    // Nothing on this form changes at the kickoff; the page having heard of it is the signal.
    const heard = await page.waitForResponse(async (response) => new URL(response.url()).pathname === '/api/state'
      && (await response.json()).phase.status === 'live', { timeout: 15_000 });
    await heard.finished();
    await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 250); }));
    assert.equal(await email.evaluate((box) => box === document.activeElement), true, 'focus is still in the email box');
    await page.keyboard.type('off@example.com');
    assert.equal(await email.inputValue(), 'kickoff@example.com');
    visitor.watch.assertClean();
    await visitor.context.close();
  });
});

describe('the organizer panel on the first day', () => {
  let panel;
  let person;
  const editor = () => panel.page.locator('dialog.dlg[open]');
  const openEditor = async () => {
    await panel.page.locator('#tabs .tab[data-view="participants"]').click();
    await panel.page.getByRole('button', { name: `Edit check-ins for ${person.name}` }).click();
    await editor().waitFor();
  };

  before(async () => {
    person = await joinByApi({ name: 'Olive Organized', now: BEFORE_OPENING });
    panel = await openSite(browser, { now: BEFORE_OPENING, viewport: DESKTOP });
    await signInAsOrganizer(panel);
  });
  after(() => panel.context.close());

  test('before check-ins open it says when they open, and nothing can be logged for anyone', async () => {
    const { page } = panel;
    assert.equal(flat(await page.locator('.phase-chip').innerText()), 'not started');
    const { day, time, zone } = wording(state.phase.starts_at);
    assert.equal(flat(await page.locator('.phase-headline').innerText()), flat(`Kicks off ${day} at ${time} ${zone}`));
    const opening = wording(state.phase.checkins_open_at);
    assert.equal(
      (await page.locator('.phase-detail').innerText()).endsWith(`Check-ins open ${opening.day} at ${opening.time} ${opening.zone}.`),
      true,
    );
    assert.equal(flat(await page.locator('#view-overview .block-title').first().innerText()), 'joined so far');

    await openEditor();
    assert.match(await editor().innerText(), /Nothing can be logged yet\./);
    assert.equal((await editor().innerText()).includes(`Check-ins open ${opening.day} at ${opening.time} ${opening.zone}.`), true);
    assert.equal(await editor().locator('button.act').count(), 0);
    await page.keyboard.press('Escape');
    panel.watch.assertClean();
  });

  test('between the opening and the kickoff check-ins are flagged as open and a day can be logged for someone', async () => {
    const { page } = panel;
    await panel.setNow(MID_MORNING);
    await panel.goto('/admin/');
    await page.locator('#app:not([hidden])').waitFor();
    assert.equal(flat(await page.locator('.phase-chip').innerText()), 'check-ins open');
    assert.match(flat(await page.locator('.phase-headline').innerText()), /^kicks off /);
    assert.equal(flat(await page.locator('#view-overview .block-title').first().innerText()), "hasn't logged today");

    await openEditor();
    const firstDaily = idsByTier(state.activities).daily[0];
    await editor().locator(`button.act[data-activity-id="${firstDaily}"]`).click();
    await editor().getByRole('button', { name: 'Save this day' }).click();
    await editor().locator('.notice-ok').waitFor();
    await page.keyboard.press('Escape');
    const row = (await fetchState(MID_MORNING)).leaderboard.find((entry) => entry.id === person.id);
    assert.deepEqual([row.days, row.logged_today], [1, true]);
    panel.watch.assertClean();
  });

  test('after the kickoff the overview counts the days', async () => {
    const afterKickoff = addMinutes(KICKOFF, 30);
    await panel.setNow(afterKickoff);
    await panel.goto('/admin/');
    await panel.page.locator('#app:not([hidden])').waitFor();
    const { phase } = await fetchState(afterKickoff);
    assert.equal(flat(await panel.page.locator('.phase-chip').innerText()), 'live');
    assert.equal(flat(await panel.page.locator('.phase-headline').innerText()), flat(`Day ${phase.day_number} of ${phase.total_days}`));
    panel.watch.assertClean();
  });
});
