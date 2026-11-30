// Deciding which activities of a requested check-in may be saved.

import { weekIndexOf } from './dates.js';
import { ValidationError } from './validate.js';

const MAX_IDS_PER_SAVE = 500;

/** Validates the `activities` field of a save and returns unique ids in ascending order. */
export function parseActivityIds(value) {
  if (!Array.isArray(value)) {
    throw new ValidationError('activities', 'Send the list of activities you did as "activities": [ids].');
  }
  if (value.length > MAX_IDS_PER_SAVE) {
    throw new ValidationError('activities', 'That list of activities is too long.');
  }
  const ids = new Set();
  for (const entry of value) {
    const id = typeof entry === 'string' && /^\d{1,9}$/.test(entry) ? Number(entry) : entry;
    if (!Number.isInteger(id) || id < 1) {
      throw new ValidationError('activities', 'Every entry in the activities list must be an activity id (a whole number).');
    }
    ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}

/** The other date (if any) on which a once-per-week or once-per-challenge activity already counts. */
function alreadyCountedOn(activity, date, startDate, loggedDays) {
  const week = weekIndexOf(date, startDate);
  const clashes = loggedDays
    .filter((day) => day.date !== date && day.activities.includes(activity.id))
    .filter((day) => activity.tier === 'monthly' || weekIndexOf(day.date, startDate) === week)
    .map((day) => day.date)
    .sort();
  return clashes[0] ?? null;
}

/**
 * Splits requested activity ids into those that can be saved for `date` and those that
 * cannot, with the reason for each.
 *
 * - `activitiesById`: Map of every activity, archived ones included.
 * - `loggedDays`: the participant's existing check-ins, `{ date, activities }`.
 * - `keepArchived`: archived ids allowed to stay because they are already on this date
 *   (only admins get this; nobody can newly log an archived activity).
 */
export function resolveCheckin({ requestedIds, date, startDate, activitiesById, loggedDays, keepArchived = new Set() }) {
  const accepted = [];
  const ignored = [];
  for (const id of requestedIds) {
    const activity = activitiesById.get(id);
    if (!activity) {
      ignored.push({ id, reason: 'unknown' });
    } else if (activity.archived && !keepArchived.has(id)) {
      ignored.push({ id, reason: 'archived' });
    } else if (activity.tier === 'daily') {
      accepted.push(id);
    } else {
      const usedOn = alreadyCountedOn(activity, date, startDate, loggedDays);
      if (usedOn) ignored.push({ id, reason: `${activity.tier}_done`, on: usedOn });
      else accepted.push(id);
    }
  }
  return { accepted, ignored };
}
