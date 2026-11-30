// The live leaderboard: order, ranks, points, streaks and who has logged today; the
// podium once three people have scored; search, the profile sheet, the feed, and the
// board refreshing itself.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  adoptSession, at, expectOk, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser, logByApi,
  openSite, resetChallenge,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const EVENING = at(TODAY, '20:00');

let browser;
let admin;
let ids;
let activities;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const pointsOf = (activityIds) => activities
  .filter((activity) => activityIds.includes(activity.id))
  .reduce((sum, activity) => sum + activity.points, 0);

/** Logs the same activities on each of `dates`, each at noon of its own day. */
async function logDays(person, dates, activityIds) {
  for (const date of dates) await logByApi(person, date, activityIds, at(date));
}

// As it stands on the evening of December 10:
//   Ben logged the 8th and 9th, five daily activities each    → most points, streak 2, not yet today
//   Ava logged the 8th, 9th and 10th, three daily each        → second, streak 3, logged today
before(async () => {
  admin = await resetChallenge();
  ({ activities } = await fetchState(EVENING));
  ids = idsByTier(activities);
  people.Ben = await joinByApi({ name: 'Ben Board', now: at('2026-12-05') });
  people.Ava = await joinByApi({ name: 'Ava Board', now: at('2026-12-05', '13:00') });
  await logDays(people.Ben, ['2026-12-08', '2026-12-09'], ids.daily.slice(0, 5));
  await logDays(people.Ava, ['2026-12-08', '2026-12-09', TODAY], ids.daily.slice(0, 3));
  browser = await launchBrowser();
});
after(() => browser?.close());

/** What one row of the ranked list shows. */
function readRows(page) {
  return page.locator('.board .ranks .rank').evaluateAll((rows) => rows.map((row) => ({
    id: Number(row.dataset.userId),
    rank: row.querySelector('.rank-n').textContent.trim(),
    name: row.querySelector('.rank-name span').textContent.trim(),
    points: row.querySelector('.rank-pts').textContent.trim(),
    meta: row.querySelector('.rank-meta').textContent.replace(/\s+/g, ' ').trim(),
    hasFlame: row.querySelector('.rank-meta .flame') !== null,
    loggedToday: row.querySelector('.rank-name .dot') !== null,
    barPercent: Number.parseFloat(row.querySelector('.rank-bar i').style.width),
    isYou: row.classList.contains('is-you'),
  })));
}

describe('two participants', () => {
  let site;

  before(async () => {
    site = await openSite(browser, { now: EVENING });
    await site.goto('/');
  });
  after(() => site.context.close());

  test('the list shows them in order with rank, points, days, streak and who logged today', async () => {
    const benPoints = pointsOf(ids.daily.slice(0, 5)) * 2;
    const avaPoints = pointsOf(ids.daily.slice(0, 3)) * 3;
    assert.equal(benPoints > avaPoints, true, 'the scenario puts Ben ahead on points');

    const rows = await readRows(site.page);
    assert.deepEqual(rows, [
      {
        id: people.Ben.id, rank: '1', name: 'Ben Board', points: String(benPoints), meta: '2 days · 2',
        hasFlame: true, loggedToday: false, barPercent: 100, isYou: false,
      },
      {
        id: people.Ava.id, rank: '2', name: 'Ava Board', points: String(avaPoints), meta: '3 days · 3',
        hasFlame: true, loggedToday: true, barPercent: Number(((avaPoints / benPoints) * 100).toFixed(1)), isYou: false,
      },
    ]);
    assert.equal(await site.page.locator('.podium').count(), 0, 'no podium until three people have scored');

    // The same numbers the API reports.
    const { leaderboard, stats } = await fetchState(EVENING);
    assert.deepEqual(
      rows.map((row) => [row.id, Number(row.rank), Number(row.points), row.loggedToday]),
      leaderboard.map((entry) => [entry.id, entry.rank, entry.points, entry.logged_today]),
    );
    assert.deepEqual(leaderboard.map((entry) => [entry.days, entry.streak]), [[2, 2], [3, 3]]);
    const shownStats = (await site.page.locator('.hero .stats-3 dd').allInnerTexts()).map(Number);
    assert.deepEqual(shownStats, [stats.participants, stats.checkins_today, stats.total_activities]);
    assert.equal(flat(await site.page.locator('.board .sec-meta').innerText()), 'live · 2 participants');
    site.watch.assertClean();
  });

  test("tapping a row opens that person's profile with their month", async () => {
    const { page } = site;
    await page.locator(`.board [data-user-id="${people.Ava.id}"]`).click();
    const sheet = page.locator('dialog.sheet[open]');
    await sheet.locator('.cal').waitFor();
    assert.equal(await sheet.locator('.ident strong').innerText(), 'Ava Board');

    const avaPoints = pointsOf(ids.daily.slice(0, 3)) * 3;
    const figures = (await sheet.locator('.stats-4 dd').allInnerTexts()).map((text) => text.replace(/\s/g, ''));
    assert.deepEqual(figures, [String(avaPoints), '#2', '3', '3']);
    const loggedDays = await sheet.locator('.cal .day[class*=" l"]').evaluateAll((cells) => cells.map((cell) => cell.dataset.date));
    assert.deepEqual(loggedDays, ['2026-12-08', '2026-12-09', TODAY]);
    assert.equal(await sheet.locator('.cal .day[data-date]').count(), 31);
    assert.equal(await sheet.locator('.bonus-note').count(), 0);

    await sheet.getByRole('button', { name: 'Close' }).click();
    assert.equal(await page.locator('dialog.sheet[open]').count(), 0);
    site.watch.assertClean();
  });

  test('points the organizer credits for an uploaded tracker count in the score and are named on the profile', async (t) => {
    const { page } = site;
    const bonus = 7;
    t.after(async () => expectOk(await admin.patch(`/api/admin/users/${people.Ava.id}`, { bonus_points: 0, bonus_note: '' })));
    expectOk(await admin.patch(`/api/admin/users/${people.Ava.id}`, { bonus_points: bonus, bonus_note: 'Paper tracker' }));
    // Coming back to the tab refreshes the board without a reload.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const avaPoints = pointsOf(ids.daily.slice(0, 3)) * 3 + bonus;
    await page.locator(`.board [data-user-id="${people.Ava.id}"] .rank-pts`, { hasText: String(avaPoints) }).waitFor();
    assert.deepEqual((await readRows(page)).map((row) => row.name), ['Ava Board', 'Ben Board']);

    await page.locator(`.board [data-user-id="${people.Ava.id}"]`).click();
    const note = page.locator('dialog.sheet[open] .bonus-note');
    await note.waitFor();
    assert.equal(await note.innerText(), `Score includes ${bonus} pts from an uploaded tracker.`);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog.sheet[open]').count(), 0);
    site.watch.assertClean();
  });

  test('the feed lists the newest check-ins and joins', async () => {
    await site.goto('/');
    const items = await site.page.locator('.feed .feed-item').evaluateAll((nodes) => nodes.map((node) => ({
      name: node.querySelector('.feed-name span').textContent,
      meta: node.querySelector('.feed-meta').textContent,
      points: node.querySelector('.feed-pts').textContent,
    })));
    const { feed } = await fetchState(EVENING);
    assert.deepEqual(items.map((item) => item.name), feed.slice(0, items.length).map((item) => item.name));
    const newest = items[0];
    assert.equal(newest.name, 'Ava Board');
    assert.equal(newest.points, `+${pointsOf(ids.daily.slice(0, 3))}`);
    assert.match(newest.meta, new RegExp(`^3 of ${ids.daily.length} daily`));
    assert.equal(items.filter((item) => item.points === 'New').length, 2, 'both joins are in the feed');
    site.watch.assertClean();
  });

  test('a signed-in participant finds their own row highlighted', async () => {
    const mine = await openSite(browser, { now: EVENING });
    await adoptSession(mine.context, people.Ava);
    await mine.goto('/#board');
    const rows = await readRows(mine.page);
    assert.deepEqual(rows.map((row) => [row.name, row.isYou]), [['Ben Board', false], ['Ava Board', true]]);
    assert.equal(flat(await mine.page.locator('.rank.is-you .you').innerText()), 'you');
    assert.equal(await mine.page.locator('.view-board .why').count(), 0, '"Why we do this" is for visitors');
    mine.watch.assertClean();
    await mine.context.close();
  });
});

describe('a fuller board', () => {
  // Cal and Dee tie with each other; five more have joined and not logged.
  before(async () => {
    people.Cal = await joinByApi({ name: 'Cal Board', now: at('2026-12-06') });
    people.Dee = await joinByApi({ name: 'Dee Board', now: at('2026-12-06', '13:00') });
    await logDays(people.Cal, [TODAY], ids.daily.slice(0, 2));
    await logDays(people.Dee, [TODAY], ids.daily.slice(0, 2));
    for (const name of ['Eli', 'Fay', 'Gus', 'Hal', 'Ida']) {
      people[name] = await joinByApi({ name: `${name} Board`, now: at('2026-12-07') });
    }
  });

  test('the podium takes the top three, the list carries on from fourth, and ties share a rank', async () => {
    const site = await openSite(browser, { now: EVENING });
    await site.goto('/');
    const { page } = site;
    const { leaderboard } = await fetchState(EVENING);

    const podium = await page.locator('.podium .pod').evaluateAll((blocks) => blocks.map((block) => ({
      id: Number(block.dataset.userId),
      rank: block.querySelector('.pod-avatar i').textContent,
      name: block.querySelector('.pod-name').textContent,
      points: block.querySelector('.pod-block b').textContent,
    })));
    const rows = await readRows(page);
    const shown = [...podium, ...rows].map((entry) => [entry.id, Number(entry.rank), entry.name, Number(entry.points)]);
    assert.deepEqual(shown, leaderboard.map((entry) => [entry.id, entry.rank, entry.name, entry.points]));
    assert.equal(podium.length, 3);

    assert.deepEqual(shown.map(([, rank, name]) => [rank, name]), [
      [1, 'Ben Board'], [2, 'Ava Board'], [3, 'Cal Board'], [3, 'Dee Board'],
      [5, 'Eli Board'], [5, 'Fay Board'], [5, 'Gus Board'], [5, 'Hal Board'], [5, 'Ida Board'],
    ]);
    const quiet = rows.find((row) => row.name === 'Eli Board');
    assert.deepEqual([quiet.meta, quiet.hasFlame, quiet.loggedToday], ['No days logged yet', false, false]);
    assert.equal(await hasNoSidewaysScroll(page), true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('search narrows the board by name and says so when nobody matches', async () => {
    const site = await openSite(browser, { now: EVENING });
    await site.goto('/');
    const { page } = site;
    const search = page.getByRole('searchbox', { name: 'Find a name' });

    await search.fill('dee');
    assert.deepEqual((await readRows(page)).map((row) => [row.rank, row.name]), [['3', 'Dee Board']]);
    assert.equal(await page.locator('.podium').count(), 0, 'the podium steps aside while searching');

    await search.fill('BOARD');
    assert.equal((await readRows(page)).length, Object.keys(people).length);

    await search.fill('zzz');
    assert.equal((await readRows(page)).length, 0);
    assert.equal(await page.locator('.no-match').innerText(), 'No one called “zzz” has joined.');

    await search.fill('');
    assert.equal(await page.locator('.podium .pod').count(), 3);
    site.watch.assertClean();
    await site.context.close();
  });

  test('"Jump to me" brings a signed-in participant to their own row', async () => {
    const site = await openSite(browser, { now: EVENING });
    await adoptSession(site.context, people.Ida);
    await site.goto('/#board');
    const { page } = site;
    await page.getByRole('searchbox', { name: 'Find a name' }).fill('ben');
    await page.getByRole('button', { name: 'Jump to me' }).click();

    const mine = page.locator(`.board .rank[data-user-id="${people.Ida.id}"]`);
    await mine.waitFor();
    assert.equal(await mine.evaluate((row) => row === document.activeElement), true);
    assert.equal(await page.getByRole('searchbox', { name: 'Find a name' }).inputValue(), '');
    await page.waitForFunction((id) => {
      const box = document.querySelector(`.board .rank[data-user-id="${id}"]`).getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    }, people.Ida.id);
    site.watch.assertClean();
    await site.context.close();
  });
});
