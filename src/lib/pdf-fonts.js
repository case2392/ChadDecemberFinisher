// Text handling for the two standard PDF fonts the tracker uses: converting text to
// the WinAnsi encoding, measuring it with the fonts' real advance widths, and fitting
// it into a given width by wrapping or shortening.
//
// "Encoded" text below means a string in which every character code is one WinAnsi
// byte. Encode once with toWinAnsi() and measure, wrap and draw that same string, so
// what is measured is exactly what is printed.

export const HELVETICA = 'Helvetica';
export const HELVETICA_BOLD = 'Helvetica-Bold';

/** Height of a capital letter as a fraction of the font size (both fonts). */
export const CAP_HEIGHT = 0.718;

const FIRST_CODE = 32;

// Advance widths in 1/1000 of the font size for WinAnsi codes 32–255, from the Adobe
// font metrics (AFM) files of the standard 14 fonts.
const WIDTHS = {
  [HELVETICA]: [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350,
    556, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
    350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 350, 500, 667,
    278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
    400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
    667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
    722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
    556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
  ],
  [HELVETICA_BOLD]: [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 350,
    556, 350, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350,
    350, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 350, 500, 667,
    278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333,
    400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611,
    722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
    722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
    556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278,
    611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
  ],
};

// WinAnsi codes 128–159 hold these characters; "\0" marks the five unassigned codes.
const HIGH_BLOCK = '\u20ac\0\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\0\u017d\0'
  + '\0\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\0\u017e\u0178';

const ENCODED = new Map(
  [...HIGH_BLOCK].flatMap((char, index) => (char === '\0' ? [] : [[char, String.fromCharCode(128 + index)]])),
);

/** The ellipsis as encoded text, for shortened labels. */
export const ELLIPSIS = ENCODED.get('\u2026');

// Characters WinAnsi lacks but which have an obvious stand-in.
const STAND_INS = new Map([
  ['\u2010', '-'], ['\u2011', '-'], ['\u2212', '-'],
  ['\u2012', ENCODED.get('\u2013')], ['\u2015', ENCODED.get('\u2014')],
  ['\u2032', "'"], ['\u2033', '"'], ['\u2044', '/'],
  // Letters with a stroke or without a dot have no accent to strip.
  ['\u0141', 'L'], ['\u0142', 'l'], ['\u0110', 'D'], ['\u0111', 'd'], ['\u0131', 'i'],
]);

const SPACE_LIKE = /^[\t\n\r\u00a0\u2000-\u200a\u202f\u205f\u3000]$/;
// Soft hyphens, zero-width characters and emoji variation selectors print nothing.
const INVISIBLE = /^[\u00ad\u200b-\u200d\u2060\ufeff\ufe00-\ufe0f]$/;
const COMBINING_MARKS = /\p{M}/gu;
const REPLACEMENT = '?';

function encodeKnown(char) {
  const code = char.codePointAt(0);
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff && code !== 0xad)) return char;
  if (SPACE_LIKE.test(char)) return ' ';
  if (INVISIBLE.test(char) || code < 0x20 || (code >= 0x7f && code <= 0x9f)) return '';
  return ENCODED.get(char) ?? STAND_INS.get(char);
}

function encodeChar(char) {
  const known = encodeKnown(char);
  if (known !== undefined) return known;
  // Letters with accents WinAnsi lacks keep their base letter; ligatures come apart.
  const pieces = [...char.normalize('NFKD').replace(COMBINING_MARKS, '')].map(encodeKnown);
  return pieces.includes(undefined) ? REPLACEMENT : pieces.join('');
}

/**
 * Encode text for the WinAnsi fonts. Curly quotes, dashes and the other characters
 * WinAnsi has are kept; anything it cannot show becomes "?", so no input can corrupt
 * the file.
 */
export function toWinAnsi(text) {
  let encoded = '';
  for (const char of String(text).normalize('NFC')) encoded += encodeChar(char);
  return encoded;
}

/** Width in points of encoded text set in `font` at `size`. */
export function textWidth(encoded, font, size) {
  const widths = WIDTHS[font];
  let total = 0;
  for (let index = 0; index < encoded.length; index++) total += widths[encoded.charCodeAt(index) - FIRST_CODE];
  return (total * size) / 1000;
}

/** Encoded text shortened with an ellipsis until it fits `maxWidth`. */
export function fitText(encoded, font, size, maxWidth) {
  if (textWidth(encoded, font, size) <= maxWidth) return encoded;
  let kept = encoded;
  while (kept && textWidth(kept + ELLIPSIS, font, size) > maxWidth) kept = kept.slice(0, -1).trimEnd();
  return kept + ELLIPSIS;
}

/** The largest font size from `maxSize` down to `minSize` (in half-point steps) at which the text fits. */
export function fitSize(encoded, font, maxWidth, maxSize, minSize) {
  let size = maxSize;
  while (size > minSize && textWidth(encoded, font, size) > maxWidth) size -= 0.5;
  return Math.max(size, minSize);
}

function splitLongWord(word, font, size, maxWidth) {
  const pieces = [];
  let piece = '';
  for (const char of word) {
    if (piece && textWidth(piece + char, font, size) > maxWidth) {
      pieces.push(piece);
      piece = '';
    }
    piece += char;
  }
  pieces.push(piece);
  return pieces;
}

/**
 * Word-wrap encoded text to `maxWidth`. With `maxLines`, text that needs more lines
 * keeps that many and ends its last line with an ellipsis.
 */
export function wrapText(encoded, font, size, maxWidth, maxLines = Infinity) {
  const lines = [];
  let line = '';
  for (const word of encoded.split(' ').filter(Boolean)) {
    const extended = line ? `${line} ${word}` : word;
    if (textWidth(extended, font, size) <= maxWidth) {
      line = extended;
      continue;
    }
    if (line) lines.push(line);
    const pieces = splitLongWord(word, font, size, maxWidth);
    line = pieces.pop();
    lines.push(...pieces);
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  // The last kept line plus what follows it is always too wide, so this ends in an ellipsis.
  const overflowing = lines.slice(maxLines - 1).join(' ');
  return [...lines.slice(0, maxLines - 1), fitText(overflowing, font, size, maxWidth)];
}
