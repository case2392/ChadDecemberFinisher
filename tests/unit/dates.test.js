import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addDays, buildWeeks, canonicalTimeZone, computePhase, dateInZone, describeDate, diffDays, editableDates,
  isAdminEditable, isChallengeDay, isValidDate, listDates, startOfDayInZone, weekIndexOf,
} from '../../src/lib/dates.js';

const DECEMBER = { start_date: '2026-12-01', end_date: '2026-12-31', timezone: 'America/Chicago', grace_days: 1 };
const at = (iso) => Date.parse(iso);
const startIso = (date, zone) => new Date(startOfDayInZone(date, zone)).toISOString();

describe('calendar dates', () => {
  test('isValidDate accepts real dates only', () => {
    assert.equal(isValidDate('2026-12-01'), true);
    assert.equal(isValidDate('2028-02-29'), true);
    assert.equal(isValidDate('2026-02-29'), false);
    assert.equal(isValidDate('2026-13-01'), false);
    assert.equal(isValidDate('2026-12-32'), false);
    assert.equal(isValidDate('2026-1-5'), false);
    assert.equal(isValidDate('12/01/2026'), false);
    assert.equal(isValidDate('2026-12-01T00:00:00Z'), false);
    assert.equal(isValidDate(20261201), false);
    assert.equal(isValidDate(null), false);
  });

  test('addDays crosses month, year and leap-day boundaries', () => {
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2026-12-01', -1), '2026-11-30');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-02-28', 1), '2026-03-01');
    assert.equal(addDays('2026-12-10', 0), '2026-12-10');
  });

  test('diffDays counts whole days in either direction', () => {
    assert.equal(diffDays('2026-12-31', '2026-12-01'), 30);
    assert.equal(diffDays('2026-12-01', '2026-12-31'), -30);
    assert.equal(diffDays('2027-01-01', '2026-12-31'), 1);
    // A span containing a daylight-saving change is still counted in calendar days.
    assert.equal(diffDays('2026-03-09', '2026-03-07'), 2);
  });

  test('listDates is inclusive and ascending', () => {
    assert.deepEqual(listDates('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    assert.deepEqual(listDates('2026-12-05', '2026-12-05'), ['2026-12-05']);
    assert.deepEqual(listDates('2026-12-05', '2026-12-04'), []);
  });

  test('describeDate writes a date for a sentence', () => {
    assert.equal(describeDate('2026-12-01'), 'December 1');
    assert.equal(describeDate('2027-01-15'), 'January 15');
  });
});

describe('time zones', () => {
  test('dateInZone: a zone behind UTC rolls over hours after UTC does', () => {
    assert.equal(dateInZone(at('2026-12-03T05:59:59Z'), 'America/Chicago'), '2026-12-02');
    assert.equal(dateInZone(at('2026-12-03T06:00:00Z'), 'America/Chicago'), '2026-12-03');
  });

  test('dateInZone: a zone ahead of UTC is already on the next day', () => {
    assert.equal(dateInZone(at('2026-12-02T14:59:59Z'), 'Asia/Tokyo'), '2026-12-02');
    assert.equal(dateInZone(at('2026-12-02T15:00:00Z'), 'Asia/Tokyo'), '2026-12-03');
    assert.equal(dateInZone(at('2026-12-31T11:00:00Z'), 'Pacific/Auckland'), '2027-01-01');
  });

  test('startOfDayInZone: standard time, behind and ahead of UTC', () => {
    assert.equal(startIso('2026-12-01', 'America/Chicago'), '2026-12-01T06:00:00.000Z');
    assert.equal(startIso('2026-12-01', 'UTC'), '2026-12-01T00:00:00.000Z');
    assert.equal(startIso('2026-12-01', 'Asia/Tokyo'), '2026-11-30T15:00:00.000Z');
    assert.equal(startIso('2026-12-01', 'Asia/Kolkata'), '2026-11-30T18:30:00.000Z');
    assert.equal(startIso('2026-12-01', 'Pacific/Kiritimati'), '2026-11-30T10:00:00.000Z');
    assert.equal(startIso('2026-12-01', 'Etc/GMT+12'), '2026-12-01T12:00:00.000Z');
  });

  test('startOfDayInZone: daylight saving shifts the instant (southern summer)', () => {
    assert.equal(startIso('2026-12-01', 'Australia/Sydney'), '2026-11-30T13:00:00.000Z');
    assert.equal(startIso('2026-07-01', 'Australia/Sydney'), '2026-06-30T14:00:00.000Z');
  });

  test('startOfDayInZone: days around the US clock changes are 23 and 25 hours long', () => {
    const springForward = startOfDayInZone('2026-03-08', 'America/Chicago');
    const dayAfterSpring = startOfDayInZone('2026-03-09', 'America/Chicago');
    assert.equal(new Date(springForward).toISOString(), '2026-03-08T06:00:00.000Z');
    assert.equal(new Date(dayAfterSpring).toISOString(), '2026-03-09T05:00:00.000Z');
    assert.equal((dayAfterSpring - springForward) / 3_600_000, 23);

    const fallBack = startOfDayInZone('2026-11-01', 'America/Chicago');
    const dayAfterFall = startOfDayInZone('2026-11-02', 'America/Chicago');
    assert.equal(new Date(fallBack).toISOString(), '2026-11-01T05:00:00.000Z');
    assert.equal((dayAfterFall - fallBack) / 3_600_000, 25);
  });

  test('startOfDayInZone: when the clocks skip midnight the day starts at 01:00 local', () => {
    // Egypt and Chile both move the clocks forward at 00:00, so that local time never happens.
    assert.equal(startIso('2026-04-24', 'Africa/Cairo'), '2026-04-23T22:00:00.000Z');
    assert.equal(startIso('2026-09-06', 'America/Santiago'), '2026-09-06T04:00:00.000Z');
  });

  test('startOfDayInZone: when midnight happens twice the first one starts the day', () => {
    // Cuba turns 01:00 back to 00:00, so 00:00 occurs at 04:00Z and again at 05:00Z.
    assert.equal(startIso('2026-11-01', 'America/Havana'), '2026-11-01T04:00:00.000Z');
  });

  test('startOfDayInZone agrees with dateInZone on both sides of the boundary', () => {
    for (const zone of ['America/Chicago', 'Asia/Tokyo', 'Europe/London', 'Pacific/Auckland', 'America/St_Johns']) {
      for (const date of ['2026-03-08', '2026-03-29', '2026-10-25', '2026-12-01', '2027-01-01']) {
        const start = startOfDayInZone(date, zone);
        assert.equal(dateInZone(start, zone), date, `${zone} ${date} at start`);
        assert.equal(dateInZone(start - 1, zone), addDays(date, -1), `${zone} ${date} just before`);
      }
    }
  });

  test('canonicalTimeZone normalises real zones and rejects everything else', () => {
    assert.equal(canonicalTimeZone('America/Chicago'), 'America/Chicago');
    assert.equal(canonicalTimeZone('america/chicago'), 'America/Chicago');
    assert.equal(canonicalTimeZone('Europe/London'), 'Europe/London');
    assert.equal(canonicalTimeZone('Mars/Olympus_Mons'), null);
    assert.equal(canonicalTimeZone('+05:00'), null);
    assert.equal(canonicalTimeZone(''), null);
    assert.equal(canonicalTimeZone(undefined), null);
    assert.equal(canonicalTimeZone(5), null);
  });
});

describe('challenge weeks', () => {
  test('December splits into four full weeks and a three-day week', () => {
    assert.deepEqual(buildWeeks('2026-12-01', '2026-12-31'), [
      { index: 0, start: '2026-12-01', end: '2026-12-07' },
      { index: 1, start: '2026-12-08', end: '2026-12-14' },
      { index: 2, start: '2026-12-15', end: '2026-12-21' },
      { index: 3, start: '2026-12-22', end: '2026-12-28' },
      { index: 4, start: '2026-12-29', end: '2026-12-31' },
    ]);
  });

  test('weeks are counted from the start date, not from Monday', () => {
    assert.deepEqual(buildWeeks('2026-12-03', '2026-12-12'), [
      { index: 0, start: '2026-12-03', end: '2026-12-09' },
      { index: 1, start: '2026-12-10', end: '2026-12-12' },
    ]);
  });

  test('an exact multiple of seven has no short week; a one-day challenge has one week', () => {
    assert.equal(buildWeeks('2026-12-01', '2026-12-28').length, 4);
    assert.deepEqual(buildWeeks('2026-12-01', '2026-12-28').at(-1), { index: 3, start: '2026-12-22', end: '2026-12-28' });
    assert.deepEqual(buildWeeks('2026-12-01', '2026-12-01'), [{ index: 0, start: '2026-12-01', end: '2026-12-01' }]);
    assert.deepEqual(buildWeeks('2026-12-01', '2026-12-08').at(-1), { index: 1, start: '2026-12-08', end: '2026-12-08' });
  });

  test('weekIndexOf changes exactly on the eighth day', () => {
    assert.equal(weekIndexOf('2026-12-01', '2026-12-01'), 0);
    assert.equal(weekIndexOf('2026-12-07', '2026-12-01'), 0);
    assert.equal(weekIndexOf('2026-12-08', '2026-12-01'), 1);
    assert.equal(weekIndexOf('2026-12-28', '2026-12-01'), 3);
    assert.equal(weekIndexOf('2026-12-29', '2026-12-01'), 4);
    assert.equal(weekIndexOf('2026-12-31', '2026-12-01'), 4);
    assert.equal(weekIndexOf('2026-11-30', '2026-12-01'), -1);
  });
});

describe('editable window', () => {
  const window = (today, overrides = {}) => editableDates({ ...DECEMBER, ...overrides }, today);

  test('today and yesterday with the default grace of one day', () => {
    assert.deepEqual(window('2026-12-10'), ['2026-12-09', '2026-12-10']);
  });

  test('never reaches back before the first day', () => {
    assert.deepEqual(window('2026-12-01'), ['2026-12-01']);
    assert.deepEqual(window('2026-12-02', { grace_days: 5 }), ['2026-12-01', '2026-12-02']);
  });

  test('empty before the challenge starts', () => {
    assert.deepEqual(window('2026-11-30'), []);
    assert.deepEqual(window('2026-11-30', { grace_days: 7 }), []);
  });

  test('the last day can still be logged during the grace period after the end', () => {
    assert.deepEqual(window('2026-12-31'), ['2026-12-30', '2026-12-31']);
    assert.deepEqual(window('2027-01-01'), ['2026-12-31']);
    assert.deepEqual(window('2027-01-02'), []);
    assert.deepEqual(window('2027-01-02', { grace_days: 3 }), ['2026-12-30', '2026-12-31']);
  });

  test('grace of zero means today only; a longer grace widens the window', () => {
    assert.deepEqual(window('2026-12-10', { grace_days: 0 }), ['2026-12-10']);
    assert.deepEqual(window('2027-01-01', { grace_days: 0 }), []);
    assert.deepEqual(window('2026-12-10', { grace_days: 3 }), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  });

  test('admins may edit any challenge day up to today', () => {
    assert.equal(isAdminEditable('2026-12-01', DECEMBER, '2026-12-20'), true);
    assert.equal(isAdminEditable('2026-12-20', DECEMBER, '2026-12-20'), true);
    assert.equal(isAdminEditable('2026-12-21', DECEMBER, '2026-12-20'), false);
    assert.equal(isAdminEditable('2026-11-30', DECEMBER, '2026-12-20'), false);
    assert.equal(isAdminEditable('2026-12-31', DECEMBER, '2027-02-01'), true);
    assert.equal(isAdminEditable('2027-01-01', DECEMBER, '2027-02-01'), false);
  });

  test('isChallengeDay is inclusive of both ends', () => {
    assert.equal(isChallengeDay('2026-12-01', DECEMBER), true);
    assert.equal(isChallengeDay('2026-12-31', DECEMBER), true);
    assert.equal(isChallengeDay('2026-11-30', DECEMBER), false);
    assert.equal(isChallengeDay('2027-01-01', DECEMBER), false);
  });
});

describe('phase', () => {
  test('before the start', () => {
    const phase = computePhase(DECEMBER, at('2026-11-30T18:00:00Z'));
    assert.equal(phase.status, 'before');
    assert.equal(phase.today, '2026-11-30');
    assert.equal(phase.day_number, 0);
    assert.equal(phase.total_days, 31);
    assert.equal(phase.week_index, 0);
    assert.deepEqual(phase.editable_dates, []);
    assert.equal(phase.starts_at, '2026-12-01T06:00:00.000Z');
    assert.equal(phase.ends_at, '2027-01-01T06:00:00.000Z');
  });

  test('the challenge begins at local midnight, not UTC midnight', () => {
    assert.equal(computePhase(DECEMBER, at('2026-12-01T05:59:59Z')).status, 'before');
    const first = computePhase(DECEMBER, at('2026-12-01T06:00:00Z'));
    assert.equal(first.status, 'live');
    assert.equal(first.day_number, 1);
    assert.deepEqual(first.editable_dates, ['2026-12-01']);
  });

  test('live: day number, week index and editable dates', () => {
    const phase = computePhase(DECEMBER, at('2026-12-10T18:00:00Z'));
    assert.equal(phase.status, 'live');
    assert.equal(phase.today, '2026-12-10');
    assert.equal(phase.day_number, 10);
    assert.equal(phase.week_index, 1);
    assert.equal(phase.weeks.length, 5);
    assert.deepEqual(phase.editable_dates, ['2026-12-09', '2026-12-10']);
  });

  test('the last day is still live until local midnight', () => {
    const lastMoment = computePhase(DECEMBER, at('2027-01-01T05:59:59Z'));
    assert.equal(lastMoment.status, 'live');
    assert.equal(lastMoment.day_number, 31);
    assert.equal(lastMoment.week_index, 4);
  });

  test('after the end: clamped numbers, grace day still editable', () => {
    const graceDay = computePhase(DECEMBER, at('2027-01-01T18:00:00Z'));
    assert.equal(graceDay.status, 'after');
    assert.equal(graceDay.day_number, 31);
    assert.equal(graceDay.week_index, 4);
    assert.deepEqual(graceDay.editable_dates, ['2026-12-31']);

    const later = computePhase(DECEMBER, at('2027-02-15T18:00:00Z'));
    assert.equal(later.status, 'after');
    assert.equal(later.day_number, 31);
    assert.deepEqual(later.editable_dates, []);
  });

  test('a challenge zone ahead of UTC is a day ahead at the same instant', () => {
    const tokyo = { ...DECEMBER, timezone: 'Asia/Tokyo' };
    const instant = at('2026-12-09T16:00:00Z');
    assert.equal(computePhase(DECEMBER, instant).today, '2026-12-09');
    const phase = computePhase(tokyo, instant);
    assert.equal(phase.today, '2026-12-10');
    assert.equal(phase.day_number, 10);
    assert.equal(phase.starts_at, '2026-11-30T15:00:00.000Z');
    assert.equal(phase.ends_at, '2026-12-31T15:00:00.000Z');
  });

  test('starts_at and ends_at follow daylight saving within the challenge', () => {
    const march = { start_date: '2026-03-01', end_date: '2026-03-31', timezone: 'America/Chicago', grace_days: 1 };
    const phase = computePhase(march, at('2026-03-15T12:00:00Z'));
    assert.equal(phase.starts_at, '2026-03-01T06:00:00.000Z');
    assert.equal(phase.ends_at, '2026-04-01T05:00:00.000Z');
  });
});
