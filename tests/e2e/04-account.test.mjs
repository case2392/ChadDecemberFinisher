// Accounts as a person uses them: join, sign out, a wrong PIN, the right one, a session
// that survives a reload, changing the PIN, and joining twice with one email.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import {
  Client, adoptSession, at, expectOk, fetchMe, joinByApi, launchBrowser, openSite, resetChallenge,
} from './helpers.mjs';

const NOW = at('2026-12-10', '09:00');
const person = { name: 'Pat Pinner', email: 'pat.pinner@example.com', pin: '2468', newPin: '13579' };

let browser;
let site;

before(async () => {
  await resetChallenge();
  browser = await launchBrowser();
  site = await openSite(browser, { now: NOW });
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

describe('a session that was ended somewhere else', () => {
  test('is noticed once, quietly, and after that the browser no longer asks who it is', async () => {
    const member = await joinByApi({ name: 'Rae Remote', now: NOW });
    const site = await openSite(browser, { now: NOW });
    await adoptSession(site.context, member);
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
});
