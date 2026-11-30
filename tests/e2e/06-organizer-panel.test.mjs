// The organizer's panel, on a desktop screen: the password gate, fixing a check-in,
// resetting a PIN, crediting an uploaded tracker, changing activities and settings,
// exporting, and resetting check-ins. Every change is checked where it matters: on the
// public site and in the API.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';

import {
  ADMIN_PASSWORD, BASE_URL, Client, DESKTOP, adoptSession, at, expectOk, fetchState, hasNoSidewaysScroll, idsByTier,
  joinByApi, launchBrowser, logByApi, openSite, resetChallenge,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const TRACKER_BYTES = randomBytes(70 * 1024);

let browser;
let api;
let panel;
let state;
let ids;
const people = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const overview = async () => expectOk(await api.get('/api/admin/overview', { now: NOW }));
const userRow = (id) => panel.page.locator(`#view-participants tr[data-user-id="${id}"]`);
const dialog = () => panel.page.locator('dialog.dlg[open]').last();
const toast = (text) => panel.page.locator('#toasts .toast', { hasText: text });
const openSection = async (name) => {
  await panel.page.locator(`#tabs .tab[data-view="${name}"]`).click();
  await panel.page.locator(`#view-${name}:not([hidden])`).waitFor();
};
const pointsOf = (activityIds, activities = state.activities) => activities
  .filter((activity) => activityIds.includes(activity.id))
  .reduce((sum, activity) => sum + activity.points, 0);

/** Waits until keyboard focus is on the element with this id (a dialog hands focus back just after it closes). */
const focusLandsOn = (id) => panel.page.waitForFunction((wanted) => document.activeElement?.id === wanted, id, { timeout: 5000 });

/** Starts a download with `click` and returns `{ name, bytes }` of the saved file. */
async function download(page, click) {
  const [saved] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: saved.suggestedFilename(), bytes: await readFile(await saved.path()) };
}

/** The public leaderboard as a visitor's phone shows it: `[rank, name, points]` rows. */
async function publicBoard() {
  const visitor = await openSite(browser, { now: NOW });
  await visitor.goto('/');
  const rows = await visitor.page.locator('.board [data-user-id]').evaluateAll((nodes) => nodes.map((node) => [
    Number((node.querySelector('.rank-n') ?? node.querySelector('.pod-avatar i'))?.textContent),
    (node.querySelector('.rank-name span') ?? node.querySelector('.pod-name')).textContent,
    Number((node.querySelector('.rank-pts') ?? node.querySelector('.pod-block b'))?.textContent ?? 0),
  ]));
  visitor.watch.assertClean();
  await visitor.context.close();
  return rows;
}

// As it stands on the evening of December 10, before the organizer touches anything:
//   Noah logged the 9th and 10th, three daily activities each   → 1st
//   Mia  logged the 8th and 9th, two daily activities each      → 2nd
//   Zoe  tracked on paper and uploaded her tracker              → no points yet
before(async () => {
  api = await resetChallenge();
  state = await fetchState(NOW);
  ids = idsByTier(state.activities);
  people.Mia = await joinByApi({ name: 'Mia Member', now: at('2026-12-03') });
  people.Noah = await joinByApi({ name: 'Noah Member', now: at('2026-12-03', '13:00') });
  people.Zoe = await joinByApi({ name: 'Zoe Paper', now: at('2026-12-04') });
  for (const date of ['2026-12-08', '2026-12-09']) await logByApi(people.Mia, date, ids.daily.slice(0, 2), at(date));
  for (const date of ['2026-12-09', TODAY]) await logByApi(people.Noah, date, ids.daily.slice(0, 3), at(date));
  expectOk(await people.Zoe.client.upload('Zoe Paper - tracker.pdf', TRACKER_BYTES, { now: at('2026-12-09') }));

  browser = await launchBrowser();
  panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
});
after(() => browser?.close());

describe('the password gate', () => {
  test('a wrong password is refused; the right one opens the panel on the overview', async () => {
    const { page } = panel;
    await panel.goto('/admin/');
    await page.locator('#gate:not([hidden])').waitFor();
    assert.equal(await page.locator('#app').isHidden(), true);
    assert.equal(flat(await page.locator('.gate-title').innerText()).toLowerCase(), `${state.settings.title} ${state.settings.subtitle}`.toLowerCase());

    panel.watch.expectFailure({ status: 401, method: 'POST', path: '/api/admin/login' });
    await page.locator('#gate-password').fill('not-the-password');
    await page.locator('#gate-submit').click();
    await page.locator('#gate-error:not([hidden])').waitFor();
    assert.equal(await page.locator('#gate-error').innerText(), "That password isn't right.");
    assert.equal(await page.locator('#app').isHidden(), true);

    await page.locator('#gate-password').fill(ADMIN_PASSWORD);
    await page.locator('#gate-submit').click();
    await page.locator('#app:not([hidden])').waitFor();
    assert.equal(await page.locator('#gate').isHidden(), true);
    assert.equal(await page.locator('#tabs .tab[aria-current="page"]').innerText().then(flat), 'OVERVIEW');
    assert.equal(await page.locator('head meta[name="robots"]').getAttribute('content'), 'noindex');
    panel.watch.assertClean();
  });

  test('the overview shows where the challenge stands and who has not logged today', async () => {
    const { page } = panel;
    const data = await overview();
    assert.equal(flat(await page.locator('.phase-headline').innerText()).toLowerCase(), `day ${data.phase.day_number} of ${data.phase.total_days}`);
    const figures = (await page.locator('#view-overview .stats dd').allInnerTexts()).map((text) => Number.parseInt(text, 10));
    assert.deepEqual(figures.slice(0, 3), [data.stats.participants, data.stats.checkins_today, data.stats.total_activities]);

    const quiet = await page.locator('#view-overview .people .person-name').allInnerTexts();
    assert.deepEqual(quiet.sort(), ['Mia Member', 'Zoe Paper']);
    // A signed-in organizer reloads straight into the panel, without the gate.
    await page.reload();
    await page.locator('#app:not([hidden])').waitFor();
    panel.watch.assertClean();
  });
});

describe('participants', () => {
  test('a past day is corrected in the check-in editor and the public leaderboard changes', async () => {
    const { page } = panel;
    assert.deepEqual((await publicBoard()).map(([rank, name]) => [rank, name]).slice(0, 2), [[1, 'Noah Member'], [2, 'Mia Member']]);

    await openSection('participants');
    assert.deepEqual(await page.locator('#view-participants tbody tr .c-name .cell-clip').allInnerTexts(), ['Noah Member', 'Mia Member', 'Zoe Paper']);
    await userRow(people.Mia.id).getByRole('button', { name: 'Edit check-ins for Mia Member' }).click();
    const editor = dialog();
    await editor.locator('.cal').waitFor();
    assert.equal(await editor.locator('.cal .day[data-date]').count(), state.phase.total_days);
    assert.equal(await editor.locator(`.cal .day[data-date="2026-12-11"]`).isDisabled(), true, 'days after today cannot be logged');

    // Mia did four daily activities and one weekly one on the 5th and never logged them.
    const extraDay = [...ids.daily.slice(0, 4), ids.weekly[0]];
    await editor.locator('.cal .day[data-date="2026-12-05"]').click();
    for (const id of extraDay) await editor.locator(`button.act[data-activity-id="${id}"]`).click();
    assert.equal(await editor.locator('.day-points b').innerText(), `+${pointsOf(extraDay)}`);
    await editor.getByRole('button', { name: 'Save this day' }).click();
    await editor.locator('.notice-ok').waitFor();
    assert.match(flat(await editor.locator('.notice-ok').innerText()), new RegExp(`^Saved for Mia Member: Sat, Dec 5 now counts ${pointsOf(extraDay)} pts\\.$`));

    // The same weekly activity cannot be counted again in that challenge week.
    await editor.locator('.cal .day[data-date="2026-12-06"]').click();
    const locked = editor.locator('.act.is-locked');
    assert.equal(flat(await locked.locator('.act-note').innerText()), 'Already counted on Sat, Dec 5');
    assert.equal(await locked.getByRole('button', { name: 'Go to that day' }).count(), 1);

    await editor.getByRole('button', { name: 'Close' }).last().click();
    // The table was redrawn behind the dialog; the keyboard still returns to the button that opened it.
    await focusLandsOn(`participant-${people.Mia.id}-checkins`);

    const miaPoints = pointsOf(ids.daily.slice(0, 2)) * 2 + pointsOf(extraDay);
    const noahPoints = pointsOf(ids.daily.slice(0, 3)) * 2;
    assert.deepEqual((await publicBoard()).slice(0, 2), [[1, 'Mia Member', miaPoints], [2, 'Noah Member', noahPoints]]);
    assert.equal(flat(await userRow(people.Mia.id).locator('.c-points b').innerText()), String(miaPoints));
    assert.equal(flat(await userRow(people.Mia.id).locator('.c-rank').innerText()), '1');
    panel.watch.assertClean();
  });

  test('a PIN is reset, shown once, and from then on only the new PIN signs that participant in', async () => {
    const { page } = panel;
    await userRow(people.Mia.id).getByRole('button', { name: 'Reset the PIN for Mia Member' }).click();
    await dialog().getByRole('button', { name: 'Reset PIN' }).click();
    const shown = page.locator('#pin-value');
    await shown.waitFor();
    const newPin = await shown.inputValue();
    assert.match(newPin, /^\d{4}$/);
    assert.notEqual(newPin, people.Mia.pin);
    assert.equal((await page.locator('#pin-message').inputValue()).includes(newPin), true);
    await dialog().getByRole('button', { name: 'Done' }).click();
    await focusLandsOn(`participant-${people.Mia.id}-pin`);

    const phone = await openSite(browser, { now: NOW });
    await phone.goto('/#me');
    const signIn = async (pin) => {
      await phone.page.locator('#signin-email').fill(people.Mia.email);
      await phone.page.locator('#signin-pin').fill(pin);
      await phone.page.getByRole('button', { name: 'Sign in' }).click();
    };
    phone.watch.expectFailure({ status: 401, method: 'POST', path: '/api/login' });
    await signIn(people.Mia.pin);
    await phone.page.locator('.view-auth [role="alert"]:not([hidden])').waitFor();
    await signIn(newPin);
    await phone.page.waitForURL(/#today$/);
    await phone.page.locator('.view-today.is-checkin').waitFor();
    phone.watch.assertClean();
    await phone.context.close();

    // The device Mia was signed in on has been signed out.
    assert.equal((await people.Mia.client.get('/api/me', { now: NOW })).status, 401);
    panel.watch.assertClean();
  });

  test('someone locked out after wrong PINs is flagged and can be unlocked from their row', async () => {
    const { page } = panel;
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Client({ now: NOW }).post('/api/login', { email: people.Noah.email, pin: '0000' });
    }
    await page.locator('#refresh').click();
    const unlock = userRow(people.Noah.id).getByRole('button', { name: 'Unlock Noah Member' });
    await unlock.waitFor();
    await unlock.click();
    await toast('Noah Member can sign in again.').waitFor();
    assert.equal(await userRow(people.Noah.id).getByRole('button', { name: 'Unlock Noah Member' }).count(), 0);
    await focusLandsOn(`participant-${people.Noah.id}-checkins`);
    expectOk(await new Client({ now: NOW }).post('/api/login', { email: people.Noah.email, pin: people.Noah.pin }));
    panel.watch.assertClean();
  });

  test('search finds people by name or email', async () => {
    const { page } = panel;
    const search = page.locator('#participant-search');
    await search.fill('zoe.paper@');
    assert.deepEqual(await page.locator('#view-participants tbody tr .c-name .cell-clip').allInnerTexts(), ['Zoe Paper']);
    await search.fill('MEMBER');
    assert.equal(await page.locator('#view-participants tbody tr').count(), 2);
    await search.fill('');
    assert.equal(await page.locator('#view-participants tbody tr').count(), 3);
    panel.watch.assertClean();
  });
});

describe('uploaded trackers', () => {
  test('a file downloads byte for byte, and crediting its points changes the public score', async () => {
    const { page } = panel;
    await openSection('trackers');
    const [upload] = (await overview()).uploads;
    const row = page.locator(`#view-trackers tr[data-upload-id="${upload.id}"]`);
    assert.equal(flat(await row.locator('.c-person').innerText()), 'Zoe Paper');
    assert.equal(flat(await row.locator('.file-name').innerText()), 'Zoe Paper - tracker.pdf');
    assert.equal(flat(await row.locator('.c-credit').innerText()).toLowerCase(), 'not credited yet');

    panel.watch.expectFailure({ path: `/api/admin/uploads/${upload.id}`, aborted: true });
    const file = await download(page, () => row.getByRole('link', { name: 'Download Zoe Paper - tracker.pdf' }).click());
    assert.equal(file.name, 'Zoe Paper - tracker.pdf');
    assert.equal(Buffer.compare(file.bytes, TRACKER_BYTES), 0, 'the download is identical to what was uploaded');

    const credit = 50;
    await row.getByRole('button', { name: 'Credit tracker points to Zoe Paper' }).click();
    const points = page.locator('#edit-bonus-points');
    await points.waitFor();
    assert.equal(await points.evaluate((input) => input === document.activeElement), true, 'the shortcut lands on the tracker-points field');
    await points.fill(String(credit));
    await page.locator('#edit-bonus-note').fill('Paper tracker, counted by hand');
    assert.match(flat(await dialog().locator('.sum').innerText()), new RegExp(`= ${credit} points on the leaderboard$`));
    await dialog().getByRole('button', { name: 'Save changes' }).click();
    await toast('Zoe Paper: changes saved.').waitFor();
    assert.equal(flat(await row.locator('.c-credit').innerText()), `${credit} pts credited`);
    await focusLandsOn(`upload-${upload.id}-credit`);

    const board = await publicBoard();
    assert.deepEqual(board[0], [1, 'Zoe Paper', credit]);
    const zoe = (await fetchState(NOW)).leaderboard.find((entry) => entry.id === people.Zoe.id);
    assert.deepEqual([zoe.points, zoe.bonus_points, zoe.days], [credit, credit, 0]);
    assert.match(flat(await page.locator('#view-trackers .storage').innerText()), /^Storage used 70 KB of 300 MB$/i);
    panel.watch.assertClean();
  });

  test("the participant's profile says where those points came from", async () => {
    const visitor = await openSite(browser, { now: NOW });
    await visitor.goto('/');
    await visitor.page.locator(`.board [data-user-id="${people.Zoe.id}"]`).click();
    const note = visitor.page.locator('dialog.sheet[open] .bonus-note');
    await note.waitFor();
    assert.equal(await note.innerText(), 'Score includes 50 pts from an uploaded tracker.');
    visitor.watch.assertClean();
    await visitor.context.close();
  });
});

describe('activities', () => {
  const added = { label: 'Call a teammate to cheer them on', points: 2 };
  const renamed = { label: 'Drink water all day long', points: 4 };

  test('add, rename, re-point, reorder and archive, with the maximum score following along', async () => {
    const { page } = panel;
    await openSection('activities');
    const daily = page.locator('#view-activities .tier-col.tier-daily');
    const weekly = page.locator('#view-activities .tier-col.tier-weekly');
    const labels = (column) => column.locator('.act-list').first().locator('.act-row .act-label').allInnerTexts();
    assert.equal(Number(await page.locator('#max-score').innerText()), state.scoring.max_points);
    assert.deepEqual(await labels(daily), state.activities.filter((activity) => activity.tier === 'daily').map((activity) => activity.label));

    // Add a daily activity; it lands at the end of its tier.
    await page.locator('#add-daily-label').fill(added.label);
    await page.locator('#add-daily-points').fill(String(added.points));
    await daily.getByRole('button', { name: 'Add activity' }).click();
    await toast(`Added “${added.label}” to Daily.`).waitFor();
    assert.equal((await labels(daily)).at(-1), added.label);

    // Move it up one place.
    const addedRow = daily.locator('.act-row', { hasText: added.label });
    await addedRow.getByRole('button', { name: `Move up “${added.label}”` }).click();
    await page.waitForFunction((label) => {
      const rows = [...document.querySelectorAll('#view-activities .tier-daily .act-list:first-of-type .act-label')];
      return rows.at(-2)?.textContent === label;
    }, added.label);

    // Rename the first daily activity and change what it is worth.
    const first = state.activities.find((activity) => activity.id === ids.daily[0]);
    await daily.getByRole('button', { name: `Edit “${first.label}”` }).click();
    await page.locator(`#act-label-${first.id}`).fill(renamed.label);
    await page.locator(`#act-points-${first.id}`).fill(String(renamed.points));
    await daily.locator('.act-row.is-open').getByRole('button', { name: 'Save' }).click();
    await daily.locator('.act-row .act-label', { hasText: renamed.label }).waitFor();

    // Archive the last weekly activity.
    const lastWeekly = state.activities.find((activity) => activity.id === ids.weekly.at(-1));
    await weekly.getByRole('button', { name: `Archive “${lastWeekly.label}”` }).click();
    await weekly.getByRole('button', { name: 'Archive activity' }).click();
    await toast(`Archived “${lastWeekly.label}”.`).waitFor();
    assert.equal((await labels(weekly)).includes(lastWeekly.label), false);
    assert.equal(flat(await weekly.locator('.archived-title').innerText()).toLowerCase(), 'archived (1)');

    const after = await fetchState(NOW);
    assert.equal(Number((await page.locator('#max-score').innerText()).replace(/,/g, '')), after.scoring.max_points);
    const expectedMax = state.scoring.max_points
      + (added.points + renamed.points - first.points) * state.phase.total_days
      - lastWeekly.points * state.phase.weeks.length;
    assert.equal(after.scoring.max_points, expectedMax);
    assert.equal(await hasNoSidewaysScroll(page), true);
    panel.watch.assertClean();
  });

  test("the participant's check-in shows the new list, order and points", async () => {
    const lastWeekly = state.activities.find((activity) => activity.id === ids.weekly.at(-1));
    const phone = await openSite(browser, { now: NOW });
    await adoptSession(phone.context, people.Zoe);
    await phone.goto('/#today');
    const dailyRows = await phone.page.locator('.tier-daily button.act').evaluateAll((rows) => rows.map((row) => ({
      label: row.querySelector('.act-label').dataset.label, points: row.querySelector('.act-pts').textContent,
    })));
    assert.deepEqual(dailyRows[0], { label: renamed.label, points: `+${renamed.points}` });
    assert.deepEqual(dailyRows.at(-2), { label: added.label, points: `+${added.points}` });
    assert.equal(dailyRows.length, ids.daily.length + 1);
    const weeklyLabels = await phone.page.locator('.tier-weekly .act-label').allInnerTexts();
    assert.equal(weeklyLabels.length, ids.weekly.length - 1);
    assert.equal(weeklyLabels.includes(lastWeekly.label), false);
    // With different point values in the tier, the heading gives the range.
    assert.match(flat(await phone.page.locator('.tier-daily .tier-rule').innerText()), /1–4 pts each$/);
    phone.watch.assertClean();
    await phone.context.close();
  });

  test('the downloadable trackers follow the list too', async () => {
    const { page } = panel;
    const lastWeekly = state.activities.find((activity) => activity.id === ids.weekly.at(-1));
    for (const [link, extension] of [['Preview PDF', 'pdf'], ['Preview Excel', 'xlsx']]) {
      panel.watch.expectFailure({ path: `/api/tracker.${extension}`, aborted: true });
      const file = await download(page, () => page.getByRole('link', { name: link }).click());
      const text = file.bytes.toString('latin1');
      assert.equal(text.includes(added.label), true, `${extension}: the new activity is on the tracker`);
      assert.equal(text.includes(renamed.label), true, `${extension}: the renamed activity is on the tracker`);
      assert.equal(text.includes(lastWeekly.label), false, `${extension}: the archived activity is gone`);
      assert.equal(text.includes(String((await fetchState(NOW)).scoring.max_points)), true, `${extension}: the maximum is the new one`);
    }
    panel.watch.assertClean();
  });
});

describe('settings', () => {
  const changes = { title: 'Winter Finisher', announcement: 'Team call tonight at 7 PM Central.', joinCode: 'Team26' };

  test('the title, the announcement and a join code are saved and take effect on the public site', async () => {
    const { page } = panel;
    await openSection('settings');
    assert.equal(await page.locator('#setting-checkin_open_time').inputValue(), state.settings.checkin_open_time);
    assert.equal(await page.locator('#setting-kickoff_time').inputValue(), state.settings.kickoff_time);

    await page.locator('#setting-title').fill(changes.title);
    await page.locator('#setting-announcement').fill(changes.announcement);
    await page.locator('#setting-join_code').fill(changes.joinCode);
    assert.equal(flat(await page.locator('.save-status').innerText()).toLowerCase(), '3 unsaved changes');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved.').waitFor();
    assert.equal(flat(await page.locator('#brand-title').innerText()).toLowerCase(), changes.title.toLowerCase());

    const visitor = await openSite(browser, { now: NOW });
    await visitor.goto('/');
    assert.equal(await visitor.page.locator('.hero .lockup').getAttribute('aria-label'), `${changes.title} ${state.settings.subtitle}`);
    assert.equal(await visitor.page.title(), `${changes.title} ${state.settings.subtitle}`);
    assert.equal(await visitor.page.locator('.banner .banner-text').innerText(), changes.announcement);

    // The banner can be dismissed, and stays dismissed until the text changes.
    await visitor.page.getByRole('button', { name: 'Dismiss announcement' }).click();
    await visitor.goto('/');
    assert.equal(await visitor.page.locator('.banner').count(), 0);
    visitor.watch.assertClean();
    await visitor.context.close();
    panel.watch.assertClean();
  });

  test('joining now needs the code', async () => {
    const visitor = await openSite(browser, { now: NOW });
    await visitor.goto('/#today');
    const { page } = visitor;
    await page.locator('#join-name').fill('Cody Code');
    await page.locator('#join-email').fill('cody.code@example.com');
    await page.locator('#join-pin').fill('2468');
    await page.locator('#join-pin-confirm').fill('2468');
    assert.equal(await page.locator('#join-code').isVisible(), true);

    visitor.watch.expectFailure({ status: 403, method: 'POST', path: '/api/join' });
    await page.locator('#join-code').fill('wrong-code');
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.locator('#join-code-error').waitFor();
    assert.match(await page.locator('#join-code-error').innerText(), /join code isn't right/);

    // Capital letters make no difference.
    await page.locator('#join-code').fill(changes.joinCode.toUpperCase());
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.waitForURL(/#me$/);
    visitor.watch.assertClean();
    await visitor.context.close();
  });

  test('the time check-ins open can be changed, and a bad value is caught before it is sent', async () => {
    const { page } = panel;
    await page.locator('#setting-grace_days').fill('12');
    await page.getByRole('button', { name: 'Save settings' }).click();
    assert.match(await page.locator('[data-field="grace_days"] .field-error').innerText(), /whole number from 0 to 7/);
    await page.locator('#setting-grace_days').fill(String(state.settings.grace_days));

    await page.locator('#setting-checkin_open_time').fill('06:30');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await toast('Settings saved.').first().waitFor();
    const { phase, settings } = await fetchState(NOW);
    assert.equal(settings.checkin_open_time, '06:30');
    assert.equal(phase.checkins_open_at, at('2026-12-01', '06:30'));
    panel.watch.assertClean();
  });
});

describe('exports and resets', () => {
  /** Parses the organizer's CSV: quoted cells, doubled quotes, CRLF rows. */
  function parseCsv(text) {
    const rows = [];
    for (const line of text.split('\r\n').filter(Boolean)) {
      const cells = [];
      const pattern = /(?:"((?:[^"]|"")*)"|([^,]*))(?:,|$)/g;
      for (let match = pattern.exec(line); match && pattern.lastIndex <= line.length; match = pattern.exec(line)) {
        cells.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
        if (match.index + match[0].length >= line.length && !line.endsWith(',')) break;
      }
      rows.push(cells);
    }
    return rows;
  }

  test('the leaderboard export downloads as a CSV that matches the standings', async () => {
    const { page } = panel;
    await openSection('overview');
    panel.watch.expectFailure({ path: '/api/admin/export', aborted: true });
    const file = await download(page, () => page.getByRole('link', { name: 'Download the Leaderboard CSV' }).click());
    assert.match(file.name, /^december-finisher-leaderboard-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = file.bytes.toString('utf8');
    assert.equal(text.charCodeAt(0), 0xfeff, 'starts with a byte order mark for Excel');

    const [header, ...rows] = parseCsv(text.slice(1));
    assert.deepEqual(header, [
      'rank', 'name', 'email', 'score', 'checkin_points', 'bonus_points', 'bonus_note', 'days_logged', 'current_streak',
      'best_streak', 'uploads', 'joined_at', 'last_active_at',
    ]);
    const { users } = await overview();
    assert.deepEqual(
      rows.map((row) => [Number(row[0]), row[1], row[2], Number(row[3]), Number(row[5]), Number(row[7])]),
      users.map((user) => [user.rank, user.name, user.email, user.points, user.bonus_points, user.days]),
    );
    assert.equal(rows.find((row) => row[1] === 'Zoe Paper')[6], 'Paper tracker, counted by hand');
    panel.watch.assertClean();
  });

  test('the other two exports list every logged activity and the day-by-day grid', async () => {
    const { page } = panel;
    const data = await overview();
    const activities = await download(page, () => page.getByRole('link', { name: 'Download the Every logged activity CSV' }).click());
    const [activityHeader, ...activityRows] = parseCsv(activities.bytes.toString('utf8').slice(1));
    assert.deepEqual(activityHeader, ['name', 'date', 'week', 'tier', 'activity', 'points']);
    assert.equal(activityRows.length, data.stats.total_activities);

    const grid = await download(page, () => page.getByRole('link', { name: 'Download the Day-by-day grid CSV' }).click());
    const [gridHeader, ...gridRows] = parseCsv(grid.bytes.toString('utf8').slice(1));
    assert.equal(gridHeader.length, 1 + data.phase.total_days + 2);
    assert.deepEqual([gridHeader[0], gridHeader[1], gridHeader.at(-2), gridHeader.at(-1)], ['name', data.settings.start_date, 'bonus', 'total']);
    assert.deepEqual(gridRows.map((row) => [row[0], Number(row.at(-1))]), data.users.map((user) => [user.name, user.points]));
    panel.watch.assertClean();
  });

  test('"Reset check-ins" asks for the word RESET, then puts everyone back to zero and keeps the people', async () => {
    const { page } = panel;
    const peopleBefore = (await overview()).users.length;
    await openSection('danger');
    await page.getByRole('button', { name: 'Reset check-ins…' }).click();
    const confirm = dialog().getByRole('button', { name: 'Delete all check-ins' });
    assert.equal(await confirm.isDisabled(), true);
    await dialog().locator('.input-confirm').fill('RESE');
    assert.equal(await confirm.isDisabled(), true, 'part of the word is not enough');
    await dialog().locator('.input-confirm').fill('RESET');
    await confirm.click();
    await toast('All check-ins were deleted. Everyone is back to zero.').waitFor();

    const data = await overview();
    assert.equal(data.users.length, peopleBefore);
    assert.equal(data.users.every((user) => user.points === 0 && user.days === 0 && user.bonus_points === 0), true);
    assert.deepEqual([data.stats.total_activities, data.uploads.length], [0, 1], 'uploaded files stay');
    assert.equal((await publicBoard()).every(([, , points]) => points === 0), true);
    panel.watch.assertClean();
  });
});

describe('when the organizer session has ended', () => {
  test('a download link does not save an error file: the panel returns to the gate', async () => {
    const { page } = panel;
    await openSection('overview');
    await panel.context.clearCookies();
    panel.watch.expectFailure({ status: 401, method: 'GET', path: '/api/admin/overview' });

    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await page.getByRole('link', { name: 'Download the Leaderboard CSV' }).click();
    await page.locator('#gate:not([hidden])').waitFor();
    assert.equal(await page.locator('#gate-info').innerText(), 'Your session has ended. Sign in again to carry on.');
    assert.equal(await page.locator('#app').isHidden(), true);
    assert.equal(await page.locator('#view-participants').innerText(), '', 'no participant data is left behind the gate');
    assert.equal(downloads, 0);

    const refused = await page.request.get(`${BASE_URL}/api/admin/overview`);
    assert.equal(refused.status(), 401);
    panel.watch.assertClean();
  });
});
