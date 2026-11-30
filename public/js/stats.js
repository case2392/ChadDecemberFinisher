// The four stat tiles shown on "My December", on the final results screen and in a
// participant's profile: POINTS, RANK, DAYS, STREAK.

import { el, icon } from './dom.js';
import { formatNumber, plural } from './format.js';

function tile(label, value, { key = false, detail = null } = {}) {
  return el('div', { class: key ? 'is-key' : null },
    el('dt', {}, label, detail && el('small', {}, detail)),
    el('dd', {}, value));
}

/**
 * `user` is any API user shape with points, rank, days, streak and best_streak.
 * `showRank` is false before the kickoff, when everyone would read "#1".
 */
export function statTiles(user, { showRank = true } = {}) {
  const flame = icon('flame', user.streak > 0 ? 'flame' : 'flame is-out');
  const best = user.best_streak > user.streak ? `Best ${formatNumber(user.best_streak)}` : null;
  return el('dl', { class: 'stats stats-4' },
    tile('Points', formatNumber(user.points), { key: true }),
    tile('Rank', showRank ? [el('sup', { 'aria-hidden': 'true' }, '#'), formatNumber(user.rank)] : '–'),
    tile('Days', formatNumber(user.days)),
    tile('Streak', [formatNumber(user.streak), flame], { detail: best }));
}

/** "includes 88 pts from an uploaded tracker" — said wherever a score contains organizer-credited points. */
export function bonusSentence(bonusPoints) {
  return `includes ${plural(bonusPoints, 'pt')} from an uploaded tracker`;
}
