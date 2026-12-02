// The end of the challenge: the grace day, on which the last day can still be logged,
// and after it, when check-ins are closed and the leaderboard is final.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, DESKTOP, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchMe, fetchState, idsByTier,
  joinByApi, launchBrowser, logByApi, openSite, readTicker, resetChallenge, signInAsOrganizer, waitUntilSaved,
} from './helpers.mjs';

const LAST_DAY = '2026-12-31';
const GRACE_DAY = at('2027-01-01', '10:00');
const CLOSED = at('2027-01-02', '10:00');

let browser;
let admin;
let ids;
let state;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

before(async () => {
  admin = await resetChallenge();
  state = await fetchState(at('2026-12-30'));
  ids = idsByTier(state.activities);
  people.Fin = await joinByApi({ name: 'Fin Finisher', now: at('2026-12-01', '09:00') });
  people.Lee = await joinByApi({ name: 'Lee Latecomer', now: at('2026-12-20') });
  for (const date of ['2026-12-29', '2026-12-30']) await logByApi(people.Fin, date, ids.daily.slice(0, 4), at(date));
  await logByApi(people.Lee, '2026-12-30', ids.daily.slice(0, 1), at('2026-12-30'));
  browser = await launchBrowser();
});
after(() => browser?.close());

describe('the day after the last day', () => {
  test('the ticker is frozen at the full length of the challenge under "Challenge complete"', async () => {
    const site = await openSite(browser, { now: GRACE_DAY });
    await site.goto('/');
    const { phase } = await fetchState(GRACE_DAY);
    assert.equal(phase.status, 'after');
    assert.equal(flat(await site.page.locator('.elapsed-head .caps').innerText()), 'challenge complete');

    const wholeChallenge = (Date.parse(phase.ends_at) - Date.parse(phase.starts_at)) / 1000;
    const first = await readTicker(site.page);
    assert.equal(first.totalSeconds, wholeChallenge);
    await site.page.waitForTimeout(1600);
    assert.deepEqual(await readTicker(site.page), first, 'it does not keep counting');
    assert.equal(flat(await site.page.locator('.dayline-label').innerText()), `day ${phase.total_days} of ${phase.total_days}`);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the last day can still be logged, and the check-in says so', async () => {
    const site = await openSite(browser, { now: GRACE_DAY });
    await adoptSession(site.context, people.Fin);
    await answerPhotoPromptBeforehand(site.context);
    await site.goto('/#today');
    const { page } = site;
    await page.locator('.view-today.is-checkin').waitFor();
    assert.equal(flat(await page.locator('.today-head .daychip').innerText()), `day ${state.phase.total_days} of ${state.phase.total_days}`);
    assert.match(await page.locator('.today-notice').innerText(), /The challenge has ended\. You can still log December 31 until the end of today\./);
    assert.equal(await page.locator('.today-bar .seg').count(), 0, 'only one day is open, so there is nothing to switch');

    for (const id of ids.daily.slice(0, 4)) await page.locator(`button.act[data-id="${id}"]`).click();
    await waitUntilSaved(page);
    const me = await fetchMe(site.context);
    assert.equal(me.checkins[LAST_DAY].activities.length, 4);
    assert.deepEqual([me.user.days, me.user.streak], [3, 3]);
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('the day after the last day, when people may go back three days', () => {
  test('the check-in says until when each day can really still be logged', async (t) => {
    t.after(async () => expectOk(await admin.put('/api/admin/settings', { grace_days: 1 })));
    expectOk(await admin.put('/api/admin/settings', { grace_days: 3 }));
    const { phase } = await fetchState(GRACE_DAY);
    assert.deepEqual(phase.editable_dates, ['2026-12-29', '2026-12-30', LAST_DAY]);

    const site = await openSite(browser, { now: GRACE_DAY });
    await adoptSession(site.context, people.Lee);
    await answerPhotoPromptBeforehand(site.context);
    await site.goto('/#today');
    const { page } = site;
    await page.locator('.view-today.is-checkin').waitFor();
    const notice = () => page.locator('.today-notice').innerText();

    // The last day is shown first; it stays open for two more days after this one.
    assert.match(await notice(), /The challenge has ended\. You can still log December 31 until the end of January 3\./);
    await page.locator('.today-bar .seg').getByRole('button', { name: 'Dec 30' }).click();
    assert.match(await notice(), /You can still log December 30 until the end of January 2\./);
    // Only the earliest of them closes tonight.
    await page.locator('.today-bar .seg').getByRole('button', { name: 'Dec 29' }).click();
    assert.match(await notice(), /You can still log December 29 until the end of today\./);
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('once the grace day is over', () => {
  test('the check-in is closed: Today shows the final result and the server refuses a save', async () => {
    const site = await openSite(browser, { now: CLOSED });
    await adoptSession(site.context, people.Fin);
    await answerPhotoPromptBeforehand(site.context);
    await site.goto('/');
    const { page } = site;
    await page.locator('.view-today').waitFor();
    assert.equal(flat(await page.locator('.view-today .page-title').innerText()), 'finished');
    assert.equal(flat(await page.locator('.view-today .daychip').innerText()), 'check-ins closed');
    assert.equal(await page.locator('.view-today button.act').count(), 0);

    const me = await fetchMe(site.context);
    const note = flat(await page.locator('.view-today .final-note').innerText());
    assert.equal(note.includes(`you logged ${me.user.days} days of ${state.phase.total_days} and finished #${me.user.rank} with ${me.user.points} points.`), true, note);
    assert.equal(await page.getByRole('link', { name: 'Final leaderboard' }).count(), 1);

    const refused = await site.context.request.put(`${BASE_URL}/api/checkins/${LAST_DAY}`, { data: { activities: [ids.daily[0]] } });
    assert.equal(refused.status(), 403);
    assert.equal((await refused.json()).error.code, 'closed');

    await page.locator('.tab[data-tab="me"]').click();
    assert.match(await page.locator('.view-me .status').innerText(), new RegExp(`^Finished strong: you logged ${me.user.days} days of ${state.phase.total_days}\\.$`));
    assert.equal(await page.getByRole('link', { name: 'Final leaderboard' }).count(), 1);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the public page shows the final leaderboard', async () => {
    const site = await openSite(browser, { now: CLOSED });
    await site.goto('/');
    const { page } = site;
    const final = await fetchState(CLOSED);
    assert.deepEqual(final.phase.editable_dates, []);
    assert.equal(flat(await page.locator('.board .sec-meta').innerText()), `final · ${final.stats.participants} participants`);
    assert.equal(flat(await page.locator('.elapsed-head .live').innerText()), 'final');

    const rows = await page.locator('.board .rank').evaluateAll((nodes) => nodes.map((node) => [
      Number(node.querySelector('.rank-n').textContent),
      node.querySelector('.rank-name span').textContent,
      Number(node.querySelector('.rank-pts').textContent),
      node.querySelector('.rank-name .dot') !== null,
    ]));
    assert.deepEqual(rows, final.leaderboard.map((entry) => [entry.rank, entry.name, entry.points, false]));
    assert.deepEqual(rows.map(([, name]) => name), ['Fin Finisher', 'Lee Latecomer']);

    // The hero's main button no longer offers a check-in.
    assert.equal(flat(await page.locator('.hero .cta .btn-primary').innerText()), 'sign in');
    await page.locator('.hero .cta .btn-primary').click();
    await page.locator('.view-auth').waitFor();
    assert.match(await page.locator('.view-auth .join-note').innerText(), /Forgot your PIN/);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the organizer sees the final standings and can still correct any day', async () => {
    const panel = await openSite(browser, { now: CLOSED, viewport: DESKTOP });
    await signInAsOrganizer(panel);
    const { page } = panel;
    assert.equal(flat(await page.locator('.phase-headline').innerText()), 'challenge complete');
    assert.match(await page.locator('.phase-detail').innerText(), /Check-ins are closed\.$/);
    assert.deepEqual(
      (await page.locator('#view-overview .people .person-name').allInnerTexts()).map(flat),
      ['1. fin finisher', '2. lee latecomer'],
    );

    await page.locator('#tabs .tab[data-view="participants"]').click();
    await page.getByRole('button', { name: 'Edit check-ins for Lee Latecomer' }).click();
    const editor = page.locator('dialog.dlg[open]');
    await editor.locator(`.cal .day[data-date="${LAST_DAY}"]`).click();
    await editor.locator(`button.act[data-activity-id="${ids.daily[0]}"]`).click();
    await editor.getByRole('button', { name: 'Save this day' }).click();
    await editor.locator('.notice-ok').waitFor();
    const lee = (await fetchState(CLOSED)).leaderboard.find((entry) => entry.id === people.Lee.id);
    assert.equal(lee.days, 2);
    panel.watch.assertClean();
    await panel.context.close();
  });
});
