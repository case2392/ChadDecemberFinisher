// Calendar and timezone maths. Calendar dates are 'YYYY-MM-DD' strings (which sort and
// compare correctly as plain strings); instants are epoch milliseconds.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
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

/** "3:00 PM" from "15:00" — for sentences shown to people. */
export function describeTime(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** True for a 24-hour wall-clock time written as HH:MM. */
export function isValidTime(value) {
  return typeof value === 'string' && TIME_PATTERN.test(value);
}

const zoneFormatters = new Map();

function zoneFormatter(timeZone) {
  let formatter = zoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    zoneFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function zoneParts(epochMs, timeZone) {
  const parts = {};
  for (const part of zoneFormatter(timeZone).formatToParts(epochMs)) parts[part.type] = part.value;
  return parts;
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

const zoneLabels = new Map();

function genericZoneName(timeZone) {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' });
    return formatter.formatToParts(0).find((part) => part.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/**
 * What people call the zone all year round ("Central Time"). Zones without such a name
 * come back from the runtime as a bare offset ("GMT+00:00"); the IANA id says more than that.
 */
export function timeZoneLabel(timeZone) {
  let label = zoneLabels.get(timeZone);
  if (label === undefined) {
    const name = genericZoneName(timeZone);
    label = name === '' || name.startsWith('GMT') ? timeZone : name;
    zoneLabels.set(timeZone, label);
  }
  return label;
}

/** The calendar date that the instant `epochMs` falls on in `timeZone`. */
export function dateInZone(epochMs, timeZone) {
  const parts = zoneParts(epochMs, timeZone);
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
}

/** How far the zone's wall clock is ahead of UTC at `epochMs`, in milliseconds. */
function utcOffset(epochMs, timeZone) {
  const wholeSecond = Math.floor(epochMs / 1000) * 1000;
  const parts = zoneParts(wholeSecond, timeZone);
  const reading = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return reading - wholeSecond;
}

/** The first whole minute after `earlier` (and no later than `later`) at which the zone has left `oldOffset`. */
function firstMinuteAfterClockChange(earlier, later, oldOffset, timeZone) {
  let before = Math.floor(earlier / MINUTE_MS);
  let reached = Math.ceil(later / MINUTE_MS);
  while (reached - before > 1) {
    const middle = Math.floor((before + reached) / 2);
    if (utcOffset(middle * MINUTE_MS, timeZone) === oldOffset) before = middle;
    else reached = middle;
  }
  return reached * MINUTE_MS;
}

/**
 * The instant (epoch ms) at which a wall clock in `timeZone` reads `time` ("HH:MM") on
 * calendar `date`.
 *
 * A reading is turned into an instant by subtracting the zone's UTC offset, and the
 * offset can differ on either side of a daylight-saving change, so both are tried:
 * - normally exactly one candidate really shows the reading;
 * - when the clocks go back the reading happens twice, and the first occurrence wins;
 * - when the clocks go forward over the reading it never happens, and the answer is the
 *   moment of the change itself: the first valid instant after the gap.
 */
export function instantInZone(date, time, timeZone) {
  const [hours, minutes] = time.split(':').map(Number);
  const reading = epochDay(date) * DAY_MS + (hours * 60 + minutes) * MINUTE_MS;
  const offsetBefore = utcOffset(reading - DAY_MS, timeZone);
  const offsetAfter = utcOffset(reading + DAY_MS, timeZone);
  const showsReading = (instant) => instant + utcOffset(instant, timeZone) === reading;
  const candidates = [reading - offsetBefore, reading - offsetAfter].filter(showsReading);
  if (candidates.length > 0) return Math.min(...candidates);
  return firstMinuteAfterClockChange(reading - offsetAfter, reading - offsetBefore, offsetBefore, timeZone);
}

/**
 * The instant at which calendar `date` begins in `timeZone`. On a day whose local
 * midnight is skipped by a clock change the day begins at the change (01:00 local).
 */
export function startOfDayInZone(date, timeZone) {
  return instantInZone(date, '00:00', timeZone);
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

/** Admins may correct any challenge day up to today. */
export function isAdminEditable(date, settings, today) {
  return isChallengeDay(date, settings) && date <= today;
}

/** The kickoff: the instant the elapsed ticker starts, `kickoff_time` on `start_date` in the challenge zone. */
export function kickoffInstant({ start_date, kickoff_time, timezone }) {
  return instantInZone(start_date, kickoff_time, timezone);
}

/**
 * When check-ins open: `checkin_open_time` on `start_date` in the challenge zone. It is
 * its own instant, normally earlier in the day than the kickoff, so people can log from
 * the morning of day 1.
 */
export function checkinsOpenInstant({ start_date, checkin_open_time, timezone }) {
  return instantInZone(start_date, checkin_open_time, timezone);
}

/** "December 1 at 8:00 AM Central Time" — when check-ins open, for messages shown to people. */
export function describeCheckinOpening({ start_date, checkin_open_time, timezone }) {
  return `${describeDate(start_date)} at ${describeTime(checkin_open_time)} ${timeZoneLabel(timezone)}`;
}

/**
 * The `phase` object of the API: where "now" sits relative to the challenge.
 *
 * Two instants on the start date matter and they are independent. The kickoff decides
 * the status (and with it the elapsed ticker). The check-in opening decides whether
 * anything can be logged. Day numbers simply follow the calendar.
 */
export function computePhase(settings, nowMs) {
  const { start_date: startDate, end_date: endDate, timezone } = settings;
  const kickoff = kickoffInstant(settings);
  const checkinsOpenAt = checkinsOpenInstant(settings);
  const checkinsOpen = nowMs >= checkinsOpenAt;
  const today = dateInZone(nowMs, timezone);
  const totalDays = diffDays(endDate, startDate) + 1;
  const weeks = buildWeeks(startDate, endDate);

  let status = 'before';
  if (nowMs >= kickoff) status = today > endDate ? 'after' : 'live';

  return {
    status,
    today,
    day_number: Math.min(Math.max(diffDays(today, startDate) + 1, 0), totalDays),
    total_days: totalDays,
    week_index: Math.min(Math.max(weekIndexOf(today, startDate), 0), weeks.length - 1),
    weeks,
    starts_at: new Date(kickoff).toISOString(),
    ends_at: new Date(startOfDayInZone(addDays(endDate, 1), timezone)).toISOString(),
    checkins_open_at: new Date(checkinsOpenAt).toISOString(),
    checkins_open: checkinsOpen,
    editable_dates: checkinsOpen ? editableDates(settings, today) : [],
    timezone_label: timeZoneLabel(timezone),
  };
}
