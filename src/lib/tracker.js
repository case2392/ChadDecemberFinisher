// What the downloadable trackers say, worked out once from the live settings and
// activity list so the PDF and the spreadsheet always agree with each other and with
// the site. Nothing here knows about page layout or file formats.

import { buildWeeks, describeDate, diffDays, listDates, weekIndexOf } from './dates.js';
import { buildScoring } from './scoring.js';

const EN_DASH = '\u2013';
const WEEKDAY_INITIALS = 'SMTWTFS';

/** The three tiers in the order they are printed, with how often each one can be ticked. */
const TIERS = [
  { key: 'daily', name: 'Daily', frequency: () => 'every day' },
  { key: 'weekly', name: 'Weekly', frequency: () => 'once per week' },
  { key: 'monthly', name: 'Monthly', frequency: (month) => (month ? `once in ${month}` : 'once') },
];

function monthName(date) {
  return describeDate(date).split(' ')[0];
}

function shortMonth(date) {
  return monthName(date).slice(0, 3);
}

function year(date) {
  return date.slice(0, 4);
}

function dayOfMonth(date) {
  return Number(date.slice(8));
}

function sameMonth(first, last) {
  return first.slice(0, 7) === last.slice(0, 7);
}

function weekdayInitial(date) {
  return WEEKDAY_INITIALS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** "December 1–31, 2026", "November 15 – December 31, 2026", "December 15, 2026 – January 14, 2027". */
function describeRange(first, last) {
  if (first === last) return `${describeDate(first)}, ${year(first)}`;
  if (sameMonth(first, last)) return `${describeDate(first)}${EN_DASH}${dayOfMonth(last)}, ${year(first)}`;
  if (year(first) === year(last)) return `${describeDate(first)} ${EN_DASH} ${describeDate(last)}, ${year(last)}`;
  return `${describeDate(first)}, ${year(first)} ${EN_DASH} ${describeDate(last)}, ${year(last)}`;
}

/** "Dec 1–7", "Dec 29–Jan 4", "Dec 31": short enough to head a column. */
function describeShortRange(first, last) {
  const start = `${shortMonth(first)} ${dayOfMonth(first)}`;
  if (first === last) return start;
  if (sameMonth(first, last)) return `${start}${EN_DASH}${dayOfMonth(last)}`;
  return `${start}${EN_DASH}${shortMonth(last)} ${dayOfMonth(last)}`;
}

export function formatPoints(points) {
  return points === 1 ? '1 pt' : `${points} pts`;
}

/** "3 pts each" when every activity is worth the same, otherwise the range: "1–5 pts each". */
function describePointsEach(activities) {
  const values = activities.map((activity) => activity.points);
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  return lowest === highest ? `${formatPoints(lowest)} each` : `${lowest}${EN_DASH}${formatPoints(highest)} each`;
}

/** Text on one line: runs of spaces, tabs and line breaks become a single space. */
function tidy(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function joinWords(...parts) {
  return parts.map(tidy).filter(Boolean).join(' ');
}

/** One tier of the model from its activities (at least one). */
function buildTier({ key, name, frequency }, activities, singleMonth) {
  const [first] = activities;
  return {
    key,
    name,
    rule: `${describePointsEach(activities)}, ${frequency(singleMonth)}`,
    // The shared value when every activity in the tier scores the same, otherwise null.
    pointsEach: activities.every((activity) => activity.points === first.points) ? first.points : null,
    activities: activities.map(({ label, points }) => ({ label: tidy(label), points })),
  };
}

/**
 * Everything a blank tracker shows.
 *
 * `activities` are the active ones in display order; `origin` is the site's own origin
 * ("https://example.com"), used to tell people where to upload the finished tracker.
 * Tiers without activities are left out of `tiers`, so the renderers simply skip them.
 */
export function buildTrackerModel({ title, subtitle, startDate, endDate, activities, origin }) {
  const name = joinWords(title, subtitle);
  const weeks = buildWeeks(startDate, endDate).map((week) => ({
    number: week.index + 1,
    firstDay: diffDays(week.start, startDate),
    dayCount: diffDays(week.end, week.start) + 1,
    range: describeShortRange(week.start, week.end),
  }));
  const days = listDates(startDate, endDate).map((date) => ({
    date,
    dayOfMonth: dayOfMonth(date),
    weekday: weekdayInitial(date),
    month: shortMonth(date),
    weekIndex: weekIndexOf(date, startDate),
  }));
  const singleMonth = sameMonth(startDate, endDate) ? monthName(startDate) : '';
  const tiers = TIERS.flatMap((tier) => {
    const own = activities.filter((activity) => activity.tier === tier.key);
    return own.length ? [buildTier(tier, own, singleMonth)] : [];
  });
  const address = `${String(origin ?? '').replace(/\/+$/, '')}/#rules`;

  return {
    name,
    dateRange: describeRange(startDate, endDate),
    days,
    weeks,
    tiers,
    pointsSummary: tiers.map((tier) => `${tier.name}: ${tier.rule}`).join(' · '),
    maxPoints: buildScoring(activities, days.length, weeks.length).max_points,
    upload: {
      url: address,
      // Without the scheme: shorter to print and still what people type into a browser.
      address: address.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ''),
      fileName: joinWords('Your Name -', name),
    },
  };
}

/**
 * Download name for a tracker: title and subtitle with every run of other characters
 * turned into a hyphen, e.g. "Spring-Sprint-2027-Tracker.pdf". Accented letters
 * keep their base letter so the name stays readable in plain ASCII.
 */
export function trackerFileName(title, subtitle, ext) {
  const words = joinWords(title, subtitle, 'Tracker')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  return `${words.join('-')}.${ext}`;
}
