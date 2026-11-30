// The team's logo, in its two places on the home view: a scoreboard band under the hero
// and a slowly drifting strip at the very bottom. It is the team's own mark and never
// carries a caption. The shape is one single-colour SVG used as a CSS mask (see
// `.logo-mark` in styles.css), so each place tints it from the tokens.

import { el } from './dom.js';

/** Marks in one copy of the strip: enough that a copy is wider than the widest layout. */
const MARQUEE_MARKS = 14;

const mark = (props = {}) => el('span', { class: 'logo-mark', ...props });

/** The band under the hero: the logo centred, paper on ink. */
export function logoBand() {
  return el('div', { class: 'logo-band' }, mark({ role: 'img', 'aria-label': 'Invictus' }));
}

/**
 * The strip at the bottom of the view. It holds two identical copies of the row and
 * slides left by exactly one copy, which is what makes the loop seamless. Decoration
 * only, so it is hidden from assistive technology.
 */
export function logoMarquee() {
  const row = () => el('span', { class: 'marquee-row' }, Array.from({ length: MARQUEE_MARKS }, () => mark()));
  return el('div', { class: 'logo-marquee', 'aria-hidden': 'true' },
    el('div', { class: 'marquee-window' }, el('div', { class: 'marquee-track' }, row(), row())));
}
