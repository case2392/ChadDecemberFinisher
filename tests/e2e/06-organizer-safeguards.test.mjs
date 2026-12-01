// The organizer's panel looking after the organizer's work, and after an organizer who
// uses the keyboard or a screen reader: settings changed in two places at once, typed
// text that is about to be thrown away, a day the participant logged while the editor
// was open, a panel left open overnight; and focus, names, titles and contrast.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  ADMIN_PASSWORD, BASE_URL, DESKTOP, at, expectOk, fetchState, idsByTier, joinByApi, launchBrowser, logByApi, openSite,
  resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const TOMORROW = '2026-12-11';
const NOW = at(TODAY, '20:00');
const SECTIONS = ['overview', 'participants', 'trackers', 'activities', 'settings', 'danger'];
// Enough people who have not logged today for the overview to fold its list away behind "Show all".
const QUIET_NAMES = ['Abe Quiet', 'Cara Quiet', 'Dana Quiet', 'Eli Quiet', 'Finn Quiet', 'Gus Quiet', 'Hope Quiet', 'Ivo Quiet', 'June Quiet'];
// WCAG 2.1: what a focus indicator (1.4.11) and text (1.4.3) need against their background.
const MIN_CONTRAST = { focusRing: 3, text: 4.5 };

let browser;
let api;
let panel;
let state;
let ids;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const overview = async (now = NOW) => expectOk(await api.get('/api/admin/overview', { now }));
const userRow = (id) => panel.page.locator(`#view-participants tr[data-user-id="${id}"]`);
const dialog = () => panel.page.locator('dialog.dlg[open]').last();
const toast = (text) => panel.page.locator('#toasts .toast', { hasText: text });
const saveStatus = () => panel.page.locator('#settings-form .save-status').textContent();
const focusedId = () => panel.page.evaluate(() => document.activeElement?.id);
const noDialogLeft = (page = panel.page) => page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);
const focusLandsOn = (id) => panel.page.waitForFunction((wanted) => document.activeElement?.id === wanted, id, { timeout: 5000 });
/** What the participant has logged on a day, as the server has it. */
const loggedOn = async (person, date, now = NOW) => expectOk(await person.client.get('/api/me', { now })).checkins[date]?.activities ?? [];

async function signInAtGate(page) {
  await page.locator('#gate-password').fill(ADMIN_PASSWORD);
  await page.locator('#gate-submit').click();
  await page.locator('#app:not([hidden])').waitFor();
}

/**
 * Loads the panel afresh on one section, signing in when the gate is in front of it.
 * Every test starts this way, so that nothing an earlier test left open or half-typed
 * is in its way.
 */
async function enter(section) {
  const { page } = panel;
  await panel.goto(`/admin/#${section}`);
  if (await page.locator('#gate').isVisible()) await signInAtGate(page);
  await page.locator(`#view-${section}:not([hidden])`).waitFor();
}

/** Goes to another section the way the organizer does, through its tab. */
async function openSection(section) {
  await panel.page.locator(`#tabs .tab[data-view="${section}"]`).click();
  await panel.page.locator(`#view-${section}:not([hidden])`).waitFor();
}

/** Takes down the messages that are up, so that waiting for the next one is not answered by an old one. */
async function dismissToasts() {
  await panel.page.locator('#toasts .toast-close').evaluateAll((buttons) => buttons.forEach((button) => button.click()));
}

async function saveSettings() {
  await dismissToasts();
  await panel.page.getByRole('button', { name: 'Save settings' }).click();
  await toast('Settings saved.').waitFor();
}

/** True when closing the tab now would bring up the browser's "changes may not be saved" question. */
function leavingAsks() {
  return panel.page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
}

/** The WCAG contrast ratio of two colours as the browser reports them ("rgb(23, 22, 15)"). */
function contrast(one, other) {
  const luminance = (colour) => {
    const [red, green, blue] = colour.match(/[\d.]+/g).slice(0, 3).map((part) => {
      const channel = Number(part) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

// The evening of December 10: Ben has logged today, Ada logged yesterday, and nine more
// people have joined and never logged.
before(async () => {
  api = await resetChallenge();
  state = await fetchState(NOW);
  ids = idsByTier(state.activities);
  people.Ada = await joinByApi({ name: 'Ada Member', now: at('2026-12-03') });
  people.Ben = await joinByApi({ name: 'Ben Member', now: at('2026-12-03', '13:00') });
  for (const name of QUIET_NAMES) people[name] = await joinByApi({ name, now: at('2026-12-04') });
  await logByApi(people.Ada, '2026-12-09', ids.daily.slice(0, 2), at('2026-12-09'));
  await logByApi(people.Ben, TODAY, ids.daily.slice(0, 3), at(TODAY));

  browser = await launchBrowser();
  panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
});
after(() => browser?.close());

describe('the password gate', () => {
  test('a wrong password marks the field as invalid, and signing in moves the keyboard into the panel', async () => {
    const { page } = panel;
    await panel.goto('/admin/');
    const password = page.locator('#gate-password');

    panel.watch.expectFailure({ status: 401, method: 'POST', path: '/api/admin/login' });
    await password.fill('not-the-password');
    await page.locator('#gate-submit').click();
    await page.locator('#gate-error:not([hidden])').waitFor();
    assert.equal(await password.getAttribute('aria-invalid'), 'true', 'an empty aria-invalid would mean "not invalid"');
    const colours = await page.evaluate(() => ({
      border: getComputedStyle(document.getElementById('gate-password')).borderTopColor,
      error: getComputedStyle(document.getElementById('gate-error')).color,
    }));
    assert.equal(colours.border, colours.error, 'the field takes the colour of its error line');

    await signInAtGate(page);
    assert.equal(await password.getAttribute('aria-invalid'), null);
    assert.equal(await focusedId(), 'main', 'the keyboard carries on at the top of the section');
    panel.watch.assertClean();
  });
});

describe('with the keyboard or a screen reader', () => {
  test('the browser tab says which section is open', async () => {
    const { page } = panel;
    const { title, subtitle } = (await overview()).settings;
    const titles = [];
    await enter(SECTIONS.at(-1));
    for (const section of SECTIONS) {
      await openSection(section);
      const heading = await page.locator(`#view-${section} h1`).textContent();
      assert.equal(await page.title(), `${heading} · Organizer · ${title} ${subtitle}`);
      titles.push(await page.title());
    }
    assert.equal(new Set(titles).size, SECTIONS.length, 'no two sections share a title');
    panel.watch.assertClean();
  });

  test('"Skip to content" moves the keyboard and leaves the open section alone', async () => {
    const { page } = panel;
    await enter('settings');
    await page.locator('a.skip').focus();
    await page.keyboard.press('Enter');
    assert.equal(new URL(page.url()).hash, '#settings');
    assert.equal(await focusedId(), 'main');
    assert.equal(await page.locator('#view-settings').isVisible(), true);
    assert.equal(flat(await page.locator('#tabs .tab[aria-current="page"]').textContent()), 'Settings');
    panel.watch.assertClean();
  });

  test('sorting the table and "Show all" leave the keyboard on the control that was pressed', async () => {
    const { page } = panel;
    await enter('participants');
    const pointsColumn = page.locator('#view-participants th.c-points');
    await pointsColumn.locator('button').focus();
    await page.keyboard.press('Enter');
    assert.equal(await pointsColumn.getAttribute('aria-sort'), 'descending');
    assert.equal(await page.evaluate(() => document.activeElement.closest('th')?.className), 'c-points');
    await page.keyboard.press('Enter');
    assert.equal(await pointsColumn.getAttribute('aria-sort'), 'ascending', 'a second press, with no other key between, turns the order round');

    await openSection('overview');
    await page.locator('#view-overview').getByRole('button', { name: /^Show all \d+$/ }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Show fewer');
    await page.keyboard.press('Enter');
    assert.match(await page.evaluate(() => document.activeElement.textContent), /^Show all \d+$/);
    panel.watch.assertClean();
  });

  test('"Tick all daily" and "Clear this day" keep the keyboard inside the check-in editor', async () => {
    const { page } = panel;
    await enter('participants');
    await userRow(people.Ada.id).getByRole('button', { name: 'Edit check-ins for Ada Member' }).click();
    const editor = dialog();
    await editor.locator('.cal').waitFor();
    for (const shortcut of ['Tick all daily', 'Clear this day']) {
      await editor.getByRole('button', { name: shortcut }).focus();
      await page.keyboard.press('Enter');
      const focused = await page.evaluate(() => ({
        text: document.activeElement.textContent, inEditor: document.activeElement.closest('dialog[open]') !== null,
      }));
      assert.deepEqual(focused, { text: shortcut, inEditor: true });
    }
    // Ticked and cleared again: nothing to save, so it closes without a question.
    await page.keyboard.press('Escape');
    await focusLandsOn(`participant-${people.Ada.id}-checkins`);
    panel.watch.assertClean();
  });

  test('an activity that cannot be saved marks the field at fault and puts the keyboard there', async () => {
    const { page } = panel;
    await enter('activities');
    const daily = page.locator('#view-activities .tier-col.tier-daily');
    const first = state.activities.find((activity) => activity.id === ids.daily[0]);
    const invalid = (input) => input.getAttribute('aria-invalid');
    const isFocused = (input) => input.evaluate((node) => node === document.activeElement);

    // Editing: points far beyond what one activity can be worth.
    await daily.getByRole('button', { name: `Edit “${first.label}”` }).click();
    const label = page.locator(`#act-label-${first.id}`);
    const points = page.locator(`#act-points-${first.id}`);
    const error = daily.locator('.act-row.is-open [role="alert"]');
    await points.fill('5000');
    await page.keyboard.press('Enter');
    await error.waitFor();
    assert.deepEqual([await invalid(points), await invalid(label)], ['true', null]);
    assert.equal(await isFocused(points), true);
    for (const input of [label, points]) assert.equal(await input.getAttribute('aria-describedby'), await error.getAttribute('id'));
    // Starting to put it right takes the complaint away again.
    await points.fill(String(first.points));
    assert.equal(await invalid(points), null);
    assert.equal(await error.isHidden(), true);

    await label.fill('x');
    await page.keyboard.press('Enter');
    await error.waitFor();
    assert.deepEqual([await invalid(label), await invalid(points)], ['true', null]);
    assert.equal(await isFocused(label), true);
    await daily.locator('.act-row.is-open').getByRole('button', { name: 'Cancel' }).click();

    // Adding: a good label and points that are not a number.
    const newLabel = page.locator('#add-daily-label');
    const newPoints = page.locator('#add-daily-points');
    const addError = daily.locator('.add-act [role="alert"]');
    await newLabel.fill('Walk around the block');
    await newPoints.fill('abc');
    await page.keyboard.press('Enter');
    await addError.waitFor();
    assert.deepEqual([await invalid(newPoints), await invalid(newLabel)], ['true', null]);
    assert.equal(await isFocused(newPoints), true);
    for (const input of [newLabel, newPoints]) assert.equal(await input.getAttribute('aria-describedby'), await addError.getAttribute('id'));

    assert.equal((await overview()).activities.length, state.activities.length, 'nothing was added or changed');
    panel.watch.assertClean();
  });

  test('the character counters are not part of the names of the two text boxes', async () => {
    const { page } = panel;
    await enter('settings');
    const boxes = await page.locator('#settings-form textarea').evaluateAll((nodes) => nodes.map((node) => node.id));
    assert.ok(boxes.length > 0);
    for (const id of boxes) {
      const label = page.locator(`label[for="${id}"]`);
      const ownText = await label.evaluate((node) => [...node.childNodes]
        .filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent).join('').trim());
      const named = page.getByRole('textbox', { name: ownText, exact: true });
      assert.equal(await named.count(), 1, `a text box is called exactly “${ownText}”`);
      assert.equal(await named.getAttribute('id'), id);
      assert.match(await label.locator('.counter').innerText(), /^[\d,]+ \/ [\d,]+$/, 'the counter is still there to be seen');
    }
    panel.watch.assertClean();
  });

  test('the focus ring on a message and the word to type in a confirmation stand out from what is behind them', async () => {
    const { page } = panel;
    await enter('danger');
    await dismissToasts();
    await page.locator('#refresh').click();
    const message = toast('Everything is up to date.');
    const dismiss = message.getByRole('button', { name: 'Dismiss message' });
    await dismiss.waitFor();
    // Arriving with the Tab key is what makes the browser draw the ring.
    await dismiss.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const ring = await dismiss.evaluate((button) => ({
      shown: button === document.activeElement && button.matches(':focus-visible'),
      colour: getComputedStyle(button).outlineColor,
      behind: getComputedStyle(button.closest('.toast')).backgroundColor,
    }));
    assert.equal(ring.shown, true);
    assert.ok(contrast(ring.colour, ring.behind) >= MIN_CONTRAST.focusRing, `${ring.colour} on ${ring.behind}`);

    await page.getByRole('button', { name: 'Reset check-ins…' }).click();
    const word = dialog().locator('.input-confirm');
    await word.waitFor();
    const placeholder = await word.evaluate((input) => ({
      colour: getComputedStyle(input, '::placeholder').color,
      behind: getComputedStyle(input).backgroundColor,
    }));
    assert.ok(contrast(placeholder.colour, placeholder.behind) >= MIN_CONTRAST.text, `${placeholder.colour} on ${placeholder.behind}`);
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await noDialogLeft();
    panel.watch.assertClean();
  });
});

describe('settings', () => {
  const elsewhere = { announcement: 'Team call tonight at 8 PM Central.', join_code: 'FORTIS' };

  test('a setting saved somewhere else is taken over, not undone, by a form with an unsaved edit', async () => {
    const { page } = panel;
    await enter('settings');
    const tagline = 'Join anytime. Bring a friend.';
    await page.locator('#setting-tagline').fill(tagline);
    assert.equal(await saveStatus(), '1 unsaved change');

    // Meanwhile, on the organizer's phone:
    expectOk(await api.put('/api/admin/settings', elsewhere, { now: NOW }));
    await dismissToasts();
    await page.locator('#refresh').click();
    await toast('Everything is up to date.').waitFor();
    assert.equal(await saveStatus(), '1 unsaved change', 'what changed elsewhere does not count as an edit made here');
    assert.equal(await page.locator('#setting-announcement').inputValue(), elsewhere.announcement);
    assert.equal(await page.locator('#setting-join_code').inputValue(), elsewhere.join_code);
    assert.equal(await page.locator('#setting-tagline').inputValue(), tagline, 'the edit made here is kept');

    const sent = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/api/admin/settings'));
    await saveSettings();
    assert.deepEqual((await sent).postDataJSON(), { tagline }, 'only the edit made here is sent');
    const { settings } = await overview();
    assert.deepEqual(
      { tagline: settings.tagline, announcement: settings.announcement, join_code: settings.join_code },
      { tagline, ...elsewhere },
    );
    panel.watch.assertClean();
  });

  test('after a save the form shows the text as it was stored and has nothing left to save', async () => {
    const { page } = panel;
    await enter('settings');
    // The server keeps an announcement on one line and single spaces between words.
    await page.locator('#setting-announcement').fill('Team call tonight at 8 PM.\nBring your tracker.');
    await page.locator('#setting-tagline').fill('Join  anytime.  Finish   together.');
    assert.equal(await saveStatus(), '2 unsaved changes');
    await saveSettings();

    const { settings } = await overview();
    assert.deepEqual([settings.announcement, settings.tagline], ['Team call tonight at 8 PM. Bring your tracker.', 'Join anytime. Finish together.']);
    assert.equal(await page.locator('#setting-announcement').inputValue(), settings.announcement);
    assert.equal(await page.locator('#setting-tagline').inputValue(), settings.tagline);
    assert.equal(await saveStatus(), 'No unsaved changes');
    assert.equal(await page.getByRole('button', { name: 'Discard changes' }).isDisabled(), true);
    assert.equal(await leavingAsks(), false, 'closing the tab does not ask about changes that are saved');

    // The same for a timezone typed under another of its names (the test calendar's zone is America/Chicago).
    await page.locator('#setting-timezone').fill('US/Central');
    await dismissToasts();
    await page.getByRole('button', { name: 'Save settings' }).click();
    await dialog().getByRole('button', { name: 'Yes, change it' }).click();
    await toast('Settings saved.').waitFor();
    assert.equal(await page.locator('#setting-timezone').inputValue(), settings.timezone);
    assert.equal(await saveStatus(), 'No unsaved changes', 'so the next save does not ask about the calendar again');
    panel.watch.assertClean();
  });

  test('signing out with unsaved settings asks first', async () => {
    const { page } = panel;
    await enter('settings');
    const saved = (await overview()).settings.tagline;
    await page.locator('#setting-tagline').fill('Half an idea');

    await page.locator('#sign-out').click();
    await dialog().getByRole('heading', { name: 'Sign out without saving?' }).waitFor();
    await dialog().getByRole('button', { name: 'Keep editing' }).click();
    await noDialogLeft();
    assert.equal(await page.locator('#app').isVisible(), true);
    assert.equal(await page.locator('#setting-tagline').inputValue(), 'Half an idea');

    await page.locator('#sign-out').click();
    await dialog().getByRole('button', { name: 'Sign out' }).click();
    await page.locator('#gate:not([hidden])').waitFor();
    assert.equal(await page.locator('#gate-info').innerText(), 'You are signed out.');
    const servedTitle = (await (await fetch(`${BASE_URL}/admin/`)).text()).match(/<title>(.*?)<\/title>/)[1];
    assert.equal(await page.title(), servedTitle, 'behind the gate the tab no longer names a section');

    // That was a choice: the next sign-in starts from what is saved.
    await signInAtGate(page);
    assert.equal(await page.locator('#setting-tagline').inputValue(), saved);
    assert.equal(await saveStatus(), 'No unsaved changes');
    panel.watch.assertClean();
  });

  test('settings typed when the session runs out are back in the form after signing in again', async () => {
    const { page } = panel;
    await enter('settings');
    const typed = 'Typed just before the session ran out.';
    await page.locator('#setting-tagline').fill(typed);

    await panel.context.clearCookies();
    panel.watch.expectFailure({ status: 401, method: 'PUT', path: '/api/admin/settings' });
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.locator('#gate:not([hidden])').waitFor();
    assert.equal(await page.locator('#gate-info').innerText(), 'Your session has ended. Sign in again to carry on.');
    assert.equal(await page.locator('#view-settings').innerText(), '', 'nothing is left in the page behind the gate');

    await signInAtGate(page);
    assert.equal(await page.locator('#setting-tagline').inputValue(), typed);
    assert.equal(await saveStatus(), '1 unsaved change');
    await saveSettings();
    assert.equal((await overview()).settings.tagline, typed);
    assert.equal(await saveStatus(), 'No unsaved changes');
    panel.watch.assertClean();
  });
});

describe('participants', () => {
  test('closing "Edit participant" with Escape asks before dropping what was typed', async () => {
    const { page } = panel;
    await enter('participants');
    const open = userRow(people.Ada.id).getByRole('button', { name: 'Edit details and tracker points for Ada Member' });

    // Nothing typed: Escape simply closes.
    await open.click();
    await page.locator('#edit-bonus-points').waitFor();
    await page.keyboard.press('Escape');
    await noDialogLeft();

    await open.click();
    await page.locator('#edit-bonus-points').fill('250');
    await page.locator('#edit-bonus-note').fill('Paper tracker, counted by hand');
    await page.keyboard.press('Escape');
    await dialog().getByRole('heading', { name: 'Discard your changes?' }).waitFor();
    await dialog().getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(await page.locator('#edit-bonus-points').inputValue(), '250');
    assert.equal(await page.locator('#edit-bonus-note').inputValue(), 'Paper tracker, counted by hand');

    await dialog().getByRole('button', { name: 'Close' }).click();
    await dialog().getByRole('button', { name: 'Discard changes' }).click();
    await noDialogLeft();
    await focusLandsOn(`participant-${people.Ada.id}-edit`);
    const ada = (await overview()).users.find((user) => user.id === people.Ada.id);
    assert.deepEqual([ada.bonus_points, ada.bonus_note], [0, '']);
    panel.watch.assertClean();
  });

  test('a day the participant logged while the editor was open is not saved over', async () => {
    const { page } = panel;
    await enter('participants');
    await userRow(people.Ada.id).getByRole('button', { name: 'Edit check-ins for Ada Member' }).click();
    const editor = dialog();
    await editor.locator('.cal').waitFor();
    const ticked = () => editor.locator('button.act[aria-pressed="true"]').evaluateAll((rows) => rows.map((row) => Number(row.dataset.activityId)));
    assert.deepEqual(await ticked(), [], 'Ada has logged nothing today');

    // Ada logs today herself while the organizer still has the empty day in front of him.
    const hers = ids.daily.slice(0, 3);
    const his = ids.daily[5];
    await logByApi(people.Ada, TODAY, hers, NOW);
    await editor.locator(`button.act[data-activity-id="${his}"]`).click();
    await editor.getByRole('button', { name: 'Save this day' }).click();
    const warning = editor.locator('.notice-warn');
    await warning.waitFor();
    assert.match(flat(await warning.innerText()), /^Not saved: Thu, Dec 10 was changed while you had it open\. Most likely Ada Member has just logged it\./);
    assert.equal(await editor.locator('.save-status').textContent(), 'Not saved');
    assert.deepEqual(await loggedOn(people.Ada, TODAY), hers, 'her check-in is untouched');
    assert.deepEqual(await ticked(), hers, 'the editor now shows what she logged');

    // Made again on top of what she logged, the organizer's change goes through.
    await editor.locator(`button.act[data-activity-id="${his}"]`).click();
    await editor.getByRole('button', { name: 'Save this day' }).click();
    await editor.locator('.notice-ok').waitFor();
    assert.deepEqual(await loggedOn(people.Ada, TODAY), [...hers, his]);
    await editor.getByRole('button', { name: 'Close' }).last().click();
    await noDialogLeft();
    panel.watch.assertClean();
  });

  // The next two tests are about a page that has been on screen for hours. They run the
  // page's own clock forward, and the challenge's clock with it.
  test('a panel open since before check-ins opened lets a day be logged once they have', async () => {
    const firstDay = state.settings.start_date;
    const early = await openSite(browser, { now: at(firstDay, '07:00'), viewport: DESKTOP });
    await early.page.clock.install();
    await signInAsOrganizer(early);
    const { page } = early;
    const editor = page.locator('dialog.dlg[open]').last();
    const openEditor = () => page.locator(`#view-participants tr[data-user-id="${people.Ben.id}"]`)
      .getByRole('button', { name: 'Edit check-ins for Ben Member' }).click();
    await page.locator('#tabs .tab[data-view="participants"]').click();

    // An hour before the opening the editor only explains, and closes without a question.
    await openEditor();
    await editor.locator('.notice-info').waitFor();
    assert.match(flat(await editor.locator('.notice-info').innerText()), /^Nothing can be logged yet\. Check-ins open /);
    await page.keyboard.press('Escape');
    await noDialogLeft(page);

    // Two hours on, the tab in view all the while: nothing has told the page that check-ins opened.
    const midMorning = at(firstDay, '09:00');
    await early.setNow(midMorning);
    await page.clock.fastForward('02:00:00');
    await openEditor();
    await editor.locator('.cal').waitFor();
    assert.equal(await editor.locator('.cal .day.is-selected').getAttribute('data-date'), firstDay);
    const done = ids.daily.slice(0, 2);
    for (const id of done) await editor.locator(`button.act[data-activity-id="${id}"]`).click();
    await editor.getByRole('button', { name: 'Save this day' }).click();
    await editor.locator('.notice-ok').waitFor();
    assert.deepEqual(await loggedOn(people.Ben, firstDay, midMorning), done);
    early.watch.assertClean();
    await early.context.close();
  });

  // Last, because it carries the challenge into the next day.
  test('"Log for them" in a panel left open overnight logs the new day, not the one still on screen', async () => {
    const overnight = await openSite(browser, { now: at(TODAY, '21:00'), viewport: DESKTOP });
    await overnight.page.clock.install();
    await signInAsOrganizer(overnight);
    const { page } = overnight;
    const abe = people['Abe Quiet'];
    const logForAbe = page.getByRole('button', { name: "Log today's check-in for Abe Quiet" });
    const editor = page.locator('dialog.dlg[open]').last();
    const headline = async () => flat(await page.locator('.phase-headline').textContent());
    const { phase } = await overview(at(TODAY, '21:00'));
    assert.equal(await headline(), `Day ${phase.day_number} of ${phase.total_days}`);

    // Ten hours on, the tab in view all night: nothing has told the page that the day changed.
    const morning = at(TOMORROW, '07:00');
    await overnight.setNow(morning);
    await page.clock.fastForward('10:00:00');
    assert.equal(await headline(), `Day ${phase.day_number} of ${phase.total_days}`, 'the page still shows yesterday');
    await logForAbe.click();
    await editor.locator('.cal').waitFor();
    assert.equal(await editor.locator('.cal .day.is-selected').getAttribute('data-date'), TOMORROW, 'the editor opens on the real today');
    assert.equal(await editor.locator('.cal .day.is-today').getAttribute('data-date'), TOMORROW);
    assert.equal(await headline(), `Day ${phase.day_number + 1} of ${phase.total_days}`, 'and the page behind it has caught up');

    // The list behind the editor was redrawn; closing still returns to the same person's button.
    await editor.getByRole('button', { name: 'Close' }).last().click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === "Log today's check-in for Abe Quiet");

    await logForAbe.click();
    await editor.locator('.cal').waitFor();
    const done = ids.daily.slice(0, 2);
    for (const id of done) await editor.locator(`button.act[data-activity-id="${id}"]`).click();
    await editor.getByRole('button', { name: 'Save this day' }).click();
    await editor.locator('.notice-ok').waitFor();
    assert.match(flat(await editor.locator('.notice-ok').innerText()), /^Saved for Abe Quiet: Fri, Dec 11 now counts /);
    assert.deepEqual(await loggedOn(abe, TOMORROW, morning), done);
    assert.deepEqual(await loggedOn(abe, TODAY, morning), [], 'nothing went onto the day before');
    overnight.watch.assertClean();
    await overnight.context.close();
  });
});
