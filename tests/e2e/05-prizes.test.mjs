// The prizes for the top three: a section in front of the leaderboard on the home view
// and a third section under Rules, written from the three prize settings. A place whose
// prize is empty is left out; with all three empty there is no section anywhere.
//
// Nothing here knows the organizer's wording: the defaults are read from /api/state,
// and the tests that need other prizes set their own.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  DESKTOP, PHONE, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchState, hasNoSidewaysScroll,
  joinByApi, launchBrowser, openSite, resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const NOW = at('2026-12-10', '09:00');
const SMALL_PHONE = { width: 320, height: 640 };
const CAPTION = 'Top 3 on the final leaderboard win';
const HELP = 'Shown on the home page and the Rules page. Leave a place empty to hide it; leave all three empty to hide the section.';
const KEYS = ['prize_1', 'prize_2', 'prize_3'];
const VIEWS = [['the home view', '/#board', '.view-board'], ['the Rules view', '/#rules', '.view-rules']];

let browser;
let admin;
let defaults;
let member;

const prizesOf = (settings) => Object.fromEntries(KEYS.map((key) => [key, settings[key]]));
const setPrizes = async (prizes) => expectOk(await admin.put('/api/admin/settings', prizes));

before(async () => {
  admin = await resetChallenge();
  defaults = prizesOf((await fetchState(NOW)).settings);
  member = await joinByApi({ name: 'Petra Prizewatcher', now: NOW });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  if (admin && defaults) await setPrizes(defaults);
});

/** The section as a view shows it: heading, caption and one `[marker, text]` pair per row. */
async function readPrizes(page, view) {
  const section = page.locator(`${view} section.prizes`);
  if (await section.count() === 0) return null;
  return section.evaluate((node) => ({
    heading: node.querySelector('h2').textContent,
    headingFont: getComputedStyle(node.querySelector('h2')).fontFamily,
    caption: node.querySelector('.prizes-note').textContent,
    rows: [...node.querySelectorAll('.prize')].map((row) => [
      row.querySelector('.prize-place').textContent, row.querySelector('.prize-text').textContent,
    ]),
    elements: node.querySelectorAll('.prize-text *').length,
  }));
}

/** The fill of each place marker, and the fills the gold, silver and bronze tokens give. */
function markerColours(page, view) {
  return page.locator(`${view} section.prizes`).evaluate((node) => {
    const fillOf = (token) => {
      const probe = document.createElement('i');
      probe.style.background = `var(${token})`;
      node.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    };
    return {
      markers: [...node.querySelectorAll('.prize-place')].map((marker) => getComputedStyle(marker).backgroundColor),
      medals: ['--gold', '--silver', '--bronze'].map(fillOf),
    };
  });
}

describe('with the prizes a new challenge starts with', () => {
  for (const [device, viewport] of [['a phone', PHONE], ['a desktop screen', DESKTOP]]) {
    for (const who of ['a visitor', 'a signed-in participant']) {
      test(`on ${device}, ${who} finds the three prizes in front of the leaderboard and under Rules`, async () => {
        const expected = [['1st', defaults.prize_1], ['2nd', defaults.prize_2], ['3rd', defaults.prize_3]];
        for (const [, prize] of expected) assert.notEqual(prize, '', 'this test needs three default prizes');
        const site = await openSite(browser, { now: NOW, viewport });
        if (who !== 'a visitor') await adoptSession(site.context, member);
        if (who !== 'a visitor') await answerPhotoPromptBeforehand(site.context);
        const { page } = site;

        for (const [name, path, view] of VIEWS) {
          await site.goto(path);
          const shown = await readPrizes(page, view);
          assert.equal(shown.heading, 'Prizes', name);
          assert.equal(shown.caption, CAPTION, name);
          assert.deepEqual(shown.rows, expected, name);
          assert.equal(shown.headingFont, await page.locator(`${view} .sec-head`).first().evaluate((node) => getComputedStyle(node).fontFamily), name);
          const { markers, medals } = await markerColours(page, view);
          assert.deepEqual(markers, medals, `${name}: gold, silver and bronze`);
          assert.equal(await page.locator('section.prizes').count(), 1, `${name}: the section appears once`);
          assert.equal(await hasNoSidewaysScroll(page), true, name);
        }

        // Home: after the hero, the logo and (for a visitor) "Why we do this"; right in front of the leaderboard.
        await site.goto('/#board');
        const place = await page.locator('.view-board section.prizes').evaluate((node) => {
          const follows = (selector) => {
            const other = document.querySelector(selector);
            return other === null ? null : Boolean(other.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
          };
          return {
            next: node.nextElementSibling.id,
            afterHero: follows('.view-board .hero'),
            afterLogo: follows('.view-board .logo-band'),
            afterWhy: follows('.view-board .why'),
            abovePodiumOrList: node.getBoundingClientRect().bottom <= document.querySelector('#leaderboard').getBoundingClientRect().top + 1,
          };
        });
        assert.deepEqual(place, {
          next: 'leaderboard', afterHero: true, afterLogo: true, afterWhy: who === 'a visitor' ? true : null, abovePodiumOrList: true,
        });

        // Rules: the third section, after "How it works".
        await site.goto('/#rules');
        assert.deepEqual(
          await page.locator('.view-rules section h2').allTextContents(),
          ['Why we do this', 'How it works', 'Prizes'],
        );
        site.watch.assertClean();
        await site.context.close();
      });
    }
  }
});

describe('with prizes the organizer typed', () => {
  test('markup and an 80-character prize show as plain text and never make the page scroll sideways', async (t) => {
    t.after(() => setPrizes(defaults));
    const typed = {
      prize_1: '<b>x</b> & <img src=x onerror="window.prizeRan = 1"> <i onclick="x()">y</i>',
      prize_2: 'W'.repeat(80),
      prize_3: 'A weekend for two with the whole team, travel and a hotel room included, in 2027',
    };
    const saved = prizesOf((await setPrizes(typed)).settings);
    assert.deepEqual(saved, typed, 'the server keeps the text as typed');
    assert.deepEqual([[...saved.prize_2].length, [...saved.prize_3].length], [80, 80]);

    for (const viewport of [SMALL_PHONE, PHONE, DESKTOP]) {
      const site = await openSite(browser, { now: NOW, viewport });
      const { page } = site;
      for (const [name, path, view] of VIEWS) {
        const where = `${name} at ${viewport.width} px`;
        await site.goto(path);
        const shown = await readPrizes(page, view);
        assert.deepEqual(shown.rows, [['1st', typed.prize_1], ['2nd', typed.prize_2], ['3rd', typed.prize_3]], where);
        assert.equal(shown.elements, 0, `${where}: no element was made from the text`);
        assert.equal(await page.locator(`${view} .prizes :is(b, img, i)`).count(), 0, where);
        assert.equal(await page.evaluate(() => window.prizeRan), undefined, where);
        assert.equal(await hasNoSidewaysScroll(page), true, where);
        const fits = await page.locator(`${view} .prize`).evaluateAll((rows) => rows.every((row) => {
          const marker = row.querySelector('.prize-place').getBoundingClientRect();
          const text = row.querySelector('.prize-text').getBoundingClientRect();
          const box = row.getBoundingClientRect();
          return box.left >= 0 && box.right <= document.documentElement.clientWidth
            && text.right <= box.right + 0.5 && text.left >= marker.right && marker.width >= 40;
        }));
        assert.equal(fits, true, `${where}: every row stays inside the page, the text beside its marker`);
      }
      site.watch.assertClean();
      await site.context.close();
    }
  });

  test('a place without a prize is left out', async (t) => {
    t.after(() => setPrizes(defaults));
    await setPrizes({ prize_1: 'A signed jersey', prize_2: '', prize_3: 'A team mug' });
    const site = await openSite(browser, { now: NOW });
    for (const [name, path, view] of VIEWS) {
      await site.goto(path);
      const shown = await readPrizes(site.page, view);
      assert.deepEqual(shown.rows, [['1st', 'A signed jersey'], ['3rd', 'A team mug']], name);
      const { markers, medals } = await markerColours(site.page, view);
      assert.deepEqual(markers, [medals[0], medals[2]], `${name}: third place keeps its bronze`);
    }
    site.watch.assertClean();
    await site.context.close();
  });

  test('with no prize at all there is no section: the home view goes straight to the leaderboard and Rules has its two sections', async (t) => {
    t.after(() => setPrizes(defaults));
    await setPrizes({ prize_1: '', prize_2: '', prize_3: '' });
    for (const [viewport, who] of [PHONE, DESKTOP].flatMap((size) => [[size, 'a visitor'], [size, 'a signed-in participant']])) {
      const site = await openSite(browser, { now: NOW, viewport });
      if (who !== 'a visitor') await adoptSession(site.context, member);
      if (who !== 'a visitor') await answerPhotoPromptBeforehand(site.context);
      const { page } = site;
      for (const [name, path, view] of VIEWS) {
        await site.goto(path);
        assert.equal(await readPrizes(page, view), null, name);
        assert.equal(await page.locator('.prizes, .prize, .prizes-note').count(), 0, name);
        assert.equal((await page.locator(`${view} h2`).allTextContents()).includes('Prizes'), false, name);
        assert.doesNotMatch(await page.locator(view).innerText(), /prizes|final leaderboard/i, name);
      }

      await site.goto('/#board');
      const home = await page.locator('#leaderboard').evaluate((board) => ({
        firstInItsColumn: board.parentElement.firstElementChild === board,
        emptyBoxes: [...document.querySelectorAll('.view-board div:empty')].filter((box) => box.getBoundingClientRect().height > 0).length,
      }));
      assert.deepEqual(home, { firstInItsColumn: true, emptyBoxes: 0 }, 'nothing, not even a gap, stands where the prizes were');

      await site.goto('/#rules');
      assert.deepEqual(
        await page.locator('.view-rules section').evaluateAll((sections) => sections.map((section) => section.querySelector('h2').textContent)),
        ['Why we do this', 'How it works'],
      );
      const closing = await page.locator('.view-rules').evaluate((rules) => {
        const maximum = rules.querySelector('.rules-list > li.max');
        return rules.lastElementChild.lastElementChild.lastElementChild.lastElementChild === maximum;
      });
      assert.equal(closing, true, 'the maximum score is the last thing on the page again');
      site.watch.assertClean();
      await site.context.close();
    }
  });

  test('a page that is already open follows a change of prizes', async (t) => {
    t.after(() => setPrizes(defaults));
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#board');
    assert.equal((await readPrizes(site.page, '.view-board')).rows.length, 3);
    // Coming back online makes the page fetch the state again, as its timer does.
    const refresh = () => site.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await setPrizes({ prize_1: '', prize_2: '', prize_3: '' });
    await refresh();
    await site.page.locator('.view-board .prizes').waitFor({ state: 'detached' });
    assert.equal(await site.page.locator('#leaderboard').evaluate((board) => board.parentElement.firstElementChild === board), true);
    await setPrizes({ prize_1: '', prize_2: 'Runner-up medal', prize_3: '' });
    await refresh();
    await site.page.locator('.view-board .prize-text', { hasText: 'Runner-up medal' }).waitFor();
    assert.deepEqual((await readPrizes(site.page, '.view-board')).rows, [['2nd', 'Runner-up medal']]);
    assert.equal(await site.page.locator('.view-board .prizes').evaluate((node) => node.nextElementSibling.id), 'leaderboard');
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('the organizer', () => {
  test('edits the three prizes under Settings, and the public page follows', async (t) => {
    t.after(() => setPrizes(defaults));
    const panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
    await signInAsOrganizer(panel);
    const { page } = panel;
    await panel.goto('/admin/#settings');
    await page.locator('#view-settings:not([hidden])').waitFor();

    const group = page.locator('#settings-form .settings-group', { has: page.locator('#setting-prize_1') });
    assert.equal(await group.locator('.group-title').textContent(), 'Prizes');
    assert.equal(await group.locator('.group-lead').textContent(), HELP);
    assert.deepEqual(await group.locator('label').allTextContents(), ['1st place', '2nd place', '3rd place']);
    const inputs = KEYS.map((key) => page.locator(`#setting-${key}`));
    for (const [index, key] of KEYS.entries()) {
      assert.equal(await inputs[index].inputValue(), defaults[key], key);
      assert.equal(await inputs[index].getAttribute('maxlength'), '80', key);
      assert.equal(await page.getByLabel(['1st place', '2nd place', '3rd place'][index], { exact: true }).getAttribute('id'), `setting-${key}`);
    }
    // Typing stops at the limit.
    await inputs[0].fill('');
    await inputs[0].pressSequentially('x'.repeat(85));
    assert.equal(await inputs[0].inputValue(), 'x'.repeat(80));

    const typed = { prize_1: 'A signed jersey', prize_2: '', prize_3: 'A   team  mug ' };
    for (const [index, key] of KEYS.entries()) await inputs[index].fill(typed[key]);
    assert.equal(await page.locator('#settings-form .save-status').textContent(), '3 unsaved changes');
    const sent = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/api/admin/settings'));
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.locator('#toasts .toast', { hasText: 'Settings saved.' }).waitFor();
    assert.deepEqual((await sent).postDataJSON(), { prize_1: 'A signed jersey', prize_2: '', prize_3: 'A   team  mug' });
    assert.equal(await inputs[2].inputValue(), 'A team mug', 'the form shows the text as it was stored');
    assert.equal(await page.locator('#settings-form .save-status').textContent(), 'No unsaved changes');
    assert.deepEqual(prizesOf((await fetchState(NOW)).settings), { prize_1: 'A signed jersey', prize_2: '', prize_3: 'A team mug' });

    const site = await openSite(browser, { now: NOW });
    for (const [name, path, view] of VIEWS) {
      await site.goto(path);
      assert.deepEqual((await readPrizes(site.page, view)).rows, [['1st', 'A signed jersey'], ['3rd', 'A team mug']], name);
    }

    // Emptying all three takes the section away.
    for (const input of inputs) await input.fill('');
    await page.locator('#toasts .toast-close').evaluateAll((buttons) => buttons.forEach((button) => button.click()));
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.locator('#toasts .toast', { hasText: 'Settings saved.' }).waitFor();
    for (const [name, path, view] of VIEWS) {
      await site.goto(path);
      assert.equal(await readPrizes(site.page, view), null, name);
    }
    assert.equal(await hasNoSidewaysScroll(page), true);
    site.watch.assertClean();
    panel.watch.assertClean();
    await site.context.close();
    await panel.context.close();
  });

  test('finds the three fields usable on a phone', async () => {
    const panel = await openSite(browser, { now: NOW });
    await signInAsOrganizer(panel);
    await panel.goto('/admin/#settings');
    await panel.page.locator('#setting-prize_3').scrollIntoViewIfNeeded();
    for (const key of KEYS) {
      const box = await panel.page.locator(`#setting-${key}`).boundingBox();
      assert.equal(box.x >= 0 && box.x + box.width <= PHONE.width && box.height >= 44, true, key);
    }
    assert.equal(await hasNoSidewaysScroll(panel.page), true);
    panel.watch.assertClean();
    await panel.context.close();
  });
});
