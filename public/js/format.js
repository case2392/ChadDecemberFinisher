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

/** "Dec 1–7, 8–14, 15–21": the month is named once, and again whenever it changes. */
export function weekRanges(weeks) {
  let namedMonth = null;
  return weeks
    .map(({ start, end }) => {
      const first = monthKey(start) === namedMonth ? String(dayOfMonth(start)) : shortDate(start);
      namedMonth = monthKey(end);
      if (start === end) return first;
      return monthKey(start) === monthKey(end) ? `${first}–${dayOfMonth(end)}` : `${first} – ${shortDate(end)}`;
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
export function timeOfInstant(iso, timeZone) {
  return formatter({ timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/**
 * When the challenge kicks off, in the pieces the screens need:
 * `{ day: "Tue, Dec 1", longDay: "December 1", time: "3:00 PM", zone: "Central Time" }`.
 */
export function kickoffParts({ settings, phase }) {
  const date = dateOfInstant(phase.starts_at, settings.timezone);
  return {
    day: weekdayDate(date),
    longDay: longDate(date),
    time: timeOfInstant(phase.starts_at, settings.timezone),
    zone: phase.timezone_label,
  };
}

/** "Tue, Dec 1 at 3:00 PM Central Time" */
export function kickoffSentence(state) {
  const { day, time, zone } = kickoffParts(state);
  return `${day} at ${time} ${zone}`;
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

/** "184 KB", "1.2 MB" */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`;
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
