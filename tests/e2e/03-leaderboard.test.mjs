// The live leaderboard: order, ranks, points, streaks and who has logged today; the
// podium once three people have scored; search, the profile sheet, the feed, and the
// board refreshing itself.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  adoptSession, answerPhotoPromptBeforehand, at, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi,
  launchBrowser, logByApi, openSite, resetChallenge,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const EVENING = at(TODAY, '20:00');

let browser;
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

/** Every date from `first` through `last`. */
function datesThrough(first, last) {
  const dates = [];
  const day = new Date(`${first}T00:00:00Z`);
  for (; day.toISOString().slice(0, 10) <= last; day.setUTCDate(day.getUTCDate() + 1)) dates.push(day.toISOString().slice(0, 10));
  return dates;
}

// As it stands on the evening of December 10:
//   Ben logged the 8th and 9th, five daily activities each    → most points, streak 2, not yet today
//   Ava logged the 8th, 9th and 10th, three daily each        → second, streak 3, logged today
before(async () => {
  await resetChallenge();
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

// How tall the design draws the blocks of first, second and third place.
const FIRST_PLACE_BLOCK = 98;
const SECOND_PLACE_BLOCK = 80;
const THIRD_PLACE_BLOCK = 66;

/** How each podium place is drawn: its medal class, the rank on its badge and the height of its block. */
function readPodiumLook(page) {
  return page.locator('.podium .pod').evaluateAll((blocks) => blocks.map((block) => ({
    medal: block.className,
    rank: block.querySelector('.pod-avatar i').textContent,
    height: Math.round(block.querySelector('.pod-block').getBoundingClientRect().height),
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
    // The score is the check-ins' own: the month follows the figures with no line about it in between.
    assert.deepEqual(
      await sheet.locator('.sheet-body > *').evaluateAll((parts) => parts.map((part) => part.className)),
      ['sheet-top', 'ident', 'stats stats-4', 'cal'],
    );
    assert.doesNotMatch(await sheet.innerText(), /upload|tracker|pdf|excel|bonus/i);

    await sheet.getByRole('button', { name: 'Close' }).click();
    assert.equal(await page.locator('dialog.sheet[open]').count(), 0);
    site.watch.assertClean();
  });

  test('a check-in made on another device is on the board when the tab is looked at again, and in the profile', async (t) => {
    const { page } = site;
    const today = { before: ids.daily.slice(0, 3), after: ids.daily.slice(0, 5) };
    t.after(() => logByApi(people.Ava, TODAY, today.before, at(TODAY)));
    await logByApi(people.Ava, TODAY, today.after, at(TODAY));
    // Coming back to the tab refreshes the board without a reload.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const avaPoints = pointsOf(today.before) * 2 + pointsOf(today.after);
    assert.equal(avaPoints > pointsOf(ids.daily.slice(0, 5)) * 2, true, 'the scenario puts Ava ahead of Ben');
    await page.locator(`.board [data-user-id="${people.Ava.id}"] .rank-pts`, { hasText: String(avaPoints) }).waitFor();
    assert.deepEqual((await readRows(page)).map((row) => row.name), ['Ava Board', 'Ben Board']);

    await page.locator(`.board [data-user-id="${people.Ava.id}"]`).click();
    const sheet = page.locator('dialog.sheet[open]');
    await sheet.locator('.cal').waitFor();
    const figures = (await sheet.locator('.stats-4 dd').allInnerTexts()).map((text) => text.replace(/\s/g, ''));
    assert.deepEqual(figures, [String(avaPoints), '#1', '3', '3']);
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
    await answerPhotoPromptBeforehand(mine.context);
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
    assert.deepEqual(await readPodiumLook(page), [
      { medal: 'pod pod-1', rank: '1', height: FIRST_PLACE_BLOCK },
      { medal: 'pod pod-2', rank: '2', height: SECOND_PLACE_BLOCK },
      { medal: 'pod pod-3', rank: '3', height: THIRD_PLACE_BLOCK },
    ]);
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
    await answerPhotoPromptBeforehand(site.context);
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

describe('the profile sheet, going back and the keyboard', () => {
  let site;
  const row = (person) => site.page.locator(`.board [data-user-id="${person.id}"]`);
  const focusIsOn = (locator) => locator.evaluate((node) => node === document.activeElement);
  /**
   * Has the person log that many daily activities for today, as they would on another
   * device, and the open page fetch the board again, as coming back online does.
   */
  async function changeScoreAndRefresh(person, dailyCount) {
    await logByApi(person, TODAY, ids.daily.slice(0, dailyCount), EVENING);
    const { leaderboard } = await fetchState(EVENING);
    const { points } = leaderboard.find((entry) => entry.id === person.id);
    await site.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await site.page.waitForFunction(([id, score]) => {
      const figure = document.querySelector(`.board [data-user-id="${id}"]`)?.querySelector('.rank-pts, .pod-block b');
      return figure?.textContent.trim() === String(score);
    }, [person.id, points]);
  }

  before(async () => {
    site = await openSite(browser, { now: EVENING });
  });
  after(() => site.context.close());

  test('going back with a profile open closes the profile along with the view', async () => {
    const { page } = site;
    await site.goto('/#rules');
    await page.locator('.tab[data-tab="board"]').click();
    await row(people.Ava).click();
    await page.locator('dialog.sheet[open] .cal').waitFor();

    await page.goBack();
    await page.locator('.view-rules').waitFor();
    assert.equal(await page.locator('dialog.sheet[open]').count(), 0, 'no profile is left floating over Rules');
    site.watch.assertClean();
  });

  test('a loaded profile has focus on its Close button, and the page behind it stays where it is', async () => {
    const { page } = site;
    await site.goto('/#board');
    await row(people.Ida).scrollIntoViewIfNeeded();
    await row(people.Ida).click();
    const sheet = page.locator('dialog.sheet[open]');
    await sheet.locator('.cal').waitFor();
    assert.equal(await focusIsOn(sheet.getByRole('button', { name: 'Close' })), true);

    // The dimmed strip above the sheet: a wheel or a finger dragged there scrolls nothing.
    const sheetTop = (await sheet.boundingBox()).y;
    assert.equal(sheetTop > 60, true, 'there is a dimmed strip above the sheet');
    const scrolledTo = () => page.evaluate(() => window.scrollY);
    const before = await scrolledTo();
    assert.equal(before > 0, true, 'the page had been scrolled');
    await page.mouse.move(195, 30);
    await page.mouse.wheel(0, -300);
    const touch = await site.context.newCDPSession(page);
    const finger = (type, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }] });
    await finger('touchStart', 8);
    for (let y = 20; y < sheetTop - 8; y += 12) await finger('touchMove', y);
    await finger('touchEnd');
    await page.waitForTimeout(300);
    assert.equal(await scrolledTo(), before);

    await page.keyboard.press('Escape');
    assert.equal(await focusIsOn(row(people.Ida)), true, 'closing hands focus back to the row');
    site.watch.assertClean();
  });

  test('the dimmed backdrop does not depend on a custom property, which older phones cannot see there', async () => {
    const { page } = site;
    await site.goto('/#board');
    await row(people.Ida).click();
    await page.locator('dialog.sheet[open] .cal').waitFor();
    const backdrop = await page.evaluate(() => {
      const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule) => rule.selectorText?.includes('::backdrop'));
      const probe = document.createElement('i');
      probe.style.background = 'var(--scrim)';
      document.body.append(probe);
      const scrim = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        declared: rules.map((rule) => rule.style.background),
        shown: getComputedStyle(document.querySelector('dialog.sheet'), '::backdrop').backgroundColor,
        scrim,
      };
    });
    assert.equal(backdrop.declared.length > 0, true);
    assert.deepEqual(backdrop.declared.filter((value) => value.includes('var(')), []);
    assert.equal(backdrop.shown, backdrop.scrim, 'and it is still the colour of the scrim token');
    await page.keyboard.press('Escape');
    site.watch.assertClean();
  });

  test('a refresh in the background takes focus from nobody', async (t) => {
    const { page } = site;
    t.after(() => logByApi(people.Ida, TODAY, [], EVENING));
    await site.goto('/#board');

    // A button of the hero.
    const rules = page.locator('.hero .cta').getByRole('link', { name: 'Rules' });
    await rules.focus();
    await changeScoreAndRefresh(people.Ida, 1);
    assert.equal(await focusIsOn(rules), true, 'the hero buttons are not redrawn for nothing');

    // A row of the board, also when that row moves.
    await row(people.Ida).focus();
    await changeScoreAndRefresh(people.Ida, 2);
    assert.equal(await focusIsOn(row(people.Ida)), true);

    // A profile that is open across a refresh: closing it finds the person's row again.
    await page.keyboard.press('Enter');
    await page.locator('dialog.sheet[open] .cal').waitFor();
    await changeScoreAndRefresh(people.Ida, 3);
    await page.keyboard.press('Escape');
    await page.locator('dialog.sheet[open]').waitFor({ state: 'detached' });
    await page.waitForFunction((id) => document.activeElement?.dataset.userId === String(id), people.Ida.id);
    site.watch.assertClean();
  });

  test('"Show more" in the feed hands focus to the first item it reveals', async () => {
    const { page } = site;
    await site.goto('/#board');
    const items = page.locator('.feed .feed-item');
    const shownAtFirst = await items.count();
    const more = page.locator('.feed').getByRole('button', { name: /^Show \d+ more$/ });
    await more.focus();
    await page.keyboard.press('Enter');
    assert.equal(await items.count() > shownAtFirst, true);
    assert.equal(await focusIsOn(items.nth(shownAtFirst)), true);
    site.watch.assertClean();
  });
});

describe('people who are level at the top', () => {
  // Yan and Zoe have logged exactly what Ben has: the same score over the same number of days.
  before(async () => {
    for (const name of ['Yan', 'Zoe']) {
      people[name] = await joinByApi({ name: `${name} Board`, now: at('2026-12-07', '13:00') });
      await logDays(people[name], ['2026-12-08', '2026-12-09'], ids.daily.slice(0, 5));
    }
  });

  test('share the first-place medal and stand on blocks of the same height', async () => {
    const site = await openSite(browser, { now: EVENING });
    await site.goto('/');
    const { leaderboard } = await fetchState(EVENING);
    assert.deepEqual(leaderboard.slice(0, 4).map((entry) => [entry.rank, entry.name]), [
      [1, 'Ben Board'], [1, 'Yan Board'], [1, 'Zoe Board'], [4, 'Ava Board'],
    ]);

    const first = { medal: 'pod pod-1', rank: '1', height: FIRST_PLACE_BLOCK };
    assert.deepEqual(await readPodiumLook(site.page), [first, first, first]);
    assert.deepEqual((await readRows(site.page)).slice(0, 1).map((entry) => [entry.rank, entry.name]), [['4', 'Ava Board']]);
    assert.equal(await hasNoSidewaysScroll(site.page), true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('on a small phone their three-digit scores still fit inside the blocks at the sides', async () => {
    // All three log everything there is on every day so far. Nothing in this file comes
    // after this scenario, so their scores are left as they are.
    const { settings } = await fetchState(EVENING);
    const everything = [...ids.daily, ...ids.weekly, ...ids.monthly];
    for (const person of [people.Ben, people.Yan, people.Zoe]) await logDays(person, datesThrough(settings.start_date, TODAY), everything);

    const site = await openSite(browser, { now: EVENING, viewport: { width: 320, height: 640 } });
    await site.goto('/');
    const blocks = await site.page.locator('.podium .pod-block').evaluateAll((nodes) => nodes.map((block) => {
      const numerals = document.createRange();
      numerals.selectNodeContents(block.querySelector('b'));
      return { score: block.querySelector('b').textContent, room: block.clientWidth - numerals.getBoundingClientRect().width };
    }));
    assert.equal(blocks.length, 3);
    for (const { score, room } of blocks) {
      assert.equal(score.length, 3, `a three-digit score: ${score}`);
      assert.equal(room >= 8, true, `"${score}" has ${room.toFixed(1)} px to spare in its block`);
    }
    assert.deepEqual((await readPodiumLook(site.page)).map((place) => place.medal), ['pod pod-1', 'pod pod-1', 'pod pod-1']);
    site.watch.assertClean();
    await site.context.close();
  });
});
