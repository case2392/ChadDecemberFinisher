// Formatting and calendar-date arithmetic. Dates ("2026-12-10") always come from the
// server; they are parsed as UTC here purely so that arithmetic and weekday names do
// not depend on where the organizer's device happens to be.

const LOCALE = 'en-US';
const DAY_MS = 86_400_000;

function dateToUtc(date) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function utcFormatter(options) {
  return new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', ...options });
}

const dayFormat = utcFormatter({ weekday: 'short', month: 'short', day: 'numeric' });
const shortDayFormat = utcFormatter({ month: 'short', day: 'numeric' });
const monthFormat = utcFormatter({ month: 'short' });
const zoneFormatters = new Map();

function zoneFormatter(timeZone, withTime) {
  const key = `${timeZone}|${withTime}`;
  if (!zoneFormatters.has(key)) {
    const options = { timeZone, month: 'short', day: 'numeric' };
    if (withTime) Object.assign(options, { hour: 'numeric', minute: '2-digit' });
    zoneFormatters.set(key, new Intl.DateTimeFormat(LOCALE, options));
  }
  return zoneFormatters.get(key);
}

export function isDate(text) {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(dateToUtc(text))
    && new Date(dateToUtc(text)).toISOString().slice(0, 10) === text;
}

export function addDays(date, count) {
  return new Date(dateToUtc(date) + count * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `earlier` to `later`. */
export function diffDays(later, earlier) {
  return Math.round((dateToUtc(later) - dateToUtc(earlier)) / DAY_MS);
}

/** Every date from `start` to `end`, both included. */
export function listDates(start, end) {
  const dates = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date) {
  return new Date(dateToUtc(date)).getUTCDay();
}

export function dayOfMonth(date) {
  return Number(date.slice(8));
}

/** "Thu, Dec 10" */
export function formatDay(date) {
  return dayFormat.format(dateToUtc(date));
}

/** "Dec 10" */
export function formatShortDay(date) {
  return shortDayFormat.format(dateToUtc(date));
}

/** "Dec" */
export function formatMonthName(date) {
  return monthFormat.format(dateToUtc(date));
}

/** How long ago a logged date was, counted in challenge days: "Today", "Yesterday", "3 days ago". */
export function relativeDay(date, today) {
  const days = diffDays(today, date);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return `${days} days ago`;
}

/** A moment ("2026-12-10T02:30:00Z") as a day in the challenge timezone: "Dec 9". */
export function formatInstantDay(iso, timeZone) {
  return zoneFormatter(timeZone, false).format(new Date(iso));
}

/** A moment in the challenge timezone with the time: "Dec 9, 8:30 PM". */
export function formatInstant(iso, timeZone) {
  return zoneFormatter(timeZone, true).format(new Date(iso));
}

/** A moment of the challenge the way the public site words it: "Tue, Dec 1 at 3:00 PM Central Time". */
function formatMoment(iso, phase, settings) {
  const options = { timeZone: settings.timezone };
  const instant = new Date(iso);
  const day = new Intl.DateTimeFormat(LOCALE, { ...options, weekday: 'short', month: 'short', day: 'numeric' }).format(instant);
  const time = new Intl.DateTimeFormat(LOCALE, { ...options, hour: 'numeric', minute: '2-digit' }).format(instant);
  return `${day} at ${time} ${phase.timezone_label}`;
}

/** When the elapsed timer starts. */
export const formatKickoff = (phase, settings) => formatMoment(phase.starts_at, phase, settings);

/** When check-ins open, which is normally earlier on the first day than the kickoff. */
export const formatCheckinOpening = (phase, settings) => formatMoment(phase.checkins_open_at, phase, settings);

export function formatNumber(value) {
  return value.toLocaleString(LOCALE);
}

/** "1 day", "3 days", "1,204 activities". */
export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

/** A wall-clock time ("19:00", "05:15") the way the public site writes it: "7:00 PM", "5:15 AM". */
export function formatClockTime(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** Characters as a person counts them, so an emoji is one. Matches the server's limits. */
export function characterCount(text) {
  return [...text].length;
}
