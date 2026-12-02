// The daily loop: tick, autosave, reload; a burst of taps; a save that fails and
// recovers; then the next day, with yesterday still open and the week's and month's
// activities locked where they already count.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchMe, fetchState, hasNoSidewaysScroll,
  idsByTier, joinByApi, launchBrowser, openSite, resetChallenge, tickedOnScreen, waitUntilSaved,
} from './helpers.mjs';

const DAY_ONE = '2026-12-01';
const DAY_TWO = '2026-12-02';
const DAY_ONE_EVENING = at(DAY_ONE, '18:00');

let browser;
let admin;
let state;
let ids;

before(async () => {
  admin = await resetChallenge();
  state = await fetchState(DAY_ONE_EVENING);
  ids = idsByTier(state.activities);
  browser = await launchBrowser();
});
after(() => browser?.close());

const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const ascending = (list) => [...list].sort((a, b) => a - b);
const pointsOf = (activityIds) => state.activities
  .filter((activity) => activityIds.includes(activity.id))
  .reduce((sum, activity) => sum + activity.points, 0);
const row = (page, id) => page.locator(`.view-today button.act[data-id="${id}"]`);
const labelOf = (id) => state.activities.find((activity) => activity.id === id).label;

async function signedInSite(name, now, viewport) {
  const person = await joinByApi({ name, now });
  const site = await openSite(browser, { now, viewport });
  await adoptSession(site.context, person);
  await answerPhotoPromptBeforehand(site.context);
  return { ...site, person };
}

describe('live on day 1', () => {
  let site;
  const logged = () => [ids.daily[0], ids.daily[2], ids.daily[4], ids.weekly[1], ids.monthly[0]];

  before(async () => {
    site = await signedInSite('Dana Daily', DAY_ONE_EVENING);
  });
  after(() => site.context.close());

  test('a signed-in person lands on Today; ticks save by themselves and reach the server', async () => {
    const { page } = site;
    await site.goto('/');
    await page.locator('.view-today.is-checkin').waitFor();
    assert.equal(flat(await page.locator('.save-slot').innerText()), 'nothing logged yet');
    assert.equal(await page.locator('.view-today button.act').count(), state.activities.length);

    for (const id of logged()) {
      await row(page, id).click();
      assert.equal(await row(page, id).getAttribute('aria-pressed'), 'true', 'a tap shows at once');
    }
    await waitUntilSaved(page);
    assert.match(await page.locator('.save-slot').innerText(), /^Saved/);

    const me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[DAY_ONE].activities, ascending(logged()));
    assert.equal(me.checkins[DAY_ONE].points, pointsOf(logged()));
    assert.deepEqual([me.user.points, me.user.days, me.user.streak], [pointsOf(logged()), 1, 1]);
    site.watch.assertClean();
  });

  test('points and progress on screen are right, and a reload shows the same day', async () => {
    const { page } = site;
    const dailyDone = logged().filter((id) => ids.daily.includes(id)).length;
    const assertDayShown = async () => {
      assert.deepEqual(await tickedOnScreen(page), ascending(logged()));
      assert.equal(flat(await page.locator('.today-pts').innerText()), flat(`+${pointsOf(logged())} pts today`));
      assert.equal(await page.locator('.ring').getAttribute('aria-label'), `${dailyDone} of ${state.scoring.daily_count} daily activities done`);
      assert.equal(flat(await page.locator('.tier-daily .tier-tally').innerText()), `${dailyDone}/${state.scoring.daily_count}`);
      assert.equal(flat(await page.locator('.today-head .daychip').innerText()), flat(`Day 1 of ${state.phase.total_days}`));
    };
    await assertDayShown();
    await page.reload();
    await page.locator('.view-today.is-checkin').waitFor();
    await assertDayShown();
    assert.match(await page.locator('.save-slot').innerText(), /^Saved/);
    site.watch.assertClean();
  });

  test('"Mark all daily" completes the day with a celebration; "Clear" empties the daily list and can be undone', async () => {
    const { page } = site;
    await page.getByRole('button', { name: 'Mark all daily' }).click();
    await page.locator('.celebrate').waitFor();
    assert.equal(await page.locator('.ring.is-full').count(), 1);
    await waitUntilSaved(page);
    let me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[DAY_ONE].activities, ascending([...ids.daily, ids.weekly[1], ids.monthly[0]]));

    const feed = (await fetchState(DAY_ONE_EVENING)).feed.find((item) => item.type === 'checkin' && item.user_id === me.user.id);
    assert.deepEqual([feed.perfect, feed.daily, feed.daily_total], [true, ids.daily.length, ids.daily.length]);

    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await waitUntilSaved(page);
    me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[DAY_ONE].activities, ascending([ids.weekly[1], ids.monthly[0]]), 'weekly and monthly ticks stay');

    await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await waitUntilSaved(page);
    me = await fetchMe(site.context);
    assert.equal(me.checkins[DAY_ONE].activities.length, ids.daily.length + 2);
    site.watch.assertClean();
  });
});

describe('fast fingers and bad connections', () => {
  test('ten taps in quick succession end with the server holding exactly what the screen shows', async () => {
    const site = await signedInSite('Tess Taps', DAY_ONE_EVENING);
    const { page } = site;
    let saves = 0;
    page.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().includes('/api/checkins/')) saves += 1;
    });
    await site.goto('/#today');

    // On, on, on, off, on, on, off, on, on, on: ten taps across six rows.
    const taps = [0, 1, 2, 1, 3, 4, 0, 5, 1, 0].map((index) => ids.daily[index]);
    for (const id of taps) await row(page, id).click({ delay: 0 });
    const expected = ascending([...new Set(taps)].filter((id) => taps.filter((tap) => tap === id).length % 2 === 1));
    assert.deepEqual(await tickedOnScreen(page), expected, 'every tap counted on screen');

    await waitUntilSaved(page);
    assert.deepEqual((await fetchMe(site.context)).checkins[DAY_ONE].activities, expected);
    assert.deepEqual(await tickedOnScreen(page), expected);
    assert.equal(saves <= 4, true, `ten taps were saved in ${saves} requests`);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a save that fails offers a retry and recovers without losing a tap', async () => {
    const site = await signedInSite('Owen Offline', DAY_ONE_EVENING);
    const { page } = site;
    const savePath = `/api/checkins/${DAY_ONE}`;
    site.watch.expectFailure({ path: savePath, aborted: true });
    await site.goto('/#today');

    await row(page, ids.daily[0]).click();
    await waitUntilSaved(page);

    // The connection drops: every save from here on fails.
    await page.route(`**${savePath}`, (route) => route.abort());
    await row(page, ids.daily[1]).click();
    const retry = page.locator('.save-slot .saved.is-error');
    await retry.waitFor();
    assert.equal(await retry.getAttribute('aria-label'), "Couldn't save — retry");
    const retryBox = await retry.boundingBox();
    assert.equal(Math.min(retryBox.width, retryBox.height) >= 44, true, `Retry is a full-size target: ${retryBox.width}×${retryBox.height}`);
    await page.locator('.toast.is-error').getByRole('button', { name: 'Retry' }).waitFor();
    assert.deepEqual((await fetchMe(site.context)).checkins[DAY_ONE].activities, [ids.daily[0]], 'nothing new reached the server');

    // More taps while it is failing are kept too.
    await row(page, ids.daily[2]).click();
    await row(page, ids.weekly[0]).click();
    const wanted = ascending([ids.daily[0], ids.daily[1], ids.daily[2], ids.weekly[0]]);
    assert.deepEqual(await tickedOnScreen(page), wanted);
    const leaving = () => page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(await leaving(), true, 'closing the tab now asks first');

    // The connection is back. Retry is pressed, unless an automatic retry got there first.
    await page.unroute(`**${savePath}`);
    await retry.click({ timeout: 2000 }).catch(() => {});
    await waitUntilSaved(page);
    assert.deepEqual((await fetchMe(site.context)).checkins[DAY_ONE].activities, wanted);
    assert.deepEqual(await tickedOnScreen(page), wanted);
    assert.equal(await page.locator('.toast.is-error').count(), 0, 'the notice goes away once it is saved');
    assert.equal(await leaving(), false);
    site.watch.assertClean();
    await site.context.close();
  });

  test("an answer that is not the API's own (a rate-limit or challenge page in front of it) is a failed save, not a refusal", async () => {
    const site = await signedInSite('Paige Proxied', DAY_ONE_EVENING);
    const { page } = site;
    const savePath = `/api/checkins/${DAY_ONE}`;
    await site.goto('/#today');

    const answers = [
      { status: 429, contentType: 'text/html', body: '<html><title>Error 1027</title><p>Too many requests</p></html>' },
      { status: 403, contentType: 'text/html', body: '<html><p>Checking your browser before you continue</p></html>' },
      { status: 200, contentType: 'text/html', body: '<html><p>Welcome to the hotel Wi-Fi. Accept the terms to continue.</p></html>' },
      {
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: { code: 'rate_limited', message: 'Too many requests. Please wait a moment and try again.' } }),
      },
    ];
    const wanted = [];
    for (const [index, answer] of answers.entries()) {
      const label = `${answer.status} ${answer.contentType}`;
      if (answer.status >= 400) site.watch.expectFailure({ status: answer.status, method: 'PUT', path: savePath });
      await page.route(`**${savePath}`, (route) => route.fulfill(answer));
      wanted.push(ids.daily[index]);
      await row(page, ids.daily[index]).click();

      const retry = page.locator('.save-slot .saved.is-error');
      await retry.waitFor();
      await page.locator('.toast.is-error', { hasText: 'Your ticks are still here' }).getByRole('button', { name: 'Retry' }).waitFor();
      assert.deepEqual(await tickedOnScreen(page), ascending(wanted), `${label}: the tick stays`);
      assert.deepEqual((await fetchMe(site.context)).checkins[DAY_ONE]?.activities ?? [], ascending(wanted.slice(0, -1)), `${label}: nothing new was saved`);

      // The way is clear again. Retry is pressed, unless an automatic retry got there first.
      await page.unroute(`**${savePath}`);
      await retry.click({ timeout: 2000 }).catch(() => {});
      await waitUntilSaved(page);
      assert.deepEqual((await fetchMe(site.context)).checkins[DAY_ONE].activities, ascending(wanted), `${label}: saved once the API answers`);
      assert.equal(await page.locator('.toast.is-error').count(), 0);
    }
    site.watch.assertClean();
    await site.context.close();
  });

  test('an activity the server will not count is un-ticked and explained', async () => {
    const dayTwoNoon = at(DAY_TWO, '12:00');
    const site = await signedInSite('Ivy Ignored', dayTwoNoon);
    const { page } = site;
    await site.goto('/#today');
    await row(page, ids.weekly[0]).waitFor();

    // On another device the same person logs the weekly activity for yesterday; this page does not know yet.
    const elsewhere = await site.context.request.put(`${BASE_URL}/api/checkins/${DAY_ONE}`, { data: { activities: [ids.weekly[0]] } });
    assert.equal(elsewhere.status(), 200);

    await row(page, ids.weekly[0]).click();
    const explanation = page.locator('.toast', { hasText: 'Weekly activities count once per week' });
    await explanation.waitFor();
    assert.equal((await explanation.innerText()).includes('Tue, Dec 1'), true);
    await page.locator('.view-today .act.is-locked', { hasText: labelOf(ids.weekly[0]) }).waitFor();
    assert.deepEqual(await tickedOnScreen(page), []);
    assert.equal((await fetchMe(site.context)).checkins[DAY_TWO], undefined, 'nothing was saved for today');
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('the next day', () => {
  let site;
  const dayOne = () => [ids.daily[0], ids.daily[1], ids.weekly[0], ids.monthly[0]];

  before(async () => {
    site = await signedInSite('Nia Nextday', DAY_ONE_EVENING);
    const saved = await site.context.request.put(`${BASE_URL}/api/checkins/${DAY_ONE}`, { data: { activities: dayOne() } });
    assert.equal(saved.status(), 200);
    await site.setNow(at(DAY_TWO, '12:00'));
  });
  after(() => site.context.close());

  test('what was logged yesterday for the week and the month shows as done and locked today', async () => {
    const { page } = site;
    await site.goto('/#today');
    await page.locator('.view-today.is-checkin').waitFor();
    assert.deepEqual((await page.locator('.today-bar .seg button').allInnerTexts()).map(flat), ['today', 'yesterday']);
    assert.equal(await page.locator('.today-bar .seg button.is-on').innerText().then(flat), 'today');

    for (const id of [ids.weekly[0], ids.monthly[0]]) {
      const locked = page.locator('.view-today .act.is-locked', { hasText: labelOf(id) });
      assert.equal(flat(await locked.locator('.act-note').innerText()), 'done tue, dec 1');
      assert.equal(await row(page, id).count(), 0, 'a locked row is not a button');
    }
    // The other weekly activities are still open today, and the daily list starts empty.
    assert.equal(await row(page, ids.weekly[1]).count(), 1);
    assert.deepEqual(await tickedOnScreen(page), []);

    await row(page, ids.daily[3]).click();
    await waitUntilSaved(page);
    const me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[DAY_TWO].activities, [ids.daily[3]]);
    assert.deepEqual([me.user.days, me.user.streak], [2, 2]);
    site.watch.assertClean();
  });

  test('yesterday is still editable through the date switcher', async () => {
    const { page } = site;
    await page.locator('.today-bar .seg').getByRole('button', { name: 'Yesterday' }).click();
    assert.deepEqual(await tickedOnScreen(page), ascending(dayOne()));
    assert.equal(flat(await page.locator('.today-head .daychip').innerText()), flat(`Day 1 of ${state.phase.total_days}`));
    // Yesterday's own weekly and monthly ticks can be taken back there.
    assert.equal(await row(page, ids.weekly[0]).getAttribute('aria-pressed'), 'true');

    await row(page, ids.daily[1]).click();
    await row(page, ids.daily[5]).click();
    await waitUntilSaved(page);
    const edited = ascending([ids.daily[0], ids.daily[5], ids.weekly[0], ids.monthly[0]]);
    const me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[DAY_ONE].activities, edited);
    assert.equal(me.user.points, pointsOf(edited) + pointsOf([ids.daily[3]]));

    // Switching with the keyboard redraws the view; focus stays on the day that was chosen.
    const today = page.locator('.today-bar .seg').getByRole('button', { name: 'Today' });
    await today.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await tickedOnScreen(page), [ids.daily[3]]);
    assert.equal(await today.evaluate((button) => button === document.activeElement && button.getAttribute('aria-pressed') === 'true'), true);
    site.watch.assertClean();
  });

  test('a day outside the grace window can no longer be edited, here or on the server', async () => {
    const { page } = site;
    await site.setNow(at('2026-12-03', '12:00'));
    await site.goto('/#today');
    await page.locator('.view-today.is-checkin').waitFor();
    assert.deepEqual((await page.locator('.today-bar .seg button').allInnerTexts()).map(flat), ['today', 'yesterday']);

    // Asking for the closed day by address falls back to today.
    await site.goto(`/#today/${DAY_ONE}`);
    assert.equal(flat(await page.locator('.today-head .daychip').innerText()), flat(`Day 3 of ${state.phase.total_days}`));

    // On the calendar the closed day shows what was logged instead of opening for editing.
    await page.locator('.tab[data-tab="me"]').click();
    await page.locator(`.view-me .cal [data-date="${DAY_ONE}"]`).click();
    assert.match(page.url(), /#me$/);
    const detail = page.locator('.view-me .daydetail');
    await detail.waitFor();
    assert.equal((await detail.innerText()).includes(labelOf(ids.monthly[0])), true);
    // A day that is still open goes straight to the check-in.
    await page.locator(`.view-me .cal [data-date="${DAY_TWO}"]`).click();
    await page.waitForURL(new RegExp(`#today/${DAY_TWO}$`));

    site.watch.expectFailure({ status: 403, method: 'PUT', path: `/api/checkins/${DAY_ONE}` });
    const refused = await site.context.request.put(`${BASE_URL}/api/checkins/${DAY_ONE}`, { data: { activities: [ids.daily[0]] } });
    assert.equal(refused.status(), 403);
    assert.equal((await refused.json()).error.code, 'closed');
    site.watch.assertClean();
  });
});

describe('on a small phone, the morning after', () => {
  const dayTwoNoon = at(DAY_TWO, '12:00');
  /** True when the whole switcher is on screen: nothing of it has to be scrolled to, and its last button ends inside it. */
  const switcherIsWhole = (page) => page.locator('.today-bar .seg').evaluate((seg) => {
    const lastButton = seg.lastElementChild.getBoundingClientRect();
    return seg.scrollWidth <= seg.clientWidth && lastButton.right <= seg.getBoundingClientRect().right + 0.5;
  });

  for (const width of [320, 360, 375, 412]) {
    test(`at ${width} px "Yesterday" is never cut off, whatever the save indicator says`, async () => {
      const site = await signedInSite(`Nell Narrow ${width}`, dayTwoNoon, { width, height: 700 });
      const { page } = site;
      await site.goto('/#today');
      await page.locator('.view-today.is-checkin').waitFor();
      assert.deepEqual((await page.locator('.today-bar .seg button').allInnerTexts()).map(flat), ['today', 'yesterday']);
      assert.equal(await switcherIsWhole(page), true, 'with nothing logged yet');
      // Only a phone with the room for it says so beside the switcher; the ring says it on every phone.
      assert.equal(await page.locator('.save-slot .saved.is-idle').isVisible(), width >= 412);
      assert.equal(await page.locator('.ring').getAttribute('aria-label'), `0 of ${state.scoring.daily_count} daily activities done`);

      await row(page, ids.daily[0]).click();
      assert.equal(await switcherIsWhole(page), true, 'while saving');
      await waitUntilSaved(page);
      assert.equal(await page.locator('.save-slot .saved').isVisible(), true, '"Saved" has room at every width');
      assert.equal(await switcherIsWhole(page), true, 'once saved');
      assert.equal(await hasNoSidewaysScroll(page), true);
      site.watch.assertClean();
      await site.context.close();
    });
  }
});

describe('a tier whose activities are worth different amounts', () => {
  test('every row says what it is worth, to a screen reader as well', async (t) => {
    const [first, second] = ids.daily.map((id) => state.activities.find((activity) => activity.id === id));
    const raised = first.points + 1;
    t.after(async () => expectOk(await admin.patch(`/api/admin/activities/${first.id}`, { points: first.points })));
    expectOk(await admin.patch(`/api/admin/activities/${first.id}`, { points: raised }));

    const site = await signedInSite('Mia Mixed', DAY_ONE_EVENING);
    const { page } = site;
    await site.goto('/#today');
    assert.match(flat(await page.locator('.tier-daily .tier-rule').innerText()), new RegExp(`${first.points}–${raised} pts each$`));

    const points = (count) => `${count} ${count === 1 ? 'point' : 'points'}`;
    const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The accessible name is what a screen reader says for the row.
    const named = (activity, worth) => page.getByRole('button', { name: new RegExp(`^${literal(activity.label)}\\s*, ${points(worth)}$`) });
    assert.equal(await named(first, raised).count(), 1);
    assert.equal(await named(second, second.points).count(), 1);
    assert.equal(flat(await row(page, first.id).locator('.act-pts').innerText()), `+${raised}`, 'and shows it');

    // Where the heading already gives the one value, the names stay short.
    const weekly = state.activities.find((activity) => activity.id === ids.weekly[0]);
    assert.equal(await page.getByRole('button', { name: weekly.label, exact: true }).count(), 1);
    site.watch.assertClean();
    await site.context.close();
  });
});
