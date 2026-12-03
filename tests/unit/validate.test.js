import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_SETTINGS } from '../../src/defaults.js';
import {
  PUSH_AUDIENCES, ValidationError, cleanActivityLabel, cleanActivityPoints, cleanAdminPassword, cleanAudience, cleanBoolean,
  cleanEmail, cleanGoal, cleanJoinCode, cleanName, cleanPin, cleanPushMessage, cleanReminderTime, cleanSettingsPatch,
  cleanTier, emailKey, joinCodesMatch, nameKey, parseIdList, requireKnownFields,
} from '../../src/lib/validate.js';

/** Asserts a ValidationError for `field` whose message is a full sentence a person could read. */
function assertInvalid(run, field) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof ValidationError, `expected a ValidationError, got ${error}`);
    assert.equal(error.field, field);
    assert.match(error.message, /^[A-Z"].*[.!]$/s);
    return true;
  });
}

describe('names', () => {
  test('trims and collapses inner whitespace', () => {
    assert.equal(cleanName('  Sam   Lee \t'), 'Sam Lee');
    assert.equal(cleanName('Jo\nAnn'), 'Jo Ann');
  });

  test('must be 2 to 30 characters after tidying', () => {
    assert.equal(cleanName('Al'), 'Al');
    assert.equal(cleanName('x'.repeat(30)), 'x'.repeat(30));
    assertInvalid(() => cleanName('A'), 'name');
    assertInvalid(() => cleanName(' A  '), 'name');
    assertInvalid(() => cleanName('x'.repeat(31)), 'name');
    assertInvalid(() => cleanName(''), 'name');
    assertInvalid(() => cleanName(undefined), 'name');
    assertInvalid(() => cleanName(42), 'name');
  });

  test('counts characters, not bytes, so accents and emoji are fine', () => {
    assert.equal(cleanName('Zoë'), 'Zoë');
    assert.equal(cleanName('李雷'), '李雷');
    assert.equal(cleanName('🔥'.repeat(30)), '🔥'.repeat(30));
  });

  test('rejects control characters and drops invisible marks', () => {
    assertInvalid(() => cleanName('Sam\u0000Lee'), 'name');
    assertInvalid(() => cleanName('Sam\u001bLee'), 'name');
    assert.equal(cleanName('Sam\u200B Lee\u202E'), 'Sam Lee');
  });

  test('nameKey makes names that differ only by case the same', () => {
    assert.equal(nameKey('Sam Lee'), 'sam lee');
    assert.equal(nameKey(cleanName('  SAM   lee ')), nameKey(cleanName('sam Lee')));
    // Composed and decomposed accents are the same name.
    assert.equal(nameKey(cleanName('Zoë')), nameKey(cleanName('Zoë')));
  });
});

describe('PINs', () => {
  test('4 to 8 digits, as text', () => {
    assert.equal(cleanPin('0421'), '0421');
    assert.equal(cleanPin('12345678'), '12345678');
    assertInvalid(() => cleanPin('123'), 'pin');
    assertInvalid(() => cleanPin('123456789'), 'pin');
    assertInvalid(() => cleanPin('12a4'), 'pin');
    assertInvalid(() => cleanPin(' 1234'), 'pin');
    assertInvalid(() => cleanPin(''), 'pin');
    assertInvalid(() => cleanPin(undefined), 'pin');
  });

  test('a number is refused because leading zeros would be lost', () => {
    assertInvalid(() => cleanPin(1234), 'pin');
  });

  test('uses the given field and label', () => {
    assert.throws(() => cleanPin('1', 'new_pin', 'new PIN'), { field: 'new_pin', message: 'The new PIN must be 4 to 8 digits.' });
  });
});

describe('goal, email and join code', () => {
  test('goal is optional, one line, at most 140 characters', () => {
    assert.equal(cleanGoal(undefined), '');
    assert.equal(cleanGoal(null), '');
    assert.equal(cleanGoal('  Run a\n sub-25 5k '), 'Run a sub-25 5k');
    assert.equal(cleanGoal('g'.repeat(140)).length, 140);
    assertInvalid(() => cleanGoal('g'.repeat(141)), 'goal');
    assertInvalid(() => cleanGoal(7), 'goal');
  });

  test('email is required and tidied; its key ignores capital letters', () => {
    assert.equal(cleanEmail(' Sam@Example.com '), 'Sam@Example.com');
    assert.equal(emailKey(cleanEmail(' Sam@Example.com ')), 'sam@example.com');
    assert.equal(emailKey('SAM@EXAMPLE.COM'), emailKey('sam@example.com'));
    for (const missing of [undefined, null, '', '   ']) assertInvalid(() => cleanEmail(missing), 'email');
  });

  test('email must look like an email and fit in 120 characters', () => {
    for (const bad of ['sam', 'sam@', '@example.com', 'sam@example', 'sam lee@example.com', 'a@b@c.com']) {
      assertInvalid(() => cleanEmail(bad), 'email');
    }
    assertInvalid(() => cleanEmail(`${'a'.repeat(120)}@example.com`), 'email');
    assertInvalid(() => cleanEmail(5), 'email');
  });

  test('join codes ignore case and surrounding spaces', () => {
    assert.equal(cleanJoinCode(undefined), '');
    assert.equal(cleanJoinCode('  Finish26 '), 'Finish26');
    assertInvalid(() => cleanJoinCode(1234), 'join_code');
    assert.equal(joinCodesMatch(' finish26', 'FINISH26 '), true);
    assert.equal(joinCodesMatch('finish27', 'FINISH26'), false);
    assert.equal(joinCodesMatch('', 'FINISH26'), false);
  });
});

describe('activities', () => {
  test('tier must be one of the three', () => {
    assert.equal(cleanTier('weekly'), 'weekly');
    assertInvalid(() => cleanTier('yearly'), 'tier');
    assertInvalid(() => cleanTier(undefined), 'tier');
  });

  test('label is 2 to 90 characters, tidied', () => {
    assert.equal(cleanActivityLabel('  Sauna   session '), 'Sauna session');
    assert.equal(cleanActivityLabel('l'.repeat(90)).length, 90);
    assertInvalid(() => cleanActivityLabel('x'), 'label');
    assertInvalid(() => cleanActivityLabel('l'.repeat(91)), 'label');
    assertInvalid(() => cleanActivityLabel(undefined), 'label');
  });

  test('points are whole numbers from 0 to 100', () => {
    assert.equal(cleanActivityPoints(0), 0);
    assert.equal(cleanActivityPoints(100), 100);
    assert.equal(cleanActivityPoints('7'), 7);
    for (const bad of [-1, 101, 1.5, 'lots', null, undefined, true, NaN]) {
      assertInvalid(() => cleanActivityPoints(bad), 'points');
    }
  });

  test('parseIdList keeps the given order and rejects non-ids', () => {
    assert.deepEqual(parseIdList([3, '1', 2], 'ids'), [3, 1, 2]);
    assertInvalid(() => parseIdList('1,2', 'ids'), 'ids');
    assertInvalid(() => parseIdList([1, 'two'], 'ids'), 'ids');
    assertInvalid(() => parseIdList([0], 'ids'), 'ids');
  });
});

describe('automatic notifications and messages', () => {
  test('the time is HH:MM from 05:00 to 23:00, in steps of 15 minutes', () => {
    for (const time of ['05:00', '05:15', '07:30', '12:45', '19:00', '22:45', '23:00']) assert.equal(cleanReminderTime(time), time);
    for (const time of ['04:45', '23:15', '23:59', '00:00', '19:05', '19:10', '7:00', '19:00:00', '1900', 1900, '', null, undefined, '24:00']) {
      assertInvalid(() => cleanReminderTime(time), 'time');
    }
  });

  test('the message is one tidy line of 1 to 160 characters', () => {
    assert.equal(cleanPushMessage('  Keep   going,\n{first_name}! '), 'Keep going, {first_name}!');
    assert.equal(cleanPushMessage('x'.repeat(160)), 'x'.repeat(160));
    assert.equal(cleanPushMessage('🔥'.repeat(160)), '🔥'.repeat(160), 'characters, not bytes');
    for (const value of ['x'.repeat(161), '', '   ', null, undefined, 42, 'Bell\u0007']) assertInvalid(() => cleanPushMessage(value), 'message');
  });

  test('the audience is one of the two', () => {
    assert.deepEqual(PUSH_AUDIENCES, ['not_checked_in', 'everyone']);
    for (const audience of PUSH_AUDIENCES) assert.equal(cleanAudience(audience), audience);
    for (const value of ['Everyone', 'all', '', null, undefined]) assertInvalid(() => cleanAudience(value), 'audience');
  });
});

describe('request fields', () => {
  test('unknown fields are named in the error', () => {
    requireKnownFields({ name: 'x', pin: 'y' }, ['name', 'pin', 'goal']);
    assert.throws(() => requireKnownFields({ name: 'x', pinn: 'y' }, ['name', 'pin']), { field: 'pinn' });
  });

  test('booleans must be real booleans', () => {
    assert.equal(cleanBoolean(true, 'archived', 'Archived'), true);
    assert.equal(cleanBoolean(false, 'archived', 'Archived'), false);
    assertInvalid(() => cleanBoolean('true', 'archived', 'Archived'), 'archived');
    assertInvalid(() => cleanBoolean(1, 'archived', 'Archived'), 'archived');
  });

  test('admin passwords need at least 10 characters', () => {
    assert.equal(cleanAdminPassword('correct horse'), 'correct horse');
    assertInvalid(() => cleanAdminPassword('too short'), 'new_password');
    assertInvalid(() => cleanAdminPassword(undefined), 'new_password');
    assertInvalid(() => cleanAdminPassword('p'.repeat(201)), 'new_password');
  });
});

describe('settings', () => {
  const patch = (changes) => cleanSettingsPatch(changes, DEFAULT_SETTINGS);

  test('returns only the keys that were sent, cleaned', () => {
    assert.deepEqual(patch({ title: '  Winter   Finisher ', grace_days: 2 }), { title: 'Winter Finisher', grace_days: 2 });
    assert.deepEqual(patch({}), {});
  });

  test('every editable key accepts a sensible value', () => {
    const all = {
      title: 'T', subtitle: '2027', eyebrow: 'Team', tagline: 'Go', why_text: 'Because.',
      start_date: '2026-12-01', end_date: '2026-12-31', kickoff_time: '06:30', checkin_open_time: '05:00',
      timezone: 'Europe/London',
      grace_days: 0, registration_open: false, join_code: 'abc', announcement: 'Hi', max_participants: 25,
      prize_1: 'A hoodie', prize_2: 'A ticket', prize_3: '',
    };
    assert.deepEqual(patch(all), all);
    // Nothing the organizer can edit is missing from the list above.
    const editable = Object.keys(DEFAULT_SETTINGS).filter((key) => key !== 'admin_password_hash');
    assert.deepEqual(Object.keys(all).sort(), editable.sort());
  });

  test('the kickoff time and the check-in opening time are 24-hour HH:MM times', () => {
    for (const key of ['kickoff_time', 'checkin_open_time']) {
      assert.equal(patch({ [key]: '00:00' })[key], '00:00');
      assert.equal(patch({ [key]: '23:59' })[key], '23:59');
      for (const bad of ['3:00 PM', '24:00', '15:60', '9:00', '1500', '', null, 15]) {
        assertInvalid(() => patch({ [key]: bad }), key);
      }
    }
  });

  test('check-ins may open before, at or after the kickoff', () => {
    for (const time of ['08:00', '15:00', '19:30']) {
      assert.equal(patch({ kickoff_time: '15:00', checkin_open_time: time }).checkin_open_time, time);
    }
  });

  test('the eyebrow may be emptied to hide it', () => {
    assert.equal(patch({ eyebrow: '  ' }).eyebrow, '');
    assertInvalid(() => patch({ eyebrow: 'e'.repeat(61) }), 'eyebrow');
  });

  test('each prize is one tidy line of at most 80 characters, and may be left empty to hide it', () => {
    for (const key of ['prize_1', 'prize_2', 'prize_3']) {
      assert.equal(patch({ [key]: '  A   signed \t jersey \n' })[key], 'A signed jersey');
      assert.equal(patch({ [key]: '' })[key], '');
      assert.equal(patch({ [key]: ' \n ' })[key], '');
      assert.equal(patch({ [key]: 'p'.repeat(80) })[key], 'p'.repeat(80));
      assert.equal(patch({ [key]: `${'p'.repeat(40)}   ${'q'.repeat(39)}` })[key].length, 80, 'counted after tidying');
      assertInvalid(() => patch({ [key]: 'p'.repeat(81) }), key);
      for (const code of [0, 7, 27, 127]) {
        assertInvalid(() => patch({ [key]: `Bad${String.fromCharCode(code)}prize` }), key);
      }
      for (const notText of [5, null, ['A hoodie'], { text: 'A hoodie' }]) assertInvalid(() => patch({ [key]: notText }), key);
    }
    assert.match(
      (() => { try { patch({ prize_2: 'p'.repeat(81) }); } catch (error) { return error.message; } return ''; })(),
      /2nd place.*at most 80 characters/,
    );
  });

  test('why_text keeps paragraphs but tidies the spacing', () => {
    assert.equal(patch({ why_text: ' One  line.\r\n\r\n\r\n\r\nNext\tpara. \n' }).why_text, 'One line.\n\nNext para.');
  });

  test('join_code_required is accepted and ignored so the overview can be sent back unchanged', () => {
    assert.deepEqual(patch({ join_code_required: true, join_code: 'x' }), { join_code: 'x' });
  });

  test('unknown and private keys are refused', () => {
    assertInvalid(() => patch({ titel: 'x' }), 'titel');
    assertInvalid(() => patch({ admin_password_hash: null }), 'admin_password_hash');
    assertInvalid(() => patch({ schema_version: 2 }), 'schema_version');
    assertInvalid(() => patch({ host_name: 'Chad' }), 'host_name');
  });

  test('names every object carries, such as toString, are not settings either', () => {
    for (const key of ['toString', 'constructor', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
      assertInvalid(() => patch({ [key]: 'x' }), key);
    }
  });

  test('text limits', () => {
    assertInvalid(() => patch({ title: '   ' }), 'title');
    assertInvalid(() => patch({ title: 't'.repeat(61) }), 'title');
    assertInvalid(() => patch({ tagline: 't'.repeat(141) }), 'tagline');
    assertInvalid(() => patch({ announcement: 5 }), 'announcement');
    assert.equal(patch({ announcement: '' }).announcement, '');
  });

  test('dates must be real and in order, at most 62 days', () => {
    assertInvalid(() => patch({ start_date: '2026-02-30' }), 'start_date');
    assertInvalid(() => patch({ end_date: 'soon' }), 'end_date');
    assertInvalid(() => patch({ end_date: '2026-11-30' }), 'end_date');
    assertInvalid(() => patch({ start_date: '2027-01-01' }), 'end_date');
    assert.deepEqual(patch({ start_date: '2026-12-31' }), { start_date: '2026-12-31' });
    assert.deepEqual(patch({ start_date: '2026-11-01', end_date: '2027-01-01' }), { start_date: '2026-11-01', end_date: '2027-01-01' });
    assertInvalid(() => patch({ start_date: '2026-11-01', end_date: '2027-01-02' }), 'end_date');
  });

  test('timezone must be a real place-based zone and is stored in canonical form', () => {
    assert.equal(patch({ timezone: 'asia/tokyo' }).timezone, 'Asia/Tokyo');
    assertInvalid(() => patch({ timezone: 'Central Time' }), 'timezone');
    assertInvalid(() => patch({ timezone: '-06:00' }), 'timezone');
    assertInvalid(() => patch({ timezone: 6 }), 'timezone');
  });

  test('numbers and booleans are range- and type-checked', () => {
    assertInvalid(() => patch({ grace_days: 8 }), 'grace_days');
    assertInvalid(() => patch({ grace_days: -1 }), 'grace_days');
    assertInvalid(() => patch({ grace_days: 1.5 }), 'grace_days');
    assert.equal(patch({ grace_days: '3' }).grace_days, 3);
    assertInvalid(() => patch({ max_participants: 0 }), 'max_participants');
    assertInvalid(() => patch({ registration_open: 'yes' }), 'registration_open');
  });
});
