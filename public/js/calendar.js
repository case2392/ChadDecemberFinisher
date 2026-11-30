// The month grid used on "My December" and in a participant's profile: one cell per
// challenge day, laid out on real weekdays, one block per calendar month.

import { el } from './dom.js';
import { dayOfMonth, listDates, monthAndYear, monthKey, weekdayIndex } from './format.js';

const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const HEAT_LEVELS = 4;

/** 1–4: how full a logged day was, by the share of daily activities done. */
export function heatLevel(dailyDone, dailyTotal) {
  const share = dailyTotal > 0 ? dailyDone / dailyTotal : 0;
  if (share >= 0.85) return 4;
  if (share >= 0.6) return 3;
  if (share >= 0.35) return 2;
  return 1;
}

function legend() {
  const swatches = Array.from({ length: HEAT_LEVELS }, (_, index) => el('i', { class: `l${index + 1}` }));
  return el('div', { class: 'legend', 'aria-hidden': 'true' }, el('span', {}, 'Less'), swatches, el('span', {}, 'More'));
}

function monthsOf(startDate, endDate) {
  const months = new Map();
  for (const date of listDates(startDate, endDate)) {
    const key = monthKey(date);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(date);
  }
  return [...months.values()];
}

/**
 * Builds the calendar. `describe(date)` returns `{ className, label }` for a day, and
 * `onPick(date, cell)`, when given, makes past and present days tappable.
 * `isPickable(date)` says which.
 */
export function buildCalendar({ startDate, endDate, describe, onPick = null, isPickable = () => false }) {
  return monthsOf(startDate, endDate).map((dates, monthIndex) => {
    const title = monthAndYear(dates[0]);
    const grid = el('div', { class: 'cal-grid' });
    for (const initial of WEEKDAY_INITIALS) grid.append(el('span', { class: 'wd', 'aria-hidden': 'true' }, initial));
    for (let blank = 0; blank < weekdayIndex(dates[0]); blank++) grid.append(el('span', { class: 'day blank', 'aria-hidden': 'true' }));

    for (const date of dates) {
      const { className, label } = describe(date);
      const number = dayOfMonth(date);
      if (onPick && isPickable(date)) {
        const cell = el('button', { class: `day ${className}`, type: 'button', 'aria-label': label, dataset: { date } }, number);
        cell.addEventListener('click', () => onPick(date, cell));
        grid.append(cell);
      } else {
        grid.append(el('span', { class: `day ${className}`, role: 'img', 'aria-label': label, dataset: { date } }, number));
      }
    }

    return el('section', { class: 'cal', 'aria-label': title },
      el('div', { class: 'cal-head' }, el('h2', { class: 'sec-title' }, title), monthIndex === 0 && legend()),
      grid);
  });
}
