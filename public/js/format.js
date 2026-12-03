// Dates, times and numbers as people read them. Calendar dates arrive from the server as
// 'YYYY-MM-DD' and are formatted as such (never through the device's timezone);
// instants are shown in the challenge's timezone.

const LOCALE = 'en-US';
const DAY_MS = 86_400_000;
const formatters = new Map();

function formatter(options) {
  const key = JSON.stringify(options);
  let cached = formatters.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(LOCALE, options);
    formatters.set(key, cached);
  }
  return cached;
}

function epochDay(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function formatDate(date, options) {
  return formatter({ timeZone: 'UTC', ...options }).format(epochDay(date) * DAY_MS);
}

export function addDays(date, count) {
  return new Date((epochDay(date) + count) * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `earlier` to `later`. */
export function diffDays(later, earlier) {
  return epochDay(later) - epochDay(earlier);
}

export function listDates(first, last) {
  const dates = [];
  for (let date = first; date <= last; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** 0 for Sunday … 6 for Saturday. */
export function weekdayIndex(date) {
  return new Date(epochDay(date) * DAY_MS).getUTCDay();
}

export const dayOfMonth = (date) => Number(date.slice(8));
export const monthKey = (date) => date.slice(0, 7);

/** "Dec 3" */
export const shortDate = (date) => formatDate(date, { month: 'short', day: 'numeric' });
/** "Thu, Dec 3" */
export const weekdayDate = (date) => formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' });
/** "December 3" */
export const longDate = (date) => formatDate(date, { month: 'long', day: 'numeric' });
/** "Thursday" */
export const weekdayName = (date) => formatDate(date, { weekday: 'long' });
/** "December" */
export const monthName = (date) => formatDate(date, { month: 'long' });
/** "December 2026" */
export const monthAndYear = (date) => formatDate(date, { month: 'long', year: 'numeric' });

/** "December 1–31", or "December 15 – January 14" across months. */
export function dateRange(start, end) {
  if (start === end) return longDate(start);
  if (monthKey(start) === monthKey(end)) return `${longDate(start)}–${dayOfMonth(end)}`;
  return `${longDate(start)} – ${longDate(end)}`;
}

/**
 * "Dec 1–7, 8–14, 15–21": the month is named once, and again whenever it changes
 * ("22–28, Dec 29 – Jan 4, 5–11").
 */
export function weekRanges(weeks) {
  let namedMonth = null;
  return weeks
    .map(({ start, end }) => {
      const crossesMonths = monthKey(start) !== monthKey(end);
      const first = crossesMonths || monthKey(start) !== namedMonth ? shortDate(start) : String(dayOfMonth(start));
      namedMonth = monthKey(end);
      if (start === end) return first;
      return crossesMonths ? `${first} – ${shortDate(end)}` : `${first}–${dayOfMonth(end)}`;
    })
    .join(', ');
}

/** The calendar date an instant falls on in `timeZone`, as 'YYYY-MM-DD'. */
export function dateOfInstant(iso, timeZone) {
  const parts = {};
  const zoned = formatter({ timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' });
  for (const part of zoned.formatToParts(new Date(iso))) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** "3:00 PM" in the challenge's timezone. */
function timeOfInstant(iso, timeZone) {
  return formatter({ timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/**
 * An instant as the screens word it, in the challenge's timezone:
 * `{ day: "Tue, Dec 1", longDay: "December 1", time: "3:00 PM", zone: "Central Time" }`.
 */
function momentParts(iso, { settings, phase }) {
  const date = dateOfInstant(iso, settings.timezone);
  return {
    day: weekdayDate(date),
    longDay: longDate(date),
    time: timeOfInstant(iso, settings.timezone),
    zone: phase.timezone_label,
  };
}

/** The kickoff: when the elapsed ticker starts. */
export const kickoffParts = (state) => momentParts(state.phase.starts_at, state);

/** When check-ins open, which can be earlier in the day than the kickoff. */
export const openingParts = (state) => momentParts(state.phase.checkins_open_at, state);

/** "Tue, Dec 1 at 8:00 AM Central Time" */
export function openingSentence(state) {
  const { day, time, zone } = openingParts(state);
  return `${day} at ${time} ${zone}`;
}

/** The small label beside a page title: "Starts Dec 1", "Day 3 of 31" or "Complete". */
export function challengeDayLabel({ settings, phase }) {
  if (phase.status === 'after') return 'Complete';
  if (phase.day_number === 0) return `Starts ${shortDate(settings.start_date)}`;
  return `Day ${phase.day_number} of ${phase.total_days}`;
}

export function plural(count, one, many = `${one}s`) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

export function formatNumber(value) {
  return value.toLocaleString(LOCALE);
}

/** Big tallies for the stat tiles: "9,431", then "74.4K" once it would crowd the tile. */
export function formatTally(value) {
  if (value < 10_000) return formatNumber(value);
  return new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

/**
 * A time of day written "HH:MM" (24-hour, as the server sends it) the way the app shows
 * times: "19:00" → "7:00 PM", "09:15" → "9:15 AM". Written out rather than left to Intl,
 * which puts a narrow no-break space before "PM" in some browsers and not in others.
 */
export function clockTime(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** "just now", "12 min ago", "3 hr ago", then the date in the challenge's timezone. */
export function timeAgo(iso, nowMs, timeZone) {
  const minutes = Math.floor((nowMs - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} hr ago`;
  return shortDate(dateOfInstant(iso, timeZone));
}

/** "Today", "Yesterday" or "Wed, Dec 2", relative to the server's today. */
export function relativeDay(date, today) {
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  return weekdayDate(date);
}
