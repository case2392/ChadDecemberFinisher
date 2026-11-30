// The static lines shown before something begins — "Kicks off Tue, Dec 1 at 3:00 PM
// Central Time", "Check-ins open Tue, Dec 1 at 8:00 AM Central Time" — set as a
// scoreboard block. They state a time; nothing in this app counts down to one.

import { el } from './dom.js';
import { fitText } from './fit.js';

const HEADLINE_SIZE = { minSize: 24, maxSize: 46 };

/** `lead` is "Kicks off" or "Check-ins open"; `moment` comes from kickoffParts or openingParts. */
export function buildStartLine(lead, { day, time, zone }) {
  return el('p', { class: 'startline' },
    el('span', { class: 'startline-day' }, `${lead} ${day}`),
    ' ',
    el('span', { class: 'startline-time' }, `at ${time} ${zone}`));
}

/** Sizes the first line to fill the block; on a very narrow screen it is allowed to wrap instead. */
export function fitStartLine(line) {
  if (!line?.isConnected) return;
  const headline = line.firstElementChild;
  headline.classList.remove('is-wrapping');
  const fitted = fitText(headline, HEADLINE_SIZE);
  headline.classList.toggle('is-wrapping', fitted !== null && !fitted.fits);
}
