// The four stat tiles shown on "My December", on the final results screen and in a
// participant's profile: POINTS, RANK, DAYS, STREAK.

import { el, icon } from './dom.js';
import { formatNumber, formatTally, plural } from './format.js';

/** `roomFor` is how many characters fit the tile at full size; longer figures are set smaller. */
function tile(label, figure, { roomFor, key = false, before = null, after = null, detail = null }) {
  const size = figure.length <= roomFor ? null : figure.length === roomFor + 1 ? 'is-long' : 'is-xlong';
  const classes = [key && 'is-key', size].filter(Boolean).join(' ');
  return el('div', { class: classes || null },
    el('dt', {}, label, detail && el('small', {}, detail)),
    el('dd', {}, before, figure, after));
}

/**
 * `user` is any API user shape with points, rank, days, streak and best_streak.
 * `showRank` is false before check-ins open, when everyone would read "#1".
 */
export function statTiles(user, { showRank = true } = {}) {
  const flame = icon('flame', user.streak > 0 ? 'flame' : 'flame is-out');
  const best = user.best_streak > user.streak ? `Best ${formatNumber(user.best_streak)}` : null;
  return el('dl', { class: 'stats stats-4' },
    tile('Points', formatTally(user.points), { roomFor: 3, key: true }),
    showRank
      ? tile('Rank', formatNumber(user.rank), { roomFor: 2, before: el('sup', { 'aria-hidden': 'true' }, '#') })
      : tile('Rank', '–', { roomFor: 2 }),
    tile('Days', formatNumber(user.days), { roomFor: 3 }),
    tile('Streak', formatNumber(user.streak), { roomFor: 2, after: flame, detail: best }));
}

/** "includes 88 pts from an uploaded tracker" — said wherever a score contains organizer-credited points. */
export function bonusSentence(bonusPoints) {
  return `includes ${plural(bonusPoints, 'pt')} from an uploaded tracker`;
}
