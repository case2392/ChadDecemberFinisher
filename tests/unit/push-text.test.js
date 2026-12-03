// What a notification says: the organizer's text with {first_name} filled in, and the
// small JSON the service worker shows.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_PUSH_SCHEDULE } from '../../src/defaults.js';
import {
  FIRST_NAME, automaticNotification, firstName, messageNotification, personalize, testNotification,
} from '../../src/lib/push-text.js';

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

describe('the notifications', () => {
  const schedule = { id: 4, message: DEFAULT_PUSH_SCHEDULE.message, audience: 'not_checked_in' };

  test('an automatic reminder opens the check-in and replaces an earlier one of its kind', () => {
    assert.deepEqual(automaticNotification(schedule, 'Sam Lee', 'December Finisher'), {
      title: 'December Finisher',
      body: "Sam, you haven't checked in today. Tap to log your activities.",
      url: '/#today',
      tag: 'auto-4',
    });
    assert.equal(automaticNotification({ ...schedule, audience: 'everyone' }, 'Sam', 'T').url, '/');
  });

  test('a one-time message opens the home page', () => {
    assert.deepEqual(messageNotification({ id: 12, body: 'Big day, {first_name}!' }, 'Ana Ruiz', 'December Finisher'), {
      title: 'December Finisher', body: 'Big day, Ana!', url: '/', tag: 'message-12',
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
