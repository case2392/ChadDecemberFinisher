import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { csvCell, toCsv } from '../../src/lib/csv.js';

describe('csvCell', () => {
  test('plain text and numbers pass through', () => {
    assert.equal(csvCell('Sam'), 'Sam');
    assert.equal(csvCell(42), '42');
    assert.equal(csvCell(0), '0');
    assert.equal(csvCell('2026-12-01'), '2026-12-01');
  });

  test('null and undefined become empty cells', () => {
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
    assert.equal(csvCell(''), '');
  });

  test('commas, quotes and line breaks are quoted, with quotes doubled', () => {
    assert.equal(csvCell('Lee, Sam'), '"Lee, Sam"');
    assert.equal(csvCell('Sam "The Hammer" Lee'), '"Sam ""The Hammer"" Lee"');
    assert.equal(csvCell('line one\nline two'), '"line one\nline two"');
    assert.equal(csvCell('a\r\nb'), '"a\r\nb"');
  });

  test('leading or trailing spaces are preserved by quoting', () => {
    assert.equal(csvCell(' padded'), '" padded"');
    assert.equal(csvCell('padded '), '"padded "');
  });

  test('text that a spreadsheet would run as a formula is defused with an apostrophe', () => {
    assert.equal(csvCell('=SUM(A1:A9)'), "'=SUM(A1:A9)");
    assert.equal(csvCell('+1 555 0100'), "'+1 555 0100");
    assert.equal(csvCell('-Sam'), "'-Sam");
    assert.equal(csvCell('@handle'), "'@handle");
    assert.equal(csvCell('=HYPERLINK("http://x","y")'), '"\'=HYPERLINK(""http://x"",""y"")"');
  });

  test('a formula character later in the text is left alone', () => {
    assert.equal(csvCell('a=b'), 'a=b');
    assert.equal(csvCell('sam@example.com'), 'sam@example.com');
    assert.equal(csvCell('5k sub-25'), '5k sub-25');
  });

  test('numbers are never treated as formulas', () => {
    assert.equal(csvCell(-5), '-5');
  });
});

describe('toCsv', () => {
  test('starts with a byte order mark and ends every row with CRLF', () => {
    const csv = toCsv([['name', 'points'], ['Sam', 12], ['Lee, Jo', 7]]);
    assert.equal(csv, '\uFEFFname,points\r\nSam,12\r\n"Lee, Jo",7\r\n');
  });

  test('a header-only export is still a valid file', () => {
    assert.equal(toCsv([['name', 'total']]), '\uFEFFname,total\r\n');
  });
});
