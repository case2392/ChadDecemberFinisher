// "Why we do this": the organizer's own words, typeset. Plain text in, paragraphs out;
// a blank line starts a new paragraph.

import { el } from './dom.js';

const DROP_CAP_MIN_LENGTH = 120;
const CLOSING_LINE_MAX_LENGTH = 60;

function paragraphsOf(text) {
  return text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
}

/** The section, or null when the organizer left the text empty. */
export function whySection(text) {
  const paragraphs = paragraphsOf(text ?? '');
  if (paragraphs.length === 0) return null;

  const section = el('section', { class: 'why' }, el('h2', { class: 'sec-head' }, 'Why we do this'));
  paragraphs.forEach((paragraph, index) => {
    const isLast = index === paragraphs.length - 1;
    // A long opening paragraph gets a drop cap; a short final one is set as the closing line.
    const isLead = index === 0 && paragraph.length >= DROP_CAP_MIN_LENGTH && /^\p{L}/u.test(paragraph);
    const isClose = isLast && paragraphs.length > 1 && paragraph.length < CLOSING_LINE_MAX_LENGTH;
    section.append(el('p', { class: isLead ? 'why-lead' : isClose ? 'why-close' : null }, paragraph));
  });
  return section;
}
