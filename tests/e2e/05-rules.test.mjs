// The Rules view: "Why we do this" and "How it works", the second written from the live
// settings and activity list and closing with the maximum score and its working, and
// then the prizes when the organizer has set any (05-prizes.test.mjs covers those).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  DESKTOP, PHONE, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchState, hasNoSidewaysScroll,
  idsByTier, joinByApi, launchBrowser, openSite, resetChallenge,
} from './helpers.mjs';

const NOW = at('2026-12-10', '09:00');

let browser;
let admin;

before(async () => {
  admin = await resetChallenge();
  browser = await launchBrowser();
});
after(() => browser?.close());

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
const number = (text) => Number(text.replace(/[^\d.-]/g, ''));

function wording(state) {
  const { timezone } = state.settings;
  const utc = (date, options) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${date}T00:00:00Z`));
  const inZone = (instant, options) => new Intl.DateTimeFormat('en-US', { timeZone: timezone, ...options }).format(new Date(instant));
  return {
    longDate: (date) => utc(date, { month: 'long', day: 'numeric' }),
    shortDate: (date) => utc(date, { month: 'short', day: 'numeric' }),
    dayOfMonth: (date) => Number(date.slice(8)),
    month: utc(state.settings.start_date, { month: 'long' }),
    longDayOf: (instant) => inZone(instant, { month: 'long', day: 'numeric' }),
    timeOf: (instant) => inZone(instant, { hour: 'numeric', minute: '2-digit' }),
  };
}

/** The maximum score and its working as the Rules page shows them. */
async function readMaximum(page) {
  const total = number(await page.locator('.rules-list .max-total').innerText());
  const parts = await page.locator('.rules-list .max-part').evaluateAll((nodes) => nodes.map((node) => ({
    tier: node.dataset.tier,
    text: node.textContent.replace(/\s+/g, ' ').trim(),
    figure: Number(node.querySelector('b').textContent.replace(/,/g, '')),
  })));
  return { total, parts };
}

describe('"How it works"', () => {
  test('every number and date comes from the live challenge', async () => {
    const state = await fetchState(NOW);
    const words = wording(state);
    const { scoring, phase, settings } = state;
    const byTier = (tier) => state.activities.filter((activity) => activity.tier === tier);
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#rules');
    const { page } = site;

    const lines = (await page.locator('.rules-list > li').allInnerTexts()).map(flat);
    assert.equal(
      lines[0],
      `Runs ${words.longDate(settings.start_date)} through ${words.longDate(settings.end_date)}. `
      + `Check-ins open ${words.longDayOf(phase.checkins_open_at)} at ${words.timeOf(phase.checkins_open_at)} ${phase.timezone_label}; `
      + `kickoff is at ${words.timeOf(phase.starts_at)}.`,
    );
    assert.equal(lines[1], 'Join anytime, even mid-month');
    assert.equal(lines[2], 'Adapt any activity to your ability');
    assert.equal(lines[3], `Check in each day (${phase.timezone_label}); you can still fill in yesterday`);

    // The test challenge has the default list, where every activity of a tier is worth the same.
    const each = (tier) => byTier(tier)[0].points;
    const points = (count) => `${count} ${count === 1 ? 'point' : 'points'} each`;
    const weekRanges = phase.weeks
      .map((week, index) => `${index === 0 ? words.shortDate(week.start) : words.dayOfMonth(week.start)}–${words.dayOfMonth(week.end)}`)
      .join(', ');
    assert.equal(await page.locator('.rules-list .t-daily').innerText().then(flat),
      `${each('daily')} ${scoring.daily_count} daily activities — ${points(each('daily'))}, every day`);
    assert.equal(await page.locator('.rules-list .t-weekly').innerText().then(flat),
      `${each('weekly')} ${scoring.weekly_count} weekly activities — ${points(each('weekly'))}, once per week (${weekRanges})`);
    assert.equal(await page.locator('.rules-list .t-monthly').innerText().then(flat),
      `${each('monthly')} ${scoring.monthly_count} once-this-month activities — ${points(each('monthly'))}, once in ${words.month}`);

    assert.equal(await page.locator('.view-rules .why').innerText().then((text) => text.includes(settings.why_text.split('\n\n')[0])), true);
    assert.equal(await hasNoSidewaysScroll(page), true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the maximum score shows its working, and the three parts add up to the total and to the API', async () => {
    const state = await fetchState(NOW);
    const { scoring, phase } = state;
    const byTier = (tier) => state.activities.filter((activity) => activity.tier === tier);
    const pt = (count) => `${count} ${count === 1 ? 'pt' : 'pts'}`;
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#rules');

    const { total, parts } = await readMaximum(site.page);
    assert.equal(
      flat(await site.page.locator('.rules-list .max-line').innerText()).toLowerCase(),
      `maximum possible score: ${scoring.max_points.toLocaleString('en-US')} points`,
    );
    assert.equal(total, scoring.max_points);
    assert.deepEqual(parts.map((part) => [part.tier, part.figure]), [
      ['daily', scoring.max_daily], ['weekly', scoring.max_weekly], ['monthly', scoring.max_monthly],
    ]);
    assert.equal(sum(parts.map((part) => part.figure)), total, 'the parts on screen add up to the total on screen');
    assert.equal(scoring.max_daily + scoring.max_weekly + scoring.max_monthly, scoring.max_points);

    assert.deepEqual(parts.map((part) => part.text), [
      `Daily ${scoring.daily_count} × ${pt(byTier('daily')[0].points)} × ${phase.total_days} days = ${scoring.max_daily}`,
      `Weekly ${scoring.weekly_count} × ${pt(byTier('weekly')[0].points)} × ${phase.weeks.length} weeks = ${scoring.max_weekly}`,
      `Monthly ${scoring.monthly_count} × ${pt(byTier('monthly')[0].points)} = ${scoring.max_monthly}`,
    ]);
    // The working sits beneath the total.
    const totalBox = await site.page.locator('.rules-list .max-total').boundingBox();
    const workingBox = await site.page.locator('.rules-list .max-working').boundingBox();
    assert.equal(workingBox.y >= totalBox.y + totalBox.height - 1, true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('the working follows the organizer: mixed point values are given per day, and an empty tier is left out', async (t) => {
    const before = await fetchState(NOW);
    const ids = idsByTier(before.activities);
    const firstDaily = before.activities.find((activity) => activity.id === ids.daily[0]);
    t.after(async () => {
      expectOk(await admin.patch(`/api/admin/activities/${firstDaily.id}`, { points: firstDaily.points }));
      for (const id of ids.monthly) expectOk(await admin.patch(`/api/admin/activities/${id}`, { archived: false }));
    });
    expectOk(await admin.patch(`/api/admin/activities/${firstDaily.id}`, { points: firstDaily.points + 2 }));
    for (const id of ids.monthly) expectOk(await admin.patch(`/api/admin/activities/${id}`, { archived: true }));

    const { scoring, phase } = await fetchState(NOW);
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#rules');
    const { total, parts } = await readMaximum(site.page);

    assert.deepEqual(parts.map((part) => part.tier), ['daily', 'weekly']);
    assert.equal(parts[0].text, `Daily ${scoring.daily_points_per_day} pts a day × ${phase.total_days} days = ${scoring.max_daily}`);
    assert.equal(scoring.max_monthly, 0);
    assert.equal(sum(parts.map((part) => part.figure)), total);
    assert.equal(total, scoring.max_points);
    assert.equal(await site.page.locator('.rules-list .t-monthly').count(), 0);
    // With different values in the tier, the line gives the range instead of "N points each".
    assert.match(flat(await site.page.locator('.rules-list .t-daily').innerText()), new RegExp(`${firstDaily.points}–${firstDaily.points + 2} points each, every day$`));
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('the whole view', () => {
  // Taking part happens on the site, by signing in and ticking activities. Nothing on
  // this view may offer another way: nothing to download, fill in or send.
  const ANOTHER_WAY = /upload|tracker|pdf|xlsx|excel|spreadsheet|paper|bonus/i;
  let member;

  before(async () => {
    member = await joinByApi({ name: 'Rhea Reader', now: NOW });
  });

  for (const [device, viewport] of [['a phone', PHONE], ['a desktop screen', DESKTOP]]) {
    for (const who of ['a visitor', 'a signed-in participant']) {
      test(`on ${device}, ${who} finds "Why we do this", "How it works" and the prizes that are set, and no other way to take part`, async () => {
        // Two sections when no prize is set, three when any is.
        const { settings } = await fetchState(NOW);
        const hasPrizes = [settings.prize_1, settings.prize_2, settings.prize_3].some((prize) => prize !== '');
        const headings = ['Why we do this', 'How it works', ...(hasPrizes ? ['Prizes'] : [])];
        const site = await openSite(browser, { now: NOW, viewport });
        if (who !== 'a visitor') await adoptSession(site.context, member);
        if (who !== 'a visitor') await answerPhotoPromptBeforehand(site.context);
        await site.goto('/#rules');
        const { page } = site;
        const view = page.locator('.view-rules');

        assert.deepEqual(await view.locator('h1').allTextContents(), ['Rules']);
        assert.deepEqual(await view.locator('h2, h3, h4').allTextContents(), headings);
        assert.deepEqual(
          await view.locator('section').evaluateAll((sections) => sections.map((section) => section.querySelector('h2').textContent)),
          headings,
        );

        // It is a page to read: there is nothing on it to press, pick or fill in.
        assert.equal(await view.locator('input, select, textarea, button').count(), 0);
        assert.equal(await view.locator('a[download], a[href*="/api/"]').count(), 0);
        assert.equal(await page.locator('input[type="file"]').count(), 0);
        const controlNames = await view.locator('a, button, [role="button"]').evaluateAll((controls) => controls
          .map((control) => `${control.getAttribute('aria-label') ?? ''} ${control.textContent}`));
        assert.deepEqual(controlNames.filter((name) => ANOTHER_WAY.test(name)), []);
        assert.doesNotMatch(await view.innerText(), ANOTHER_WAY);
        assert.doesNotMatch(await view.evaluate((node) => node.textContent), ANOTHER_WAY);

        // The maximum score closes "How it works", and the last line of the last section
        // closes the page: scrolled to the end it stands clear of the tab bar (on a phone)
        // and of the window's edge.
        const end = await page.evaluate(() => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          const rules = document.querySelector('.view-rules');
          const sections = rules.querySelectorAll('section');
          const maximum = rules.querySelector('.rules-list > li:last-child');
          const last = sections[sections.length - 1].lastElementChild.lastElementChild;
          const tabBar = document.querySelector('.tabbar');
          const fixedBar = getComputedStyle(tabBar).position === 'fixed';
          return {
            maximumClosesHowItWorks: maximum.classList.contains('max') && sections[1].lastElementChild.lastElementChild === maximum,
            lastIsMaximum: last === maximum,
            lastClosesThePage: last.tagName === 'LI' && rules.lastElementChild.contains(last)
              && rules.lastElementChild.lastElementChild === sections[sections.length - 1],
            bottom: last.getBoundingClientRect().bottom,
            floor: fixedBar ? tabBar.getBoundingClientRect().top : window.innerHeight,
          };
        });
        assert.equal(end.maximumClosesHowItWorks, true, 'nothing comes after the maximum score in "How it works"');
        assert.equal(end.lastIsMaximum, !hasPrizes, 'only the prizes may come after the maximum score');
        assert.equal(end.lastClosesThePage, true, 'nothing comes after the last section');
        assert.equal(end.floor - end.bottom >= 24, true, `${Math.round(end.floor - end.bottom)} px of air under the last line`);
        assert.equal(await hasNoSidewaysScroll(page), true);
        site.watch.assertClean();
        await site.context.close();
      });
    }
  }
});
