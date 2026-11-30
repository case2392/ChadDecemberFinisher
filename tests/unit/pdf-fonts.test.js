import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ELLIPSIS,
  HELVETICA,
  HELVETICA_BOLD,
  fitSize,
  fitText,
  textWidth,
  toWinAnsi,
  wrapText,
} from '../../src/lib/pdf-fonts.js';

function codes(encoded) {
  return [...encoded].map((char) => char.charCodeAt(0));
}

function assertClose(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
}

describe('textWidth', () => {
  test('matches the published Helvetica advance widths', () => {
    // Widths per 1000 units of font size, from the Adobe metrics for Helvetica.
    const known = { ' ': 278, A: 667, W: 944, i: 222, m: 833, 0: 556, '.': 278, '@': 1015, '(': 333 };
    for (const [char, width] of Object.entries(known)) assertClose(textWidth(char, HELVETICA, 1000), width);
    assertClose(textWidth('Hello', HELVETICA, 10), 22.78);
    assertClose(textWidth('AW', HELVETICA, 12), ((667 + 944) * 12) / 1000);
  });

  test('matches the published Helvetica-Bold advance widths', () => {
    const known = { ' ': 278, A: 722, W: 944, i: 278, m: 889, 0: 556, '.': 278, '@': 975, '!': 333 };
    for (const [char, width] of Object.entries(known)) assertClose(textWidth(char, HELVETICA_BOLD, 1000), width);
    assertClose(textWidth('Hello', HELVETICA_BOLD, 10), 24.45);
  });

  test('digits are all the same width, so numbers line up', () => {
    for (const font of [HELVETICA, HELVETICA_BOLD]) {
      for (const digit of '0123456789') assertClose(textWidth(digit, font, 1000), 556);
    }
  });

  test('knows the WinAnsi characters above ASCII', () => {
    assertClose(textWidth(toWinAnsi('\u2013'), HELVETICA, 1000), 556);
    assertClose(textWidth(toWinAnsi('\u2014'), HELVETICA, 1000), 1000);
    assertClose(textWidth(ELLIPSIS, HELVETICA, 1000), 1000);
    assertClose(textWidth(toWinAnsi('\u00e9'), HELVETICA, 1000), 556);
    assertClose(textWidth(toWinAnsi('\u201c\u201d'), HELVETICA_BOLD, 1000), 1000);
    assertClose(textWidth(toWinAnsi('\u00d7'), HELVETICA, 1000), 584);
  });

  test('scales with the font size and is zero for no text', () => {
    assertClose(textWidth('Wk 1', HELVETICA_BOLD, 15), textWidth('Wk 1', HELVETICA_BOLD, 7.5) * 2);
    assert.equal(textWidth('', HELVETICA, 12), 0);
  });
});

describe('toWinAnsi', () => {
  test('leaves ASCII and Latin-1 letters as they are', () => {
    const text = 'Do 50 pushups (or squats) \\ ~done~ caf\u00e9 \u00dcn\u00efted \u00bd \u00d7 \u00f7';
    assert.equal(toWinAnsi(text), text);
  });

  test('maps curly quotes, dashes and other typographic characters to their WinAnsi codes', () => {
    assert.deepEqual(codes(toWinAnsi('\u2018\u2019\u201c\u201d')), [0x91, 0x92, 0x93, 0x94]);
    assert.deepEqual(codes(toWinAnsi('\u2013\u2014\u2026\u2022\u20ac\u2122')), [0x96, 0x97, 0x85, 0x95, 0x80, 0x99]);
    assert.deepEqual(codes(ELLIPSIS), [0x85]);
  });

  test('uses a plain stand-in for look-alikes WinAnsi lacks', () => {
    assert.equal(toWinAnsi('non\u2011breaking 5 \u2212 3'), 'non-breaking 5 - 3');
    assert.equal(toWinAnsi('a\u00a0b\tc\nd\u2009e'), 'a b c d e');
    assert.equal(toWinAnsi('\u0141\u00f3d\u017a'), 'L\xf3dz');
  });

  test('drops characters that print nothing', () => {
    assert.equal(toWinAnsi('zero\u200bwidth soft\u00adhyphen bell\x07'), 'zerowidth softhyphen bell');
  });

  test('keeps the base letter of accents WinAnsi lacks and splits ligatures', () => {
    assert.equal(toWinAnsi('\u0101\u010d\u0151 \ufb01nish'), 'aco finish');
    // A letter followed by a combining accent is the same letter as the precomposed one.
    assert.deepEqual(codes(toWinAnsi('e\u0301')), [0xe9]);
  });

  test('replaces everything else with a question mark, one per character', () => {
    assert.equal(toWinAnsi('\u65e5\u672c\u8a9e'), '???');
    assert.equal(toWinAnsi('Run \u{1f3c3} now'), 'Run ? now');
    assert.equal(toWinAnsi('ok \u2705\ufe0f'), 'ok ?');
  });

  test('only ever produces characters the fonts define', () => {
    const undefinedCodes = new Set([0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d, 0xa0, 0xad]);
    let everything = '';
    for (let code = 0; code <= 0xffff; code++) everything += String.fromCharCode(code);
    everything += String.fromCodePoint(0x1f600, 0x10ffff);
    for (const code of codes(toWinAnsi(everything))) {
      assert.ok(code >= 0x20 && code <= 0xff && !undefinedCodes.has(code), `code ${code}`);
    }
  });

  test('accepts anything that can be turned into text', () => {
    assert.equal(toWinAnsi(31), '31');
    assert.equal(toWinAnsi(''), '');
  });
});

describe('fitText', () => {
  test('text that fits is returned unchanged', () => {
    assert.equal(fitText('Read for 15 mins', HELVETICA, 8.5, 200), 'Read for 15 mins');
  });

  test('text that is too wide is cut and ends with an ellipsis that still fits', () => {
    const word = 'Supercalifragilisticexpialidocious';
    const fitted = fitText(word, HELVETICA, 8.5, 100);
    const kept = fitted.slice(0, -1);
    assert.ok(fitted.endsWith(ELLIPSIS));
    assert.ok(kept.length > 0 && word.startsWith(kept));
    assert.ok(textWidth(fitted, HELVETICA, 8.5) <= 100);
    // One more character would not have fitted.
    assert.ok(textWidth(word.slice(0, kept.length + 1) + ELLIPSIS, HELVETICA, 8.5) > 100);
  });

  test('no space is left before the ellipsis', () => {
    const width = textWidth(`ab${ELLIPSIS}`, HELVETICA, 10) + 3;
    assert.equal(fitText('ab cdefgh', HELVETICA, 10, width), `ab${ELLIPSIS}`);
  });

  test('with no room at all only the ellipsis is left', () => {
    assert.equal(fitText('anything', HELVETICA, 10, 1), ELLIPSIS);
  });
});

describe('fitSize', () => {
  test('keeps the largest size when the text fits', () => {
    assert.equal(fitSize('Title', HELVETICA_BOLD, 500, 20, 12), 20);
  });

  test('steps down by half points until the text fits', () => {
    const text = 'A fairly long challenge title';
    const room = textWidth(text, HELVETICA_BOLD, 16.2);
    const size = fitSize(text, HELVETICA_BOLD, room, 20, 12);
    assert.equal(size, 16);
    assert.ok(textWidth(text, HELVETICA_BOLD, size) <= room);
  });

  test('never goes below the smallest size', () => {
    assert.equal(fitSize('W'.repeat(200), HELVETICA_BOLD, 100, 20, 12), 12);
  });
});

describe('wrapText', () => {
  const label = 'Write down three things that went well today (and one to improve tomorrow)';

  test('text that fits stays on one line', () => {
    assert.deepEqual(wrapText('Read for 15 mins', HELVETICA, 8.5, 200), ['Read for 15 mins']);
  });

  test('breaks at spaces, keeps every word and never exceeds the width', () => {
    const lines = wrapText(label, HELVETICA, 8.5, 150);
    assert.ok(lines.length > 1);
    assert.equal(lines.join(' '), label);
    for (const line of lines) assert.ok(textWidth(line, HELVETICA, 8.5) <= 150, line);
  });

  test('fills each line as far as it can', () => {
    const lines = wrapText(label, HELVETICA, 8.5, 150);
    lines.slice(0, -1).forEach((line, index) => {
      const nextWord = lines[index + 1].split(' ')[0];
      assert.ok(textWidth(`${line} ${nextWord}`, HELVETICA, 8.5) > 150);
    });
  });

  test('limited to two lines, the second ends with an ellipsis and still fits', () => {
    const lines = wrapText(label, HELVETICA, 8.5, 100, 2);
    assert.equal(lines.length, 2);
    assert.ok(lines[1].endsWith(ELLIPSIS));
    assert.ok(label.startsWith(`${lines[0]} ${lines[1].slice(0, -1)}`));
    for (const line of lines) assert.ok(textWidth(line, HELVETICA, 8.5) <= 100, line);
  });

  test('a line limit changes nothing when the text needs fewer lines', () => {
    assert.deepEqual(wrapText(label, HELVETICA, 8.5, 150, 5), wrapText(label, HELVETICA, 8.5, 150));
  });

  test('a word wider than the line is broken across lines', () => {
    const word = 'Supercalifragilisticexpialidocious';
    const lines = wrapText(`a ${word} b`, HELVETICA, 10, 60);
    assert.equal(lines.join('').replaceAll(' ', ''), `a${word}b`);
    for (const line of lines) assert.ok(textWidth(line, HELVETICA, 10) <= 60, line);
  });

  test('extra spaces are ignored and empty text has no lines', () => {
    assert.deepEqual(wrapText('  one   two  ', HELVETICA, 10, 500), ['one two']);
    assert.deepEqual(wrapText('', HELVETICA, 10, 500), []);
  });
});
