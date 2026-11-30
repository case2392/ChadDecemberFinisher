// The three activity tiers and the wording of their rules, worked out from the live
// activity list so it stays true when the organizer edits activities or points.

import { monthKey, monthName } from './format.js';

export const TIER_KEYS = ['daily', 'weekly', 'monthly'];

/** `{ daily: [...], weekly: [...], monthly: [...] }` in the server's order. */
export function groupByTier(activities) {
  const groups = { daily: [], weekly: [], monthly: [] };
  for (const activity of activities) groups[activity.tier].push(activity);
  return groups;
}

function pointsSpread(activities) {
  const values = activities.map((activity) => activity.points);
  return { low: Math.min(...values), high: Math.max(...values) };
}

/** What goes in the small tier square: the points when every activity is worth the same, else the range. */
export function badgeText(activities) {
  const { low, high } = pointsSpread(activities);
  return low === high ? String(low) : `${low}–${high}`;
}

export function hasMixedPoints(activities) {
  const { low, high } = pointsSpread(activities);
  return low !== high;
}

/** "1 pt each", "3 pts each", "1–3 pts each"; with `long`, "1 point each". A single activity drops "each". */
export function pointsEach(activities, { long = false } = {}) {
  const { low, high } = pointsSpread(activities);
  const unit = long ? (high === 1 ? 'point' : 'points') : high === 1 ? 'pt' : 'pts';
  const amount = low === high ? String(low) : `${low}–${high}`;
  return activities.length === 1 ? `${amount} ${unit}` : `${amount} ${unit} each`;
}

const isSingleMonth = ({ start_date: startDate, end_date: endDate }) => monthKey(startDate) === monthKey(endDate);

/** "in December", or "in the challenge" when it runs across more than one month. */
export function monthScope(settings) {
  return isSingleMonth(settings) ? `in ${monthName(settings.start_date)}` : 'in the challenge';
}

/**
 * What the once-per-challenge tier is called: "This month" as a heading, "once-this-month"
 * in a sentence and "Monthly" as a label, unless the challenge spans more than one month.
 */
export function monthlyTierNames(settings) {
  return isSingleMonth(settings)
    ? { heading: 'This month', adjective: 'once-this-month', short: 'Monthly' }
    : { heading: 'One time', adjective: 'one-time', short: 'One-time' };
}

/** Zero-based challenge week of a date: seven-day blocks counted from the start date. */
export function weekIndexOf(date, startDate) {
  const days = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000;
  return Math.floor(days / 7);
}
