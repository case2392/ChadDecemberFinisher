// CSV output that opens cleanly in Excel.

const BYTE_ORDER_MARK = '\uFEFF';
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;
// A text cell starting with one of these is treated as a formula by spreadsheet apps.
const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell. Numbers pass through; text is guarded against formula injection and quoted when needed. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A whole CSV document from rows of cells, with a UTF-8 byte order mark so Excel reads accents correctly. */
export function toCsv(rows) {
  return BYTE_ORDER_MARK + rows.map((row) => `${row.map(csvCell).join(',')}\r\n`).join('');
}
