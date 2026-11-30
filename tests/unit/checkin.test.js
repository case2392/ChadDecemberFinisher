import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseActivityIds, resolveCheckin } from '../../src/lib/checkin.js';
import { ValidationError } from '../../src/lib/validate.js';

const ACTIVITIES = new Map([
  [1, { id: 1, tier: 'daily', archived: 0 }],
  [2, { id: 2, tier: 'daily', archived: 0 }],
  [3, { id: 3, tier: 'daily', archived: 1 }],
  [21, { id: 21, tier: 'weekly', archived: 0 }],
  [22, { id: 22, tier: 'weekly', archived: 0 }],
  [23, { id: 23, tier: 'weekly', archived: 1 }],
  [31, { id: 31, tier: 'monthly', archived: 0 }],
]);

function resolve(date, requestedIds, loggedDays = [], extra = {}) {
  return resolveCheckin({
    requestedIds, date, startDate: '2026-12-01', activitiesById: ACTIVITIES, loggedDays, ...extra,
  });
}

describe('parseActivityIds', () => {
  test('removes duplicates and sorts ascending', () => {
    assert.deepEqual(parseActivityIds([3, 1, 2, 1, 3]), [1, 2, 3]);
    assert.deepEqual(parseActivityIds([]), []);
  });

  test('accepts ids sent as digit strings', () => {
    assert.deepEqual(parseActivityIds(['12', 3, '3']), [3, 12]);
  });

  test('rejects anything that is not a list of positive whole numbers', () => {
    for (const bad of [undefined, null, 'x', 5, { 0: 1 }, [1.5], [0], [-1], ['a'], [null], [[1]], [true]]) {
      assert.throws(() => parseActivityIds(bad), ValidationError, JSON.stringify(bad));
    }
    assert.throws(() => parseActivityIds(Array(501).fill(1)), ValidationError);
  });
});

describe('resolveCheckin', () => {
  test('daily activities are always accepted, any number of days', () => {
    const logged = [{ date: '2026-12-01', activities: [1, 2] }, { date: '2026-12-02', activities: [1, 2] }];
    assert.deepEqual(resolve('2026-12-03', [1, 2], logged), { accepted: [1, 2], ignored: [] });
  });

  test('unknown and archived ids are dropped with their reason', () => {
    assert.deepEqual(resolve('2026-12-03', [1, 3, 99]), {
      accepted: [1],
      ignored: [{ id: 3, reason: 'archived' }, { id: 99, reason: 'unknown' }],
    });
  });

  test('a weekly activity already logged on another date in the same week is ignored', () => {
    const logged = [{ date: '2026-12-02', activities: [1, 21] }];
    assert.deepEqual(resolve('2026-12-05', [1, 21, 22], logged), {
      accepted: [1, 22],
      ignored: [{ id: 21, reason: 'weekly_done', on: '2026-12-02' }],
    });
  });

  test('the same weekly activity counts again in the next challenge week', () => {
    const logged = [{ date: '2026-12-07', activities: [21] }];
    assert.deepEqual(resolve('2026-12-08', [21], logged), { accepted: [21], ignored: [] });
    assert.deepEqual(resolve('2026-12-06', [21], logged).ignored, [{ id: 21, reason: 'weekly_done', on: '2026-12-07' }]);
  });

  test('weeks follow the start date: the last short week is its own week', () => {
    const logged = [{ date: '2026-12-28', activities: [21] }];
    assert.deepEqual(resolve('2026-12-29', [21], logged).accepted, [21]);
    assert.deepEqual(resolve('2026-12-31', [21], [{ date: '2026-12-29', activities: [21] }]).ignored, [
      { id: 21, reason: 'weekly_done', on: '2026-12-29' },
    ]);
  });

  test('a monthly activity counts once in the whole challenge', () => {
    const logged = [{ date: '2026-12-02', activities: [31] }];
    assert.deepEqual(resolve('2026-12-30', [31], logged), {
      accepted: [],
      ignored: [{ id: 31, reason: 'monthly_done', on: '2026-12-02' }],
    });
    assert.deepEqual(resolve('2026-12-30', [31], []).accepted, [31]);
  });

  test('re-saving the date that already holds a weekly or monthly activity keeps it', () => {
    const logged = [{ date: '2026-12-02', activities: [1, 21, 31] }];
    assert.deepEqual(resolve('2026-12-02', [21, 31], logged), { accepted: [21, 31], ignored: [] });
  });

  test('reports the earliest other date when there is more than one', () => {
    const logged = [{ date: '2026-12-20', activities: [31] }, { date: '2026-12-04', activities: [31] }];
    assert.deepEqual(resolve('2026-12-25', [31], logged).ignored, [{ id: 31, reason: 'monthly_done', on: '2026-12-04' }]);
  });

  test('participants cannot keep an archived activity; admins can keep one already on that date', () => {
    const logged = [{ date: '2026-12-02', activities: [1, 3, 23] }];
    assert.deepEqual(resolve('2026-12-02', [1, 3, 23], logged).ignored, [
      { id: 3, reason: 'archived' },
      { id: 23, reason: 'archived' },
    ]);
    const asAdmin = resolve('2026-12-02', [1, 3, 23], logged, { keepArchived: new Set([1, 3, 23]) });
    assert.deepEqual(asAdmin, { accepted: [1, 3, 23], ignored: [] });
  });

  test('nobody can newly log an archived activity', () => {
    const asAdmin = resolve('2026-12-03', [3], [{ date: '2026-12-02', activities: [3] }], { keepArchived: new Set() });
    assert.deepEqual(asAdmin, { accepted: [], ignored: [{ id: 3, reason: 'archived' }] });
  });

  test('an empty request resolves to an empty check-in', () => {
    assert.deepEqual(resolve('2026-12-03', [], [{ date: '2026-12-03', activities: [1] }]), { accepted: [], ignored: [] });
  });
});
