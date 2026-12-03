// What a notification says: the organizer's text with {first_name} and {top_3} filled
// in, and the small JSON the service worker shows.

import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';

import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import {
  FIRST_NAME, NOBODY_SCORED, TOP_3, automaticNotification, fillMessage, firstName, messageNotification, personalize,
  testNotification, topThreeText,
} from '../../src/lib/push-text.js';
import { cleanPushMessage } from '../../src/lib/validate.js';
import { MAX_PLAINTEXT_BYTES, encryptPayload } from '../../src/lib/webpush.js';
import { decryptPushMessage } from '../support/push-service.mjs';

describe('the first name', () => {
  test('is the first word of the display name', () => {
    assert.equal(FIRST_NAME, '{first_name}');
    assert.equal(firstName('Sam Lee'), 'Sam');
    assert.equal(firstName('Cher'), 'Cher');
    assert.equal(firstName('  Mary-Jane   O\'Neil '), 'Mary-Jane');
    assert.equal(firstName('李 雷'), '李');
    assert.equal(firstName('$& Money'), '$&');
    assert.equal(firstName(''), '');
    assert.equal(firstName(null), '');
  });
});

describe('personalizing a text', () => {
  const reminderText = DEFAULT_PUSH_SCHEDULE.message;

  test('puts the first name wherever {first_name} is', () => {
    assert.equal(personalize(reminderText, 'Sam Lee'), "Sam, you haven't checked in today. Tap to log your activities.");
    assert.equal(personalize('Go {first_name}! {first_name} rocks.', 'Cher'), 'Go Cher! Cher rocks.');
    assert.equal(personalize('No greeting here.', 'Sam'), 'No greeting here.');
  });

  test('inserts an odd name exactly as it is written', () => {
    assert.equal(personalize('Hi {first_name}.', "$& D'Arcy"), 'Hi $&.');
    assert.equal(personalize('Hi {first_name}.', "$1$'$` x"), "Hi $1$'$`.");
    assert.equal(personalize('Hi {first_name}.', '<b>Bo</b> x'), 'Hi <b>Bo</b>.', 'shown as text by the phone, never as markup');
  });

  test('without a first name, drops the placeholder and its comma cleanly', () => {
    assert.equal(personalize(reminderText, ''), "You haven't checked in today. Tap to log your activities.");
    assert.equal(personalize('Good evening, {first_name}! Log today.', ''), 'Good evening! Log today.');
    assert.equal(personalize('Go {first_name}!', ''), 'Go!');
    assert.equal(personalize('Well done {first_name} and team.', ''), 'Well done and team.');
  });
});

/** A leaderboard row: what topThreeText reads. */
const member = (id, name, points, days = 1) => ({ id, name, points, days });

describe('the top three ({top_3})', () => {
  test('before anyone has a point', () => {
    assert.equal(TOP_3, '{top_3}');
    assert.equal(NOBODY_SCORED, 'Nobody has scored yet.');
    assert.equal(topThreeText([]), 'Nobody has scored yet.');
    assert.equal(topThreeText([member(1, 'Jo Ray', 0, 0), member(2, 'Sam Lee', 0, 0)]), 'Nobody has scored yet.');
  });

  test('one, two and three scorers, a line each with the medal of their rank', () => {
    assert.equal(topThreeText([member(1, 'Jo Ray', 5)]), '🥇 Jo Ray 5 points');
    assert.equal(topThreeText([member(2, 'Sam Lee', 3), member(1, 'Jo Ray', 5)]), '🥇 Jo Ray 5 points\n🥈 Sam Lee 3 points');
    assert.equal(
      topThreeText([member(3, 'Ann Wu', 1), member(1, 'Jo Ray', 42), member(2, 'Sam Lee', 40), member(4, 'Al Bo', 0, 0)]),
      '🥇 Jo Ray 42 points\n🥈 Sam Lee 40 points\n🥉 Ann Wu 1 point',
    );
  });

  test('the medals are the three characters U+1F947, U+1F948 and U+1F949', () => {
    const text = topThreeText([member(1, 'A a', 3), member(2, 'B b', 2), member(3, 'C c', 1)]);
    assert.deepEqual(text.split('\n').map((line) => line.codePointAt(0)), [0x1f947, 0x1f948, 0x1f949]);
    assert.deepEqual(text.split('\n').map((line) => [...line][1]), [' ', ' ', ' '], 'one space after the medal, no variation selector');
  });

  test('Chad\'s example', () => {
    const users = [
      member(7, 'Madison Spangler', 29, 3), member(3, 'Destiny Shelman', 31, 3), member(9, 'Jonas Gipson', 30, 3),
      member(1, 'Somebody Else', 12, 2),
    ];
    assert.equal(topThreeText(users), '🥇 Destiny Shelman 31 points\n🥈 Jonas Gipson 30 points\n🥉 Madison Spangler 29 points');
  });

  test('the same points but more days logged rank higher, with their own medal', () => {
    assert.equal(
      topThreeText([member(1, 'Ann Wu', 10, 2), member(2, 'Bea Ko', 10, 3), member(3, 'Cy Po', 10, 1)]),
      '🥇 Bea Ko 10 points\n🥈 Ann Wu 10 points\n🥉 Cy Po 10 points',
    );
  });

  test('a tie for first: two gold medals, then bronze, as the leaderboard ranks them', () => {
    assert.equal(
      topThreeText([member(1, 'Sam Lee', 42), member(2, 'Jo Ray', 42), member(3, 'Ann Wu', 38), member(4, 'Al Bo', 30)]),
      '🥇 Jo Ray 42 points\n🥇 Sam Lee 42 points\n🥉 Ann Wu 38 points',
    );
  });

  test('a tie for second: gold, then two silver medals', () => {
    assert.equal(
      topThreeText([member(1, 'Jo Ray', 12), member(2, 'Sam Lee', 9), member(3, 'Ann Wu', 9), member(4, 'Al Bo', 4)]),
      '🥇 Jo Ray 12 points\n🥈 Ann Wu 9 points\n🥈 Sam Lee 9 points',
    );
    assert.equal(
      topThreeText([member(1, 'Jo Ray', 12), member(2, 'Sam Lee', 9), member(3, 'Ann Wu', 9), member(4, 'Cy Po', 9)]),
      '🥇 Jo Ray 12 points\n🥈 Ann Wu 9 points\n🥈 Cy Po 9 points\n+1 more tied with 9 points',
    );
  });

  test('a tie that spills past the third line says how many more share that rank', () => {
    const users = [
      member(1, 'Jo Ray', 20), member(2, 'Sam Lee', 15), member(3, 'Ann Wu', 10), member(4, 'Bea Ko', 10),
      member(5, 'Cy Po', 10), member(6, 'Di Fu', 10, 0), member(7, 'Ed Mo', 9),
    ];
    assert.equal(
      topThreeText(users),
      '🥇 Jo Ray 20 points\n🥈 Sam Lee 15 points\n🥉 Ann Wu 10 points\n+2 more tied with 10 points',
      'Di Fu has 10 points too but fewer days, so a lower rank: not counted',
    );
  });

  test('six tied for first', () => {
    const users = ['Ann Wu', 'Jo Ray', 'Sam Lee', 'Bea Ko', 'Cy Po', 'Di Fu'].map((name, index) => member(index + 1, name, 10, 4));
    assert.equal(topThreeText(users), '🥇 Ann Wu 10 points\n🥇 Bea Ko 10 points\n🥇 Cy Po 10 points\n+3 more tied with 10 points');
    assert.equal(
      topThreeText(users.map((user) => ({ ...user, points: 1 }))),
      '🥇 Ann Wu 1 point\n🥇 Bea Ko 1 point\n🥇 Cy Po 1 point\n+3 more tied with 1 point',
      'one point, in the singular, on the last line too',
    );
  });

  test('members without a point are never listed nor counted', () => {
    const users = [member(1, 'Jo Ray', 3), member(2, 'Sam Lee', 0, 0), member(3, 'Ann Wu', 0, 0), member(4, 'Bea Ko', 0, 0)];
    assert.equal(topThreeText(users), '🥇 Jo Ray 3 points');
    assert.equal(topThreeText([...users, member(5, 'Cy Po', 2)]), '🥇 Jo Ray 3 points\n🥈 Cy Po 2 points');
  });

  test('the order does not depend on the order of the rows, and the rows are left as they were', () => {
    const users = [member(4, 'Al Bo', 9), member(1, 'Jo Ray', 12), member(3, 'Cy Po', 9), member(2, 'Sam Lee', 1)];
    const copy = structuredClone(users);
    const text = topThreeText(users);
    assert.equal(topThreeText([...users].reverse()), text);
    assert.equal(text, '🥇 Jo Ray 12 points\n🥈 Al Bo 9 points\n🥈 Cy Po 9 points');
    assert.deepEqual(users, copy);
  });

  test('names are put in exactly as they are stored', () => {
    const users = [member(1, '$& Money', 9), member(2, '{first_name} Fan', 8), member(3, '{top_3}', 7), member(4, "$1$'$` x", 6)];
    assert.equal(topThreeText(users), '🥇 $& Money 9 points\n🥈 {first_name} Fan 8 points\n🥉 {top_3} 7 points');
  });
});

describe('filling in a message', () => {
  const STANDINGS = '🥇 Jo Ray 42 points\n🥈 Sam Lee 40 points\n🥉 Ann Wu 38 points';

  test('without {top_3} it is personalize(), whatever the standings', () => {
    for (const text of [DEFAULT_PUSH_SCHEDULE.message, 'Go {first_name}!', 'Well done {first_name} and team.', 'No greeting here.']) {
      for (const name of ['Sam Lee', '', null, '$& x']) {
        assert.equal(fillMessage(text, name, undefined), personalize(text, name));
        assert.equal(fillMessage(text, name, null), personalize(text, name));
      }
    }
  });

  test('{top_3} on its own is just the standings', () => {
    assert.equal(fillMessage('{top_3}', 'Sam Lee', STANDINGS), STANDINGS);
    assert.equal(fillMessage('{top_3}', '', 'Nobody has scored yet.'), 'Nobody has scored yet.');
  });

  test('the standings stand on lines of their own: the space before and after becomes a line break', () => {
    assert.equal(
      fillMessage('Noon standings: {top_3} Keep going!', 'Sam', STANDINGS),
      `Noon standings:\n${STANDINGS}\nKeep going!`,
    );
    assert.equal(fillMessage('Noon standings: {top_3}', 'Sam', STANDINGS), `Noon standings:\n${STANDINGS}`, 'at the end');
    assert.equal(fillMessage('{top_3} Keep going!', 'Sam', STANDINGS), `${STANDINGS}\nKeep going!`, 'at the start');
    assert.equal(fillMessage('Top:{top_3}!', 'Sam', STANDINGS), `Top:\n${STANDINGS}\n!`, 'with no space either side');
  });

  test('{first_name} and {top_3} together', () => {
    assert.equal(
      fillMessage('{first_name}, here are the leaders: {top_3} Can you catch them, {first_name}?', 'Sam Lee', STANDINGS),
      `Sam, here are the leaders:\n${STANDINGS}\nCan you catch them, Sam?`,
    );
  });

  test('without a first name, the sentence reads as personalize() makes it', () => {
    assert.equal(
      fillMessage('{first_name}, here are the leaders: {top_3} Can you catch them, {first_name}?', '', STANDINGS),
      `Here are the leaders:\n${STANDINGS}\nCan you catch them?`,
    );
    assert.equal(fillMessage('{first_name} {top_3}', '', STANDINGS), STANDINGS);
    assert.equal(fillMessage('{top_3} Go {first_name}!', null, STANDINGS), `${STANDINGS}\nGo!`);
  });

  test('one pass: nothing put in for one placeholder is read as another', () => {
    assert.equal(fillMessage('Hi {first_name}! {top_3}', '{top_3} Fan', STANDINGS), `Hi {top_3}!\n${STANDINGS}`);
    assert.equal(fillMessage('Hi {first_name}! {top_3}', '$& Money', '$& {first_name}'), 'Hi $&!\n$& {first_name}');
    assert.equal(fillMessage('{top_3}', 'Sam', "🥇 $1$'$` 3 points"), "🥇 $1$'$` 3 points");
    assert.equal(fillMessage('{top{first_name}_3} {top_3}', '', STANDINGS), `{top_3}\n${STANDINGS}`, 'not even one the text makes');
    // Whatever character holds the place of {top_3} while {first_name} is filled in.
    const unusual = String.fromCodePoint(0xe000, 0xe001);
    assert.equal(fillMessage(`${unusual} {top_3}`, `Sam${unusual}`, STANDINGS), `${unusual}\n${STANDINGS}`);
    assert.equal(fillMessage(`Hi {first_name} {top_3}`, `${unusual}Sam`, STANDINGS), `Hi ${unusual}Sam\n${STANDINGS}`);
  });

  test('a message may hold {top_3} only once', () => {
    assert.equal(cleanPushMessage('  Noon   standings:\n{top_3} '), 'Noon standings: {top_3}');
    assert.throws(() => cleanPushMessage('{top_3} and again {top_3}'), (error) => {
      assert.equal(error.field, 'message');
      assert.equal(error.message, 'Use {top_3} only once in a message.');
      return true;
    });
  });
});

describe('the notifications', () => {
  const schedule = { id: 4, message: DEFAULT_PUSH_SCHEDULE.message, audience: 'not_checked_in' };
  const STANDINGS = '🥇 Jo Ray 42 points\n🥈 Sam Lee 40 points\n🥉 Ann Wu 1 point';

  test('an automatic reminder opens the check-in and replaces an earlier one of its kind', () => {
    assert.deepEqual(automaticNotification(schedule, 'Sam Lee', 'December Finisher'), {
      title: 'December Finisher',
      body: "Sam, you haven't checked in today. Tap to log your activities.",
      url: '/#today',
      tag: 'auto-4',
    });
    assert.equal(automaticNotification({ ...schedule, audience: 'everyone' }, 'Sam', 'T').url, '/');
  });

  test('one with the standings in it opens the leaderboard, for either audience', () => {
    assert.deepEqual(automaticNotification({ id: 6, message: '{top_3}', audience: 'everyone' }, 'Sam Lee', 'December Finisher', STANDINGS), {
      title: 'December Finisher', body: STANDINGS, url: '/#board', tag: 'auto-6',
    });
    const reminder = automaticNotification({ ...schedule, message: '{first_name}, check in! {top_3}' }, 'Sam Lee', 'T', STANDINGS);
    assert.deepEqual([reminder.body, reminder.url], [`Sam, check in!\n${STANDINGS}`, '/#board']);
  });

  test('a one-time message opens the home page, or the leaderboard when it shows the standings', () => {
    assert.deepEqual(messageNotification({ id: 12, body: 'Big day, {first_name}!' }, 'Ana Ruiz', 'December Finisher'), {
      title: 'December Finisher', body: 'Big day, Ana!', url: '/', tag: 'message-12',
    });
    assert.deepEqual(messageNotification({ id: 13, body: 'Halfway! {top_3}' }, 'Ana Ruiz', 'December Finisher', STANDINGS), {
      title: 'December Finisher', body: `Halfway!\n${STANDINGS}`, url: '/#board', tag: 'message-13',
    });
  });

  test('the test notification names the earliest reminder, or nothing when there is none', () => {
    assert.deepEqual(testNotification('December Finisher', ['19:00', '20:30']), {
      title: 'December Finisher',
      body: "Notifications are on. You'll get a reminder at 7:00 PM on days you haven't checked in.",
      url: '/',
      tag: 'test',
    });
    assert.equal(testNotification('T', ['05:15']).body, "Notifications are on. You'll get a reminder at 5:15 AM on days you haven't checked in.");
    assert.equal(testNotification('T', []).body, 'Notifications are on.');
  });
});

describe('the largest notification {top_3} can make', () => {
  // A stored text puts at most 4 bytes per character into the payload's JSON: control
  // characters are refused everywhere, and '"' and '\' take 2. So the worst case is
  // every character 4 bytes long: a 60-character title, 30-character names (each one
  // word, so the first name is all 30), the largest score a challenge can reach and far
  // more members than it will ever have, all tied for third.
  const wide = (seed, length) => Array.from({ length }, (_, index) => String.fromCodePoint(0x1d400 + seed * 40 + index)).join('');
  const users = Array.from({ length: 10_000 }, (_, index) => ({
    id: index + 1, name: wide(index % 20, 30), points: 999_999_999 - Math.min(index, 2), days: 62,
  }));
  const title = wide(30, 60);

  test('the standings themselves', () => {
    const standings = topThreeText(users);
    const lines = standings.split('\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[3], '+9997 more tied with 999999997 points');
    assert.ok(lines.slice(0, 3).every((line) => [...line].length === 1 + 1 + 30 + 1 + '999999999 points'.length));
  });

  test('with 160 characters of text around them still fits one push, and reads back whole', async () => {
    const standings = topThreeText(users);
    // {first_name} brings 120 bytes for 12 characters, more than any other text: as many as fit.
    let template = TOP_3;
    while ([...template].length + FIRST_NAME.length <= 160) template += FIRST_NAME;
    while ([...template].length < 160) template += '🔥';
    assert.equal(cleanPushMessage(template), template, 'a message the organizer can save');
    const notification = messageNotification({ id: 999_999_999, body: template }, wide(31, 30), title, standings);
    const plaintext = new TextEncoder().encode(JSON.stringify(notification));
    assert.ok(plaintext.length <= MAX_PLAINTEXT_BYTES, `${plaintext.length} bytes`);
    assert.ok(plaintext.length < 2400, `${plaintext.length} bytes: room to spare`);

    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    const body = await encryptPayload(plaintext, { p256dh: new Uint8Array(ecdh.getPublicKey()), auth: new Uint8Array(auth) });
    const read = JSON.parse(decryptPushMessage(body, { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey(), auth }).toString('utf8'));
    assert.deepEqual(read, notification);
    assert.ok(read.body.startsWith(`${standings}\n`));
  });
});
