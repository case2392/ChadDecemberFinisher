// The hero's title lockup: the title in big stacked lines, sized so the widest line
// fills the column, with a four-character subtitle (a year) stacked beside the last line.

import { el } from './dom.js';

const MEASURE_SIZE_PX = 100;
const MIN_SIZE_PX = 40;
/** Largest type size as a share of the column width (90px in the 350px phone column). */
const MAX_SIZE_RATIO = 90 / 350;

function lineCountFor(words, characters) {
  if (words.length === 1) return 1;
  if (characters <= 26) return 2;
  if (characters <= 44) return Math.min(3, words.length);
  return Math.min(4, words.length);
}

/** Splits words into `lineCount` consecutive lines so that the longest line is as short as possible. */
function balance(words, lineCount) {
  if (lineCount === 1) return [words.join(' ')];
  let best = null;
  for (let cut = 1; cut <= words.length - (lineCount - 1); cut++) {
    const lines = [words.slice(0, cut).join(' '), ...balance(words.slice(cut), lineCount - 1)];
    const longest = Math.max(...lines.map((line) => line.length));
    if (!best || longest < best.longest) best = { lines, longest };
  }
  return best.lines;
}

export function titleLines(title) {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return balance(words, lineCountFor(words, title.trim().length));
}

const isStackable = (subtitle) => /^\S{4}$/u.test(subtitle);

export function buildLockup(title, subtitle) {
  const lines = titleLines(title);
  const label = [title, subtitle].filter(Boolean).join(' ');
  const lockup = el('h1', { class: 'lockup', 'aria-label': label });
  lines.forEach((line, index) => {
    const isLast = index === lines.length - 1;
    if (isLast && isStackable(subtitle)) {
      const characters = [...subtitle];
      lockup.append(el('span', { class: 'lockup-line lockup-last', 'aria-hidden': 'true' },
        line,
        el('span', { class: 'lockup-year' },
          el('span', {}, characters.slice(0, 2).join('')),
          el('span', {}, characters.slice(2).join('')))));
    } else {
      lockup.append(el('span', { class: 'lockup-line', 'aria-hidden': 'true' }, line));
    }
  });
  if (subtitle && !isStackable(subtitle)) {
    lockup.append(el('span', { class: 'lockup-sub', 'aria-hidden': 'true' }, subtitle));
  }
  return lockup;
}

/** Sets the type size so the widest line fits the column the lockup sits in. */
export function fitLockup(lockup) {
  const column = lockup.parentElement?.getBoundingClientRect().width ?? 0;
  if (column === 0) return;
  lockup.classList.remove('is-wrapping');
  lockup.style.maxWidth = 'none';
  lockup.style.setProperty('--lockup-size', `${MEASURE_SIZE_PX}px`);
  const widest = lockup.getBoundingClientRect().width;
  lockup.style.maxWidth = '';

  const fitted = Math.floor((column / widest) * MEASURE_SIZE_PX * 10) / 10;
  const size = Math.min(fitted, Math.round(column * MAX_SIZE_RATIO * 10) / 10);
  // One very long word would shrink the title to nothing: stop at a readable size and let it wrap.
  lockup.classList.toggle('is-wrapping', size < MIN_SIZE_PX);
  lockup.style.setProperty('--lockup-size', `${Math.max(size, MIN_SIZE_PX)}px`);
}
