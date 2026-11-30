// Calendar and timezone maths. Calendar dates are 'YYYY-MM-DD' strings (which sort and
// compare correctly as plain strings); instants are epoch milliseconds.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function epochDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function fromEpochDay(dayCount) {
  return new Date(dayCount * DAY_MS).toISOString().slice(0, 10);
}

/** True for a real calendar date written as YYYY-MM-DD (rejects 2026-02-30 and the like). */
export function isValidDate(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  if (year < 1970 || year > 9999) return false;
  return fromEpochDay(epochDay(value)) === value;
}

export function addDays(date, count) {
  return fromEpochDay(epochDay(date) + count);
}

/** Whole days from `earlier` to `later` (negative when `later` is before `earlier`). */
export function diffDays(later, earlier) {
  return epochDay(later) - epochDay(earlier);
}

/** Every date from `first` to `last` inclusive, ascending. */
export function listDates(first, last) {
  const dates = [];
  for (let day = epochDay(first); day <= epochDay(last); day++) dates.push(fromEpochDay(day));
  return dates;
}

/** "December 1" — for sentences shown to people. */
export function describeDate(date) {
  const [, month, day] = date.split('-').map(Number);
  return `${MONTH_NAMES[month - 1]} ${day}`;
}

const zoneFormatters = new Map();

function zoneFormatter(timeZone) {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * The canonical spelling of an IANA zone name ("america/chicago" → "America/Chicago"),
 * or null when the runtime does not know the zone. Fixed offsets such as "+05:00" are
 * rejected: a challenge timezone has to follow a real place's clock.
 */
export function canonicalTimeZone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z]/.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The calendar date that the instant `epochMs` falls on in `timeZone`. */
export function dateInZone(epochMs, timeZone) {
  const parts = {};
  for (const part of zoneFormatter(timeZone).formatToParts(epochMs)) parts[part.type] = part.value;
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
}

/**
 * The instant (epoch ms) at which calendar `date` begins in `timeZone`.
 *
 * Found by searching for the first minute whose local date has reached `date`, rather
 * than by subtracting a UTC offset: that stays correct on days when a daylight-saving
 * change removes local midnight (the day then begins at 01:00) or repeats it.
 * Whole minutes are enough because zone offsets and transitions fall on minute boundaries.
 */
export function startOfDayInZone(date, timeZone) {
  // UTC offsets range from −12:00 to +14:00, which bounds where the local day can begin.
  const utcMidnightMinute = epochDay(date) * 1440;
  let before = utcMidnightMinute - 14 * 60 - 1;
  let reached = utcMidnightMinute + 12 * 60;
  while (reached - before > 1) {
    const middle = Math.floor((before + reached) / 2);
    if (dateInZone(middle * MINUTE_MS, timeZone) >= date) reached = middle;
    else before = middle;
  }
  return reached * MINUTE_MS;
}

/** Seven-day blocks counted from the start date; the last one may be shorter. */
export function buildWeeks(startDate, endDate) {
  const weeks = [];
  for (let start = startDate; start <= endDate; start = addDays(start, 7)) {
    const fullWeekEnd = addDays(start, 6);
    weeks.push({ index: weeks.length, start, end: fullWeekEnd < endDate ? fullWeekEnd : endDate });
  }
  return weeks;
}

/** Zero-based challenge week containing `date` (negative before the start date). */
export function weekIndexOf(date, startDate) {
  return Math.floor(diffDays(date, startDate) / 7);
}

export function isChallengeDay(date, { start_date, end_date }) {
  return date >= start_date && date <= end_date;
}

/** Dates a participant may still log or change: today back through the grace days. */
export function editableDates({ start_date, end_date, grace_days }, today) {
  const earliestAllowed = addDays(today, -grace_days);
  const first = earliestAllowed > start_date ? earliestAllowed : start_date;
  const last = today < end_date ? today : end_date;
  return first <= last ? listDates(first, last) : [];
}

/** Admins may correct any challenge day that has already begun. */
export function isAdminEditable(date, settings, today) {
  return isChallengeDay(date, settings) && date <= today;
}

/** The `phase` object of the API: where "now" sits relative to the challenge. */
export function computePhase(settings, nowMs) {
  const { start_date: startDate, end_date: endDate, timezone } = settings;
  const today = dateInZone(nowMs, timezone);
  const totalDays = diffDays(endDate, startDate) + 1;
  const weeks = buildWeeks(startDate, endDate);

  let status = 'live';
  if (today < startDate) status = 'before';
  else if (today > endDate) status = 'after';

  const daysSinceStart = diffDays(today, startDate);
  return {
    status,
    today,
    day_number: Math.min(Math.max(daysSinceStart + 1, 0), totalDays),
    total_days: totalDays,
    week_index: Math.min(Math.max(weekIndexOf(today, startDate), 0), weeks.length - 1),
    weeks,
    starts_at: new Date(startOfDayInZone(startDate, timezone)).toISOString(),
    ends_at: new Date(startOfDayInZone(addDays(endDate, 1), timezone)).toISOString(),
    editable_dates: editableDates(settings, today),
  };
}
