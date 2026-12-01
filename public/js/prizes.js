// "Prizes": what first, second and third place on the final leaderboard win, in the
// organizer's own words. Shown above the leaderboard and under Rules. A place without a
// prize is left out, and with no prize at all there is no section.

import { el } from './dom.js';

const PLACES = [
  { key: 'prize_1', place: 1, label: '1st' },
  { key: 'prize_2', place: 2, label: '2nd' },
  { key: 'prize_3', place: 3, label: '3rd' },
];

/** Changes exactly when the section would, so a view can skip redrawing it. */
export function prizesKey(settings) {
  return JSON.stringify(PLACES.map(({ key }) => settings[key] ?? ''));
}

/** The section, or null when the organizer has set no prize. */
export function prizesSection(settings) {
  const rows = PLACES.filter(({ key }) => (settings[key] ?? '').trim() !== '');
  if (rows.length === 0) return null;
  return el('section', { class: 'prizes' },
    el('h2', { class: 'sec-head' }, 'Prizes'),
    el('p', { class: 'prizes-note' }, 'Top 3 on the final leaderboard win'),
    el('ul', { class: 'prize-list' }, rows.map(({ key, place, label }) => el('li', { class: `prize prize-${place}` },
      el('span', { class: 'prize-place' }, label),
      el('span', { class: 'prize-text' }, settings[key].trim())))));
}
