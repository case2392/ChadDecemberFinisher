// When an automatic notification is due. Each one names a wall-clock time in the
// challenge timezone and is sent on every check-in day from that moment for two hours,
// so a cron run that comes late still sends it, but never so late that a morning
// message arrives at night, and never past the end of that day.

import { addDays, checkinsOpenInstant, dateInZone, instantInZone, startOfDayInZone } from './dates.js';

/** The most automatic notifications the organizer can keep. */
export const MAX_SCHEDULES = 10;
/** How long after its time an automatic notification is still sent. */
export const DUE_WINDOW_MS = 2 * 3600_000;

/**
 * When an automatic notification at `time` ("HH:MM") is due on `date` in `timezone`:
 * `{ start, end }` in epoch ms, from the time until two hours later or the end of
 * that day, whichever comes first. `end` is excluded.
 */
export function scheduleWindow(date, time, timezone) {
  const start = instantInZone(date, time, timezone);
  const endOfDay = startOfDayInZone(addDays(date, 1), timezone);
  return { start, end: Math.min(start + DUE_WINDOW_MS, endOfDay) };
}

/**
 * The automatic notifications that are due at `nowMs` and not yet finished today.
 * `schedules` are the enabled ones, `{ id, time, audience, done_on }`, where `done_on`
 * is the last date on which every device it was due for had it. Nothing is due except
 * on a check-in day: the day's time has to come after check-ins open (so nothing goes
 * out on the first morning before they do) and the date must not be after `end_date`.
 *
 * Returns `[{ id, time, audience, due_at }]` in the order of their times, `due_at` the
 * ISO instant of today's time: only devices that had notifications on before it get it.
 */
export function dueSchedules(schedules, settings, nowMs) {
  const today = dateInZone(nowMs, settings.timezone);
  if (today > settings.end_date) return [];
  const opensAt = checkinsOpenInstant(settings);
  return schedules
    .filter((schedule) => schedule.done_on !== today)
    .map((schedule) => ({ schedule, window: scheduleWindow(today, schedule.time, settings.timezone) }))
    .filter(({ window }) => window.start >= opensAt && nowMs >= window.start && nowMs < window.end)
    .sort((a, b) => a.window.start - b.window.start || a.schedule.id - b.schedule.id)
    .map(({ schedule, window }) => ({
      id: schedule.id,
      time: schedule.time,
      audience: schedule.audience,
      due_at: new Date(window.start).toISOString(),
    }));
}
