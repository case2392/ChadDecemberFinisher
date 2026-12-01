// The Rules view: "How it works" written from the live settings and activity list, the
// maximum score with its working, the tracker downloads, and uploading a finished one.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';

import {
  adoptSession, at, expectOk, fetchMe, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser, openSite,
  resetChallenge,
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
/** Something a held-back request waits for: `{ opened, open() }`. */
function gate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
}
const focusIsOn = (locator) => locator.evaluate((node) => node === document.activeElement);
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

describe('tracking on paper or in Excel', () => {
  const PDF_BYTES = Buffer.from('%PDF-1.4\n% a small stand-in for a filled-in tracker\n%%EOF\n', 'latin1');
  let site;
  let person;
  let limits;

  before(async () => {
    ({ upload_limits: limits } = await fetchState(NOW));
    person = await joinByApi({ name: 'Uma Uploader', now: NOW });
    site = await openSite(browser, { now: NOW });
  });
  after(() => site.context.close());

  test('both trackers download as real files named after the challenge', async () => {
    const { settings } = await fetchState(NOW);
    const stem = `${settings.title} ${settings.subtitle}`.replace(/[^A-Za-z0-9]+/g, '-');
    await site.goto('/#rules');
    const { page } = site;
    assert.equal(await page.locator('.track .track-signin').innerText().then((text) => flat(text).toLowerCase()), 'join or sign in to upload');
    assert.equal(await page.locator('.track input[type="file"]').count(), 0, 'no upload control for visitors');
    assert.equal(flat(await page.locator('.track-name').innerText()), `Name your file: Your Name - ${settings.title} ${settings.subtitle}`);

    for (const [label, extension, magic] of [['PDF tracker', 'pdf', '%PDF-'], ['Excel tracker', 'xlsx', 'PK\x03\x04']]) {
      site.watch.expectFailure({ path: `/api/tracker.${extension}`, aborted: true });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: label }).click()]);
      assert.equal(download.suggestedFilename(), `${stem}-Tracker.${extension}`);
      const bytes = await readFile(await download.path());
      assert.equal(bytes.subarray(0, magic.length).toString('latin1'), magic, `${label} is a real .${extension} file`);
      assert.equal(bytes.length > 2000, true);
    }
    site.watch.assertClean();
  });

  test('a signed-in participant uploads a finished tracker, sees it listed, and the organizer gets the same bytes', async () => {
    const { page } = site;
    await adoptSession(site.context, person);
    await site.goto('/#rules');
    const { settings } = await fetchState(NOW);
    assert.equal(flat(await page.locator('.track-name').innerText()), `Name your file: ${person.name} - ${settings.title} ${settings.subtitle}`);

    const fileName = `${person.name} - ${settings.title} ${settings.subtitle}.pdf`;
    await page.locator('.track input[type="file"]').setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: PDF_BYTES });
    await page.locator('.upload-state .notice-ok').waitFor();
    assert.equal(flat(await page.locator('.upload-state .notice-ok').innerText()), `Uploaded “${fileName}”. The organizer can see it now.`);

    const listed = page.locator('.track .files li');
    assert.equal(await listed.count(), 1);
    assert.equal(await listed.locator('b').innerText(), fileName);
    assert.match(flat(await listed.locator('.file-text > span').innerText()), new RegExp(`^${PDF_BYTES.length} B · Dec 10$`));

    const me = await fetchMe(site.context);
    assert.deepEqual(me.uploads.map((upload) => [upload.filename, upload.size]), [[fileName, PDF_BYTES.length]]);
    const downloaded = await admin.get(`/api/admin/uploads/${me.uploads[0].id}`);
    assert.equal(Buffer.compare(Buffer.from(downloaded.body), PDF_BYTES), 0, 'byte for byte what was uploaded');
    site.watch.assertClean();
  });

  test('a file of the wrong type or over the size limit is refused with a clear message, before anything is sent', async () => {
    const { page } = site;
    let uploadsSent = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/uploads')) uploadsSent += 1;
    });
    const picker = page.locator('.track input[type="file"]');
    const refusal = page.locator('.upload-state .notice-error');

    await picker.setInputFiles({ name: 'tracker.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
    await refusal.waitFor();
    const allowed = limits.extensions.map((extension) => extension.toUpperCase());
    assert.equal(flat(await refusal.innerText()),
      `“tracker.exe” is a .exe file, which can't be uploaded. Use a ${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)} file.`);

    // One byte too many rounds to the limit itself; the message does not give the same figure twice.
    await picker.setInputFiles({ name: 'huge-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(limits.max_bytes + 1, 0x20) });
    await page.locator('.upload-state .notice-error', { hasText: 'huge-scan.pdf' }).waitFor();
    const megabytes = limits.max_bytes / (1024 * 1024);
    assert.equal(flat(await refusal.innerText()),
      `“huge-scan.pdf” is just over ${megabytes} MB. The limit is ${megabytes} MB: export it smaller, or upload a photo of it instead.`);

    // A photo that is too big is not told to "upload a photo of it".
    await picker.setInputFiles({ name: 'IMG_4032.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(limits.max_bytes + 1024 * 1024, 0x20) });
    await page.locator('.upload-state .notice-error', { hasText: 'IMG_4032.jpg' }).waitFor();
    assert.equal(flat(await refusal.innerText()),
      `“IMG_4032.jpg” is ${megabytes + 1} MB. The limit is ${megabytes} MB: choose a smaller photo, or upload a screenshot of it instead.`);

    await picker.setInputFiles({ name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) });
    await page.locator('.upload-state .notice-error', { hasText: 'empty.pdf' }).waitFor();

    assert.equal(uploadsSent, 0, 'none of them left the browser');
    assert.equal((await fetchMe(site.context)).uploads.length, 1);
    assert.equal(flat(await page.locator('.track .drop-types').innerText()), `PDF, Excel, CSV, Numbers or a photo, up to ${megabytes} MB.`);
    site.watch.assertClean();
  });

  test("a refusal that only the server can give is shown in the server's words", async () => {
    const { page } = site;
    for (let count = (await fetchMe(site.context)).uploads.length; count < limits.max_files; count++) {
      expectOk(await person.client.upload(`extra-${count}.csv`, Buffer.from('a,b\n1,2\n')));
    }
    site.watch.expectFailure({ status: 409, method: 'PUT', path: '/api/uploads' });
    await page.locator('.track input[type="file"]').setInputFiles({ name: 'one-too-many.png', mimeType: 'image/png', buffer: Buffer.from('not really a picture') });
    const refusal = page.locator('.upload-state .notice-error');
    await refusal.waitFor();
    const serverSays = (await person.client.upload('again.png', Buffer.from('x'))).body.error.message;
    assert.equal(flat(await refusal.innerText()), serverSays);
    assert.match(serverSays, new RegExp(`${limits.max_files}`));
    site.watch.assertClean();
  });

  test('an uploaded file can be deleted, after one confirmation', async () => {
    const { page } = site;
    await site.goto('/#rules');
    const files = page.locator('.track .files li');
    assert.equal(await files.count(), limits.max_files);
    const first = files.first();
    const fileName = await first.locator('b').innerText();

    await first.getByRole('button', { name: `Delete ${fileName}` }).click();
    await first.getByRole('button', { name: 'Keep' }).click();
    assert.equal(await files.count(), limits.max_files, 'backing out keeps the file');
    assert.equal(await focusIsOn(first.getByRole('button', { name: `Delete ${fileName}` })), true, 'and returns focus to where the question came from');

    await first.getByRole('button', { name: `Delete ${fileName}` }).click();
    await first.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.locator('.toast', { hasText: `Deleted “${fileName}”.` }).waitFor();
    assert.equal(await files.count(), limits.max_files - 1);
    assert.equal((await fetchMe(site.context)).uploads.some((upload) => upload.filename === fileName), false);
    assert.equal(await focusIsOn(page.locator('.track .drop')), true, 'with its row gone, focus moves to the upload button');
    site.watch.assertClean();
  });

  test('a second tap on Delete while the first is still on its way asks the server only once', async () => {
    const { page } = site;
    const files = page.locator('.track .files li');
    const countBefore = await files.count();
    const first = files.first();
    const fileName = await first.locator('b').innerText();
    // A slow connection: the answer is held back until the second tap has happened.
    const answer = gate();
    let asked = 0;
    await page.route('**/api/uploads/*', async (route) => {
      if (route.request().method() === 'DELETE') {
        asked += 1;
        await answer.opened;
      }
      await route.continue();
    });

    await first.getByRole('button', { name: `Delete ${fileName}` }).click();
    const confirm = first.getByRole('button', { name: 'Delete', exact: true });
    await confirm.click();
    await confirm.click();
    answer.open();
    await page.locator('.toast', { hasText: `Deleted “${fileName}”.` }).waitFor();
    await page.unroute('**/api/uploads/*');
    assert.equal(asked, 1);
    assert.equal(await page.locator('.upload-state .notice-error').count(), 0, 'and no error is shown for a file that was deleted');
    assert.equal(await files.count(), countBefore - 1);
    site.watch.assertClean();
  });

  test('someone who leaves Rules while a file is on its way is still told how the upload ended', async () => {
    const { page } = site;
    const picker = page.locator('.track input[type="file"]');
    const leaveWhileUploading = async (fileName) => {
      await picker.setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: PDF_BYTES });
      await page.locator('.track .drop[aria-busy="true"]').waitFor();
      await page.locator('.tab[data-tab="board"]').click();
      await page.locator('.view-board').waitFor();
    };

    // The connection drops on the way, once the person is looking at another view.
    site.watch.expectFailure({ method: 'PUT', path: '/api/uploads', aborted: true });
    const lost = gate();
    await page.route('**/api/uploads?*', async (route) => {
      await lost.opened;
      await route.abort();
    });
    await leaveWhileUploading('lost-on-the-way.pdf');
    lost.open();
    await page.locator('.toast.is-error', { hasText: "Can't reach the server." }).waitFor();
    await page.unroute('**/api/uploads?*');

    // It arrives.
    await page.locator('.tab[data-tab="rules"]').click();
    const arrived = gate();
    await page.route('**/api/uploads?*', async (route) => {
      await arrived.opened;
      await route.continue();
    });
    await leaveWhileUploading('made-it.pdf');
    arrived.open();
    await page.locator('.toast', { hasText: 'Uploaded “made-it.pdf”. The organizer can see it now.' }).waitFor();
    await page.unroute('**/api/uploads?*');
    assert.equal((await fetchMe(site.context)).uploads.some((upload) => upload.filename === 'made-it.pdf'), true);
    site.watch.assertClean();
  });
});
