// The organizer panel's sections and what they say. People take part on the website
// and nowhere else, so the panel has six sections (Notifications, the last before the
// Danger zone, is about what reaches their phones) and none for files sent in, no way to
// credit points by hand and no download except the three exports. Every section, dialog
// and confirmation is read here for words about any other way to take part. Also where
// the address of a section that no longer exists leads.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  ADMIN_PASSWORD, Client, DESKTOP, PHONE, at, expectOk, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser,
  logByApi, openSite, resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const SECTIONS = [
  { key: 'overview', name: 'Overview' },
  { key: 'participants', name: 'Participants' },
  { key: 'activities', name: 'Activities' },
  { key: 'settings', name: 'Settings' },
  { key: 'notifications', name: 'Notifications' },
  { key: 'danger', name: 'Danger zone' },
];
const EXPORT_LINKS = ['checkins', 'daily', 'leaderboard'].map((type) => `/api/admin/export?type=${type}`);
// Words that belonged to taking part with a file instead of on the site.
const ANOTHER_WAY = /upload|tracker|pdf|xlsx|excel|paper|bonus|credit points/i;

let browser;
let api;
let state;
let ids;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const overview = async () => expectOk(await api.get('/api/admin/overview', { now: NOW }));

async function openSection(page, key) {
  await page.locator(`#tabs .tab[data-view="${key}"]`).click();
  await page.locator(`#view-${key}:not([hidden])`).waitFor();
}

/** The sections that are showing, which must always be exactly one. */
function sectionsShowing(page) {
  return page.locator('#main > section.view:not([hidden])').evaluateAll((views) => views.map((view) => view.id));
}

/** Five wrong PINs, each from another address, lock an account. */
async function lockOut(person) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Client({ now: NOW }).post('/api/login', { email: person.email, pin: '0000' });
  }
}

// The evening of December 10: Ada logged the 8th (with a weekly activity) and the 9th,
// Ben has logged today, and Cleo has joined and never logged.
before(async () => {
  api = await resetChallenge();
  state = await fetchState(NOW);
  ids = idsByTier(state.activities);
  people.Ada = await joinByApi({ name: 'Ada Member', now: at('2026-12-03') });
  people.Ben = await joinByApi({ name: 'Ben Member', now: at('2026-12-03', '13:00') });
  people.Cleo = await joinByApi({ name: 'Cleo Member', now: at('2026-12-04') });
  await logByApi(people.Ada, '2026-12-08', [...ids.daily.slice(0, 2), ids.weekly[0]], at('2026-12-08'));
  await logByApi(people.Ada, '2026-12-09', ids.daily.slice(0, 2), at('2026-12-09'));
  await logByApi(people.Ben, TODAY, ids.daily.slice(0, 3), at(TODAY));
  browser = await launchBrowser();
});
after(() => browser?.close());

describe('the sections', () => {
  for (const [device, viewport] of [['a desktop screen', DESKTOP], ['a phone', PHONE]]) {
    test(`there are six, in the same order, on ${device}`, async () => {
      const panel = await openSite(browser, { now: NOW, viewport });
      await signInAsOrganizer(panel);
      const { page } = panel;

      const tabs = await page.locator('#tabs .tab').evaluateAll((nodes) => nodes.map((tab) => ({
        key: tab.dataset.view, name: tab.firstChild.textContent.trim(), address: tab.getAttribute('href'),
      })));
      assert.deepEqual(tabs, SECTIONS.map(({ key, name }) => ({ key, name, address: `#${key}` })));
      assert.deepEqual(
        await page.locator('#main > section').evaluateAll((views) => views.map((view) => view.id)),
        SECTIONS.map(({ key }) => `view-${key}`),
      );

      for (const { key, name } of SECTIONS) {
        await openSection(page, key);
        assert.deepEqual(await sectionsShowing(page), [`view-${key}`]);
        assert.equal(await page.locator(`#view-${key} h1`).textContent(), name);
        const tab = page.locator('#tabs .tab[aria-current="page"]');
        assert.equal(await tab.getAttribute('data-view'), key);
        // The row of tabs scrolls by itself on a phone; the page never does, and the open tab is in sight.
        const box = await tab.boundingBox();
        assert.equal(box.x >= 0 && box.x + box.width <= viewport.width, true, `${name}: its tab is in view`);
        assert.equal(await hasNoSidewaysScroll(page), true, `${name}: no sideways scrolling`);
      }
      panel.watch.assertClean();
      await panel.context.close();
    });
  }

  test('the address of a section that is not there, such as the old #trackers, opens the Overview', async () => {
    const panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
    const { page } = panel;
    const { title, subtitle } = state.settings;
    const showsOverview = async () => {
      assert.deepEqual(await sectionsShowing(page), ['view-overview']);
      assert.equal(await page.locator('#tabs .tab[aria-current="page"]').getAttribute('data-view'), 'overview');
      assert.equal(await page.locator('#view-overview .phase-headline').isVisible(), true, 'not a blank page');
      assert.equal(await page.title(), `Overview · Organizer · ${title} ${subtitle}`);
    };

    // An old bookmark, opened without a session: through the gate and onto the Overview.
    await panel.goto('/admin/#trackers');
    await page.locator('#gate-password').fill(ADMIN_PASSWORD);
    await page.locator('#gate-submit').click();
    await page.locator('#app:not([hidden])').waitFor();
    await showsOverview();

    // The same bookmark with the session still there.
    await panel.goto('/admin/#trackers');
    await showsOverview();

    // And followed from another section of the open panel.
    await openSection(page, 'settings');
    await page.evaluate(() => { location.hash = '#trackers'; });
    await page.locator('#view-overview:not([hidden])').waitFor();
    await showsOverview();
    panel.watch.assertClean();
    await panel.context.close();
  });
});

describe('what the panel says', () => {
  let panel;
  let page;
  const dialog = () => page.locator('dialog.dlg[open]').last();
  const toast = (text) => page.locator('#toasts .toast', { hasText: text });
  const noDialogLeft = () => page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);
  const userRow = (person) => page.locator(`#view-participants tr[data-user-id="${person.id}"]`);
  const attention = () => page.locator('#view-overview .block', { hasText: 'Needs your attention' });

  before(async () => {
    panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
    ({ page } = panel);
    await signInAsOrganizer(panel);
  });

  test('"Needs your attention" is clear until someone is locked out, and then leads to that person', async () => {
    await openSection(page, 'overview');
    assert.equal(flat(await attention().innerText()).toLowerCase(), 'needs your attention nothing right now.');

    await lockOut(people.Cleo);
    await page.locator('#refresh').click();
    const item = attention().locator('.attention li');
    await item.waitFor();
    assert.equal(await item.count(), 1);
    assert.equal(flat(await item.locator('span').innerText()), '1 person is locked out after too many wrong PINs.');

    await item.getByRole('link', { name: 'Show who' }).click();
    await page.locator('#view-participants:not([hidden])').waitFor();
    assert.equal(await page.locator('#view-participants tbody tr').first().getAttribute('data-user-id'), String(people.Cleo.id));
    panel.watch.assertClean();
  });

  test('the participants table has these columns, sort choices and card labels, and no others', async () => {
    await lockOut(people.Cleo);
    await openSection(page, 'participants');
    await page.locator('#refresh').click();
    await userRow(people.Cleo).getByRole('button', { name: 'Unlock Cleo Member' }).waitFor();
    const headings = await page.locator('#view-participants thead th').evaluateAll((cells) => cells.map((cell) => cell.textContent.trim()));
    assert.deepEqual(headings, ['#', 'Name', 'Points', 'Days', 'Streak', 'Last logged', 'Joined', 'Email', 'Locked', 'Actions']);
    assert.equal(await page.locator('#view-participants colgroup col').count(), headings.length, 'a width for every column');

    const choices = await page.locator('#participant-sort option:not([hidden])').evaluateAll((options) => options.map((option) => option.textContent));
    assert.deepEqual(choices, [
      'Leaderboard order', 'Name, A to Z', 'Longest since last check-in', 'Most days logged', 'Longest streak', 'Newest first',
      'Locked out first',
    ]);

    // What a card on a phone prints above each figure.
    const labels = (person) => userRow(person).locator('td[data-label]').evaluateAll((cells) => cells.map((cell) => cell.dataset.label));
    assert.deepEqual(await labels(people.Ada), ['Days', 'Streak', 'Last logged', 'Joined']);
    assert.deepEqual(await labels(people.Cleo), ['Days', 'Streak', 'Last logged', 'Joined', 'Locked out']);
    assert.equal(await userRow(people.Ada).locator('td').count(), headings.length);
    assert.deepEqual(
      await userRow(people.Ada).locator('.row-actions button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
      ['Edit check-ins for Ada Member', 'Edit details for Ada Member', 'Reset the PIN for Ada Member', 'Remove Ada Member'],
    );
    panel.watch.assertClean();
  });

  test('"Edit participant" holds the name, the email and the goal, and saves them', async () => {
    await openSection(page, 'participants');
    await userRow(people.Ben).getByRole('button', { name: 'Edit details for Ben Member' }).click();
    const fields = await dialog().locator('.dlg-body label').evaluateAll((labels) => labels.map((label) => label.firstChild.textContent));
    assert.deepEqual(fields, ['Name', 'Email', 'Goal']);
    assert.equal(await dialog().locator('.dlg-body input').count(), fields.length);

    const goal = 'Finish every single day';
    await page.locator('#edit-goal').fill(goal);
    const sent = page.waitForRequest((request) => request.method() === 'PATCH' && request.url().endsWith(`/api/admin/users/${people.Ben.id}`));
    await dialog().getByRole('button', { name: 'Save changes' }).click();
    await toast('Ben Member: changes saved.').waitFor();
    await noDialogLeft();
    assert.deepEqual((await sent).postDataJSON(), { goal }, 'only what changed is sent');
    const ben = (await overview()).users.find((user) => user.id === people.Ben.id);
    assert.deepEqual([ben.name, ben.email, ben.goal], ['Ben Member', people.Ben.email, goal]);
    panel.watch.assertClean();
  });

  test('no section, dialog or confirmation speaks of another way to take part, and the only downloads are the three exports', async () => {
    const walker = await openSite(browser, { now: NOW, viewport: DESKTOP });
    const walk = walker.page;
    const open = () => walk.locator('dialog.dlg[open]').last();
    const closed = () => walk.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);
    const message = (text) => walk.locator('#toasts .toast', { hasText: text });
    const row = (person) => walk.locator(`#view-participants tr[data-user-id="${person.id}"]`);
    const downloads = new Set();

    /** Reads everything the page says right now: its text, hidden parts included, and the labels that are read out or shown on hover. */
    const check = async (where) => {
      const seen = await walk.evaluate(() => ({
        words: [
          document.title,
          document.body.textContent,
          ...[...document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')]
            .flatMap((node) => ['aria-label', 'title', 'placeholder', 'alt'].map((name) => node.getAttribute(name) ?? '')),
        ].join('\n'),
        links: [...document.querySelectorAll('a[download], a[href*="/api/"]')].map((link) => link.getAttribute('href')),
        filePickers: document.querySelectorAll('input[type="file"]').length,
      }));
      const found = seen.words.match(ANOTHER_WAY);
      assert.ok(found === null, `${where}: “${found && flat(seen.words.slice(Math.max(0, found.index - 60), found.index + 60))}”`);
      assert.equal(seen.filePickers, 0, `${where}: no file to pick`);
      for (const link of seen.links) downloads.add(link);
    };

    // The gate, before and after a wrong password.
    await lockOut(people.Cleo);
    await walker.goto('/admin/');
    await check('the gate');
    walker.watch.expectFailure({ status: 401, method: 'POST', path: '/api/admin/login' });
    await walk.locator('#gate-password').fill('not-the-password');
    await walk.locator('#gate-submit').click();
    await walk.locator('#gate-error:not([hidden])').waitFor();
    await check('the gate after a wrong password');
    await walk.locator('#gate-password').fill(ADMIN_PASSWORD);
    await walk.locator('#gate-submit').click();
    await walk.locator('#app:not([hidden])').waitFor();

    for (const { key, name } of SECTIONS) {
      await openSection(walk, key);
      await check(name);
    }

    // Participants: the check-in editor, with a weekly activity that already counts on another day.
    await openSection(walk, 'participants');
    await row(people.Ada).getByRole('button', { name: 'Edit check-ins for Ada Member' }).click();
    await open().locator('.cal').waitFor();
    await open().locator('.cal .day[data-date="2026-12-09"]').click();
    await open().locator('.act.is-locked .act-note').waitFor();
    await check('the check-in editor');
    await open().locator(`button.act[data-activity-id="${ids.daily[5]}"]`).click();
    await walk.keyboard.press('Escape');
    await open().getByRole('heading', { name: 'Discard your changes?' }).waitFor();
    await check('leaving the check-in editor with a change');
    await open().getByRole('button', { name: 'Discard changes' }).click();
    await closed();

    // Edit participant, with every field complaining, and leaving it.
    await row(people.Ada).getByRole('button', { name: 'Edit details for Ada Member' }).click();
    await walk.locator('#edit-name').waitFor();
    await check('“Edit participant”');
    await walk.locator('#edit-name').fill('x');
    await walk.locator('#edit-email').fill('not an address');
    await walk.locator('#edit-goal').fill('g'.repeat(141));
    await open().getByRole('button', { name: 'Save changes' }).click();
    await open().locator('[data-field="goal"] .field-error:not([hidden])').waitFor();
    assert.equal(await open().locator('.field-error:not([hidden])').count(), 3);
    await check('“Edit participant” with mistakes in it');
    await walk.keyboard.press('Escape');
    await open().getByRole('heading', { name: 'Discard your changes?' }).waitFor();
    await check('leaving “Edit participant” with a change');
    await open().getByRole('button', { name: 'Discard changes' }).click();
    await closed();

    // Unlock, a new PIN, and removing someone.
    await row(people.Cleo).getByRole('button', { name: 'Unlock Cleo Member' }).click();
    await message('Cleo Member can sign in again.').waitFor();
    await check('after unlocking someone');
    await row(people.Cleo).getByRole('button', { name: 'Reset the PIN for Cleo Member' }).click();
    await open().getByRole('button', { name: 'Reset PIN' }).waitFor();
    await check('“Reset PIN”');
    await open().getByRole('button', { name: 'Reset PIN' }).click();
    await walk.locator('#pin-value').waitFor();
    await check('the new PIN');
    await open().getByRole('button', { name: 'Done' }).click();
    await closed();
    await row(people.Ada).getByRole('button', { name: 'Remove Ada Member' }).click();
    await open().getByRole('heading', { name: 'Remove Ada Member?' }).waitFor();
    const ada = (await overview()).users.find((user) => user.id === people.Ada.id);
    assert.deepEqual(
      (await open().locator('.loss-list li').allInnerTexts()).map(flat),
      [`their account and sign-in (${people.Ada.email})`, `${ada.days} days of check-ins, worth ${ada.points} points`],
      'the confirmation lists exactly what goes',
    );
    await check('“Remove participant”');
    await open().getByRole('button', { name: 'Cancel' }).click();
    await closed();

    // Activities: editing, a refused addition, archiving a logged activity, deleting a never-logged one.
    await openSection(walk, 'activities');
    const label = (id) => state.activities.find((activity) => activity.id === id).label;
    const column = (tier) => walk.locator(`#view-activities .tier-col.tier-${tier}`);
    await column('daily').getByRole('button', { name: `Edit “${label(ids.daily[0])}”` }).click();
    await walk.locator(`#act-points-${ids.daily[0]}`).fill('5000');
    await walk.keyboard.press('Enter');
    await column('daily').locator('.act-row.is-open [role="alert"]').waitFor();
    await check('an activity being edited');
    await column('daily').locator('.act-row.is-open').getByRole('button', { name: 'Cancel' }).click();
    await column('daily').getByRole('button', { name: 'Add activity' }).click();
    await column('daily').locator('.add-act [role="alert"]').waitFor();
    await check('an activity that cannot be added');

    await column('weekly').getByRole('button', { name: `Archive “${label(ids.weekly[0])}”` }).click();
    await column('weekly').getByRole('button', { name: 'Archive activity' }).waitFor();
    await check('archiving an activity that was logged');
    await column('weekly').getByRole('button', { name: 'Archive activity' }).click();
    await message(`Archived “${label(ids.weekly[0])}”.`).waitFor();
    await check('with an archived activity');
    await column('monthly').getByRole('button', { name: `Archive “${label(ids.monthly.at(-1))}”` }).click();
    await check('archiving an activity nobody logged');
    await column('monthly').getByRole('button', { name: 'Archive activity' }).click();
    await message(`Archived “${label(ids.monthly.at(-1))}”.`).waitFor();
    await column('monthly').getByRole('button', { name: `Delete “${label(ids.monthly.at(-1))}”` }).click();
    await column('monthly').getByRole('button', { name: 'Delete activity' }).waitFor();
    await check('deleting an activity');
    await column('monthly').locator('.act-row.is-open').getByRole('button', { name: 'Cancel' }).click();

    // Settings: values that cannot be saved, moving the calendar, a password too short, signing out with an edit.
    await openSection(walk, 'settings');
    await walk.locator('#setting-grace_days').fill('12');
    await walk.getByRole('button', { name: 'Save settings' }).click();
    await walk.locator('[data-field="grace_days"] .field-error:not([hidden])').waitFor();
    await check('settings that need fixing');
    await walk.locator('#setting-grace_days').fill(String(state.settings.grace_days));
    await walk.locator('#setting-end_date').fill('2026-12-30');
    await walk.getByRole('button', { name: 'Save settings' }).click();
    await open().getByRole('heading', { name: 'Change when the challenge runs?' }).waitFor();
    await check('changing the calendar');
    await open().getByRole('button', { name: 'Go back' }).click();
    await closed();
    await walk.getByRole('button', { name: 'Change password' }).click();
    await walk.locator('#password-form .field-error:not([hidden])').waitFor();
    await check('a password that is too short');
    await walk.locator('#sign-out').click();
    await open().getByRole('heading', { name: 'Sign out without saving?' }).waitFor();
    await check('signing out with unsaved settings');
    await open().getByRole('button', { name: 'Keep editing' }).click();
    await closed();
    await walk.getByRole('button', { name: 'Discard changes' }).click();

    // Danger zone: recalculating, and the two resets up to the word that confirms them.
    await openSection(walk, 'danger');
    await walk.getByRole('button', { name: 'Recalculate totals' }).click();
    await message('Totals recalculated').waitFor();
    await check('after recalculating');
    for (const [button, heading] of [['Reset check-ins…', 'Delete every check-in?'], ['Reset participants…', 'Delete everyone and start over?']]) {
      await walk.getByRole('button', { name: button }).click();
      await open().getByRole('heading', { name: heading }).waitFor();
      await check(`“${button}”`);
      await open().getByRole('button', { name: 'Cancel' }).click();
      await closed();
    }

    await walk.locator('#sign-out').click();
    await walk.locator('#gate:not([hidden])').waitFor();
    await check('the gate after signing out');

    assert.deepEqual([...downloads].sort(), EXPORT_LINKS, 'nothing can be downloaded but the three exports');
    assert.equal((await overview()).users.length, Object.keys(people).length, 'nothing was removed or reset on the way');
    walker.watch.assertClean();
    await walker.context.close();
  });
});
