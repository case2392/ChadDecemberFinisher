import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { buildWeeks, listDates } from '../../src/lib/dates.js';
import { buildScoring } from '../../src/lib/scoring.js';
import { buildTrackerModel, formatPoints, trackerFileName } from '../../src/lib/tracker.js';

const ORIGIN = 'https://tracker.example';

function modelFor(overrides = {}) {
  return buildTrackerModel({
    title: DEFAULT_SETTINGS.title,
    subtitle: DEFAULT_SETTINGS.subtitle,
    startDate: DEFAULT_SETTINGS.start_date,
    endDate: DEFAULT_SETTINGS.end_date,
    activities: DEFAULT_ACTIVITIES.map(({ tier, label, points }) => ({ tier, label, points })),
    origin: ORIGIN,
    ...overrides,
  });
}

function december(lastDay, overrides = {}) {
  return modelFor({ startDate: '2026-12-01', endDate: `2026-12-${String(lastDay).padStart(2, '0')}`, ...overrides });
}

describe('tracker model for the default challenge', () => {
  const { start_date: startDate, end_date: endDate, title, subtitle } = DEFAULT_SETTINGS;
  const model = modelFor();

  test('has a day for every challenge date and a week for every challenge week', () => {
    assert.deepEqual(model.days.map((day) => day.date), listDates(startDate, endDate));
    const weeks = buildWeeks(startDate, endDate);
    assert.deepEqual(model.weeks.map((week) => week.number), weeks.map((week) => week.index + 1));
    assert.equal(model.weeks.reduce((total, week) => total + week.dayCount, 0), model.days.length);
    model.weeks.forEach((week, index) => {
      assert.equal(model.days[week.firstDay].date, weeks[index].start);
      assert.equal(model.days[week.firstDay + week.dayCount - 1].date, weeks[index].end);
    });
  });

  test('keeps every activity, in order, under its tier', () => {
    for (const tier of model.tiers) {
      const expected = DEFAULT_ACTIVITIES.filter((activity) => activity.tier === tier.key);
      assert.deepEqual(tier.activities, expected.map(({ label, points }) => ({ label, points })));
    }
    const listed = model.tiers.reduce((total, tier) => total + tier.activities.length, 0);
    assert.equal(listed, DEFAULT_ACTIVITIES.length);
  });

  test('the maximum is the one the site shows', () => {
    const { max_points: maxPoints } = buildScoring(DEFAULT_ACTIVITIES, model.days.length, model.weeks.length);
    assert.equal(model.maxPoints, maxPoints);
  });

  test('is named after the challenge and says where the finished tracker goes', () => {
    assert.equal(model.name, `${title} ${subtitle}`);
    assert.deepEqual(model.upload, {
      url: `${ORIGIN}/#rules`,
      address: 'tracker.example/#rules',
      fileName: `Your Name - ${title} ${subtitle}`,
    });
  });
});

describe('tracker days and weeks', () => {
  test('a 31-day December: weekday initials, day numbers and four full weeks plus three days', () => {
    const model = december(31);
    assert.equal(model.dateRange, 'December 1\u201331, 2026');
    assert.equal(model.days.length, 31);
    // 1 December 2026 is a Tuesday.
    assert.equal(model.days.slice(0, 7).map((day) => day.weekday).join(''), 'TWTFSSM');
    assert.deepEqual(model.days.map((day) => day.dayOfMonth), Array.from({ length: 31 }, (_, index) => index + 1));
    assert.deepEqual(model.days.map((day) => day.weekIndex), model.days.map((_, index) => Math.floor(index / 7)));
    assert.deepEqual(model.weeks, [
      { number: 1, firstDay: 0, dayCount: 7, range: 'Dec 1\u20137' },
      { number: 2, firstDay: 7, dayCount: 7, range: 'Dec 8\u201314' },
      { number: 3, firstDay: 14, dayCount: 7, range: 'Dec 15\u201321' },
      { number: 4, firstDay: 21, dayCount: 7, range: 'Dec 22\u201328' },
      { number: 5, firstDay: 28, dayCount: 3, range: 'Dec 29\u201331' },
    ]);
  });

  test('a three-day challenge is one short week', () => {
    const model = december(3);
    assert.equal(model.dateRange, 'December 1\u20133, 2026');
    assert.deepEqual(model.days.map((day) => day.date), ['2026-12-01', '2026-12-02', '2026-12-03']);
    assert.deepEqual(model.weeks, [{ number: 1, firstDay: 0, dayCount: 3, range: 'Dec 1\u20133' }]);
  });

  test('a one-day challenge', () => {
    const model = december(1);
    assert.equal(model.dateRange, 'December 1, 2026');
    assert.deepEqual(model.weeks, [{ number: 1, firstDay: 0, dayCount: 1, range: 'Dec 1' }]);
  });

  test('the longest challenge, 62 days across a new year', () => {
    const model = modelFor({ startDate: '2026-12-01', endDate: '2027-01-31' });
    assert.equal(model.dateRange, 'December 1, 2026 \u2013 January 31, 2027');
    assert.equal(model.days.length, 62);
    assert.equal(model.weeks.length, 9);
    assert.equal(model.weeks[4].range, 'Dec 29\u2013Jan 4');
    assert.deepEqual(model.weeks.at(-1), { number: 9, firstDay: 56, dayCount: 6, range: 'Jan 26\u201331' });
    assert.deepEqual(
      { ...model.days[31] },
      { date: '2027-01-01', dayOfMonth: 1, weekday: 'F', month: 'Jan', weekIndex: 4 },
    );
  });

  test('two months of the same year share the year in the date range', () => {
    const model = modelFor({ startDate: '2026-11-15', endDate: '2026-12-15' });
    assert.equal(model.dateRange, 'November 15 \u2013 December 15, 2026');
    assert.deepEqual([model.days[0].month, model.days.at(-1).month], ['Nov', 'Dec']);
  });
});

describe('tracker tiers', () => {
  const activity = (tier, points, label = `${tier} worth ${points}`) => ({ tier, label, points });

  test('are listed daily, weekly, monthly whatever order the activities come in', () => {
    const model = december(31, { activities: [activity('monthly', 5), activity('daily', 1), activity('weekly', 3)] });
    assert.deepEqual(model.tiers.map((tier) => tier.key), ['daily', 'weekly', 'monthly']);
  });

  test('a tier without activities is left out', () => {
    const model = december(31, { activities: [activity('weekly', 3)] });
    assert.deepEqual(model.tiers.map((tier) => tier.key), ['weekly']);
    assert.equal(model.maxPoints, 3 * model.weeks.length);
  });

  test('no activities at all still makes a model', () => {
    const model = december(31, { activities: [] });
    assert.deepEqual(model.tiers, []);
    assert.equal(model.pointsSummary, '');
    assert.equal(model.maxPoints, 0);
  });

  test('a tier whose activities score the same states that value once', () => {
    const model = december(31, { activities: [activity('daily', 2, 'a'), activity('daily', 2, 'b'), activity('weekly', 1)] });
    const [daily, weekly] = model.tiers;
    assert.equal(daily.pointsEach, 2);
    assert.equal(daily.rule, `${formatPoints(2)} each, every day`);
    assert.equal(weekly.pointsEach, 1);
    assert.equal(weekly.rule, `${formatPoints(1)} each, once per week`);
    assert.equal(model.pointsSummary, `${daily.name}: ${daily.rule} · ${weekly.name}: ${weekly.rule}`);
  });

  test('a tier with different values gives their range instead', () => {
    const model = december(31, { activities: [activity('daily', 3, 'a'), activity('daily', 1, 'b'), activity('daily', 2, 'c')] });
    assert.equal(model.tiers[0].pointsEach, null);
    assert.equal(model.tiers[0].rule, '1\u20133 pts each, every day');
    assert.equal(model.maxPoints, 6 * 31);
  });

  test('the once-only tier names the month when the challenge stays inside one', () => {
    const inDecember = december(31, { activities: [activity('monthly', 5)] });
    assert.equal(inDecember.tiers[0].rule, `${formatPoints(5)} each, once in December`);
    const acrossMonths = modelFor({ startDate: '2026-12-15', endDate: '2027-01-14', activities: [activity('monthly', 5)] });
    assert.equal(acrossMonths.tiers[0].rule, `${formatPoints(5)} each, once`);
  });

  test('labels are put on one line', () => {
    const model = december(3, { activities: [activity('daily', 1, '  Stretch\tfor\r\n10   minutes ')] });
    assert.equal(model.tiers[0].activities[0].label, 'Stretch for 10 minutes');
  });
});

describe('tracker upload address', () => {
  test('ignores a trailing slash on the origin and keeps a port', () => {
    assert.equal(modelFor({ origin: 'https://example.org/' }).upload.url, 'https://example.org/#rules');
    const local = modelFor({ origin: 'http://127.0.0.1:8787' }).upload;
    assert.deepEqual([local.url, local.address], ['http://127.0.0.1:8787/#rules', '127.0.0.1:8787/#rules']);
  });

  test('a challenge without a subtitle is named by its title alone', () => {
    const model = modelFor({ title: ' Spring Sprint ', subtitle: '' });
    assert.equal(model.name, 'Spring Sprint');
    assert.equal(model.upload.fileName, 'Your Name - Spring Sprint');
  });
});

describe('formatPoints', () => {
  test('one point is singular, everything else plural', () => {
    assert.equal(formatPoints(1), '1 pt');
    assert.equal(formatPoints(0), '0 pts');
    assert.equal(formatPoints(3), '3 pts');
    assert.equal(formatPoints(100), '100 pts');
  });
});

describe('trackerFileName', () => {
  test('the default challenge gives a plain hyphenated name', () => {
    const { title, subtitle } = DEFAULT_SETTINGS;
    assert.match(trackerFileName(title, subtitle, 'pdf'), /^([A-Za-z0-9]+-)*Tracker\.pdf$/);
    assert.match(trackerFileName(title, subtitle, 'xlsx'), /^([A-Za-z0-9]+-)*Tracker\.xlsx$/);
  });

  test('every run of other characters becomes one hyphen', () => {
    assert.equal(trackerFileName('Spring  Sprint!', '2027', 'xlsx'), 'Spring-Sprint-2027-Tracker.xlsx');
    assert.equal(trackerFileName('Team A/B: go, go', '', 'pdf'), 'Team-A-B-go-go-Tracker.pdf');
    assert.equal(trackerFileName('  (Finish) ', ' #1 ', 'pdf'), 'Finish-1-Tracker.pdf');
  });

  test('nothing that could break a download header or a path survives', () => {
    assert.equal(trackerFileName('../../etc', 'pass"wd\r\nX: y', 'pdf'), 'etc-pass-wd-X-y-Tracker.pdf');
    assert.equal(trackerFileName('a\\b;c=d', '100%', 'pdf'), 'a-b-c-d-100-Tracker.pdf');
  });

  test('accented letters keep their base letter', () => {
    assert.equal(trackerFileName('Décembre Ünïted', 'año 1', 'pdf'), 'Decembre-United-ano-1-Tracker.pdf');
  });

  test('a title with no letters or digits still gives a usable name', () => {
    assert.equal(trackerFileName('!!!', '***', 'pdf'), 'Tracker.pdf');
    assert.equal(trackerFileName('', '', 'xlsx'), 'Tracker.xlsx');
    assert.equal(trackerFileName('日本語', '🎄', 'pdf'), 'Tracker.pdf');
  });
});
