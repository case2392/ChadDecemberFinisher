// When an automatic notification is due: from its time, in the challenge timezone, for
// two hours, never past the end of that day, and only on a check-in day.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DUE_WINDOW_MS, MAX_SCHEDULES, dueSchedules, scheduleWindow } from '../../src/lib/push-schedule.js';

const SETTINGS = {
  start_date: '2026-12-01', end_date: '2026-12-31', checkin_open_time: '08:00', timezone: 'America/Chicago',
};
/** All of December 2026 is on Central Standard Time, UTC-6. */
const central = (date, time) => Date.parse(`${date}T${time}:00-06:00`);
const reminder = { id: 1, time: '19:00', audience: 'not_checked_in', done_on: null };
const ids = (due) => due.map((schedule) => schedule.id);

describe('the window of an automatic notification', () => {
  test('runs from its time for two hours', () => {
    assert.equal(DUE_WINDOW_MS, 2 * 3600_000);
    assert.equal(MAX_SCHEDULES, 10);
    assert.deepEqual(scheduleWindow('2026-12-10', '19:00', 'America/Chicago'), {
      start: central('2026-12-10', '19:00'), end: central('2026-12-10', '21:00'),
    });
  });

  test('stops at the end of the day, so a late one never spills into tomorrow', () => {
    assert.deepEqual(scheduleWindow('2026-12-10', '23:00', 'America/Chicago'), {
      start: central('2026-12-10', '23:00'), end: central('2026-12-11', '00:00'),
    });
    assert.equal(scheduleWindow('2026-12-10', '22:15', 'America/Chicago').end, central('2026-12-11', '00:00'));
  });

  test('follows the zone, also across a clock change', () => {
    const tokyo = scheduleWindow('2026-12-10', '07:30', 'Asia/Tokyo');
    assert.equal(new Date(tokyo.start).toISOString(), '2026-12-09T22:30:00.000Z');
    // March 8, 2026: Chicago skips 02:00-03:00. A day of 23 hours ends 23 hours after it began.
    const spring = scheduleWindow('2026-03-08', '05:00', 'America/Chicago');
    assert.equal(new Date(spring.start).toISOString(), '2026-03-08T10:00:00.000Z', 'CDT, UTC-5');
    const evening = scheduleWindow('2026-03-08', '23:00', 'America/Chicago');
    assert.equal(new Date(evening.end).toISOString(), '2026-03-09T05:00:00.000Z');
  });
});

describe('which automatic notifications are due', () => {
  test('one is due from its time until two hours later, not a minute before or at the end', () => {
    const at = (time) => ids(dueSchedules([reminder], SETTINGS, central('2026-12-10', time)));
    assert.deepEqual(at('18:59'), []);
    assert.deepEqual(at('19:00'), [1]);
    assert.deepEqual(at('20:59'), [1]);
    assert.deepEqual(at('21:00'), []);
    assert.deepEqual(at('09:00'), []);
  });

  test('says from which instant a device must have had notifications on', () => {
    const [due] = dueSchedules([reminder], SETTINGS, central('2026-12-10', '19:30'));
    assert.deepEqual(due, { id: 1, time: '19:00', audience: 'not_checked_in', due_at: '2026-12-11T01:00:00.000Z' });
  });

  test('one that is finished today is not due again today, but is tomorrow', () => {
    const done = { ...reminder, done_on: '2026-12-10' };
    assert.deepEqual(ids(dueSchedules([done], SETTINGS, central('2026-12-10', '19:30'))), []);
    assert.deepEqual(ids(dueSchedules([done], SETTINGS, central('2026-12-11', '19:30'))), [1]);
  });

  test('several due together come in the order of their times', () => {
    const schedules = [
      { id: 7, time: '19:30', audience: 'everyone', done_on: null },
      reminder,
      { id: 3, time: '19:00', audience: 'everyone', done_on: null },
      { id: 9, time: '06:00', audience: 'everyone', done_on: null },
    ];
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-10', '19:45'))), [1, 3, 7]);
  });

  test('only on a check-in day: not before check-ins open, and not after the last day', () => {
    const morning = { id: 2, time: '07:00', audience: 'everyone', done_on: null };
    const afterOpening = { id: 3, time: '09:00', audience: 'everyone', done_on: null };
    const schedules = [morning, afterOpening, reminder];
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-11-30', '19:30'))), [], 'the day before');
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-01', '07:30'))), [], 'before check-ins open on day 1');
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-01', '08:30'))), [], 'its time came before they opened');
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-01', '09:30'))), [3]);
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-02', '07:30'))), [2], 'day 2');
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2026-12-31', '19:30'))), [1], 'the last day');
    assert.deepEqual(ids(dueSchedules(schedules, SETTINGS, central('2027-01-01', '19:30'))), [], 'after the end');
    const lateOpening = { ...SETTINGS, checkin_open_time: '19:00' };
    assert.deepEqual(ids(dueSchedules([reminder], lateOpening, central('2026-12-01', '19:00'))), [1], 'at the opening itself');
  });

  test('"today" is the date in the challenge timezone, not in UTC', () => {
    // 20:30 in Chicago on December 10 is already December 11 in UTC.
    const [due] = dueSchedules([reminder], SETTINGS, central('2026-12-10', '20:30'));
    assert.equal(due.due_at, new Date(central('2026-12-10', '19:00')).toISOString());
    const done = { ...reminder, done_on: '2026-12-10' };
    assert.deepEqual(dueSchedules([done], SETTINGS, central('2026-12-10', '20:30')), []);
  });
});
