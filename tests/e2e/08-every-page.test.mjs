// Every page of the site, on a phone and on a desktop screen, signed out and signed in:
// nothing in the console, no failed request, no content-security-policy violation, no
// request to another host, and no sideways scrolling. Also the team's logo in its two
// places, and the page for an address that does not exist.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, DESKTOP, PHONE, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchState, hasNoSidewaysScroll,
  idsByTier, joinByApi, launchBrowser, logByApi, openSite, resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const VIEWPORTS = [['a phone', PHONE], ['a desktop screen', DESKTOP]];
const PARTICIPANT_VIEWS = ['today', 'board', 'me', 'rules'];
const PANEL_SECTIONS = ['overview', 'participants', 'activities', 'settings', 'danger'];

let browser;
let member;

// A challenge with something on every screen: people, check-ins and an announcement.
before(async () => {
  const admin = await resetChallenge();
  const { activities } = await fetchState(NOW);
  const ids = idsByTier(activities);
  member = await joinByApi({ name: 'Vera Visitor', now: at('2026-12-02') });
  const others = await Promise.all(['Walt', 'Xena', 'Yuri'].map((name) => joinByApi({ name: `${name} Walker`, now: at('2026-12-03') })));
  for (const date of ['2026-12-08', '2026-12-09', TODAY]) {
    await logByApi(member, date, [...ids.daily.slice(0, 6), ...(date === TODAY ? [ids.weekly[0], ids.monthly[0]] : [])], at(date));
    await logByApi(others[0], date, ids.daily.slice(0, 9), at(date));
  }
  await logByApi(others[1], TODAY, ids.daily, at(TODAY));
  expectOk(await admin.put('/api/admin/settings', { announcement: 'Week two starts now. Keep going!' }));
  browser = await launchBrowser();
});
after(() => browser?.close());

/** One heading of the top level, and landmarks, on whatever view is showing. */
async function assertPageSkeleton(page, label) {
  assert.equal(await page.locator('main h1:visible').count(), 1, `${label}: exactly one main heading`);
  assert.equal(await hasNoSidewaysScroll(page), true, `${label}: no sideways scrolling`);
  const unnamed = await page.locator('button:visible, a[href]:visible').evaluateAll((controls) => controls
    .filter((control) => !(control.getAttribute('aria-label') || control.textContent.trim() || control.title))
    .map((control) => control.outerHTML.slice(0, 120)));
  assert.deepEqual(unnamed, [], `${label}: every button and link has a name`);
}

// People take part on the site itself, by signing in and ticking activities. No screen
// of the participant app may word, link to or ask for any other way.
const ANOTHER_WAY = /upload|tracker|pdf|xlsx|excel|spreadsheet|paper|bonus/i;

/** Nothing on the page, shown or only read out, offers another way to take part. */
async function assertOnlineOnly(page, label) {
  assert.doesNotMatch(await page.locator('body').innerText(), ANOTHER_WAY, `${label}: what is shown`);
  const said = await page.evaluate(() => [
    document.body.textContent,
    ...[...document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')]
      .flatMap((node) => ['aria-label', 'title', 'placeholder', 'alt'].map((name) => node.getAttribute(name) ?? '')),
  ].join('\n'));
  assert.doesNotMatch(said, ANOTHER_WAY, `${label}: what is in the page, hidden parts and labels included`);
  assert.equal(await page.locator('input[type="file"], a[download], a[href*="/api/"]').count(), 0, `${label}: no file to pick or to fetch`);
}

for (const [device, viewport] of VIEWPORTS) {
  describe(`the participant app on ${device}`, () => {
    test('a visitor can open every view cleanly', async () => {
      const site = await openSite(browser, { now: NOW, viewport });
      for (const view of PARTICIPANT_VIEWS) {
        await site.goto(`/#${view}`);
        await assertPageSkeleton(site.page, `#${view} signed out`);
        await assertOnlineOnly(site.page, `#${view} signed out`);
      }
      // Today and Me show the join form to a visitor, and no request was needed to find that out.
      await site.goto('/#me');
      await site.page.locator('.view-auth').waitFor();
      site.watch.assertClean();
      await site.context.close();
    });

    test('a signed-in participant can open every view, the profile sheet and the account settings cleanly', async () => {
      const site = await openSite(browser, { now: NOW, viewport });
      await adoptSession(site.context, member);
      await answerPhotoPromptBeforehand(site.context);
      for (const view of PARTICIPANT_VIEWS) {
        await site.goto(`/#${view}`);
        await assertPageSkeleton(site.page, `#${view} signed in`);
        await assertOnlineOnly(site.page, `#${view} signed in`);
      }
      const { page } = site;
      await site.goto('/#board');
      await page.locator(`.board [data-user-id="${member.id}"]`).click();
      await page.locator('dialog.sheet[open] .cal').waitFor();
      assert.equal(await hasNoSidewaysScroll(page), true);
      await assertOnlineOnly(page, 'the profile sheet');
      await page.keyboard.press('Escape');

      await site.goto('/#me');
      await page.getByRole('button', { name: 'Account settings' }).click();
      await page.locator('#account-panel:not([hidden])').waitFor();
      assert.equal(await hasNoSidewaysScroll(page), true);
      await assertOnlineOnly(page, 'the account settings');
      assert.equal(await page.locator('.banner .banner-text').innerText(), 'Week two starts now. Keep going!');
      site.watch.assertClean();
      await site.context.close();
    });

    test('an address that does not exist gets the not-found page, with a way home', async () => {
      const site = await openSite(browser, { now: NOW, viewport });
      site.watch.expectFailure({ status: 404, path: '/no-such-page' });
      const response = await site.page.goto(`${BASE_URL}/no-such-page`);
      assert.equal(response.status(), 404);
      assert.equal(await site.page.locator('h1').count(), 1);
      await assertOnlineOnly(site.page, 'the not-found page');
      await site.page.getByRole('link', { name: 'Go to the home page' }).click();
      await site.page.locator('.view-board').waitFor();
      site.watch.assertClean();
      await site.context.close();
    });
  });

  describe(`the organizer panel on ${device}`, () => {
    test('the gate and every section open cleanly, with their dialogs', async () => {
      const panel = await openSite(browser, { now: NOW, viewport });
      // Arriving without a session shows the gate at once: no request is refused on the way.
      await panel.goto('/admin/');
      await panel.page.locator('#gate:not([hidden])').waitFor();
      assert.equal(await hasNoSidewaysScroll(panel.page), true);
      panel.watch.assertClean();

      await signInAsOrganizer(panel);
      const { page } = panel;
      for (const section of PANEL_SECTIONS) {
        await page.locator(`#tabs .tab[data-view="${section}"]`).click();
        await page.locator(`#view-${section}:not([hidden])`).waitFor();
        assert.equal(await page.locator('#view-' + section + ' h1').count(), 1, `${section}: one main heading`);
        assert.equal(await hasNoSidewaysScroll(page), true, `${section}: no sideways scrolling`);
      }

      await page.locator('#tabs .tab[data-view="participants"]').click();
      const row = page.locator(`#view-participants tr[data-user-id="${member.id}"]`);
      for (const action of ['Edit check-ins for Vera Visitor', 'Edit details for Vera Visitor', 'Reset the PIN for Vera Visitor', 'Remove Vera Visitor']) {
        await row.getByRole('button', { name: action }).click();
        const dialog = page.locator('dialog.dlg[open]');
        await dialog.waitFor();
        if (action.startsWith('Edit check-ins')) await dialog.locator('.cal').waitFor();
        assert.equal(await hasNoSidewaysScroll(page), true, `${action}: no sideways scrolling`);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
      }
      await page.locator('#refresh').click();
      await page.locator('#toasts .toast', { hasText: 'Everything is up to date.' }).waitFor();
      panel.watch.assertClean();
      await panel.context.close();
    });
  });
}

describe("the team's logo", () => {
  test('sits in an ink band under the hero and drifts in a strip at the very bottom, with no caption', async () => {
    const site = await openSite(browser, { now: NOW });
    await site.goto('/');
    const { page } = site;

    const band = page.locator('.view-board .logo-band');
    const bandMark = band.getByRole('img', { name: 'Invictus' });
    assert.equal(await bandMark.count(), 1);
    const bandLook = await band.evaluate((node) => {
      const style = getComputedStyle(node);
      const mark = node.querySelector('.logo-mark');
      const markStyle = getComputedStyle(mark);
      return {
        background: style.backgroundColor,
        ink: getComputedStyle(document.documentElement).getPropertyValue('--text').trim(),
        width: node.getBoundingClientRect().width,
        viewport: document.documentElement.clientWidth,
        markHeight: mark.getBoundingClientRect().height,
        mask: markStyle.maskImage || markStyle.webkitMaskImage,
        text: node.textContent.trim(),
        afterButtons: Boolean(document.querySelector('.hero .cta').compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING),
        beforeWhy: Boolean(node.compareDocumentPosition(document.querySelector('.view-board .why')) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
    const toRgb = (hex) => `rgb(${[1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)).join(', ')})`;
    assert.equal(bandLook.background, toRgb(bandLook.ink), 'the band is the scoreboard ink fill');
    assert.equal(bandLook.width, bandLook.viewport, 'full width on a phone');
    assert.equal(Math.round(bandLook.markHeight), 96);
    assert.match(bandLook.mask, /\/brand\/invictus\.svg/);
    assert.equal(bandLook.text, '', 'no caption');
    assert.deepEqual([bandLook.afterButtons, bandLook.beforeWhy], [true, true]);

    const marquee = page.locator('.view-board .logo-marquee');
    assert.equal(await marquee.getAttribute('aria-hidden'), 'true');
    const strip = await marquee.evaluate((node) => {
      const view = node.closest('.view');
      const track = node.querySelector('.marquee-track');
      const marks = [...node.querySelectorAll('.logo-mark')];
      return {
        isLast: view.lastElementChild === node,
        markHeight: marks[0].getBoundingClientRect().height,
        copies: node.querySelectorAll('.marquee-row').length,
        animation: getComputedStyle(track).animationName,
        text: node.textContent.trim(),
        bottom: node.getBoundingClientRect().bottom + window.scrollY,
        pageHeight: document.documentElement.scrollHeight,
        tabBarHeight: document.querySelector('.tabbar').getBoundingClientRect().height,
      };
    });
    assert.equal(strip.isLast, true, 'the very last thing on the view');
    assert.equal(Math.round(strip.markHeight), 48);
    assert.equal(strip.copies, 2, 'two copies of the row make the loop seamless');
    assert.equal(strip.animation, 'marquee-drift');
    assert.equal(strip.text, '', 'no caption');
    assert.equal(strip.pageHeight - strip.bottom >= strip.tabBarHeight, true, 'scrolled to the end, the strip is clear of the tab bar');

    // It moves, right to left, and stops while the pointer is over it.
    const offset = () => page.locator('.marquee-track').evaluate((track) => new DOMMatrixReadOnly(getComputedStyle(track).transform).m41);
    const start = await offset();
    await page.waitForTimeout(700);
    const later = await offset();
    assert.equal(later < start, true, `drifting left: ${start} → ${later}`);
    const visitorText = (await page.locator('.view-board').innerText()).toLowerCase();
    assert.equal(/sponsor|presented by/.test(visitorText), false);
    assert.equal(await hasNoSidewaysScroll(page), true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('pauses under the pointer, and stands still for people who asked for less motion', async () => {
    const desktop = await openSite(browser, { now: NOW, viewport: DESKTOP });
    await desktop.goto('/');
    const marquee = desktop.page.locator('.logo-marquee');
    await marquee.scrollIntoViewIfNeeded();
    await marquee.hover();
    assert.equal(await desktop.page.locator('.marquee-track').evaluate((track) => getComputedStyle(track).animationPlayState), 'paused');
    const bandHeight = await desktop.page.locator('.logo-band .logo-mark').evaluate((mark) => mark.getBoundingClientRect().height);
    assert.equal(Math.round(bandHeight), 128, 'the band logo is larger on a desktop screen');
    desktop.watch.assertClean();
    await desktop.context.close();

    const still = await openSite(browser, { now: NOW, reducedMotion: 'reduce' });
    await still.goto('/');
    const state = await still.page.locator('.marquee-track').evaluate((track) => {
      const visibleRows = [...track.querySelectorAll('.marquee-row')].filter((row) => getComputedStyle(row).display !== 'none');
      const rowBox = visibleRows[0].getBoundingClientRect();
      return {
        animation: getComputedStyle(track).animationName,
        rows: visibleRows.length,
        rowCentre: rowBox.left + rowBox.width / 2,
        viewportCentre: document.documentElement.clientWidth / 2,
        transform: getComputedStyle(track).transform,
      };
    });
    assert.equal(state.animation, 'none');
    assert.equal(state.rows, 1, 'one static row');
    assert.equal(Math.abs(state.rowCentre - state.viewportCentre) < 30, true, 'centred');
    assert.equal(await hasNoSidewaysScroll(still.page), true);
    still.watch.assertClean();
    await still.context.close();
  });

  test('does not appear in the organizer panel or on the other views', async () => {
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#rules');
    assert.equal(await site.page.locator('.logo-mark').count(), 0);
    await site.goto('/admin/');
    assert.equal(await site.page.locator('.logo-mark').count(), 0);
    site.watch.assertClean();
    await site.context.close();
  });
});

// The organizer panel's Notifications section, with something in each of its parts: the
// default reminder, and a member with notifications on (on the stand-in push service of
// tests/support/push-service.mjs), so that "Send now" asks before sending.
describe('the Notifications section of the organizer panel', () => {
  let push;
  let device;
  before(async () => {
    const { MockPushService } = await import('../support/push-service.mjs');
    push = await MockPushService.start();
    device = push.newDevice();
    expectOk(await member.client.put('/api/me/push', device.subscription, { now: NOW }));
  });
  after(async () => {
    if (device) expectOk(await member.client.request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint }, now: NOW }));
    await push?.stop();
  });

  for (const [deviceName, viewport] of VIEWPORTS) {
    test(`opens cleanly on ${deviceName}, with its forms and confirmations`, async () => {
      const panel = await openSite(browser, { now: NOW, viewport });
      await signInAsOrganizer(panel);
      const { page } = panel;
      const view = page.locator('#view-notifications');
      await page.locator('#tabs .tab[data-view="notifications"]').click();
      await view.locator('#push-status').waitFor();
      assert.equal(await view.locator('h1').count(), 1, 'one main heading');
      assert.equal(await hasNoSidewaysScroll(page), true, 'no sideways scrolling');
      const unnamed = await view.locator('button:visible, a[href]:visible, input:visible, textarea:visible, select:visible')
        .evaluateAll((controls) => controls
          .filter((control) => !(control.getAttribute('aria-label') || control.labels?.length || control.textContent.trim()))
          .map((control) => control.outerHTML.slice(0, 120)));
      assert.deepEqual(unnamed, [], 'every control has a name');

      const dialog = page.locator('dialog.dlg[open]');
      const openAndClose = async (label, opens) => {
        await opens();
        await dialog.waitFor();
        assert.equal(await hasNoSidewaysScroll(page), true, `${label}: no sideways scrolling`);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
      };
      await openAndClose('the add form', () => view.getByRole('button', { name: 'Add an automatic notification' }).click());
      await openAndClose('the edit form', () => view.getByRole('button', { name: 'Edit the 7:00 PM notification' }).click());
      await openAndClose('the delete confirmation', () => view.getByRole('button', { name: 'Delete the 7:00 PM notification' }).click());
      await openAndClose('the send confirmation', async () => {
        await page.locator('#push-message').fill('See you at the finish line, {first_name}!');
        await view.getByRole('button', { name: 'Send now' }).click();
      });
      assert.deepEqual(push.received(), [], 'nothing was sent');
      panel.watch.assertClean();
      await panel.context.close();
    });
  }
});
