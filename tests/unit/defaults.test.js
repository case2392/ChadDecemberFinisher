// The organizer edits src/defaults.js by hand, so these tests check that whatever is
// there is well-formed — never what it says or how many entries there are.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_POINTS, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { computePhase } from '../../src/lib/dates.js';
import { TIERS } from '../../src/lib/scoring.js';
import { cleanActivityLabel, cleanActivityPoints, cleanSettingsPatch } from '../../src/lib/validate.js';

describe('default activities', () => {
  test('every tier has a default point value and at least one activity', () => {
    assert.deepEqual(Object.keys(DEFAULT_POINTS).sort(), [...TIERS].sort());
    for (const tier of TIERS) {
      assert.equal(cleanActivityPoints(DEFAULT_POINTS[tier]), DEFAULT_POINTS[tier]);
      assert.equal(DEFAULT_ACTIVITIES.some((activity) => activity.tier === tier), true, tier);
    }
  });

  test('each one would be accepted by the admin panel exactly as written', () => {
    for (const activity of DEFAULT_ACTIVITIES) {
      assert.equal(TIERS.includes(activity.tier), true, activity.label);
      assert.equal(cleanActivityLabel(activity.label), activity.label);
      assert.equal(cleanActivityPoints(activity.points), activity.points);
    }
  });

  test('are grouped by tier and numbered from 1 within each tier', () => {
    assert.deepEqual(DEFAULT_ACTIVITIES.map((activity) => activity.tier), [...DEFAULT_ACTIVITIES]
      .sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier))
      .map((activity) => activity.tier));
    for (const tier of TIERS) {
      const sorts = DEFAULT_ACTIVITIES.filter((activity) => activity.tier === tier).map((activity) => activity.sort);
      assert.deepEqual(sorts, sorts.map((_, index) => index + 1), tier);
    }
  });

  test('no label appears twice', () => {
    const labels = DEFAULT_ACTIVITIES.map((activity) => activity.label.toLowerCase());
    assert.equal(new Set(labels).size, labels.length);
  });
});

describe('default settings', () => {
  test('pass the same validation as a change made in the admin panel', () => {
    const { admin_password_hash: passwordHash, ...editable } = DEFAULT_SETTINGS;
    assert.equal(passwordHash, null);
    assert.deepEqual(cleanSettingsPatch(editable, DEFAULT_SETTINGS), editable);
  });

  test('describe a challenge that can be computed', () => {
    const phase = computePhase(DEFAULT_SETTINGS, Date.parse(`${DEFAULT_SETTINGS.start_date}T00:00:00Z`) - 86_400_000);
    assert.equal(phase.status, 'before');
    assert.equal(phase.total_days >= 1, true);
    assert.equal(phase.weeks.at(-1).end, DEFAULT_SETTINGS.end_date);
    assert.equal(Number.isNaN(Date.parse(phase.starts_at)), false);
    assert.equal(phase.starts_at < phase.ends_at, true);
  });
});
