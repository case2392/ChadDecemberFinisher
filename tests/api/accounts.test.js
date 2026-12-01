// Joining, signing in and out, sessions, PIN lockout, rate limits and editing your own account.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  Client, EDITABLE_DEFAULTS, addMinutes, at, expectError, expectOk, getState, joinParticipant, uniquePerson,
  useTestChallenge,
} from './helpers.js';
import { RATE_LIMITS } from '../../src/lib/limits.js';

const challenge = useTestChallenge();
const NOW = at('2026-12-10');
const DAY_MINUTES = 24 * 60;

const ME_KEYS = ['checkins', 'ok', 'uploads', 'user'];
const USER_KEYS = [
  'best_streak', 'bonus_note', 'bonus_points', 'days', 'email', 'goal', 'id', 'joined_at', 'name', 'points', 'rank', 'streak',
];

async function setSettings(changes) {
  expectOk(await challenge.admin.put('/api/admin/settings', changes));
}

/** Puts the named settings back to what a fresh database has. */
function restoreSettings(...keys) {
  return setSettings(Object.fromEntries(keys.map((key) => [key, EDITABLE_DEFAULTS[key]])));
}

describe('joining', () => {
  test('creates the account, signs it in and returns the /api/me body', async () => {
    const person = uniquePerson('Joiner');
    const client = new Client({ now: NOW });
    const response = await client.post('/api/join', { ...person, pin: '0421' });
    const body = expectOk(response, 201);

    assert.deepEqual(Object.keys(body).sort(), ME_KEYS);
    assert.deepEqual(Object.keys(body.user).sort(), USER_KEYS);
    assert.deepEqual(body.user, {
      id: body.user.id, name: person.name, email: person.email, goal: '', joined_at: NOW, points: 0, bonus_points: 0,
      bonus_note: '', days: 0, streak: 0, best_streak: 0, rank: body.user.rank,
    });
    assert.deepEqual(body.checkins, {});
    assert.deepEqual(body.uploads, []);

    const cookie = response.headers.getSetCookie().find((value) => value.startsWith('df_session='));
    assert.match(cookie, /^df_session=[A-Za-z0-9_-]{43}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=7776000$/);
    assert.deepEqual(expectOk(await client.get('/api/me')), body);
  });

  test('tidies the name and keeps the email as typed', async () => {
    const person = uniquePerson('Tidy');
    const client = new Client();
    const body = expectOk(await client.post('/api/join', {
      name: `  ${person.name.replace(' ', '   ')} `, email: ` ${person.email.toUpperCase()} `, pin: '0421',
    }), 201);
    assert.equal(body.user.name, person.name);
    assert.equal(body.user.email, person.email.toUpperCase());
  });

  test('says which field is wrong, in a sentence', async () => {
    const good = { ...uniquePerson('Valid'), pin: '0421' };
    const cases = [
      [{ ...good, name: undefined }, 'name'],
      [{ ...good, name: 'A' }, 'name'],
      [{ ...good, name: 'x'.repeat(31) }, 'name'],
      [{ ...good, name: 'Bad\u0000Name' }, 'name'],
      [{ ...good, email: undefined }, 'email'],
      [{ ...good, email: '' }, 'email'],
      [{ ...good, email: 'not-an-email' }, 'email'],
      [{ ...good, email: `${'a'.repeat(120)}@example.com` }, 'email'],
      [{ ...good, pin: undefined }, 'pin'],
      [{ ...good, pin: '123' }, 'pin'],
      [{ ...good, pin: '123456789' }, 'pin'],
      [{ ...good, pin: '12ab' }, 'pin'],
      [{ ...good, pin: 1234 }, 'pin'],
      [{ ...good, join_code: 5 }, 'join_code'],
      [{ ...good, goal: 'Not part of joining' }, 'goal'],
    ];
    const client = new Client();
    for (const [body, field] of cases) {
      const error = expectError(await client.post('/api/join', body), 400, 'bad_request');
      assert.equal(error.field, field, JSON.stringify(body));
    }
    expectError(await client.request('POST', '/api/join', { body: '{not json' }), 400, 'bad_request');
    expectError(await client.request('POST', '/api/join', { body: '[1]' }), 400, 'bad_request');
    assert.equal(client.cookies.size, 0);
  });

  test('a name can be used once, whatever its capitals and spacing', async () => {
    const first = await joinParticipant({ label: 'Same Name' });
    const other = new Client();
    const clash = { name: `  ${first.name.toUpperCase().replace(/ /g, '  ')}`, email: uniquePerson('Other').email, pin: '0421' };
    const error = expectError(await other.post('/api/join', clash), 409, 'name_taken');
    assert.equal(error.field, 'name');
    assert.equal(other.cookies.size, 0);
  });

  test('an email can be used once, whatever its capitals, and the message points to signing in', async () => {
    const first = await joinParticipant({ label: 'Same Email' });
    const clash = { name: uniquePerson('Other').name, email: first.email.toUpperCase(), pin: '0421' };
    const error = expectError(await new Client().post('/api/join', clash), 409, 'email_taken');
    assert.equal(error.message, 'That email is already registered. Choose "I\'ve joined" to sign in.');
    assert.equal(error.field, 'email');

    // Someone who signs up a second time with the same name and email is told to sign in.
    const repeat = await new Client().post('/api/join', { name: first.name, email: first.email, pin: '0421' });
    expectError(repeat, 409, 'email_taken');
  });

  test('is possible before the kickoff and after the end', async () => {
    const early = await joinParticipant({ label: 'Early', now: at('2026-11-20') });
    assert.equal(early.me.user.joined_at, at('2026-11-20'));
    const late = await joinParticipant({ label: 'Late', now: at('2027-01-15') });
    assert.equal(late.me.user.joined_at, at('2027-01-15'));
  });

  test('needs the join code when the organizer has set one', async (t) => {
    await setSettings({ join_code: 'Finish26' });
    t.after(() => restoreSettings('join_code'));

    const state = await getState();
    assert.equal(state.settings.join_code_required, true);
    assert.equal(JSON.stringify(state).includes('Finish26'), false, 'the code itself is never public');

    const client = new Client();
    const person = { ...uniquePerson('Coded'), pin: '0421' };
    assert.equal(expectError(await client.post('/api/join', person), 403, 'bad_join_code').field, 'join_code');
    expectError(await client.post('/api/join', { ...person, join_code: 'finish27' }), 403, 'bad_join_code');
    expectOk(await client.post('/api/join', { ...person, join_code: '  FINISH26 ' }), 201);
  });

  test('is refused while registration is closed', async (t) => {
    await setSettings({ registration_open: false });
    t.after(() => restoreSettings('registration_open'));
    expectError(await new Client().post('/api/join', { ...uniquePerson('Closed'), pin: '0421' }), 403, 'registration_closed');
    assert.equal((await getState()).settings.registration_open, false);
  });

  test('is refused with a conflict once the challenge is full', async (t) => {
    const { stats } = await getState();
    await setSettings({ max_participants: stats.participants + 1 });
    t.after(() => restoreSettings('max_participants'));
    await joinParticipant({ label: 'Last Seat' });
    expectError(await new Client().post('/api/join', { ...uniquePerson('No Seat'), pin: '0421' }), 409, 'conflict');
  });

  test('is limited per hour from one address, far above what a team joining together needs', async () => {
    const ip = '203.0.113.10';
    const hour = '2026-12-12T18:00:00.000Z';
    assert.ok(RATE_LIMITS.join.max >= 100, 'a whole team behind one address must be able to join in an hour');
    for (let attempt = 1; attempt <= RATE_LIMITS.join.max; attempt++) {
      const client = new Client({ ip, now: addMinutes(hour, 1 + (attempt % 20)) });
      expectOk(await client.post('/api/join', { ...uniquePerson('Crowd'), pin: '0421' }), 201);
    }
    const person = { ...uniquePerson('Crowd'), pin: '0421' };
    const refused = await new Client({ ip, now: addMinutes(hour, 30) }).post('/api/join', person);
    expectError(refused, 429, 'rate_limited');
    assert.equal(refused.headers.get('Retry-After'), String(30 * 60));

    // A form with a mistake in it does not use up the allowance, another address is
    // unaffected, and the next hour starts afresh.
    expectError(await new Client({ ip, now: addMinutes(hour, 31) }).post('/api/join', { ...person, pin: '1' }), 400, 'bad_request');
    expectOk(await new Client({ ip: '203.0.113.11', now: addMinutes(hour, 31) }).post('/api/join', person), 201);
    expectOk(await new Client({ ip, now: addMinutes(hour, 60) }).post('/api/join', { ...uniquePerson('Crowd'), pin: '0421' }), 201);
  });
});

describe('signing in and out', () => {
  test('email and PIN sign in on another device; the email may be typed in any case', async () => {
    const person = await joinParticipant({ label: 'Signer', pin: '0421' });
    const device = new Client({ now: NOW });
    const response = await device.post('/api/login', { email: ` ${person.email.toUpperCase()} `, pin: '0421' });
    const body = expectOk(response);
    assert.deepEqual(Object.keys(body).sort(), ME_KEYS);
    assert.equal(body.user.id, person.id);
    assert.equal(body.user.email, person.email);
    assert.match(response.headers.getSetCookie().join('\n'), /^df_session=[A-Za-z0-9_-]{43}; HttpOnly; Path=\/; SameSite=Lax; Max-Age=7776000$/);
    assert.deepEqual(expectOk(await device.get('/api/me')), body);
  });

  test('a wrong PIN and an unknown email get the very same answer', async () => {
    const person = await joinParticipant({ label: 'Guarded', pin: '0421' });
    const wrongPin = await new Client().post('/api/login', { email: person.email, pin: '9999' });
    const unknownEmail = await new Client().post('/api/login', { email: uniquePerson('Nobody').email, pin: '9999' });
    expectError(wrongPin, 401, 'invalid_credentials');
    expectError(unknownEmail, 401, 'invalid_credentials');
    assert.deepEqual(wrongPin.body, unknownEmail.body);
    assert.equal('field' in wrongPin.body.error, false, 'naming a field would say which half was wrong');
    assert.deepEqual(wrongPin.headers.getSetCookie(), []);
  });

  test('signing in by name is not possible, and bad input is explained', async () => {
    const person = await joinParticipant({ label: 'Named', pin: '0421' });
    const client = new Client();
    assert.equal(expectError(await client.post('/api/login', { name: person.name, pin: '0421' }), 400, 'bad_request').field, 'name');
    assert.equal(expectError(await client.post('/api/login', { email: person.name, pin: '0421' }), 400, 'bad_request').field, 'email');
    assert.equal(expectError(await client.post('/api/login', { pin: '0421' }), 400, 'bad_request').field, 'email');
    assert.equal(expectError(await client.post('/api/login', { email: person.email, pin: '42' }), 400, 'bad_request').field, 'pin');
    assert.equal(expectError(await client.post('/api/login', { email: person.email }), 400, 'bad_request').field, 'pin');
  });

  test('signing out clears the cookie and ends the session on the server', async () => {
    const { client } = await joinParticipant({ label: 'Leaver' });
    const stolen = new Client();
    stolen.cookies = new Map(client.cookies);

    const response = await client.post('/api/logout');
    assert.deepEqual(expectOk(response), { ok: true });
    assert.equal(response.headers.getSetCookie()[0], 'df_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
    assert.equal(client.cookies.size, 0);
    expectError(await stolen.get('/api/me'), 401, 'unauthenticated');

    // Signing out when not signed in is fine too.
    assert.deepEqual(expectOk(await new Client().post('/api/logout')), { ok: true });
  });

  test('/api/me needs a valid session', async () => {
    expectError(await new Client().get('/api/me'), 401, 'unauthenticated');
    const forged = new Client();
    forged.cookies.set('df_session', 'A'.repeat(43));
    expectError(await forged.get('/api/me'), 401, 'unauthenticated');
    forged.cookies.set('df_session', 'A'.repeat(43));
    expectError(await forged.patch('/api/me', { goal: 'x' }), 401, 'unauthenticated');
  });

  test('a cookie whose session has ended is cleared by the 401; without a cookie nothing is set', async () => {
    const anonymous = await new Client().get('/api/me');
    assert.deepEqual(anonymous.headers.getSetCookie(), []);

    const { client } = await joinParticipant({ label: 'Stale' });
    const leftBehind = new Client();
    leftBehind.cookies = new Map(client.cookies);
    expectOk(await client.post('/api/logout'));
    const refused = await leftBehind.get('/api/me');
    expectError(refused, 401, 'unauthenticated');
    assert.deepEqual(refused.headers.getSetCookie(), ['df_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0']);
    assert.equal(leftBehind.cookies.size, 0);
  });

  test('the public state says whether a session cookie came with the request, so a new visitor need not be asked', async () => {
    const hint = async (client) => expectOk(await client.get('/api/state')).session_hint;
    assert.deepEqual(await hint(new Client()), { participant: false, organizer: false });

    const { client } = await joinParticipant({ label: 'Hinted' });
    assert.deepEqual(await hint(client), { participant: true, organizer: false });
    assert.deepEqual(await hint(challenge.admin), { participant: false, organizer: true });

    // It is a hint and nothing more: the cookie is not checked, and nothing else in the answer changes.
    const forged = new Client();
    forged.cookies.set('df_session', 'A'.repeat(43));
    const { session_hint: forgedHint, ...forgedState } = expectOk(await forged.get('/api/state'));
    const { session_hint: plainHint, ...plainState } = expectOk(await new Client().get('/api/state'));
    assert.deepEqual([forgedHint.participant, plainHint.participant], [true, false]);
    assert.deepEqual(forgedState, plainState);
  });

  test('a session lasts 90 days', async () => {
    const { client } = await joinParticipant({ label: 'Longhaul', now: NOW });
    expectOk(await client.get('/api/me', { now: addMinutes(NOW, 90 * DAY_MINUTES - 1) }));
    expectError(await client.get('/api/me', { now: addMinutes(NOW, 90 * DAY_MINUTES) }), 401, 'unauthenticated');
  });

  test('sign-in attempts are limited per 15 minutes from one address', async () => {
    const ip = '203.0.113.20';
    const window = '2026-12-12T19:00:00.000Z';
    const guess = { email: uniquePerson('Ghost').email, pin: '0000' };
    for (let attempt = 1; attempt <= RATE_LIMITS.login.max; attempt++) {
      expectError(await new Client({ ip, now: window }).post('/api/login', guess), 401, 'invalid_credentials');
    }
    const refused = await new Client({ ip, now: addMinutes(window, 5) }).post('/api/login', guess);
    expectError(refused, 429, 'rate_limited');
    assert.equal(refused.headers.get('Retry-After'), String(10 * 60));
    expectError(await new Client({ ip: '203.0.113.21', now: window }).post('/api/login', guess), 401, 'invalid_credentials');
    expectError(await new Client({ ip, now: addMinutes(window, 15) }).post('/api/login', guess), 401, 'invalid_credentials');
  });
});

describe('PIN lockout', () => {
  const attempt = (email, pin, now) => new Client({ now }).post('/api/login', { email, pin });

  test('five wrong PINs in a row lock the account for 15 minutes', async () => {
    const person = await joinParticipant({ label: 'Locked', pin: '0421' });
    for (let wrong = 1; wrong <= 4; wrong++) {
      expectError(await attempt(person.email, '9999', NOW), 401, 'invalid_credentials');
    }
    const fifth = expectError(await attempt(person.email, '9999', NOW), 429, 'locked');
    assert.match(fifth.message, /15 minutes/);

    // Even the right PIN is refused while locked, and the message counts down.
    assert.match(expectError(await attempt(person.email, '0421', addMinutes(NOW, 1)), 429, 'locked').message, /14 minutes/);
    assert.match(expectError(await attempt(person.email, '0421', addMinutes(NOW, 14.5)), 429, 'locked').message, /1 minute\b/);
    // The session the person already had keeps working.
    expectOk(await person.client.get('/api/me', { now: addMinutes(NOW, 2) }));

    assert.equal(expectOk(await attempt(person.email, '0421', addMinutes(NOW, 15))).user.id, person.id);
  });

  test('a successful sign-in resets the count', async () => {
    const person = await joinParticipant({ label: 'Forgetful', pin: '0421' });
    for (let round = 1; round <= 2; round++) {
      for (let wrong = 1; wrong <= 4; wrong++) {
        expectError(await attempt(person.email, '9999', NOW), 401, 'invalid_credentials');
      }
      expectOk(await attempt(person.email, '0421', NOW));
    }
  });

  test('wrong PINs sent all at once are counted like wrong PINs sent one by one', async () => {
    const person = await joinParticipant({ label: 'Rushed', pin: '0421' });
    const burst = await Promise.all(Array.from({ length: 20 }, (_, index) => attempt(person.email, String(5000 + index), NOW)));
    const answers = burst.map((response) => `${response.status} ${response.body.error?.code}`);
    assert.equal(answers.filter((answer) => answer === '401 invalid_credentials').length, 4, answers.join(', '));
    assert.equal(answers.filter((answer) => answer === '429 locked').length, 16, answers.join(', '));
    expectError(await attempt(person.email, '0421', NOW), 429, 'locked');
    assert.equal(expectOk(await attempt(person.email, '0421', addMinutes(NOW, 15))).user.id, person.id);
  });

  test('the right PIN never locks the account, even as the fifth attempt of a change that then fails', async () => {
    const holder = await joinParticipant({ label: 'Holder' });
    const person = await joinParticipant({ label: 'Fifth', pin: '0421' });
    for (let wrong = 1; wrong <= 4; wrong++) {
      expectError(await person.client.patch('/api/me', { current_pin: '9999', new_pin: '1357' }), 401, 'invalid_credentials');
    }
    const taken = await person.client.patch('/api/me', { name: holder.name, current_pin: '0421', new_pin: '1357' });
    expectError(taken, 409, 'name_taken');
    // The PIN was right, so nothing is locked and the old PIN still stands.
    expectOk(await attempt(person.email, '0421', NOW));
    expectOk(await person.client.patch('/api/me', { current_pin: '0421', new_pin: '1357' }));
    expectOk(await attempt(person.email, '1357', NOW));
  });

  test('an unknown email never reports a lock', async () => {
    const email = uniquePerson('Phantom').email;
    for (let wrong = 1; wrong <= 7; wrong++) {
      expectError(await attempt(email, '9999', NOW), 401, 'invalid_credentials');
    }
  });
});

describe('editing your own account', () => {
  test('name, email and goal can be changed', async () => {
    const { client, id } = await joinParticipant({ label: 'Editor' });
    const renamed = uniquePerson('Edited');
    const body = expectOk(await client.patch('/api/me', { name: renamed.name, email: renamed.email, goal: '  Run a   5k ' }));
    assert.deepEqual(Object.keys(body).sort(), ME_KEYS);
    assert.deepEqual([body.user.id, body.user.name, body.user.email, body.user.goal], [id, renamed.name, renamed.email, 'Run a 5k']);
    assert.deepEqual(expectOk(await client.get('/api/me')), body);

    expectOk(await client.post('/api/logout'));
    expectOk(await client.post('/api/login', { email: renamed.email, pin: '2468' }));
    assert.equal(expectOk(await client.patch('/api/me', { goal: '' })).user.goal, '');
  });

  test('a new name or email must not belong to someone else', async () => {
    const taken = await joinParticipant({ label: 'Holder' });
    const { client, name, email } = await joinParticipant({ label: 'Wanter' });
    assert.equal(expectError(await client.patch('/api/me', { name: taken.name.toLowerCase() }), 409, 'name_taken').field, 'name');
    const emailTaken = expectError(await client.patch('/api/me', { email: taken.email.toUpperCase() }), 409, 'email_taken');
    assert.equal(emailTaken.field, 'email');
    // Somebody who is signed in is not sent to the sign-in tab of the join form.
    assert.equal(emailTaken.message, 'That email belongs to another account. Use a different one.');
    // Re-saving your own name and email, even in different capitals, is not a clash.
    const same = expectOk(await client.patch('/api/me', { name: name.toUpperCase(), email: email.toUpperCase() }));
    assert.deepEqual([same.user.name, same.user.email], [name.toUpperCase(), email.toUpperCase()]);
  });

  test('the email can be changed but not cleared, and bad values are explained', async () => {
    const { client, email } = await joinParticipant({ label: 'Keeper' });
    for (const [body, field] of [
      [{ email: '' }, 'email'], [{ email: null }, 'email'], [{ email: 'nope' }, 'email'], [{ name: 'X' }, 'name'],
      [{ goal: 'g'.repeat(141) }, 'goal'], [{ pin: '1234' }, 'pin'], [{ bonus_points: 50 }, 'bonus_points'],
    ]) {
      assert.equal(expectError(await client.patch('/api/me', body), 400, 'bad_request').field, field, JSON.stringify(body));
    }
    expectError(await client.patch('/api/me', {}), 400, 'bad_request');
    assert.equal(expectOk(await client.get('/api/me')).user.email, email);
  });

  test('changing the PIN needs the current one and signs out the other devices', async () => {
    const person = await joinParticipant({ label: 'Changer', pin: '0421' });
    const otherDevice = new Client();
    expectOk(await otherDevice.post('/api/login', { email: person.email, pin: '0421' }));

    assert.equal(expectError(await person.client.patch('/api/me', { new_pin: '1357' }), 400, 'bad_request').field, 'current_pin');
    const wrongCurrent = expectError(await person.client.patch('/api/me', { current_pin: '9999', new_pin: '1357' }), 401, 'invalid_credentials');
    assert.equal(wrongCurrent.field, 'current_pin', 'the form can put the message beside the right box');
    assert.equal(expectError(await person.client.patch('/api/me', { current_pin: '0421', new_pin: '12' }), 400, 'bad_request').field, 'new_pin');

    expectOk(await person.client.patch('/api/me', { current_pin: '0421', new_pin: '1357' }));
    expectOk(await person.client.get('/api/me'));
    expectError(await otherDevice.get('/api/me'), 401, 'unauthenticated');
    expectError(await new Client().post('/api/login', { email: person.email, pin: '0421' }), 401, 'invalid_credentials');
    expectOk(await new Client().post('/api/login', { email: person.email, pin: '1357' }));
  });

  test('guessing the current PIN from a signed-in device locks the account too', async () => {
    const person = await joinParticipant({ label: 'Borrowed', pin: '0421' });
    for (let wrong = 1; wrong <= 4; wrong++) {
      expectError(await person.client.patch('/api/me', { current_pin: '9999', new_pin: '1357' }), 401, 'invalid_credentials');
    }
    expectError(await person.client.patch('/api/me', { current_pin: '9999', new_pin: '1357' }), 429, 'locked');
    expectError(await person.client.patch('/api/me', { current_pin: '0421', new_pin: '1357' }), 429, 'locked');
  });
});
