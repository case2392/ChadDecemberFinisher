// Profile photos in the participant app: one circle drawn the same way everywhere, the
// photo in it when there is one and the initial otherwise (also when the photo cannot be
// loaded); the crop screen, driven with the mouse, a finger, two fingers, the slider and
// the keys, on all sorts of pictures, and what it sends; the photo showing everywhere at
// once; removing it; the organizer taking one down; and the one-time "Add a profile
// photo?" question.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';

import {
  BASE_URL, DESKTOP, PHONE, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchMe, fetchState,
  hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser, logByApi, openSite, resetChallenge,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const JOINED = at('2026-12-02');
const MAX_BYTES = 102_400;
/** How long a page is given, after it has drawn, to show the one-time question if it is going to. */
const PROMPT_WAIT_MS = 2_500;

const fixture = (name) => readFileSync(new URL(`../fixtures/avatars/${name}`, import.meta.url));

// The colours of the test picture: four quadrants and a white dot in the middle.
const RED = [224, 32, 32];
const GREEN = [32, 160, 64];
const BLUE = [32, 64, 224];
const YELLOW = [240, 192, 32];
const WHITE = [255, 255, 255];
const near = (colour, expected, tolerance = 48) => colour.every((value, index) => Math.abs(value - expected[index]) <= tolerance);

let browser;
let admin;
let ids;
const people = {};

before(async () => {
  admin = await resetChallenge();
  ids = idsByTier((await fetchState(NOW)).activities);
  for (const name of ['Pia Photo', 'Nico Initial', 'Cora Camera', 'Pat Picker']) {
    people[name.split(' ')[0]] = await joinByApi({ name, now: JOINED });
  }
  for (const [person, file] of [[people.Pia, 'clean-256.jpg'], [people.Cora, 'clean-256-amber.jpg']]) {
    const me = expectOk(await person.client.put('/api/me/avatar', { image: fixture(file).toString('base64') }, { now: NOW }));
    person.photoUrl = me.user.avatar_url;
  }
  browser = await launchBrowser();
});
after(() => browser?.close());

// ---------------------------------------------------------------- reading what was sent

/** What a JPEG says about itself: its frame size and coding, the APPn segments in it, and whether it ends cleanly. */
function inspectJpeg(bytes) {
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], 'starts like a JPEG');
  const apps = [];
  let frame = null;
  let offset = 2;
  while (offset < bytes.length) {
    assert.equal(bytes[offset], 0xff, `a segment starts at ${offset}`);
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (marker >= 0xe0 && marker <= 0xef) apps.push(marker - 0xe0);
    if (marker === 0xc0 || marker === 0xc2) {
      frame = { progressive: marker === 0xc2, height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    if (marker === 0xda) break;
    offset += 2 + length;
  }
  return { ...frame, apps, endsCleanly: bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9 };
}

/** Records the photos the page sends, decoded from the JSON bodies. */
function recordUploads(page) {
  const sent = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/me/avatar') {
      sent.push(Buffer.from(JSON.parse(request.postData()).image.replace(/^data:[^,]*,/, ''), 'base64'));
    }
  });
  return sent;
}

/** A picture made in the page with a canvas: four coloured quadrants and a white dot in the middle. */
async function makePicture(page, { width, height, type = 'image/png', quality = 0.92, noise = false }) {
  const base64 = await page.evaluate(async (options) => {
    const canvas = document.createElement('canvas');
    canvas.width = options.width;
    canvas.height = options.height;
    const context = canvas.getContext('2d');
    const halfWidth = Math.floor(options.width / 2);
    const halfHeight = Math.floor(options.height / 2);
    const quadrants = [['#e02020', 0, 0], ['#20a040', halfWidth, 0], ['#2040e0', 0, halfHeight], ['#f0c020', halfWidth, halfHeight]];
    for (const [colour, x, y] of quadrants) {
      context.fillStyle = colour;
      context.fillRect(x, y, x === 0 ? halfWidth : options.width - halfWidth, y === 0 ? halfHeight : options.height - halfHeight);
    }
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.arc(options.width / 2, options.height / 2, Math.min(options.width, options.height) / 10, 0, Math.PI * 2);
    context.fill();
    if (options.noise) {
      const pixels = context.getImageData(0, 0, options.width, options.height);
      for (let index = 0; index < pixels.data.length; index += 1) if (index % 4 !== 3) pixels.data[index] = Math.random() * 256;
      context.putImageData(pixels, 0, 0);
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, options.type, options.quality));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  }, { width, height, type, quality, noise });
  const extension = type === 'image/png' ? 'png' : 'jpg';
  return { name: `picture-${width}x${height}.${extension}`, mimeType: type, buffer: Buffer.from(base64, 'base64') };
}

/** `jpeg` with an Exif segment saying "turn me 90° clockwise to show me", as a phone held upright writes it. */
function withOrientation(jpeg, orientation) {
  const tiff = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const header = Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)]);
}

const STAGE = '.photo-sheet .crop-stage';

/**
 * Gives every page of a context `readableCopy(canvas)`: a copy of a canvas to read pixels
 * from. Reading the app's own canvas again and again would make Chromium warn in the
 * console that it was not made for that.
 */
async function canReadCanvases(context) {
  await context.addInitScript(() => {
    window.readableCopy = (canvas) => {
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext('2d', { willReadFrequently: true });
      context.drawImage(canvas, 0, 0);
      return context;
    };
  });
}

/** Taps `trigger` and hands the device's picker `file`. */
async function choose(page, trigger, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  await chooser.setFiles(file);
}

async function chooseAndFrame(page, trigger, file) {
  await choose(page, trigger, file);
  await page.locator('.photo-sheet .crop:not([hidden])').waitFor();
  // The stage is drawn on the next animation frame.
  await page.waitForFunction(() => document.querySelector('.crop-canvas').width > 0);
}

/** The colour on the stage at a fraction of its width and height, and whether the colour around it is the same. */
async function stageColour(page, fx = 0.5, fy = 0.5) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate(([x, y]) => {
    const canvas = document.querySelector('.crop-canvas');
    const pixels = readableCopy(canvas).getImageData(Math.round(x * (canvas.width - 1)), Math.round(y * (canvas.height - 1)), 1, 1).data;
    return [...pixels.slice(0, 3)];
  }, [fx, fy]);
}

/** Colours of the saved JPEG at fractions of its size, read by decoding it in the page. */
async function savedColours(page, bytes, points) {
  return page.evaluate(async ([base64, at]) => {
    const binary = atob(base64);
    const data = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return at.map(([x, y]) => [...context.getImageData(Math.round(x * (bitmap.width - 1)), Math.round(y * (bitmap.height - 1)), 1, 1).data.slice(0, 3)]);
  }, [bytes.toString('base64'), points]);
}

/** Drags the photo with the mouse by (dx, dy) from the middle of the stage, `times` times over. */
async function dragOnStage(page, dx, dy, times = 1) {
  const box = await page.locator(STAGE).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  for (let time = 0; time < times; time += 1) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  }
}

const GRID = [0.15, 0.3, 0.5, 0.7, 0.85].flatMap((fy) => [0.15, 0.3, 0.5, 0.7, 0.85].map((fx) => [fx, fy]));

/** The framing on the stage: its colour at points of a grid, and whether the colour around each point is the same. */
async function framedColours(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate((at) => {
    const canvas = document.querySelector('.crop-canvas');
    const context = readableCopy(canvas);
    return at.map(([x, y]) => {
      const px = Math.round(x * (canvas.width - 1));
      const py = Math.round(y * (canvas.height - 1));
      const block = context.getImageData(px - 6, py - 6, 13, 13).data;
      const uniform = block.every((value, index) => Math.abs(value - block[index % 4]) <= 6);
      return { colour: [...block.slice(0, 3)], uniform };
    });
  }, GRID);
}

/** Asserts that what is saved is what the stage showed (`framed`): the same colour wherever the stage was all one colour. */
async function assertSavedAsFramed(page, bytes, framed) {
  const saved = await savedColours(page, bytes, GRID);
  assert.equal(framed.filter(({ uniform }) => uniform).length >= 10, true, 'enough of the frame is plain colour to compare');
  framed.forEach(({ colour, uniform }, index) => {
    if (uniform) assert.equal(near(saved[index], colour), true, `at ${GRID[index]}: saved ${saved[index]}, framed ${colour}`);
  });
}

/** Asserts the file the page sent is the clean square JPEG the server keeps, and that the server serves it back unchanged. */
async function assertCleanPhoto(context, bytes) {
  const info = inspectJpeg(bytes);
  assert.equal(info.width, 256);
  assert.equal(info.height, 256);
  assert.equal(bytes.length <= MAX_BYTES, true, `${bytes.length} bytes`);
  assert.equal(info.apps.includes(1), false, 'no Exif or XMP segment');
  assert.equal(info.apps.includes(13), false, 'no IPTC segment');
  assert.equal(info.endsCleanly, true);
  const me = await fetchMe(context);
  const served = await context.request.get(`${BASE_URL}${me.user.avatar_url}`);
  assert.equal(served.status(), 200);
  assert.deepEqual(Buffer.from(await served.body()), bytes, 'the server keeps exactly what was sent');
  return me;
}

/** Opens My December for `person`, who has already answered the one-time question on this device. */
async function openMyDecember(person, viewport = PHONE) {
  const site = await openSite(browser, { now: NOW, viewport });
  await adoptSession(site.context, person);
  await answerPhotoPromptBeforehand(site.context);
  await canReadCanvases(site.context);
  await site.goto('/#me');
  await site.page.locator('.view-me .ident').waitFor();
  return site;
}

/** Whether the circle shows a photo (and which, once it has loaded) or an initial. */
async function circle(locator) {
  return locator.evaluate((node) => {
    const photo = node.querySelector('img.avatar-photo');
    return photo
      ? { photo: photo.getAttribute('src'), loaded: photo.complete && photo.naturalWidth > 0 }
      : { initial: node.firstChild.textContent };
  });
}

async function waitForPhoto(locator, url) {
  await locator.locator(`img.avatar-photo[src="${url}"]`).waitFor();
  await locator.evaluate((node) => node.querySelector('img').decode());
}

// ---------------------------------------------------------------- one circle for everyone

describe('the circle of a member', () => {
  test('on the roster before anyone has points: the photo for those who have one, the initial for the others', async () => {
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#board');
    const row = (person) => site.page.locator(`.ranks [data-user-id="${person.id}"] .rank-mini`);
    await row(people.Nico).waitFor();
    await waitForPhoto(row(people.Pia), people.Pia.photoUrl);
    assert.deepEqual(await circle(row(people.Pia)), { photo: people.Pia.photoUrl, loaded: true });
    assert.deepEqual(await circle(row(people.Nico)), { initial: 'N' });
    // Same size and ring either way; the photo sits inside the ring.
    const geometry = (locator) => locator.evaluate((node) => {
      const style = getComputedStyle(node);
      const photo = node.querySelector('img')?.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return { width: box.width, height: box.height, ring: style.boxShadow, radius: style.borderRadius, inset: photo ? photo.left - box.left : null };
    });
    const withPhoto = await geometry(row(people.Pia));
    const withInitial = await geometry(row(people.Nico));
    assert.deepEqual({ ...withPhoto, inset: null }, withInitial);
    assert.equal(withPhoto.inset, 1.5, 'the photo starts inside the ring');
    site.watch.assertClean();
    await site.context.close();
  });

  test('on the podium, in the ranked rows and in the profile sheet; never in the feed', async () => {
    await logByApi(people.Pia, TODAY, [...ids.daily, ids.weekly[0]], NOW);
    await logByApi(people.Nico, TODAY, ids.daily, NOW);
    await logByApi(people.Cora, TODAY, ids.daily.slice(0, 6), NOW);
    await logByApi(people.Pat, TODAY, ids.daily.slice(0, 2), NOW);
    const site = await openSite(browser, { now: NOW });
    await site.goto('/#board');
    const { page } = site;
    const pod = (person) => page.locator(`.podium [data-user-id="${person.id}"] .pod-avatar`);
    await waitForPhoto(pod(people.Pia), people.Pia.photoUrl);
    await waitForPhoto(pod(people.Cora), people.Cora.photoUrl);
    assert.deepEqual(await circle(pod(people.Nico)), { initial: 'N' });
    // The rank badge stays on top of the photo.
    assert.equal(await pod(people.Pia).locator('i').innerText(), '1');
    await pod(people.Pia).scrollIntoViewIfNeeded();
    const onTop = await pod(people.Pia).evaluate((node) => {
      const badge = node.querySelector('i').getBoundingClientRect();
      return document.elementFromPoint(badge.left + badge.width / 2, badge.top + badge.height / 2) === node.querySelector('i');
    });
    assert.equal(onTop, true);
    assert.equal(await page.locator('.feed img, .feed .rank-mini, .feed .avatar').count(), 0, 'the feed has no circles');

    // Every ranked row has a circle between the rank and the name, a little larger than the roster's.
    const ranked = page.locator(`.ranks [data-user-id="${people.Pat.id}"]`);
    assert.deepEqual(await circle(ranked.locator('.rank-mini')), { initial: 'P' });
    assert.equal(await page.locator('.ranks .rank').count(), await page.locator('.ranks .rank .rank-mini').count());
    const layout = await ranked.evaluate((row) => {
      const box = (selector) => row.querySelector(selector).getBoundingClientRect();
      const [rank, mini, name, points] = [box('.rank-n'), box('.rank-mini'), box('.rank-name'), box('.rank-pts')];
      return { size: [mini.width, mini.height], inOrder: rank.right <= mini.left && mini.right < name.left && name.right <= points.left };
    });
    assert.deepEqual(layout, { size: [34, 34], inOrder: true });

    await page.locator(`.podium [data-user-id="${people.Cora.id}"]`).click();
    const sheet = page.locator('dialog.sheet[open]');
    await sheet.locator('.cal').waitFor();
    await waitForPhoto(sheet.locator('.ident .avatar'), people.Cora.photoUrl);
    await page.keyboard.press('Escape');
    await page.locator(`.podium [data-user-id="${people.Nico.id}"]`).click();
    await sheet.locator('.cal').waitFor();
    assert.deepEqual(await circle(sheet.locator('.ident .avatar')), { initial: 'N' });
    await page.keyboard.press('Escape');
    site.watch.assertClean();
    await site.context.close();
  });

  test('a photo that can no longer be loaded leaves the initial', async () => {
    const site = await openSite(browser, { now: NOW });
    const { page } = site;
    // The page has the address of Cora's photo; it is taken down before the browser fetches it.
    const held = [];
    let holding = true;
    await page.route('**/api/avatars/**', (route) => (holding ? held.push(route) : route.continue()));
    await site.goto('/#board');
    const pod = page.locator(`.podium [data-user-id="${people.Cora.id}"] .pod-avatar`);
    await pod.locator('img').waitFor({ state: 'attached' });
    expectOk(await admin.delete(`/api/admin/users/${people.Cora.id}/avatar`));
    site.watch.expectFailure({ status: 404, path: new URL(people.Cora.photoUrl, BASE_URL).pathname });
    holding = false;
    for (const route of held) await route.continue();
    await pod.locator('img').waitFor({ state: 'detached' });
    assert.deepEqual(await circle(pod), { initial: 'C' });
    assert.equal(await pod.evaluate((node) => node.classList.contains('has-photo')), false);
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- adding a photo

describe('adding a photo through the crop screen', () => {
  test('the circle on My December is the button; a fixture photo goes through and shows everywhere at once', async () => {
    const site = await openMyDecember(people.Pat);
    const { page } = site;
    const sent = recordUploads(page);
    const button = page.getByRole('button', { name: 'Add a profile photo' });
    assert.equal(await button.locator('.avatar-cam').count(), 1, 'a camera marks it');
    assert.deepEqual(await circle(button.locator('.avatar')), { initial: 'P' });

    // The picker takes one picture, of any image type; without `capture` a phone offers the camera and the library.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
    assert.equal(chooser.isMultiple(), false);
    assert.equal(await chooser.element().getAttribute('accept'), 'image/*');
    assert.equal(await chooser.element().getAttribute('capture'), null);
    await chooser.setFiles({ name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256.jpg') });
    await page.locator('.photo-sheet .crop:not([hidden])').waitFor();
    assert.equal(await page.locator('input[type="file"]').count(), 0, 'the picker input is gone once it has done its work');
    const sheet = page.locator('dialog.photo-sheet[open]');
    for (const name of ['Use photo', 'Choose another photo', 'Cancel', 'Zoom in', 'Zoom out']) await sheet.getByRole('button', { name }).waitFor();
    await sheet.getByRole('slider', { name: 'Zoom' }).waitFor();
    assert.equal(await hasNoSidewaysScroll(page), true);

    await page.evaluate(() => { window.neverReloaded = true; });
    await sheet.getByRole('button', { name: 'Use photo' }).click();
    await sheet.waitFor({ state: 'detached' });
    await page.locator('.toast', { hasText: 'Your photo is saved.' }).waitFor();
    assert.equal(sent.length, 1);
    const me = await assertCleanPhoto(site.context, sent[0]);
    assert.match(me.user.avatar_url, new RegExp(`^/api/avatars/${people.Pat.id}\\?v=1$`));

    // At once, without a reload: the identity bar, the leaderboard and the button's name.
    const change = page.getByRole('button', { name: 'Change your profile photo' });
    await waitForPhoto(change, me.user.avatar_url);
    await page.locator('.tab[data-tab="board"]').click();
    await page.locator('.view-board .podium').waitFor();
    const state = await fetchState(NOW);
    const pat = state.leaderboard.find((row) => row.id === people.Pat.id);
    assert.equal(pat.avatar_url, me.user.avatar_url);
    // Pat is fourth, in the ranked rows: the photo is in his row and in his profile.
    // (Row photos load lazily, so the row is brought on screen first.)
    await page.locator(`.ranks [data-user-id="${people.Pat.id}"]`).scrollIntoViewIfNeeded();
    await waitForPhoto(page.locator(`.ranks [data-user-id="${people.Pat.id}"] .rank-mini`), me.user.avatar_url);
    await page.locator(`.ranks [data-user-id="${people.Pat.id}"]`).click();
    await waitForPhoto(page.locator('dialog.sheet[open] .ident .avatar'), me.user.avatar_url);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.neverReloaded), true);
    people.Pat.photoUrl = me.user.avatar_url;
    site.watch.assertClean();
    await site.context.close();
  });

  test('with the mouse, the slider and the keys: what is saved is what was framed, and the circle is never empty', async () => {
    const site = await openMyDecember(people.Pat, DESKTOP);
    const { page } = site;
    const sent = recordUploads(page);
    const picture = await makePicture(page, { width: 1600, height: 1000 });
    await chooseAndFrame(page, page.getByRole('button', { name: 'Change your profile photo' }), picture);
    // The whole height of a wide photo fits the circle, centred: the white dot is in the middle.
    assert.equal(near(await stageColour(page), WHITE), true);
    const zoom = page.getByRole('slider', { name: 'Zoom' });
    assert.equal(await zoom.inputValue(), '1');

    // The slider zooms in about the middle.
    await zoom.fill('4');
    assert.equal(Number(await zoom.inputValue()), 4);
    assert.equal(near(await stageColour(page), WHITE), true);

    // Dragging the photo far to the right and down stops at its top-left corner: all red, nothing empty.
    await dragOnStage(page, 300, 250, 4);
    for (const [fx, fy] of [[0, 0], [0.5, 0.5], [1, 1], [0, 1], [1, 0]]) {
      assert.equal(near(await stageColour(page, fx, fy), RED), true, `red at ${fx},${fy}`);
    }

    // The keys: + and − zoom, the arrows move the photo the way they point.
    const stage = page.locator(STAGE);
    await stage.focus();
    await page.keyboard.press('-');
    assert.equal(Number(await zoom.inputValue()) < 4, true, 'minus zooms out');
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    assert.equal(Number(await zoom.inputValue()), 4, '+ zooms back in, up to the limit');
    for (let press = 0; press < 40; press += 1) await page.keyboard.press('Shift+ArrowLeft');
    assert.equal(near(await stageColour(page), GREEN), true, 'moving the photo left brings its right side in');
    for (let press = 0; press < 40; press += 1) await page.keyboard.press('Shift+ArrowUp');
    assert.equal(near(await stageColour(page), YELLOW), true, 'and moving it up its bottom');
    for (let press = 0; press < 10; press += 1) await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.mouse.move(0, 0);

    const framed = await framedColours(page);
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await assertCleanPhoto(site.context, sent[0]);
    await assertSavedAsFramed(page, sent[0], framed);
    const me = await fetchMe(site.context);
    assert.match(me.user.avatar_url, /\?v=2$/, 'a new photo gets a new address');
    await waitForPhoto(page.getByRole('button', { name: 'Change your profile photo' }), me.user.avatar_url);
    site.watch.assertClean();
    await site.context.close();
  });

  test('with a finger and two: a drag moves the photo, a pinch zooms it', async () => {
    const site = await openMyDecember(people.Pat);
    const { page } = site;
    const sent = recordUploads(page);
    const picture = await makePicture(page, { width: 1000, height: 1600, type: 'image/jpeg' });
    await chooseAndFrame(page, page.getByRole('button', { name: 'Change your profile photo' }), picture);
    // A tall photo: the whole width fits, centred.
    assert.equal(near(await stageColour(page), WHITE), true);
    const cdp = await site.context.newCDPSession(page);
    const box = await page.locator(STAGE).boundingBox();
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })),
    });

    // Two fingers moving apart zoom in about their midpoint.
    const zoom = page.getByRole('slider', { name: 'Zoom' });
    await touch('touchStart', [[centre.x - 30, centre.y], [centre.x + 30, centre.y]]);
    for (let step = 1; step <= 10; step += 1) {
      await touch('touchMove', [[centre.x - 30 - step * 6, centre.y], [centre.x + 30 + step * 6, centre.y]]);
    }
    await touch('touchEnd', []);
    const zoomed = Number(await zoom.inputValue());
    assert.equal(zoomed > 2.5 && zoomed <= 3.1, true, `zoomed to ${zoomed}`);
    assert.equal(near(await stageColour(page), WHITE), true, 'about the midpoint, which stays on the dot');

    // One finger drags: pulling the photo up and to the left brings its bottom-right quadrant in.
    await touch('touchStart', [[centre.x, centre.y]]);
    for (let step = 1; step <= 10; step += 1) await touch('touchMove', [[centre.x - step * 12, centre.y - step * 12]]);
    await touch('touchEnd', []);
    assert.equal(near(await stageColour(page), YELLOW), true);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'the page behind did not scroll');

    const framed = await framedColours(page);
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await assertCleanPhoto(site.context, sent[0]);
    await assertSavedAsFramed(page, sent[0], framed);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a sideways phone photo comes out upright', async () => {
    const site = await openMyDecember(people.Pat);
    const { page } = site;
    const sent = recordUploads(page);
    // Stored lying on its side, with the Exif note "turn 90° clockwise": upright, its top-left quadrant is the stored bottom-left (blue).
    const stored = await makePicture(page, { width: 1200, height: 800, type: 'image/jpeg' });
    const sideways = { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: withOrientation(stored.buffer, 6) };
    assert.equal(inspectJpeg(sideways.buffer).apps.includes(1), true, 'the photo carries an Exif segment');
    await chooseAndFrame(page, page.getByRole('button', { name: 'Change your profile photo' }), sideways);
    await page.getByRole('slider', { name: 'Zoom' }).fill('4');
    await dragOnStage(page, 150, 150, 4);
    assert.equal(near(await stageColour(page), BLUE), true, 'upright: blue at the top left');
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await assertCleanPhoto(site.context, sent[0]);
    assert.equal(near((await savedColours(page, sent[0], [[0.5, 0.5]]))[0], BLUE), true);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a huge photo, and pure noise, the hardest picture to compress: both end up under 100 KB', async () => {
    const site = await openMyDecember(people.Pat);
    const { page } = site;
    const sent = recordUploads(page);
    const huge = await makePicture(page, { width: 4000, height: 3000, type: 'image/jpeg' });
    await chooseAndFrame(page, page.getByRole('button', { name: 'Change your profile photo' }), huge);
    assert.equal(near(await stageColour(page), WHITE), true);
    await page.getByRole('slider', { name: 'Zoom' }).fill('2');
    await dragOnStage(page, -150, -150, 3);
    assert.equal(near(await stageColour(page), YELLOW), true);
    const framed = await framedColours(page);
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await assertCleanPhoto(site.context, sent[0]);
    await assertSavedAsFramed(page, sent[0], framed);

    // Pure noise hardly compresses. (Even so Chromium's encoder stays near 50 KB at 256 pixels and
    // quality 0.86, so the lower qualities the app would try next are not reached here.)
    const noisy = await makePicture(page, { width: 256, height: 256, noise: true });
    const firstTry = await page.evaluate(async (base64) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      return (await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86))).size;
    }, noisy.buffer.toString('base64'));
    assert.equal(firstTry > 30_000, true, `noise is large as a JPEG: ${firstTry} bytes`);
    await chooseAndFrame(page, page.getByRole('button', { name: 'Change your profile photo' }), noisy);
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await assertCleanPhoto(site.context, sent[1]);
    site.watch.assertClean();
    await site.context.close();
  });

  test('a picture too small to fill the circle, and a file that is no picture, are explained; another can be chosen', async () => {
    const site = await openMyDecember(people.Nico);
    const { page } = site;
    const sent = recordUploads(page);
    const sheet = page.locator('dialog.photo-sheet[open]');
    const problem = sheet.locator('.photo-status .notice-error');
    const tooSmall = 'That photo is too small to fill the circle. Choose a larger photo.';

    await choose(page, page.getByRole('button', { name: 'Add a profile photo' }), { name: 'tiny.jpg', mimeType: 'image/jpeg', buffer: fixture('tiny-32.jpg') });
    assert.equal(await problem.innerText(), tooSmall);
    assert.equal(await sheet.getByRole('button', { name: 'Use photo' }).isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Choose another photo');

    const forty = await makePicture(page, { width: 40, height: 40 });
    await problem.evaluate((notice) => notice.remove());
    await choose(page, sheet.getByRole('button', { name: 'Choose another photo' }), forty);
    assert.equal(await problem.innerText(), tooSmall);

    for (const file of [
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Not a picture at all.') },
      { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><title>x</title><p>Hello</p>') },
      { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256.jpg').subarray(0, 600) },
    ]) {
      // The message of the file before goes first, so the one read below is this file's own.
      await problem.evaluate((notice) => notice.remove());
      await choose(page, sheet.getByRole('button', { name: 'Choose another photo' }), file);
      assert.equal(await problem.innerText(), "We couldn't open that file as a photo. Try another photo.", file.name);
    }

    // Choosing a good one after all shows the crop screen; Cancel leaves without saving anything.
    await chooseAndFrame(page, sheet.getByRole('button', { name: 'Choose another photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('large-600.jpg') });
    assert.equal(await problem.count(), 0);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    assert.equal(sent.length, 0);
    assert.equal((await fetchMe(site.context)).user.avatar_url, null);
    site.watch.assertClean();
    await site.context.close();
  });

  test('while it saves the button is busy and a second press sends nothing; Escape and the backdrop wait for it', async () => {
    const site = await openMyDecember(people.Nico);
    const { page } = site;
    const sent = recordUploads(page);
    await chooseAndFrame(page, page.getByRole('button', { name: 'Add a profile photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256-pine.jpg') });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/me/avatar', async (route) => {
      await held;
      await route.continue();
    });
    const use = page.locator('.photo-sheet .btn-primary');
    await use.click();
    await page.locator('.photo-sheet .btn-primary[aria-busy="true"]').waitFor();
    assert.equal(await use.textContent(), 'Saving…');
    assert.equal(await use.isDisabled(), true);
    await use.evaluate((button) => button.click());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog.photo-sheet[open]').count(), 1, 'Escape does not close it mid-save');
    // A tap on the dimmed area above the sheet would close it otherwise; mid-save it must
    // not, or a refusal would be written into a closed sheet nobody sees.
    await page.mouse.click(page.viewportSize().width / 2, 4);
    assert.equal(await page.locator('dialog.photo-sheet[open]').count(), 1, 'the backdrop does not close it mid-save');
    for (const name of ['Choose another photo', 'Cancel']) assert.equal(await page.getByRole('button', { name }).isDisabled(), true);
    release();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await page.unroute('**/api/me/avatar');
    assert.equal(sent.length, 1, 'one photo was sent');
    await assertCleanPhoto(site.context, sent[0]);
    site.watch.assertClean();
    await site.context.close();
  });

  test("the server's refusal is shown as it is, and being offline is said plainly; the framing stays", async () => {
    const site = await openMyDecember(people.Cora);
    const { page } = site;
    await chooseAndFrame(page, page.getByRole('button', { name: 'Add a profile photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256.jpg') });
    const alert = page.locator('.photo-sheet .sheet-body > .notice-error');

    // Offline: nothing is sent.
    await site.context.setOffline(true);
    await page.getByRole('button', { name: 'Use photo' }).click();
    assert.equal(await alert.innerText(), "You're offline. Connect to the internet, then choose “Use photo” again.");
    await site.context.setOffline(false);

    // The server refuses (here because the request is swapped for a photo with camera details on the way).
    const exif = fixture('exif-256.jpg').toString('base64');
    const message = (await people.Cora.client.put('/api/me/avatar', { image: exif }, { now: NOW })).body.error.message;
    await page.route('**/api/me/avatar', (route) => route.continue({ postData: JSON.stringify({ image: exif }) }));
    site.watch.expectFailure({ status: 400, method: 'PUT', path: '/api/me/avatar' });
    await page.getByRole('button', { name: 'Use photo' }).click();
    await alert.filter({ hasText: message }).waitFor();
    assert.equal(await alert.innerText(), message);
    assert.equal(await page.locator('.photo-sheet .crop:not([hidden])').count(), 1, 'the framing is still there');
    await page.unroute('**/api/me/avatar');

    // Trying again goes through.
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    assert.notEqual((await fetchMe(site.context)).user.avatar_url, null);
    site.watch.assertClean();
    await site.context.close();
  });
});

describe('a session that ends while the photo is framed', () => {
  test('the sheet closes, the reason is told, and the sign-in form is behind it', async () => {
    const member = await joinByApi({ name: 'Otto Outdated', now: JOINED });
    const site = await openMyDecember(member);
    const { page } = site;
    await chooseAndFrame(page, page.getByRole('button', { name: 'Add a profile photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256.jpg') });
    // Signed out on another device meanwhile.
    expectOk(await member.client.post('/api/logout', {}, { now: NOW }));
    site.watch.expectFailure({ status: 401, method: 'PUT', path: '/api/me/avatar' });
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    await page.locator('.toast.is-error').waitFor();
    await page.locator('.view-auth').waitFor();
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- what the page sends, and removing

describe('the file and its removal', () => {
  test('camera details that an encoder might write are taken out before anything is sent', async () => {
    const site = await openMyDecember(people.Nico);
    const { page } = site;
    // An APP13 (IPTC) segment besides the APP1 (Exif) of the fixture.
    const iptc = Buffer.concat([Buffer.from([0xff, 0xed, 0x00, 0x14]), Buffer.from('Photoshop 3.0\0abcd', 'latin1')]);
    const exif = fixture('exif-256.jpg');
    const both = Buffer.concat([exif.subarray(0, 2), iptc, exif.subarray(2)]);
    assert.deepEqual(inspectJpeg(both).apps.filter((app) => app === 1 || app === 13).sort(), [1, 13]);
    const cleaned = Buffer.from(await page.evaluate(async (bytes) => {
      const { withoutMetadata } = await import('/js/photo-file.js');
      return [...withoutMetadata(new Uint8Array(bytes))];
    }, [...both]));
    const info = inspectJpeg(cleaned);
    assert.deepEqual(info.apps.filter((app) => app === 1 || app === 13), []);
    assert.equal(cleaned.length < both.length, true);
    // What is left is the same picture, which the server accepts.
    expectOk(await people.Nico.client.put('/api/me/avatar', { image: cleaned.toString('base64') }, { now: NOW }));
    site.watch.assertClean();
    await site.context.close();
  });

  test('Remove under Account settings brings the initial back everywhere at once', async () => {
    const site = await openMyDecember(people.Pat);
    const { page } = site;
    const version = (url) => Number(new URL(url, BASE_URL).searchParams.get('v'));
    const last = version((await fetchMe(site.context)).user.avatar_url);
    await page.getByRole('button', { name: 'Account settings' }).click();
    const row = page.getByRole('group', { name: 'Profile photo' });
    await row.getByRole('button', { name: 'Change photo' }).waitFor();
    await row.getByRole('button', { name: 'Remove photo' }).click();
    await page.locator('.toast', { hasText: 'Your photo is removed.' }).waitFor();
    assert.equal((await fetchMe(site.context)).user.avatar_url, null);
    assert.deepEqual(await circle(page.getByRole('button', { name: 'Add a profile photo' }).locator('.avatar')), { initial: 'P' });
    assert.equal(await row.getByRole('button', { name: 'Remove photo' }).isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Add photo', 'focus moves to the button that is left');

    // Add photo in the same row opens the picker; the new photo continues the numbering.
    await chooseAndFrame(page, row.getByRole('button', { name: 'Add photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('progressive-256.jpg') });
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    const me = await fetchMe(site.context);
    assert.equal(version(me.user.avatar_url), last + 1, 'the numbering goes on after a removal');
    await row.getByRole('button', { name: 'Remove photo' }).click();
    await page.locator('.toast', { hasText: 'Your photo is removed.' }).last().waitFor();
    await page.locator('.tab[data-tab="board"]').click();
    assert.deepEqual(await circle(page.locator(`.ranks [data-user-id="${people.Pat.id}"] .rank-mini`)), { initial: 'P' });
    await page.locator(`.ranks [data-user-id="${people.Pat.id}"]`).click();
    const sheet = page.locator('dialog.sheet[open]');
    await sheet.locator('.cal').waitFor();
    assert.deepEqual(await circle(sheet.locator('.ident .avatar')), { initial: 'P' });
    site.watch.assertClean();
    await site.context.close();
  });

  test('a photo the organizer takes down turns back into the initial on the member\'s open page', async () => {
    const site = await openMyDecember(people.Pia);
    const { page } = site;
    await waitForPhoto(page.getByRole('button', { name: 'Change your profile photo' }), people.Pia.photoUrl);
    expectOk(await admin.delete(`/api/admin/users/${people.Pia.id}/avatar`));
    // The page refreshes when the person comes back to it.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: 'Add a profile photo' }).waitFor();
    assert.deepEqual(await circle(page.locator('.view-me .ident .avatar')), { initial: 'P' });
    site.watch.assertClean();
    await site.context.close();
  });
});

// ---------------------------------------------------------------- the one-time question

describe('the one-time question "Add a profile photo?"', () => {
  const prompt = (page) => page.locator('dialog.prompt-sheet[open]');

  async function returningMember(name, { viewport = PHONE, hash = '/#today' } = {}) {
    const member = await joinByApi({ name, now: JOINED });
    const site = await openSite(browser, { now: NOW, viewport });
    await adoptSession(site.context, member);
    await site.goto(hash);
    return { member, site };
  }

  async function assertNoPrompt(page, why) {
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await prompt(page).count(), 0, why);
  }

  const asked = (page, member) => page.evaluate((id) => localStorage.getItem(`df:photo-prompt:${id}`), member.id);

  test('greets a returning member once the page has settled; "Not now" is remembered on the device', async () => {
    for (const viewport of [PHONE, DESKTOP]) {
      const { member, site } = await returningMember(`Rhea Return ${viewport.width}`, { viewport });
      const { page } = site;
      const sheet = prompt(page);
      await sheet.waitFor();
      assert.equal(await sheet.getByRole('heading').textContent(), 'Add a profile photo?');
      assert.equal(await sheet.locator('.prompt-text').textContent(), 'It shows on the leaderboard in place of your initial.');
      assert.deepEqual(await sheet.getByRole('button').allTextContents(), ['Add a photo', 'Not now']);
      assert.equal(await page.evaluate(() => document.querySelector('dialog.prompt-sheet').contains(document.activeElement)), true, 'focus moves in');
      assert.equal(await hasNoSidewaysScroll(page), true);

      // The page behind does not scroll under the sheet.
      const before = await page.evaluate(() => window.scrollY);
      await page.mouse.move(5, 5);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.scrollY), before);

      await sheet.getByRole('button', { name: 'Not now' }).click();
      await sheet.waitFor({ state: 'detached' });
      assert.notEqual(await asked(page, member), null);
      await site.goto('/#today');
      await assertNoPrompt(page, 'not again on the next visit');
      site.watch.assertClean();
      await site.context.close();
    }
  });

  test('Escape closes it, focus returns to where it was, and it is not asked again', async () => {
    const { member, site } = await returningMember('Esme Escape', { hash: '/#rules' });
    const { page } = site;
    // Something has keyboard focus when it opens (put there without a key press, which would put the question off).
    await page.locator('.view-rules h1').evaluate((heading) => {
      heading.tabIndex = -1;
      heading.focus();
    });
    await prompt(page).waitFor();
    await page.keyboard.press('Escape');
    await prompt(page).waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.matches('.view-rules h1')), true);
    assert.notEqual(await asked(page, member), null);
    await site.goto('/#board');
    await assertNoPrompt(page, 'not again after Escape');
    site.watch.assertClean();
    await site.context.close();
  });

  test('"Add a photo" opens the picker, and the photo it gives goes on the crop screen', async () => {
    const { member, site } = await returningMember('Abel Adder', { hash: '/#board' });
    const { page } = site;
    await prompt(page).waitFor();
    await chooseAndFrame(page, prompt(page).getByRole('button', { name: 'Add a photo' }), { name: 'me.jpg', mimeType: 'image/jpeg', buffer: fixture('clean-256-amber.jpg') });
    assert.equal(await prompt(page).count(), 0);
    await page.getByRole('button', { name: 'Use photo' }).click();
    await page.locator('dialog.photo-sheet[open]').waitFor({ state: 'detached' });
    const me = await fetchMe(site.context);
    assert.notEqual(me.user.avatar_url, null);
    assert.equal((await fetchState(NOW)).leaderboard.find((row) => row.id === member.id).avatar_url, me.user.avatar_url);
    await site.goto('/#today');
    await assertNoPrompt(page, 'a member with a photo is not asked');
    site.watch.assertClean();
    await site.context.close();
  });

  test('is not asked in the page load in which someone joined, but is after signing in later', async () => {
    const site = await openSite(browser, { now: NOW });
    const { page } = site;
    await site.goto('/#join');
    await page.locator('#join-name').fill('Jo Joiner');
    await page.locator('#join-email').fill('jo.joiner@example.com');
    await page.locator('#join-pin').fill('2468');
    await page.locator('#join-pin-confirm').fill('2468');
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.waitForURL(/#me$/);
    await assertNoPrompt(page, 'My December is the welcome');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.locator('.view-board').waitFor();

    // Another day, another page load: signing in is a return.
    await site.goto('/#me');
    await page.locator('#signin-email').fill('jo.joiner@example.com');
    await page.locator('#signin-pin').fill('2468');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/#today$/);
    await prompt(page).waitFor();
    await prompt(page).getByRole('button', { name: 'Not now' }).click();
    site.watch.assertClean();
    await site.context.close();
  });

  test('is not asked of a member who has a photo', async () => {
    const member = await joinByApi({ name: 'Phoebe Pictured', now: JOINED });
    expectOk(await member.client.put('/api/me/avatar', { image: fixture('clean-256-pine.jpg').toString('base64') }, { now: NOW }));
    const site = await openSite(browser, { now: NOW });
    await adoptSession(site.context, member);
    await site.goto('/#today');
    await assertNoPrompt(site.page, 'a member with a photo is not asked');
    site.watch.assertClean();
    await site.context.close();
  });

  test('does not open on top of the profile sheet', async () => {
    const { member, site } = await returningMember('Sheila Sheet', { hash: '/#board' });
    const { page } = site;
    // The profile opens without a tap or a key press, which would put the question off by themselves.
    await page.locator(`.board [data-user-id="${people.Nico.id}"]`).first().evaluate((row) => row.click());
    await page.locator('dialog.sheet[open] .cal').waitFor();
    await page.waitForTimeout(PROMPT_WAIT_MS);
    assert.equal(await page.locator('dialog[open]').count(), 1, 'only the profile is open');
    assert.equal(await asked(page, member), null, 'not asked, so it can be asked next time');
    await page.keyboard.press('Escape');
    await site.goto('/#board');
    await prompt(page).waitFor();
    site.watch.assertClean();
    await site.context.close();
  });

  test('does not take a tap meant for the check-in, nor open while it is saved', async () => {
    const { member, site } = await returningMember('Tess Tapper');
    const { page } = site;
    const first = page.locator('.view-today button.act').first();
    await first.click();
    assert.equal(await first.getAttribute('aria-pressed'), 'true');
    await page.locator('.save-slot .saved:not(.is-saving):not(.is-error):not(.is-idle)').waitFor();
    await assertNoPrompt(page, 'someone checking in is not interrupted');
    const me = await fetchMe(site.context);
    assert.deepEqual(me.checkins[TODAY].activities, [Number(await first.getAttribute('data-id'))]);
    assert.equal(await asked(page, member), null, 'it can still be asked on a later visit');
    site.watch.assertClean();
    await site.context.close();
  });
});
