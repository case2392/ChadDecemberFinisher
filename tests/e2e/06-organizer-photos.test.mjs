// Profile photos in the organizer panel. Beside every name in the participants table, and
// on the cards that replace it on a phone, a small circle shows the member's photo, or
// their initial without one. The edit dialog shows a member's photo with a way to take
// it down (members add and change their own; the organizer can only remove one), which
// asks first. Each change is checked where it matters: in the panel, in the API and on
// the public leaderboard.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, DESKTOP, PHONE, at, expectOk, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser, logByApi,
  openSite, resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const SMALL_PHONE = { width: 320, height: 568 };

const photo = (file) => readFileSync(new URL(`../fixtures/avatars/${file}`, import.meta.url)).toString('base64');

let browser;
let api;
let panel;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const overviewUser = async (person) => expectOk(await api.get('/api/admin/overview', { now: NOW })).users.find((user) => user.id === person.id);
const addPhoto = async (person, file) => expectOk(await person.client.put('/api/me/avatar', { image: photo(file) }, { now: NOW })).user.avatar_url;
const row = (page, person) => page.locator(`#view-participants tr[data-user-id="${person.id}"]`);
const circleOf = (page, person) => row(page, person).locator('.c-name .avatar');
const dialog = (page) => page.locator('dialog.dlg[open]').last();
const openDialogs = (page) => page.locator('dialog.dlg[open]').count();
const focusLandsOn = (page, id) => page.waitForFunction((wanted) => document.activeElement?.id === wanted, id, { timeout: 5000 });
const focusedText = (page) => page.evaluate(() => document.activeElement?.textContent.trim());

async function openParticipants(page) {
  await page.locator('#tabs .tab[data-view="participants"]').click();
  await page.locator('#view-participants:not([hidden])').waitFor();
}

/** The width a photo was decoded at once it has loaded, or 0 when it could not be loaded. */
function decodedWidth(image) {
  return image.evaluate((node) => (node.complete
    ? node.naturalWidth
    : new Promise((resolve) => {
      node.addEventListener('load', () => resolve(node.naturalWidth), { once: true });
      node.addEventListener('error', () => resolve(0), { once: true });
    })));
}

/** Asserts that a circle shows the photo at `url`, loaded. */
async function assertShowsPhoto(circle, url) {
  const image = circle.locator('img');
  assert.equal(await image.count(), 1, 'one photo in the circle');
  assert.equal(await image.getAttribute('src'), url, 'the address exactly as the API gave it');
  assert.equal(await image.getAttribute('alt'), '', 'decorative: the name is written beside it');
  assert.equal(await decodedWidth(image), 256, 'the photo loaded');
}

/** Asserts that a circle shows the initial and no photo. */
async function assertShowsInitial(circle, initial) {
  assert.equal(await circle.locator('img').count(), 0, 'no photo in the circle');
  assert.equal(flat(await circle.innerText()), initial);
}

/**
 * The photo addresses the public leaderboard shows in `person`'s entry, each checked to
 * have loaded. An empty list means the initial is showing.
 */
async function publicPhotos(person) {
  const visitor = await openSite(browser, { now: NOW, viewport: DESKTOP });
  await visitor.goto('/');
  const entry = visitor.page.locator(`.board [data-user-id="${person.id}"]`).first();
  await entry.scrollIntoViewIfNeeded();
  const sources = [];
  for (const image of await entry.locator('img[src*="/api/avatars/"]').all()) {
    assert.equal(await decodedWidth(image) > 0, true, 'the photo on the leaderboard loaded');
    const address = new URL(await image.getAttribute('src'), BASE_URL);
    sources.push(`${address.pathname}${address.search}`);
  }
  visitor.watch.assertClean();
  await visitor.context.close();
  return sources;
}

// The evening of December 10. All three have points, so all three stand on the podium.
//   Pia Photo   has a photo (the plain test photo)
//   Nico Plain  has never added one
//   Gus Gone    has a photo, and is removed while the organizer is looking at it
before(async () => {
  api = await resetChallenge();
  const ids = idsByTier((await fetchState(NOW)).activities);
  people.Pia = await joinByApi({ name: 'Pia Photo', now: at('2026-12-03') });
  people.Nico = await joinByApi({ name: 'Nico Plain', now: at('2026-12-03', '13:00') });
  people.Gus = await joinByApi({ name: 'Gus Gone', now: at('2026-12-04') });
  await logByApi(people.Pia, TODAY, ids.daily.slice(0, 4), NOW);
  await logByApi(people.Nico, TODAY, ids.daily.slice(0, 3), NOW);
  await logByApi(people.Gus, TODAY, ids.daily.slice(0, 2), NOW);
  people.Pia.photoUrl = await addPhoto(people.Pia, 'clean-256.jpg');
  people.Gus.photoUrl = await addPhoto(people.Gus, 'clean-256-pine.jpg');
  assert.equal(people.Pia.photoUrl, `/api/avatars/${people.Pia.id}?v=1`);

  browser = await launchBrowser();
  panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
  await signInAsOrganizer(panel);
});
after(() => browser?.close());

describe('the circle beside each name', () => {
  test('the table shows the photo of a member who has one and the initial of one who has not, at the same row height', async () => {
    const { page } = panel;
    await openParticipants(page);
    await assertShowsPhoto(circleOf(page, people.Pia), people.Pia.photoUrl);
    await assertShowsInitial(circleOf(page, people.Nico), 'N');
    assert.equal(await circleOf(page, people.Pia).getAttribute('aria-hidden'), 'true');
    // The name is still the name, and the circle sits before it on the same line.
    assert.deepEqual(await page.locator('#view-participants tbody tr .c-name .cell-clip').allInnerTexts(), ['Pia Photo', 'Nico Plain', 'Gus Gone']);
    const circle = await circleOf(page, people.Pia).boundingBox();
    const name = await row(page, people.Pia).locator('.c-name .cell-clip').boundingBox();
    assert.equal(circle.x + circle.width < name.x, true, 'the circle comes first');
    assert.equal(Math.abs(circle.y + circle.height / 2 - (name.y + name.height / 2)) < 3, true, 'on the line of the name');

    const heights = await page.locator('#view-participants tbody tr').evaluateAll((rows) => rows.map((node) => node.getBoundingClientRect().height));
    assert.equal(new Set(heights).size, 1, `a photo makes no row taller: ${heights}`);
    assert.equal(circle.height < heights[0] - 8, true, 'the circle is small beside the row');
    assert.equal(await hasNoSidewaysScroll(page), true);
    panel.watch.assertClean();
  });

  for (const [device, viewport] of [['a phone', PHONE], ['a 320 px phone', SMALL_PHONE]]) {
    test(`on ${device} the cards carry the same circles, and nothing scrolls sideways`, async () => {
      const phone = await openSite(browser, { now: NOW, viewport });
      await signInAsOrganizer(phone);
      const { page } = phone;
      await openParticipants(page);
      await row(page, people.Pia).scrollIntoViewIfNeeded();
      await assertShowsPhoto(circleOf(page, people.Pia), people.Pia.photoUrl);
      await row(page, people.Nico).scrollIntoViewIfNeeded();
      await assertShowsInitial(circleOf(page, people.Nico), 'N');
      const circle = await circleOf(page, people.Nico).boundingBox();
      const name = await row(page, people.Nico).locator('.c-name .cell-clip').boundingBox();
      assert.equal(circle.x + circle.width < name.x, true, 'beside the name');
      assert.equal(circle.width, circle.height);
      assert.equal(await hasNoSidewaysScroll(page), true);

      // The edit dialog fills the phone screen; the photo and its button fit inside it.
      await row(page, people.Pia).getByRole('button', { name: 'Edit details for Pia Photo' }).click();
      const remove = dialog(page).getByRole('button', { name: 'Remove photo' });
      await remove.waitFor();
      const box = await remove.boundingBox();
      assert.equal(box.x >= 0 && box.x + box.width <= viewport.width, true, 'the button is on the screen');
      await assertShowsPhoto(dialog(page).locator('.photo-block .avatar'), people.Pia.photoUrl);
      assert.equal(await hasNoSidewaysScroll(page), true);
      await page.keyboard.press('Escape');
      await focusLandsOn(page, `participant-${people.Pia.id}-edit`);
      phone.watch.assertClean();
      await phone.context.close();
    });
  }
});

describe('the photo in the edit dialog', () => {
  test('a member without a photo: the dialog says nothing about photos', async () => {
    const { page } = panel;
    await row(page, people.Nico).getByRole('button', { name: 'Edit details for Nico Plain' }).click();
    await dialog(page).locator('#edit-name').waitFor();
    assert.doesNotMatch(await dialog(page).innerText(), /photo/i);
    assert.equal(await dialog(page).locator('.avatar, img').count(), 0);
    await page.keyboard.press('Escape');
    await focusLandsOn(page, `participant-${people.Nico.id}-edit`);
    panel.watch.assertClean();
  });

  test('a member with a photo: the dialog shows it with "Remove photo", which asks first and can be called off', async () => {
    const { page } = panel;
    await row(page, people.Pia).getByRole('button', { name: 'Edit details for Pia Photo' }).click();
    const edit = dialog(page);
    await assertShowsPhoto(edit.locator('.photo-block .avatar'), people.Pia.photoUrl);
    assert.equal(flat(await edit.locator('.photo-text').innerText()), 'Profile photo Shown on the leaderboard in place of their initial.');

    for (const callOff of ['Cancel', 'Escape']) {
      await edit.getByRole('button', { name: 'Remove photo' }).click();
      assert.equal(await openDialogs(page), 2, 'the question sits on top of the edit dialog');
      const confirm = dialog(page);
      assert.equal(flat(await confirm.locator('.dlg-title').textContent()), "Remove Pia Photo's profile photo?");
      assert.equal(flat(await confirm.locator('.dlg-body').textContent()), 'They can add another.');
      assert.equal(await focusedText(page), 'Cancel', 'the safe choice has the keyboard');
      if (callOff === 'Cancel') await confirm.getByRole('button', { name: 'Cancel' }).click();
      else await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 1);
      await focusLandsOn(page, 'edit-photo-remove');
    }
    await assertShowsPhoto(edit.locator('.photo-block .avatar'), people.Pia.photoUrl);
    assert.equal((await overviewUser(people.Pia)).avatar_url, people.Pia.photoUrl, 'nothing was removed');
    panel.watch.assertClean();
  });

  test('removing it, by keyboard, uses the organizer route; the dialog, the table and the public leaderboard show the initial', async () => {
    const { page } = panel;
    assert.deepEqual(await publicPhotos(people.Pia), [people.Pia.photoUrl], 'the public leaderboard shows the photo to begin with');
    await page.evaluate(() => { window.notReloaded = true; });

    const removal = page.waitForRequest((request) => request.method() === 'DELETE'
      && new URL(request.url()).pathname === `/api/admin/users/${people.Pia.id}/avatar`);
    await page.locator('#edit-photo-remove').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 2);
    await page.keyboard.press('Tab');
    assert.equal(await focusedText(page), 'Remove photo');
    await page.keyboard.press('Enter');
    assert.equal((await removal).headers()['content-type'], 'application/json');

    // The dialog stays open, shows the initial and says what happened; the keyboard is on that sentence.
    const edit = dialog(page);
    const done = edit.locator('.photo-done');
    await done.waitFor();
    assert.equal(await openDialogs(page), 1);
    assert.equal(flat(await done.innerText()), 'Photo removed. Their initial shows in its place.');
    assert.equal(await done.evaluate((node) => node === document.activeElement), true);
    await assertShowsInitial(edit.locator('.photo-block .avatar'), 'P');
    assert.equal(await edit.getByRole('button', { name: 'Remove photo' }).count(), 0);
    // The table behind it has followed, without a reload.
    await assertShowsInitial(circleOf(page, people.Pia), 'P');
    assert.equal(await page.evaluate(() => window.notReloaded), true);

    // Nothing else was changed, and the dialog does not claim that nothing was.
    await edit.getByRole('button', { name: 'Save changes' }).click();
    assert.equal(await openDialogs(page), 0);
    assert.equal(await page.locator('#toasts .toast').count(), 0);
    await focusLandsOn(page, `participant-${people.Pia.id}-edit`);

    assert.equal((await overviewUser(people.Pia)).avatar_url, null);
    assert.equal((await fetchState(NOW)).leaderboard.find((entry) => entry.id === people.Pia.id).avatar_url, null);
    assert.deepEqual(await publicPhotos(people.Pia), [], 'the public leaderboard shows the initial again');
    assert.equal((await overviewUser(people.Gus)).avatar_url, people.Gus.photoUrl, "nobody else's photo was touched");
    panel.watch.assertClean();
  });

  test('the member can add another photo, which the panel shows under its next version', async () => {
    const { page } = panel;
    people.Pia.photoUrl = await addPhoto(people.Pia, 'clean-256-amber.jpg');
    assert.equal(people.Pia.photoUrl, `/api/avatars/${people.Pia.id}?v=2`);
    await page.locator('#refresh').click();
    await circleOf(page, people.Pia).locator('img').waitFor();
    await assertShowsPhoto(circleOf(page, people.Pia), people.Pia.photoUrl);
    assert.deepEqual(await publicPhotos(people.Pia), [people.Pia.photoUrl]);
    panel.watch.assertClean();
  });

  test('when the member is removed meanwhile, the refusal is shown in the question and nothing else changes', async () => {
    const { page } = panel;
    await row(page, people.Gus).getByRole('button', { name: 'Edit details for Gus Gone' }).click();
    await dialog(page).getByRole('button', { name: 'Remove photo' }).click();
    expectOk(await api.delete(`/api/admin/users/${people.Gus.id}`, { now: NOW }));

    panel.watch.expectFailure({ status: 404, method: 'DELETE', path: `/api/admin/users/${people.Gus.id}/avatar` });
    await dialog(page).getByRole('button', { name: 'Remove photo' }).click();
    const refusal = dialog(page).locator('.form-error');
    await refusal.waitFor();
    const { body } = await api.delete(`/api/admin/users/${people.Gus.id}/avatar`, { now: NOW });
    assert.equal(flat(await refusal.innerText()), body.error.message);
    assert.equal(await openDialogs(page), 2, 'the question stays, so the refusal can be read');

    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await page.keyboard.press('Escape');
    assert.equal(await openDialogs(page), 0);
    await page.locator('#refresh').click();
    await row(page, people.Gus).waitFor({ state: 'detached' });
    panel.watch.assertClean();
  });
});

test('a photo that can no longer be loaded leaves the initial in its place', async () => {
  // This page's overview still names Pia's photo, but she takes it down before the page asks for it.
  const late = await openSite(browser, { now: NOW, viewport: DESKTOP });
  const { page } = late;
  await page.route('**/api/admin/overview', async (route) => {
    const response = await route.fetch();
    expectOk(await people.Pia.client.delete('/api/me/avatar', { now: NOW }));
    await route.fulfill({ response });
  }, { times: 1 });
  late.watch.expectFailure({ status: 404, path: `/api/avatars/${people.Pia.id}` });
  await signInAsOrganizer(late);
  await openParticipants(page);

  await circleOf(page, people.Pia).locator('img').waitFor({ state: 'detached' });
  await assertShowsInitial(circleOf(page, people.Pia), 'P');
  await row(page, people.Pia).getByRole('button', { name: 'Edit details for Pia Photo' }).click();
  await dialog(page).locator('.photo-block .avatar img').waitFor({ state: 'detached' });
  await assertShowsInitial(dialog(page).locator('.photo-block .avatar'), 'P');
  await page.keyboard.press('Escape');
  late.watch.assertClean();
  await late.context.close();
});
