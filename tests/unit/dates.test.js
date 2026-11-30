import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addDays, buildWeeks, canonicalTimeZone, checkinsOpenInstant, computePhase, dateInZone, describeCheckinOpening,
  describeDate, describeTime, diffDays, editableDates, instantInZone, isAdminEditable, isChallengeDay, isValidDate,
  isValidTime, kickoffInstant, listDates, startOfDayInZone, timeZoneLabel, weekIndexOf,
} from '../../src/lib/dates.js';

const DECEMBER = {
  start_date: '2026-12-01', end_date: '2026-12-31', kickoff_time: '15:00', checkin_open_time: '08:00',
  timezone: 'America/Chicago', grace_days: 1,
};
const at = (iso) => Date.parse(iso);
const startIso = (date, zone) => new Date(startOfDayInZone(date, zone)).toISOString();
const instantIso = (date, time, zone) => new Date(instantInZone(date, time, zone)).toISOString();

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

  test('isValidTime accepts 24-hour HH:MM only', () => {
    for (const good of ['00:00', '09:05', '15:00', '23:59']) assert.equal(isValidTime(good), true, good);
    for (const bad of ['24:00', '15:60', '9:00', '15:0', '3:00 PM', '15:00:00', '', null, 1500]) {
      assert.equal(isValidTime(bad), false, String(bad));
    }
  });

  test('describeTime writes a 12-hour time for a sentence', () => {
    assert.equal(describeTime('15:00'), '3:00 PM');
    assert.equal(describeTime('00:05'), '12:05 AM');
    assert.equal(describeTime('12:00'), '12:00 PM');
    assert.equal(describeTime('09:30'), '9:30 AM');
    assert.equal(describeTime('23:59'), '11:59 PM');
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

  test('instantInZone: a wall-clock time in standard time, behind and ahead of UTC', () => {
    assert.equal(instantIso('2026-12-01', '15:00', 'America/Chicago'), '2026-12-01T21:00:00.000Z');
    assert.equal(instantIso('2026-12-01', '15:00', 'UTC'), '2026-12-01T15:00:00.000Z');
    assert.equal(instantIso('2026-12-01', '15:00', 'Asia/Tokyo'), '2026-12-01T06:00:00.000Z');
    assert.equal(instantIso('2026-12-01', '00:30', 'Pacific/Kiritimati'), '2026-11-30T10:30:00.000Z');
    assert.equal(instantIso('2026-12-01', '09:15', 'Asia/Kolkata'), '2026-12-01T03:45:00.000Z');
    assert.equal(instantIso('2026-12-01', '23:59', 'America/St_Johns'), '2026-12-02T03:29:00.000Z');
  });

  test('instantInZone: daylight saving shifts the instant', () => {
    assert.equal(instantIso('2026-07-01', '15:00', 'America/Chicago'), '2026-07-01T20:00:00.000Z');
    assert.equal(instantIso('2026-12-01', '15:00', 'Australia/Sydney'), '2026-12-01T04:00:00.000Z');
    assert.equal(instantIso('2026-07-01', '15:00', 'Australia/Sydney'), '2026-07-01T05:00:00.000Z');
  });

  test('instantInZone: the days next to a clock change use the right offset', () => {
    // US clocks go forward on Sunday 2026-03-08 and back on Sunday 2026-11-01.
    assert.equal(instantIso('2026-03-07', '15:00', 'America/Chicago'), '2026-03-07T21:00:00.000Z');
    assert.equal(instantIso('2026-03-08', '15:00', 'America/Chicago'), '2026-03-08T20:00:00.000Z');
    assert.equal(instantIso('2026-03-08', '01:59', 'America/Chicago'), '2026-03-08T07:59:00.000Z');
    assert.equal(instantIso('2026-10-31', '23:00', 'America/Chicago'), '2026-11-01T04:00:00.000Z');
    assert.equal(instantIso('2026-11-01', '15:00', 'America/Chicago'), '2026-11-01T21:00:00.000Z');
  });

  test('instantInZone: a time inside a spring-forward gap resolves to the first valid instant after it', () => {
    // 02:00–02:59 does not exist in Chicago on 2026-03-08: the clocks jump from 01:59 to 03:00.
    const afterGap = '2026-03-08T08:00:00.000Z';
    assert.equal(instantIso('2026-03-08', '02:00', 'America/Chicago'), afterGap);
    assert.equal(instantIso('2026-03-08', '02:30', 'America/Chicago'), afterGap);
    assert.equal(instantIso('2026-03-08', '02:59', 'America/Chicago'), afterGap);
    assert.equal(instantIso('2026-03-08', '03:00', 'America/Chicago'), afterGap);
    // London skips 01:00–01:59 on 2026-03-29; Lord Howe Island moves by only half an hour.
    assert.equal(instantIso('2026-03-29', '01:30', 'Europe/London'), '2026-03-29T01:00:00.000Z');
    assert.equal(instantIso('2026-10-04', '02:15', 'Australia/Lord_Howe'), '2026-10-03T15:30:00.000Z');
  });

  test('instantInZone: a time that happens twice when the clocks go back means the first time', () => {
    assert.equal(instantIso('2026-11-01', '01:30', 'America/Chicago'), '2026-11-01T06:30:00.000Z');
    assert.equal(instantIso('2026-10-25', '01:30', 'Europe/London'), '2026-10-25T00:30:00.000Z');
  });

  test('instantInZone round-trips through the zone for ordinary times', () => {
    for (const zone of ['America/Chicago', 'Asia/Tokyo', 'Europe/London', 'Pacific/Auckland', 'America/St_Johns']) {
      for (const date of ['2026-03-08', '2026-06-15', '2026-11-01', '2026-12-01']) {
        const noon = instantInZone(date, '12:00', zone);
        assert.equal(dateInZone(noon, zone), date, `${zone} ${date}`);
        assert.equal(noon - startOfDayInZone(date, zone) <= 13 * 3_600_000, true, `${zone} ${date} is within the day`);
      }
    }
  });

  test('timeZoneLabel gives the everyday name, or the zone id when there is none', () => {
    assert.equal(timeZoneLabel('America/Chicago'), 'Central Time');
    assert.equal(timeZoneLabel('America/New_York'), 'Eastern Time');
    assert.equal(timeZoneLabel('UTC'), 'UTC');
    assert.equal(timeZoneLabel('Etc/GMT+12'), 'Etc/GMT+12');
    assert.equal(timeZoneLabel('Not/A_Zone'), 'Not/A_Zone');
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

describe('kickoff', () => {
  test('is the kickoff time on the start date in the challenge zone', () => {
    assert.equal(new Date(kickoffInstant(DECEMBER)).toISOString(), '2026-12-01T21:00:00.000Z');
    assert.equal(new Date(kickoffInstant({ ...DECEMBER, kickoff_time: '00:00' })).toISOString(), '2026-12-01T06:00:00.000Z');
    assert.equal(new Date(kickoffInstant({ ...DECEMBER, timezone: 'Asia/Tokyo' })).toISOString(), '2026-12-01T06:00:00.000Z');
  });

  test('a kickoff inside a spring-forward gap happens when the clocks land', () => {
    const march = { ...DECEMBER, start_date: '2026-03-08', end_date: '2026-03-31', kickoff_time: '02:30' };
    assert.equal(new Date(kickoffInstant(march)).toISOString(), '2026-03-08T08:00:00.000Z');
    assert.equal(computePhase(march, at('2026-03-08T07:59:59Z')).status, 'before');
    assert.equal(computePhase(march, at('2026-03-08T08:00:00Z')).status, 'live');
  });

  test('says nothing about check-ins: they have their own opening time', () => {
    const early = { ...DECEMBER, kickoff_time: '06:00' };
    assert.equal(computePhase(early, at('2026-12-01T12:00:00Z')).status, 'live');
    assert.equal(computePhase(early, at('2026-12-01T12:00:00Z')).checkins_open, false);
  });
});

describe('check-in opening', () => {
  test('is the opening time on the start date in the challenge zone', () => {
    assert.equal(new Date(checkinsOpenInstant(DECEMBER)).toISOString(), '2026-12-01T14:00:00.000Z');
    assert.equal(new Date(checkinsOpenInstant({ ...DECEMBER, timezone: 'Asia/Tokyo' })).toISOString(), '2026-11-30T23:00:00.000Z');
    assert.equal(computePhase(DECEMBER, at('2026-12-10T18:00:00Z')).checkins_open_at, '2026-12-01T14:00:00.000Z');
  });

  test('describeCheckinOpening writes it for a sentence', () => {
    assert.equal(describeCheckinOpening(DECEMBER), 'December 1 at 8:00 AM Central Time');
    assert.equal(
      describeCheckinOpening({ ...DECEMBER, checkin_open_time: '09:30', timezone: 'UTC' }),
      'December 1 at 9:30 AM UTC',
    );
  });

  test('one minute before the opening nothing can be logged, although the start date is already day 1', () => {
    const phase = computePhase(DECEMBER, at('2026-12-01T13:59:00Z'));
    assert.equal(phase.checkins_open, false);
    assert.deepEqual(phase.editable_dates, []);
    assert.deepEqual([phase.status, phase.today, phase.day_number], ['before', '2026-12-01', 1]);
    assert.equal(computePhase(DECEMBER, at('2026-12-01T13:59:59.999Z')).checkins_open, false);
  });

  test('at the opening the first day can be logged, hours before the kickoff', () => {
    const phase = computePhase(DECEMBER, at('2026-12-01T14:00:00Z'));
    assert.equal(phase.checkins_open, true);
    assert.deepEqual(phase.editable_dates, ['2026-12-01']);
    assert.deepEqual([phase.status, phase.day_number], ['before', 1]);

    const justBeforeKickoff = computePhase(DECEMBER, at('2026-12-01T20:59:59Z'));
    assert.deepEqual([justBeforeKickoff.status, justBeforeKickoff.checkins_open], ['before', true]);
    assert.deepEqual(justBeforeKickoff.editable_dates, ['2026-12-01']);
  });

  test('an opening after the kickoff keeps check-ins shut while the challenge is already live', () => {
    const lateOpening = { ...DECEMBER, kickoff_time: '09:00', checkin_open_time: '18:00' };
    const between = computePhase(lateOpening, at('2026-12-01T20:00:00Z'));
    assert.deepEqual([between.status, between.checkins_open, between.day_number], ['live', false, 1]);
    assert.deepEqual(between.editable_dates, []);

    const opened = computePhase(lateOpening, at('2026-12-02T00:00:00Z'));
    assert.deepEqual([opened.status, opened.checkins_open], ['live', true]);
    assert.deepEqual(opened.editable_dates, ['2026-12-01']);
  });

  test('an opening at the same minute as the kickoff opens both together', () => {
    const together = { ...DECEMBER, checkin_open_time: DECEMBER.kickoff_time };
    const minuteBefore = computePhase(together, at('2026-12-01T20:59:00Z'));
    assert.deepEqual([minuteBefore.status, minuteBefore.checkins_open], ['before', false]);
    const atKickoff = computePhase(together, at('2026-12-01T21:00:00Z'));
    assert.deepEqual([atKickoff.status, atKickoff.checkins_open], ['live', true]);
    assert.equal(atKickoff.checkins_open_at, atKickoff.starts_at);
  });

  test('an opening inside a spring-forward gap happens when the clocks land', () => {
    const march = { ...DECEMBER, start_date: '2026-03-08', end_date: '2026-03-31', checkin_open_time: '02:30' };
    assert.equal(computePhase(march, at('2026-03-08T07:59:59Z')).checkins_open, false);
    assert.equal(computePhase(march, at('2026-03-08T08:00:00Z')).checkins_open, true);
  });

  test('stays open for good: through the challenge and after it', () => {
    assert.equal(computePhase(DECEMBER, at('2026-12-20T03:00:00Z')).checkins_open, true);
    assert.equal(computePhase(DECEMBER, at('2027-02-15T18:00:00Z')).checkins_open, true);
  });
});

describe('phase', () => {
  test('before the start date', () => {
    const phase = computePhase(DECEMBER, at('2026-11-30T18:00:00Z'));
    assert.equal(phase.status, 'before');
    assert.equal(phase.today, '2026-11-30');
    assert.equal(phase.day_number, 0);
    assert.equal(phase.total_days, 31);
    assert.equal(phase.week_index, 0);
    assert.equal(phase.checkins_open, false);
    assert.deepEqual(phase.editable_dates, []);
    assert.equal(phase.starts_at, '2026-12-01T21:00:00.000Z');
    assert.equal(phase.ends_at, '2027-01-01T06:00:00.000Z');
    assert.equal(phase.checkins_open_at, '2026-12-01T14:00:00.000Z');
    assert.equal(phase.timezone_label, 'Central Time');
  });

  test('on the start date, one minute before the kickoff the status is still "before"', () => {
    const phase = computePhase(DECEMBER, at('2026-12-01T20:59:00Z'));
    assert.equal(phase.status, 'before');
    assert.equal(phase.today, '2026-12-01');
    assert.equal(phase.day_number, 1);
    assert.equal(phase.week_index, 0);
    assert.equal(computePhase(DECEMBER, at('2026-12-01T20:59:59.999Z')).status, 'before');
  });

  test('at the kickoff the challenge is live and the start date is day 1', () => {
    const phase = computePhase(DECEMBER, at('2026-12-01T21:00:00Z'));
    assert.equal(phase.status, 'live');
    assert.equal(phase.today, '2026-12-01');
    assert.equal(phase.day_number, 1);
    assert.deepEqual(phase.editable_dates, ['2026-12-01']);
    assert.equal(phase.starts_at, '2026-12-01T21:00:00.000Z');
  });

  test('a midnight kickoff starts the challenge with the start date itself', () => {
    const midnight = { ...DECEMBER, kickoff_time: '00:00' };
    assert.equal(computePhase(midnight, at('2026-12-01T05:59:59Z')).status, 'before');
    const first = computePhase(midnight, at('2026-12-01T06:00:00Z'));
    assert.equal(first.status, 'live');
    assert.equal(first.day_number, 1);
    assert.equal(first.starts_at, '2026-12-01T06:00:00.000Z');
  });

  test('the day number follows the calendar: 0 until the start date begins, whatever the kickoff time', () => {
    assert.equal(computePhase(DECEMBER, at('2026-12-01T05:59:59Z')).day_number, 0);
    assert.equal(computePhase(DECEMBER, at('2026-12-01T06:00:00Z')).day_number, 1);
  });

  test('every day after the first runs midnight to midnight', () => {
    const lateOnDayOne = computePhase(DECEMBER, at('2026-12-02T05:59:59Z'));
    assert.deepEqual([lateOnDayOne.today, lateOnDayOne.day_number], ['2026-12-01', 1]);
    const dayTwo = computePhase(DECEMBER, at('2026-12-02T06:00:00Z'));
    assert.deepEqual([dayTwo.today, dayTwo.day_number], ['2026-12-02', 2]);
    assert.deepEqual(dayTwo.editable_dates, ['2026-12-01', '2026-12-02']);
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
    assert.equal(phase.starts_at, '2026-12-01T06:00:00.000Z');
    assert.equal(phase.ends_at, '2026-12-31T15:00:00.000Z');
    assert.equal(phase.timezone_label, 'Japan Standard Time');
  });

  test('starts_at and ends_at follow daylight saving within the challenge', () => {
    const march = { ...DECEMBER, start_date: '2026-03-01', end_date: '2026-03-31' };
    const phase = computePhase(march, at('2026-03-15T12:00:00Z'));
    assert.equal(phase.starts_at, '2026-03-01T21:00:00.000Z');
    assert.equal(phase.ends_at, '2026-04-01T05:00:00.000Z');
  });
});
