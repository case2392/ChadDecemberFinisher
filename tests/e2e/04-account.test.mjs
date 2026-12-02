// Accounts as a person uses them: join, sign out, a wrong PIN, the right one, a session
// that survives a reload, changing the PIN, and joining twice with one email.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  Client, adoptSession, answerPhotoPromptBeforehand, at, expectOk, fetchMe, fetchState, idsByTier, joinByApi,
  launchBrowser, logByApi, openSite, resetChallenge,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '09:00');
const person = { name: 'Pat Pinner', email: 'pat.pinner@example.com', pin: '2468', newPin: '13579' };

let browser;
let admin;
let site;

before(async () => {
  admin = await resetChallenge();
  browser = await launchBrowser();
  site = await openSite(browser, { now: NOW });
  await answerPhotoPromptBeforehand(site.context);
});
after(() => browser?.close());

/** What the server says for a request, so the test can check the page shows that very sentence. */
async function serverMessage(method, path, body) {
  const response = await new Client({ now: NOW }).request(method, path, { json: body });
  return response.body.error.message;
}

async function fillJoinForm(page, { name, email, pin, confirm = pin }) {
  await page.locator('#join-name').fill(name);
  await page.locator('#join-email').fill(email);
  await page.locator('#join-pin').fill(pin);
  await page.locator('#join-pin-confirm').fill(confirm);
}

/** What a password manager has to be told about a new PIN: digits only, 4 to 8 of them. */
const NEW_PIN_RULES = /^required: digit; allowed: digit; minlength: 4; maxlength: 8;$/;

async function signIn(page, email, pin) {
  await page.locator('#signin-email').fill(email);
  await page.locator('#signin-pin').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

describe('one participant', () => {
  test('joins, then signs out and is back on the public leaderboard', async () => {
    const { page } = site;
    await site.goto('/#today');
    assert.equal(await page.getByRole('tab', { name: "I'm new" }).getAttribute('aria-selected'), 'true');
    // A password manager is told what a new PIN may be, so it does not suggest letters the box cannot keep.
    for (const box of ['#join-pin', '#join-pin-confirm']) assert.match(await page.locator(box).getAttribute('passwordrules'), NEW_PIN_RULES);

    // The form catches a mistyped confirmation before anything is sent.
    await fillJoinForm(page, { ...person, confirm: '2469' });
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    assert.equal(await page.locator('#join-pin-confirm-error').innerText(), "The two PINs don't match.");

    await page.locator('#join-pin-confirm').fill(person.pin);
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.waitForURL(/#me$/);
    assert.equal((await fetchMe(site.context)).user.email, person.email);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.locator('.toast', { hasText: 'You are signed out.' }).waitFor();
    await page.locator('.view-board').waitFor();
    assert.match(page.url(), /#board$/);
    assert.equal((await site.context.request.get(new URL('/api/me', page.url()).href)).status(), 401);
    site.watch.assertClean();
  });

  test('a wrong PIN is refused with an explanation; the right one signs in and lands on Today', async () => {
    const { page } = site;
    await page.locator('.tab[data-tab="me"]').click();
    assert.equal(await page.getByRole('tab', { name: "I've joined" }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#signin-pin').getAttribute('passwordrules'), null, 'the PIN someone already has is theirs to type');

    site.watch.expectFailure({ status: 401, method: 'POST', path: '/api/login' });
    await signIn(page, person.email, '0000');
    const alert = page.locator('.view-auth [role="alert"]:not([hidden])');
    await alert.waitFor();
    assert.equal(await alert.innerText(), await serverMessage('POST', '/api/login', { email: person.email, pin: '0000' }));
    assert.equal(await page.locator('#signin-pin').inputValue(), '', 'the PIN box is cleared for another try');
    assert.match(await page.locator('.view-auth .join-note').innerText(), /Forgot your PIN\? Ask the organizer to reset it\./);

    await signIn(page, person.email.toUpperCase(), person.pin);
    await page.waitForURL(/#today$/);
    await page.locator('.view-today.is-checkin').waitFor();
    site.watch.assertClean();
  });

  test('the session survives a reload', async () => {
    const { page } = site;
    await page.reload();
    await page.locator('.view-today.is-checkin').waitFor();
    await page.locator('.tab[data-tab="me"]').click();
    assert.equal(await page.locator('.view-me .ident strong').innerText(), person.name);
    site.watch.assertClean();
  });

  test('the name, email and goal can be changed under Account settings', async () => {
    const { page } = site;
    const settings = page.getByRole('button', { name: 'Account settings' });
    assert.equal(await settings.getAttribute('aria-expanded'), 'false', 'collapsed by default');
    await settings.click();
    assert.equal(await page.locator('#account-email').inputValue(), person.email);
    for (const box of ['#account-new-pin', '#account-confirm-pin']) assert.match(await page.locator(box).getAttribute('passwordrules'), NEW_PIN_RULES);
    assert.equal(await page.locator('#account-current-pin').getAttribute('passwordrules'), null);

    await page.locator('#account-goal').fill('Finish every single day');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.locator('.account .notice-ok', { hasText: 'Saved.' }).waitFor();
    assert.equal((await fetchMe(site.context)).user.goal, 'Finish every single day');
    site.watch.assertClean();
  });

  test('changing the PIN needs the current one; afterwards only the new PIN signs in', async () => {
    const { page } = site;
    site.watch.expectFailure({ status: 401, method: 'PATCH', path: '/api/me' });
    await page.locator('#account-current-pin').fill('0000');
    await page.locator('#account-new-pin').fill(person.newPin);
    await page.locator('#account-confirm-pin').fill(person.newPin);
    await page.getByRole('button', { name: 'Change PIN' }).click();
    const wrongCurrent = page.locator('#account-current-pin-error');
    await wrongCurrent.waitFor();
    assert.equal(await wrongCurrent.innerText(), "Your current PIN isn't right.", 'the message sits beside the current-PIN box');

    await page.locator('#account-current-pin').fill(person.pin);
    await page.locator('#account-new-pin').fill(person.newPin);
    await page.locator('#account-confirm-pin').fill(person.newPin);
    await page.getByRole('button', { name: 'Change PIN' }).click();
    await page.locator('.account .notice-ok', { hasText: 'Your PIN has been changed.' }).waitFor();
    assert.equal((await fetchMe(site.context)).user.name, person.name, 'this device stays signed in');
    site.watch.assertClean();

    const other = await openSite(browser, { now: NOW });
    await answerPhotoPromptBeforehand(other.context);
    await other.goto('/#me');
    other.watch.expectFailure({ status: 401, method: 'POST', path: '/api/login' });
    await signIn(other.page, person.email, person.pin);
    await other.page.locator('.view-auth [role="alert"]:not([hidden])').waitFor();
    await signIn(other.page, person.email, person.newPin);
    await other.page.waitForURL(/#today$/);
    other.watch.assertClean();
    await other.context.close();
  });
});

describe('joining again', () => {
  test("a second join with the same email is refused with the server's own words, beside the email box", async () => {
    const visitor = await openSite(browser, { now: NOW });
    await visitor.goto('/#today');
    visitor.watch.expectFailure({ status: 409, method: 'POST', path: '/api/join' });
    await fillJoinForm(visitor.page, { name: 'Someone Else', email: person.email, pin: '4321' });
    await visitor.page.getByRole('button', { name: 'Join the challenge' }).click();

    const refusal = visitor.page.locator('#join-email-error');
    await refusal.waitFor();
    const expected = await serverMessage('POST', '/api/join', { name: 'Someone Else', email: person.email, pin: '4321' });
    assert.equal(await refusal.innerText(), expected);
    assert.match(expected, /already registered/);
    assert.match(visitor.page.url(), /#today$/, 'still on the form');
    assert.equal((await visitor.context.request.get(new URL('/api/me', visitor.page.url()).href)).status(), 401);

    // The email typed here follows the person to the sign-in tab.
    await visitor.page.getByRole('tab', { name: "I've joined" }).click();
    assert.equal(await visitor.page.locator('#signin-email').inputValue(), person.email);
    visitor.watch.assertClean();
    await visitor.context.close();
  });

  test('a name that is taken is refused beside the name box', async () => {
    const visitor = await openSite(browser, { now: NOW });
    await visitor.goto('/#today');
    visitor.watch.expectFailure({ status: 409, method: 'POST', path: '/api/join' });
    await fillJoinForm(visitor.page, { name: person.name.toUpperCase(), email: 'another.pat@example.com', pin: '4321' });
    await visitor.page.getByRole('button', { name: 'Join the challenge' }).click();
    const refusal = visitor.page.locator('#join-name-error');
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /already using that name/);
    visitor.watch.assertClean();
    await visitor.context.close();
  });
});

describe('straight after joining, and after a new name', () => {
  let newcomer;
  const myRow = async () => newcomer.page.locator(`.board [data-user-id="${(await fetchMe(newcomer.context)).user.id}"]`);

  before(async () => {
    // The size of a common Android phone, on which the button to the check-in sits just above the tab bar.
    newcomer = await openSite(browser, { now: NOW, viewport: { width: 412, height: 785 } });
  });
  after(() => newcomer.context.close());

  test('nothing lies over the button to the check-in', async () => {
    const { page } = newcomer;
    await newcomer.goto('/#today');
    await fillJoinForm(page, { name: 'Nora Newcomer', email: 'nora.newcomer@example.com', pin: '2468' });
    await page.getByRole('button', { name: 'Join the challenge' }).click();
    await page.waitForURL(/#me$/);
    const checkIn = page.getByRole('link', { name: 'Check in for today' });
    await checkIn.waitFor();
    assert.match(await page.locator('.view-me .status').innerText(), /^You're in!/, 'the page itself is the welcome');

    // For the first moments on the page, the button is what a finger at its centre lands on.
    for (let look = 0; look < 4; look++) {
      const onTop = await checkIn.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return button.contains(top) ? 'the button' : (top?.className ?? 'nothing: the button is off screen');
      });
      assert.equal(onTop, 'the button');
      await page.waitForTimeout(150);
    }
    assert.equal(await page.locator('.toast').count(), 0);
    newcomer.watch.assertClean();
  });

  test('the leaderboard has the new name at once', async () => {
    const { page } = newcomer;
    // Well inside the minute the board would otherwise take to refresh itself.
    await page.locator('.tab[data-tab="board"]').click();
    await (await myRow()).waitFor({ timeout: 5000 });
    const { stats } = await fetchState(NOW);
    assert.equal(await page.locator('.board .sec-meta').innerText().then((text) => text.toLowerCase()), `live · ${stats.participants} participants`);
    assert.equal(Number(await page.locator('.hero .stats-3 dd').first().innerText()), stats.participants);
    newcomer.watch.assertClean();
  });

  test('a changed name is on the leaderboard at once, too', async () => {
    const { page } = newcomer;
    await page.locator('.tab[data-tab="me"]').click();
    await page.getByRole('button', { name: 'Account settings' }).click();
    await page.locator('#account-name').fill('Nora Renamed');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.locator('.account .notice-ok', { hasText: 'Saved.' }).waitFor();

    await page.locator('.tab[data-tab="board"]').click();
    await (await myRow()).locator('.rank-name', { hasText: 'Nora Renamed' }).waitFor({ timeout: 5000 });
    newcomer.watch.assertClean();
  });
});

describe('My December and the keyboard', () => {
  const JOINED = '2026-12-05';
  const LOGGED = '2026-12-06';
  const MISSED = '2026-12-07';
  let mine;
  let member;
  let dailyIds;
  const focusIsOn = (locator) => locator.evaluate((node) => node === document.activeElement);
  /**
   * Has the member log that many daily activities for today, as they would on another
   * device, and the open page fetch everything again, as coming back online does.
   * Resolves to the new score, once the page shows it.
   */
  async function changeScoreAndRefresh(dailyCount) {
    const { user } = await logByApi(member, TODAY, dailyIds.slice(0, dailyCount), NOW);
    await mine.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await mine.page.waitForFunction(
      (score) => document.querySelector('.view-me .stats .is-key dd')?.textContent.trim() === score,
      String(user.points),
    );
    return user.points;
  }

  before(async () => {
    member = await joinByApi({ name: 'Cleo Calendar', now: at(JOINED) });
    const { activities } = await fetchState(NOW);
    dailyIds = idsByTier(activities).daily;
    await logByApi(member, LOGGED, dailyIds.slice(0, 2), at(LOGGED));
    mine = await openSite(browser, { now: NOW });
    await adoptSession(mine.context, member);
    await answerPhotoPromptBeforehand(mine.context);
    await mine.goto('/#me');
  });
  after(() => mine.context.close());

  test('a missed day is marked clearly enough to see: its outline stands out from the page by 3 to 1', async () => {
    const { outline, paper } = await mine.page.locator(`.view-me .cal .day.miss[data-date="${MISSED}"]`).evaluate((day) => ({
      outline: getComputedStyle(day).boxShadow.match(/rgba?\([^)]+\)/)[0],
      paper: getComputedStyle(document.body).backgroundColor,
    }));
    const luminance = (colour) => {
      const [red, green, blue] = colour.match(/[\d.]+/g).slice(0, 3)
        .map((value) => Number(value) / 255)
        .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const [lighter, darker] = [luminance(outline), luminance(paper)].sort((a, b) => b - a);
    const contrast = (lighter + 0.05) / (darker + 0.05);
    assert.equal(contrast >= 3, true, `${outline} on ${paper} is ${contrast.toFixed(2)} to 1`);
    mine.watch.assertClean();
  });

  test('picking a day with the keyboard keeps focus on that day', async () => {
    const { page } = mine;
    const day = page.locator(`.view-me .cal [data-date="${MISSED}"]`);
    await day.focus();
    await page.keyboard.press('Enter');
    await page.locator('.view-me .daydetail').waitFor();
    assert.equal(await focusIsOn(day), true);
    assert.equal(await day.evaluate((cell) => cell.classList.contains('is-picked')), true);
    mine.watch.assertClean();
  });

  test('a refresh in the background takes focus from nothing on the page', async (t) => {
    const { page } = mine;
    t.after(() => logByApi(member, TODAY, [], NOW));
    const controls = [
      page.getByRole('button', { name: 'Sign out' }),
      page.locator(`.view-me .cal [data-date="${LOGGED}"]`),
      page.getByRole('link', { name: 'Check in for today' }),
    ];
    let score = (await fetchMe(mine.context)).user.points;
    for (const [index, control] of controls.entries()) {
      await control.focus();
      const changed = await changeScoreAndRefresh(index + 1);
      assert.notEqual(changed, score, 'the refresh had a new score to draw');
      score = changed;
      assert.equal(await focusIsOn(control), true, `focus is still on control ${index + 1} of ${controls.length}`);
    }
    mine.watch.assertClean();
  });

  test('dismissing the announcement moves focus to the page, not to nowhere', async (t) => {
    const { page } = mine;
    t.after(async () => expectOk(await admin.put('/api/admin/settings', { announcement: '' })));
    expectOk(await admin.put('/api/admin/settings', { announcement: 'Week two starts now.' }));
    await mine.goto('/#me');
    const dismiss = page.getByRole('button', { name: 'Dismiss announcement' });
    await dismiss.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.banner').count(), 0);
    assert.equal(await focusIsOn(page.locator('#main')), true);
    mine.watch.assertClean();
  });
});

describe('a session that was ended somewhere else', () => {
  test('is noticed once, quietly, and after that the browser no longer asks who it is', async () => {
    const member = await joinByApi({ name: 'Rae Remote', now: NOW });
    const site = await openSite(browser, { now: NOW });
    await adoptSession(site.context, member);
    await answerPhotoPromptBeforehand(site.context);
    await site.goto('/');
    await site.page.locator('.view-today').waitFor();

    // On another device the same person changes their PIN, which signs this one out.
    const elsewhere = new Client({ now: NOW });
    expectOk(await elsewhere.post('/api/login', { email: member.email, pin: member.pin }));
    expectOk(await elsewhere.patch('/api/me', { current_pin: member.pin, new_pin: '97531' }));

    const asked = [];
    site.page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/me') asked.push(request.method());
    });
    site.watch.expectFailure({ status: 401, path: '/api/me' });
    // Each visit is exactly one load. site.goto() would load a page that is already
    // open twice in a row, and the second load can cut off the first one's answer to
    // /api/me, so that it is asked again and counted twice.
    await site.page.reload();
    await site.page.locator('.view-board').waitFor();
    assert.deepEqual(asked, ['GET'], 'the first visit after that finds out');
    assert.deepEqual(await site.context.cookies(), [], 'and the server has taken the dead cookie back');

    await site.page.reload();
    await site.page.locator('.view-board').waitFor();
    assert.deepEqual(asked, ['GET'], 'later visits do not ask again');
    site.watch.assertClean();
    await site.context.close();
  });

  test('a member whose session has ended is offered the sign-in form, not the one for newcomers', async () => {
    const member = await joinByApi({ name: 'Rex Reset', now: NOW });
    const site = await openSite(browser, { now: NOW });
    await adoptSession(site.context, member);
    await answerPhotoPromptBeforehand(site.context);
    await site.goto('/#today');
    const { page } = site;
    await page.locator('.view-today.is-checkin').waitFor();

    // The organizer resets the PIN, which signs the member out everywhere. The next tap finds out.
    const newPin = '86420';
    expectOk(await admin.patch(`/api/admin/users/${member.id}`, { new_pin: newPin }));
    site.watch.expectFailure({ status: 401, method: 'PUT', path: /^\/api\/checkins\// });
    await page.locator('.view-today button.act').first().click();
    await page.locator('.view-auth').waitFor();
    assert.match(page.url(), /#today$/);
    assert.equal(await page.getByRole('tab', { name: "I've joined" }).getAttribute('aria-selected'), 'true');
    await page.locator('.toast', { hasText: 'Please sign in to continue.' }).waitFor();

    // The way in for somebody new is still one tap away, and a link meant for newcomers opens it.
    await site.goto('/#join');
    assert.equal(await page.getByRole('tab', { name: "I'm new" }).getAttribute('aria-selected'), 'true');
    await site.goto('/#today');
    assert.equal(await page.getByRole('tab', { name: "I've joined" }).getAttribute('aria-selected'), 'true');

    await signIn(page, member.email, newPin);
    await page.waitForURL(/#today$/);
    await page.locator('.view-today.is-checkin').waitFor();
    site.watch.assertClean();
    await site.context.close();
  });
});
