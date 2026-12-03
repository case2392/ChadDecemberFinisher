import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { buildScoring } from '../../src/lib/scoring.js';
import {
  activityList, adminProfile, avatarUrl, avatarVersions, buildChallenge, buildFeed, buildLeaderboard, buildStats,
  checkinsByDate, daysByDate, isLocked, ownProfile, publicProfile, pushDeviceCounts, pushOverview, streakContext,
} from '../../src/lib/views.js';
import { adminSettings, parseSettings, publicSettings } from '../../src/settings.js';

const NOON_DEC_10 = Date.parse('2026-12-10T18:00:00Z');
const ACTIVITIES = DEFAULT_ACTIVITIES.map((activity, index) => ({ id: index + 1, ...activity }));
const DAILY_IDS = ACTIVITIES.filter((activity) => activity.tier === 'daily').map((activity) => activity.id);
const WEEKLY_ID = ACTIVITIES.find((activity) => activity.tier === 'weekly').id;
const NO_PHOTOS = avatarVersions([]);

function userRow(overrides) {
  return {
    id: 1, name: 'Sam', email: 'sam@example.com', goal: 'Finish', points: 0, days: 0, total_acts: 0, last_date: null,
    run_len: 0, best_streak: 0, created_at: '2026-11-30T12:00:00.000Z', last_active_at: null, locked_until: null,
    pin_hash: 'HASH', pin_salt: 'SALT', ...overrides,
  };
}

function checkinRow(overrides) {
  return {
    user_id: 1, date: '2026-12-10', acts: JSON.stringify([...DAILY_IDS.slice(0, 2), WEEKLY_ID]), points: 5,
    daily_count: 2, extra_count: 1,
    updated_at: '2026-12-10T17:00:00.000Z', ...overrides,
  };
}

describe('settings shapes', () => {
  test('stored rows override defaults and unknown rows are ignored', () => {
    const settings = parseSettings([
      { key: 'title', value: '"Winter Push"' },
      { key: 'grace_days', value: '3' },
      { key: 'schema_version', value: '1' },
    ]);
    assert.equal(settings.title, 'Winter Push');
    assert.equal(settings.grace_days, 3);
    assert.equal(settings.timezone, 'America/Chicago');
    assert.equal('schema_version' in settings, false);
  });

  test('a stored row named like something every object carries does not shadow it', () => {
    const settings = parseSettings([{ key: 'toString', value: '"junk"' }, { key: 'constructor', value: '"junk"' }]);
    assert.deepEqual(settings, DEFAULT_SETTINGS);
    assert.equal(Object.hasOwn(settings, 'toString'), false);
  });

  test('a setting that has no row yet reads as its default, so a new setting needs no migration', () => {
    const addedLater = ['checkin_open_time', 'prize_1', 'prize_2', 'prize_3'];
    const storedBeforeTheSettingsExisted = Object.entries(DEFAULT_SETTINGS)
      .filter(([key]) => !addedLater.includes(key))
      .map(([key, value]) => ({ key, value: JSON.stringify(value) }));
    const settings = parseSettings(storedBeforeTheSettingsExisted);
    for (const key of addedLater) assert.equal(settings[key], DEFAULT_SETTINGS[key], key);
    // A prize the organizer emptied has a row, and stays empty.
    assert.equal(parseSettings([{ key: 'prize_2', value: '""' }]).prize_2, '');
    assert.deepEqual(parseSettings([]), DEFAULT_SETTINGS);
  });

  test('public settings reveal whether a join code is needed but never the code', () => {
    const open = publicSettings(DEFAULT_SETTINGS);
    assert.deepEqual(Object.keys(open), [
      'title', 'subtitle', 'eyebrow', 'tagline', 'why_text', 'start_date', 'end_date', 'kickoff_time',
      'checkin_open_time', 'timezone', 'grace_days', 'registration_open', 'join_code_required', 'announcement',
      'prize_1', 'prize_2', 'prize_3',
    ]);
    for (const key of Object.keys(open).filter((name) => name !== 'join_code_required')) {
      assert.deepEqual(open[key], DEFAULT_SETTINGS[key], key);
    }
    assert.equal(open.join_code_required, false);

    const gated = publicSettings({ ...DEFAULT_SETTINGS, join_code: 'FINISH26', admin_password_hash: { salt: 's', hash: 'h' } });
    assert.equal(gated.join_code_required, true);
    assert.equal(JSON.stringify(gated).includes('FINISH26'), false);
    assert.equal('admin_password_hash' in gated, false);
    assert.equal('max_participants' in gated, false);
  });

  test('admin settings add the join code and the cap, never the password hash', () => {
    const shown = adminSettings({ ...DEFAULT_SETTINGS, join_code: 'FINISH26', admin_password_hash: { salt: 's', hash: 'h' } });
    assert.equal(shown.join_code, 'FINISH26');
    assert.equal(shown.max_participants, DEFAULT_SETTINGS.max_participants);
    assert.equal('admin_password_hash' in shown, false);
    // Everything the organizer can edit is there to be edited.
    for (const key of Object.keys(DEFAULT_SETTINGS).filter((name) => name !== 'admin_password_hash')) {
      assert.equal(key in shown, true, key);
    }
  });
});

describe('leaderboard and profiles', () => {
  const challenge = buildChallenge(DEFAULT_SETTINGS, ACTIVITIES, NOON_DEC_10);

  test('buildChallenge carries phase, scoring and the streak anchor', () => {
    assert.equal(challenge.phase.today, '2026-12-10');
    assert.deepEqual(challenge.scoring, buildScoring(ACTIVITIES, 31, 5));
    assert.equal(challenge.anchor, '2026-12-10');
    assert.deepEqual(streakContext(DEFAULT_SETTINGS, Date.parse('2027-02-01T18:00:00Z')), { anchor: '2026-12-31' });
  });

  test('leaderboard rows have exactly the public fields — no email, no PIN material', () => {
    const [row] = buildLeaderboard([userRow({ points: 30, days: 3, last_date: '2026-12-10', run_len: 3, best_streak: 3 })], challenge, NO_PHOTOS);
    assert.deepEqual(row, {
      rank: 1, id: 1, name: 'Sam', avatar_url: null, goal: 'Finish', points: 30, days: 3, streak: 3, best_streak: 3,
      logged_today: true, joined_at: '2026-11-30T12:00:00.000Z',
    });
  });

  test('a column the shapes do not name never reaches a payload', () => {
    // A row can carry more than the shapes use: a database made by an earlier version
    // of the schema has columns this one no longer lists.
    const user = { ...userRow({ points: 30, days: 3 }), no_longer_used: 40, rank: 1 };
    const shapes = [
      buildLeaderboard([user], challenge, NO_PHOTOS), publicProfile(user, challenge, NO_PHOTOS), ownProfile(user, challenge, NO_PHOTOS),
      adminProfile(user, challenge, '2026-12-10T18:00:00.000Z', NO_PHOTOS),
    ];
    assert.equal(JSON.stringify(shapes).includes('no_longer_used'), false);
    assert.equal(buildLeaderboard([user], challenge, NO_PHOTOS)[0].points, 30);
  });

  test('the activity list has exactly the public fields, in the order given', () => {
    const rows = ACTIVITIES.slice(0, 2).map((activity) => ({ ...activity, archived: 0, created_at: 'then', no_longer_used: 1 }));
    assert.deepEqual(activityList(rows), ACTIVITIES.slice(0, 2).map(({ id, tier, label, points, sort }) => ({ id, tier, label, points, sort })));
    assert.deepEqual(activityList([]), []);
  });

  test('streak and logged_today are read against today', () => {
    const rows = buildLeaderboard([
      userRow({ id: 1, name: 'Today', points: 9, days: 4, last_date: '2026-12-10', run_len: 4, best_streak: 4 }),
      userRow({ id: 2, name: 'Yesterday', points: 8, days: 4, last_date: '2026-12-09', run_len: 2, best_streak: 3 }),
      userRow({ id: 3, name: 'Lapsed', points: 7, days: 4, last_date: '2026-12-08', run_len: 4, best_streak: 4 }),
    ], challenge, NO_PHOTOS);
    assert.deepEqual(rows.map((row) => [row.name, row.streak, row.best_streak, row.logged_today]), [
      ['Today', 4, 4, true],
      ['Yesterday', 2, 3, false],
      ['Lapsed', 0, 4, false],
    ]);
  });

  test('public profile has no email; own profile does; admin profile adds admin fields', () => {
    const user = {
      ...userRow({ points: 20, days: 2, last_date: '2026-12-10', run_len: 2, best_streak: 2 }),
      rank: 3,
    };
    assert.deepEqual(publicProfile(user, challenge, NO_PHOTOS), {
      id: 1, name: 'Sam', avatar_url: null, goal: 'Finish', points: 20, days: 2, streak: 2, best_streak: 2, rank: 3,
      joined_at: '2026-11-30T12:00:00.000Z',
    });
    assert.deepEqual(ownProfile(user, challenge, NO_PHOTOS), {
      id: 1, name: 'Sam', avatar_url: null, email: 'sam@example.com', goal: 'Finish', joined_at: '2026-11-30T12:00:00.000Z',
      points: 20, days: 2, streak: 2, best_streak: 2, rank: 3,
    });
    assert.deepEqual(adminProfile(user, challenge, '2026-12-10T18:00:00.000Z', NO_PHOTOS), {
      id: 1, name: 'Sam', avatar_url: null, email: 'sam@example.com', goal: 'Finish', points: 20, days: 2, streak: 2,
      best_streak: 2, rank: 3, last_date: '2026-12-10', joined_at: '2026-11-30T12:00:00.000Z', last_active_at: null,
      locked: false, push_devices: 0,
    });
    const devices = pushDeviceCounts([{ user_id: 1, devices: 2 }, { user_id: 7, devices: 1 }]);
    assert.equal(adminProfile(user, challenge, '2026-12-10T18:00:00.000Z', NO_PHOTOS, devices).push_devices, 2);
  });

  test('every shape of a participant carries the address of their photo, with its version, or null', () => {
    const versions = avatarVersions([{ user_id: 2, version: 1 }, { user_id: 3, version: 4 }]);
    assert.equal(avatarUrl(2, versions), '/api/avatars/2?v=1');
    assert.equal(avatarUrl(3, versions), '/api/avatars/3?v=4');
    assert.equal(avatarUrl(1, versions), null);
    assert.equal(avatarUrl(2, NO_PHOTOS), null);

    const users = [1, 2, 3].map((id) => ({ ...userRow({ id, name: `Person ${id}`, points: 10 - id }), rank: id }));
    assert.deepEqual(buildLeaderboard(users, challenge, versions).map((row) => row.avatar_url), [null, '/api/avatars/2?v=1', '/api/avatars/3?v=4']);
    const [, second, third] = users;
    assert.equal(publicProfile(third, challenge, versions).avatar_url, '/api/avatars/3?v=4');
    assert.equal(ownProfile(second, challenge, versions).avatar_url, '/api/avatars/2?v=1');
    assert.equal(adminProfile(users[0], challenge, '2026-12-10T18:00:00.000Z', versions).avatar_url, null);
  });

  test('an account is locked only while locked_until is in the future', () => {
    const now = '2026-12-10T18:00:00.000Z';
    assert.equal(isLocked(userRow({ locked_until: '2026-12-10T18:10:00.000Z' }), now), true);
    assert.equal(isLocked(userRow({ locked_until: '2026-12-10T17:59:59.000Z' }), now), false);
    assert.equal(isLocked(userRow({ locked_until: null }), now), false);
  });

  test('stats come from the user rows alone', () => {
    const users = [
      userRow({ id: 1, total_acts: 40, last_date: '2026-12-10' }),
      userRow({ id: 2, total_acts: 15, last_date: '2026-12-09' }),
      userRow({ id: 3 }),
    ];
    assert.deepEqual(buildStats(users, '2026-12-10'), { participants: 3, checkins_today: 1, total_activities: 55 });
    assert.deepEqual(buildStats([], '2026-12-10'), { participants: 0, checkins_today: 0, total_activities: 0 });
  });
});

describe('check-in maps', () => {
  const rows = [
    checkinRow({ date: '2026-11-30' }),
    checkinRow({ date: '2026-12-01', acts: '[1]', points: 1, daily_count: 1, extra_count: 0 }),
    checkinRow({ date: '2026-12-10' }),
    checkinRow({ date: '2027-01-01' }),
  ];

  test('checkinsByDate lists activities and drops days outside the challenge', () => {
    assert.deepEqual(checkinsByDate(rows, DEFAULT_SETTINGS), {
      '2026-12-01': { activities: [1], points: 1, daily: 1, extras: 0, updated_at: '2026-12-10T17:00:00.000Z' },
      '2026-12-10': {
        activities: [...DAILY_IDS.slice(0, 2), WEEKLY_ID], points: 5, daily: 2, extras: 1,
        updated_at: '2026-12-10T17:00:00.000Z',
      },
    });
  });

  test('daysByDate keeps totals only', () => {
    assert.deepEqual(daysByDate(rows, DEFAULT_SETTINGS), {
      '2026-12-01': { points: 1, daily: 1, extras: 0 },
      '2026-12-10': { points: 5, daily: 2, extras: 1 },
    });
  });
});

describe('feed', () => {
  const users = [
    userRow({ id: 1, name: 'Sam', created_at: '2026-12-01T10:00:00.000Z' }),
    userRow({ id: 2, name: 'Alex', created_at: '2026-12-10T16:00:00.000Z' }),
  ];

  test('merges check-ins and joins, newest first', () => {
    const feed = buildFeed([checkinRow({})], users, ACTIVITIES, DEFAULT_SETTINGS);
    assert.deepEqual(feed, [
      {
        type: 'checkin', user_id: 1, name: 'Sam', date: '2026-12-10', daily: 2, daily_total: DAILY_IDS.length, extras: 1,
        points: 5, perfect: false, at: '2026-12-10T17:00:00.000Z',
      },
      { type: 'join', user_id: 2, name: 'Alex', at: '2026-12-10T16:00:00.000Z' },
      { type: 'join', user_id: 1, name: 'Sam', at: '2026-12-01T10:00:00.000Z' },
    ]);
  });

  test('perfect means every active daily activity was logged', () => {
    const count = DAILY_IDS.length;
    const full = checkinRow({ acts: JSON.stringify(DAILY_IDS), daily_count: count, extra_count: 0, points: count });
    assert.equal(buildFeed([full], users, ACTIVITIES, DEFAULT_SETTINGS)[0].perfect, true);

    // The right number of daily entries is not a full house when one of them has since been archived.
    const withArchived = checkinRow({ acts: JSON.stringify([...DAILY_IDS.slice(1), 9999]), daily_count: count });
    assert.equal(buildFeed([withArchived], users, ACTIVITIES, DEFAULT_SETTINGS)[0].perfect, false);
    assert.equal(buildFeed([full], users, [], DEFAULT_SETTINGS)[0].perfect, false);
  });

  test('the daily figure never exceeds the total: daily activities archived since are left out of it', () => {
    const count = DAILY_IDS.length;
    const archivedSince = 9999;
    const everything = checkinRow({ acts: JSON.stringify([...DAILY_IDS, archivedSince]), daily_count: count + 1, extra_count: 0, points: count + 1 });
    const [full] = buildFeed([everything], users, ACTIVITIES, DEFAULT_SETTINGS);
    assert.deepEqual([full.daily, full.daily_total, full.perfect, full.points], [count, count, true, count + 1]);

    const oneShort = checkinRow({ acts: JSON.stringify([...DAILY_IDS.slice(1), archivedSince]), daily_count: count });
    const [short] = buildFeed([oneShort], users, ACTIVITIES, DEFAULT_SETTINGS);
    assert.deepEqual([short.daily, short.daily_total, short.perfect], [count - 1, count, false]);
  });

  test('is capped at 20 items and skips rows that no longer count', () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      checkinRow({ user_id: 1, date: '2026-12-10', updated_at: `2026-12-10T17:${String(index).padStart(2, '0')}:00.000Z` }));
    const feed = buildFeed(many, users, ACTIVITIES, DEFAULT_SETTINGS);
    assert.equal(feed.length, 20);
    assert.equal(feed[0].at, '2026-12-10T17:29:00.000Z');

    const stale = [checkinRow({ user_id: 77 }), checkinRow({ date: '2026-11-29' })];
    assert.deepEqual(buildFeed(stale, users, ACTIVITIES, DEFAULT_SETTINGS).map((item) => item.type), ['join', 'join']);
  });

  test('feed items carry no email or PIN material', () => {
    const text = JSON.stringify(buildFeed([checkinRow({})], users, ACTIVITIES, DEFAULT_SETTINGS));
    assert.equal(/example\.com|HASH|SALT/.test(text), false);
  });
});

describe('the notifications part of the overview', () => {
  test('counts members and devices, reads sent_today for the challenge day only, and says what {top_3} would say now', () => {
    const push = pushOverview({
      configured: true,
      deviceRows: [{ user_id: 1, devices: 2 }, { user_id: 4, devices: 1 }],
      scheduleRows: [
        { id: 3, time: '07:00', message: 'Morning!', audience: 'everyone', enabled: 0, endpoint: 'never read' },
        { id: 1, time: '19:00', message: 'Check in.', audience: 'not_checked_in', enabled: 1 },
      ],
      sentRows: [{ schedule_id: 1, date: '2026-12-10', sent: 7 }, { schedule_id: 1, date: '2026-12-09', sent: 9 }],
      messageRows: [{ id: 2, body: 'Hi', created_at: 'then', total: 3, sent: 1, failed: 0, pending: 2, last_subscription_id: 9 }],
      today: '2026-12-10',
      users: [
        { id: 1, name: 'Destiny Shelman', points: 31, days: 3, email: 'd@example.com' },
        { id: 2, name: 'Madison Spangler', points: 29, days: 3 },
        { id: 3, name: 'Jonas Gipson', points: 30, days: 3 },
        { id: 4, name: 'Nobody Yet', points: 0, days: 0 },
      ],
    });
    assert.deepEqual(push, {
      configured: true,
      members: 2,
      devices: 3,
      top_3: '🥇 Destiny Shelman 31 points\n🥈 Jonas Gipson 30 points\n🥉 Madison Spangler 29 points',
      schedules: [
        { id: 3, time: '07:00', message: 'Morning!', audience: 'everyone', enabled: false, sent_today: 0 },
        { id: 1, time: '19:00', message: 'Check in.', audience: 'not_checked_in', enabled: true, sent_today: 7 },
      ],
      messages: [{ id: 2, body: 'Hi', created_at: 'then', total: 3, sent: 1, failed: 0, pending: 2 }],
    });
    const empty = pushOverview({ configured: false, deviceRows: [], scheduleRows: [], sentRows: [], messageRows: [], today: '2026-12-10', users: [] });
    assert.equal(empty.top_3, 'Nobody has scored yet.');
  });
});
