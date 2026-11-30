import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { addDays } from '../../src/lib/dates.js';
import { buildTrackerModel } from '../../src/lib/tracker.js';
import { renderTrackerXlsx } from '../../src/lib/xlsx-tracker.js';
import { crc32, zipStore } from '../../src/lib/zip-store.js';

const TIERS = ['daily', 'weekly', 'monthly'];
const PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/sharedStrings.xml',
  'xl/worksheets/sheet1.xml',
];
// The order the file format requires for the parts of a worksheet that the tracker uses.
const WORKSHEET_ORDER = [
  'sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData',
  'mergeCells', 'printOptions', 'pageMargins', 'pageSetup',
];

// ---- Models ------------------------------------------------------------------------

function modelFor(overrides = {}) {
  return buildTrackerModel({
    title: DEFAULT_SETTINGS.title,
    subtitle: DEFAULT_SETTINGS.subtitle,
    startDate: DEFAULT_SETTINGS.start_date,
    endDate: DEFAULT_SETTINGS.end_date,
    activities: DEFAULT_ACTIVITIES.map(({ tier, label, points }) => ({ tier, label, points })),
    origin: 'https://tracker.example',
    ...overrides,
  });
}

function challengeOf(dayCount, overrides = {}) {
  return modelFor({ startDate: '2026-12-01', endDate: addDays('2026-12-01', dayCount - 1), ...overrides });
}

function listOf(counts, pointsOf = (tier) => TIERS.indexOf(tier) * 2 + 1) {
  return TIERS.flatMap((tier) => Array.from({ length: counts[tier] ?? 0 }, (_, index) => ({
    tier,
    label: `${tier} activity ${index + 1}`,
    points: pointsOf(tier, index),
  })));
}

const SMALL_LIST = listOf({ daily: 2, weekly: 2, monthly: 1 });

// ---- Reading the archive ---------------------------------------------------------------

/** A bit-by-bit CRC-32, independent of the table-driven one under test. */
function referenceCrc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function ascii(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

/**
 * Reads a ZIP the way an unzipper does (end record, central directory, local headers)
 * and checks every size, offset and checksum on the way. Returns name → bytes.
 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'end of central directory record');
  const entryCount = view.getUint16(end + 10, true);
  assert.equal(view.getUint16(end + 8, true), entryCount);
  const directorySize = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  assert.equal(directoryOffset + directorySize, end, 'the directory ends where the end record starts');

  const entries = new Map();
  let position = directoryOffset;
  let expectedLocalOffset = 0;
  for (let index = 0; index < entryCount; index++) {
    assert.equal(view.getUint32(position, true), 0x02014b50, 'central directory entry');
    const method = view.getUint16(position + 10, true);
    const crc = view.getUint32(position + 16, true);
    const storedSize = view.getUint32(position + 20, true);
    const size = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true);
    const localOffset = view.getUint32(position + 42, true);
    const name = ascii(bytes.subarray(position + 46, position + 46 + nameLength));
    assert.equal(method, 0, `${name} is stored uncompressed`);
    assert.equal(storedSize, size, `${name} sizes`);
    assert.equal(view.getUint16(position + 30, true) + view.getUint16(position + 32, true), 0, `${name} has no extra field or comment`);

    assert.equal(localOffset, expectedLocalOffset, `${name} follows the previous entry directly`);
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, `${name} local header`);
    assert.equal(view.getUint16(localOffset + 8, true), method);
    assert.equal(view.getUint32(localOffset + 14, true), crc);
    assert.equal(view.getUint32(localOffset + 18, true), storedSize);
    assert.equal(view.getUint32(localOffset + 22, true), size);
    assert.equal(view.getUint16(localOffset + 26, true), nameLength);
    assert.equal(view.getUint16(localOffset + 28, true), 0);
    assert.equal(ascii(bytes.subarray(localOffset + 30, localOffset + 30 + nameLength)), name);
    const data = bytes.subarray(localOffset + 30 + nameLength, localOffset + 30 + nameLength + size);
    assert.equal(data.length, size);
    assert.equal(referenceCrc32(data), crc, `${name} checksum`);

    assert.ok(!entries.has(name), `${name} appears once`);
    entries.set(name, data);
    expectedLocalOffset = localOffset + 30 + nameLength + size;
    position += 46 + nameLength;
  }
  assert.equal(expectedLocalOffset, directoryOffset, 'the directory follows the last entry directly');
  assert.equal(position, end);
  return entries;
}

function readParts(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return new Map([...readZip(bytes)].map(([name, data]) => [name, decoder.decode(data)]));
}

// ---- Reading the XML -----------------------------------------------------------------

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TAG = /<(\/?)([A-Za-z][\w:.]*)((?:\s[\w:.]+="[^"<>]*")*)(\/?)>/y;
const STRAY_AMPERSAND = /&(?!(?:amp|lt|gt|quot|apos);)/;

/**
 * Checks that a part is well-formed (declaration, one root, balanced tags, escaped
 * text) and returns the names of the root's direct children in order.
 */
function scanXml(xml, name) {
  assert.ok(xml.startsWith(XML_DECLARATION), `${name} starts with the XML declaration`);
  const open = [];
  const children = [];
  let roots = 0;
  let position = XML_DECLARATION.length;
  while (position < xml.length) {
    if (xml[position] === '<') {
      TAG.lastIndex = position;
      const tag = TAG.exec(xml);
      assert.ok(tag, `${name}: malformed tag at ${position}: ${xml.substr(position, 60)}`);
      const [whole, closing, tagName, attributes, selfClosing] = tag;
      assert.doesNotMatch(attributes, STRAY_AMPERSAND, `${name}: unescaped & in <${tagName}>`);
      if (closing) {
        assert.equal(open.pop(), tagName, `${name}: </${tagName}> closes the innermost open tag`);
      } else {
        if (open.length === 0) roots += 1;
        if (open.length === 1) children.push(tagName);
        if (!selfClosing) open.push(tagName);
      }
      position += whole.length;
    } else {
      const next = xml.indexOf('<', position);
      const text = xml.slice(position, next < 0 ? xml.length : next);
      assert.ok(open.length > 0, `${name}: text outside the root element`);
      assert.doesNotMatch(text, STRAY_AMPERSAND, `${name}: unescaped & in text`);
      assert.ok(!text.includes('>'), `${name}: unescaped > in text`);
      position += text.length;
    }
  }
  assert.deepEqual(open, [], `${name}: every tag is closed`);
  assert.equal(roots, 1, `${name}: exactly one root element`);
  return children;
}

function unescapeXml(text) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity) => entities[entity]);
}

function attributesOf(xml, tagName) {
  const tag = new RegExp(`<${tagName}((?:\\s[\\w:.]+="[^"]*")*)\\s*/?>`).exec(xml);
  assert.ok(tag, `<${tagName}> is present`);
  return Object.fromEntries([...tag[1].matchAll(/([\w:.]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
}

function elements(xml, tagName) {
  return [...xml.matchAll(new RegExp(`<${tagName}(?:\\s[^>]*?)?(?:/>|>.*?</${tagName}>)`, 'gs'))].map(([whole]) => whole);
}

function columnNumber(letters) {
  return [...letters].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
}

function columnLetters(number) {
  return number > 26
    ? columnLetters(Math.floor((number - 1) / 26)) + columnLetters(((number - 1) % 26) + 1)
    : String.fromCharCode(64 + number);
}

function splitRef(ref) {
  const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(ref);
  return { column: columnNumber(letters), row: Number(row) };
}

/** The sheet as cells by reference, with text resolved through the shared strings. */
function readSheet(parts) {
  const strings = elements(parts.get('xl/sharedStrings.xml'), 'si').map((item) => (
    unescapeXml(/<t xml:space="preserve">([^<]*)<\/t>/.exec(item)[1])
  ));
  const xml = parts.get('xl/worksheets/sheet1.xml');
  const cells = new Map();
  const rows = [];
  for (const rowXml of elements(xml, 'row')) {
    const row = attributesOf(rowXml, 'row');
    rows.push({ number: Number(row.r), height: row.ht === undefined ? null : Number(row.ht), refs: [] });
    for (const cellXml of elements(rowXml, 'c')) {
      const { r: ref, s: style, t: type } = attributesOf(cellXml, 'c');
      const formula = /<f>([^<]*)<\/f>/.exec(cellXml)?.[1];
      const stored = /<v>([^<]*)<\/v>/.exec(cellXml)?.[1];
      const value = type === 's' ? strings[Number(stored)] : stored === undefined ? undefined : Number(stored);
      rows.at(-1).refs.push(ref);
      cells.set(ref, { ...splitRef(ref), style: Number(style), type, formula: formula && unescapeXml(formula), value, stored });
    }
  }
  const merges = elements(xml, 'mergeCell').map((merge) => {
    const [from, to] = attributesOf(merge, 'mergeCell').ref.split(':').map(splitRef);
    return { row: from.row, lastRow: to.row, first: from.column, last: to.column };
  });
  return { xml, strings, cells, rows, merges };
}

function sheetOf(model) {
  return readSheet(readParts(renderTrackerXlsx(model)));
}

function rowOfLabel(sheet, label) {
  const found = [...sheet.cells.values()].filter((cell) => cell.column === 1 && cell.value === label);
  assert.equal(found.length, 1, `one row is labelled "${label}"`);
  return found[0].row;
}

function cellsInRow(sheet, row) {
  return [...sheet.cells.values()].filter((cell) => cell.row === row).sort((a, b) => a.column - b.column);
}

/**
 * The boxes a person can tick in an activity's row: the empty cells before the row's
 * first formula, a merged group counting once (by its first cell).
 */
function boxesOf(sheet, row) {
  const cells = cellsInRow(sheet, row);
  const firstFormula = cells.find((cell) => cell.formula !== undefined);
  const hidden = (cell) => sheet.merges.some((merge) => merge.row === row && cell.column > merge.first && cell.column <= merge.last);
  return cells
    .filter((cell) => cell.column > 2 && cell.column < firstFormula.column && cell.value === undefined && !hidden(cell))
    .map((cell) => `${columnLetters(cell.column)}${row}`);
}

/** Works out a cell's value the way a spreadsheet would, with "x" typed into `ticked` cells. */
function calculator(sheet, ticked = new Set()) {
  const REF = '[A-Z]+\\d+';
  const valueOf = (ref) => {
    if (ticked.has(ref)) return 'x';
    const cell = sheet.cells.get(ref);
    if (!cell) return null;
    return cell.formula === undefined ? cell.value ?? null : compute(cell.formula);
  };
  const valuesIn = (from, to) => {
    const [start, end] = [splitRef(from), splitRef(to)];
    const values = [];
    for (let row = start.row; row <= end.row; row++) {
      for (let column = start.column; column <= end.column; column++) values.push(valueOf(`${columnLetters(column)}${row}`));
    }
    return values;
  };
  const compute = (formula) => {
    const counta = new RegExp(`^COUNTA\\((${REF}):(${REF})\\)$`).exec(formula);
    if (counta) return valuesIn(counta[1], counta[2]).filter((value) => value !== null).length;
    const sum = new RegExp(`^SUM\\((${REF}):(${REF})\\)$`).exec(formula);
    if (sum) return valuesIn(sum[1], sum[2]).reduce((total, value) => total + (typeof value === 'number' ? value : 0), 0);
    const product = new RegExp(`^(${REF})\\*(${REF})$`).exec(formula);
    if (product) return valueOf(product[1]) * valueOf(product[2]);
    if (new RegExp(`^${REF}(\\+${REF})*$`).test(formula)) return formula.split('+').reduce((total, ref) => total + valueOf(ref), 0);
    if (formula === '0') return 0;
    return assert.fail(`unexpected formula ${formula}`);
  };
  return valueOf;
}

/** The grand total: the one formula that adds up single cells (the tier subtotals), or a plain 0. */
function totalRef(sheet) {
  const totals = [...sheet.cells.entries()].filter(([ref, cell]) => (
    cell.formula !== undefined && /^(0|[A-Z]+\d+(\+[A-Z]+\d+)*)$/.test(cell.formula) && splitRef(ref).row > 4
  ));
  assert.equal(totals.length, 1, 'one grand total');
  return totals[0][0];
}

// ---- Tests ---------------------------------------------------------------------------

describe('zip-store', () => {
  test('crc32 gives the standard check value', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    assert.equal(crc32(new Uint8Array(0)), 0);
    const bytes = Uint8Array.from({ length: 1000 }, (_, index) => (index * 37) % 256);
    assert.equal(crc32(bytes), referenceCrc32(bytes));
  });

  test('zipStore writes entries that read back byte for byte, in order', () => {
    const files = [
      { name: 'hello.txt', data: new TextEncoder().encode('hello') },
      { name: 'folder/empty.bin', data: new Uint8Array(0) },
      { name: 'folder/bytes.bin', data: Uint8Array.from({ length: 256 }, (_, index) => index) },
    ];
    const entries = readZip(zipStore(files));
    assert.deepEqual([...entries.keys()], files.map((file) => file.name));
    for (const file of files) assert.deepEqual([...entries.get(file.name)], [...file.data]);
  });

  test('an archive without entries is still a valid archive', () => {
    assert.equal(readZip(zipStore([])).size, 0);
  });
});

describe('tracker XLSX package', () => {
  const bytes = renderTrackerXlsx(modelFor());
  const parts = readParts(bytes);

  test('is a ZIP of stored entries with correct checksums and sizes', () => {
    assert.ok(bytes instanceof Uint8Array);
    assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    assert.deepEqual([...readZip(bytes).keys()], PARTS);
  });

  test('every part is well-formed XML', () => {
    for (const [name, xml] of parts) scanXml(xml, name);
  });

  test('declares a content type for every part', () => {
    const types = parts.get('[Content_Types].xml');
    const overrides = elements(types, 'Override').map((override) => attributesOf(override, 'Override').PartName);
    const workbookParts = PARTS.filter((name) => name.startsWith('xl/') && !name.endsWith('.rels'));
    assert.deepEqual(overrides.sort(), workbookParts.map((name) => `/${name}`).sort());
    const defaults = elements(types, 'Default').map((item) => attributesOf(item, 'Default').Extension);
    assert.deepEqual(defaults.sort(), ['rels', 'xml']);
  });

  test('relationships lead from the package to the workbook and on to its sheet, styles and strings', () => {
    const targets = (name) => elements(parts.get(name), 'Relationship').map((item) => attributesOf(item, 'Relationship'));
    assert.deepEqual(targets('_rels/.rels').map((relation) => relation.Target), ['xl/workbook.xml']);
    const workbookRelations = targets('xl/_rels/workbook.xml.rels');
    assert.deepEqual(
      workbookRelations.map((relation) => `xl/${relation.Target}`).sort(),
      ['xl/sharedStrings.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml'],
    );
    const sheet = attributesOf(parts.get('xl/workbook.xml'), 'sheet');
    const sheetRelation = workbookRelations.find((relation) => relation.Id === sheet['r:id']);
    assert.equal(sheetRelation.Target, 'worksheets/sheet1.xml');
  });

  test('the workbook has one sheet called Tracker and recalculates when opened', () => {
    const workbook = parts.get('xl/workbook.xml');
    assert.equal(elements(workbook, 'sheet').length, 1);
    assert.equal(attributesOf(workbook, 'sheet').name, 'Tracker');
    assert.equal(attributesOf(workbook, 'calcPr').fullCalcOnLoad, '1');
    assert.deepEqual(scanXml(workbook, 'workbook'), ['workbookPr', 'bookViews', 'sheets', 'calcPr']);
  });

  test('the worksheet lists its parts in the order the file format requires', () => {
    assert.deepEqual(scanXml(parts.get('xl/worksheets/sheet1.xml'), 'sheet1'), WORKSHEET_ORDER);
  });

  test('the style sheet has the reserved fills and every index a cell or format uses', () => {
    const styles = parts.get('xl/styles.xml');
    assert.deepEqual(
      scanXml(styles, 'styles'),
      ['fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs'],
    );
    const section = (name) => new RegExp(`<${name} count="(\\d+)">(.*?)</${name}>`, 's').exec(styles);
    const count = { fonts: elements(section('fonts')[2], 'font').length, fills: elements(section('fills')[2], 'fill').length, borders: elements(section('borders')[2], 'border').length };
    for (const [name, found] of Object.entries(count)) assert.equal(Number(section(name)[1]), found, `${name} count`);
    const fills = elements(section('fills')[2], 'fill');
    assert.match(fills[0], /patternType="none"/);
    assert.match(fills[1], /patternType="gray125"/);

    const formats = elements(section('cellXfs')[2], 'xf').map((xf) => attributesOf(xf, 'xf'));
    assert.equal(Number(section('cellXfs')[1]), formats.length);
    assert.deepEqual({ ...formats[0] }, { numFmtId: '0', fontId: '0', fillId: '0', borderId: '0', xfId: '0' });
    for (const format of formats) {
      assert.ok(Number(format.fontId) < count.fonts && Number(format.fillId) < count.fills && Number(format.borderId) < count.borders);
    }
    for (const cell of readSheet(parts).cells.values()) assert.ok(cell.style < formats.length, `style ${cell.style}`);
  });

  test('shared strings are counted correctly and every text cell points at one', () => {
    const { strings, cells } = readSheet(parts);
    const table = attributesOf(parts.get('xl/sharedStrings.xml'), 'sst');
    const textCells = [...cells.values()].filter((cell) => cell.type === 's');
    assert.equal(Number(table.uniqueCount), strings.length);
    assert.equal(Number(table.count), textCells.length);
    assert.equal(new Set(strings).size, strings.length);
    for (const cell of textCells) assert.ok(Number(cell.stored) < strings.length);
  });

  test('rows and cells are in ascending order and the dimension covers exactly the used cells', () => {
    const sheet = readSheet(parts);
    const rowNumbers = sheet.rows.map((row) => row.number);
    assert.deepEqual(rowNumbers, [...new Set(rowNumbers)].sort((a, b) => a - b));
    for (const row of sheet.rows) {
      const columns = row.refs.map((ref) => splitRef(ref));
      assert.ok(columns.every((cell) => cell.row === row.number), `row ${row.number}`);
      assert.deepEqual(columns.map((cell) => cell.column), [...new Set(columns.map((cell) => cell.column))].sort((a, b) => a - b));
    }
    const lastColumn = Math.max(...[...sheet.cells.values()].map((cell) => cell.column));
    assert.equal(attributesOf(sheet.xml, 'dimension').ref, `A1:${columnLetters(lastColumn)}${rowNumbers.at(-1)}`);
  });

  test('merged ranges stay in one row, inside the sheet, and never overlap', () => {
    const sheet = readSheet(parts);
    assert.equal(Number(attributesOf(sheet.xml, 'mergeCells').count), sheet.merges.length);
    const taken = new Set();
    for (const merge of sheet.merges) {
      assert.equal(merge.row, merge.lastRow);
      assert.ok(merge.last > merge.first);
      for (let column = merge.first; column <= merge.last; column++) {
        const ref = `${columnLetters(column)}${merge.row}`;
        assert.ok(sheet.cells.has(ref), `${ref} exists`);
        assert.ok(!taken.has(ref), `${ref} is merged once`);
        taken.add(ref);
      }
    }
  });

  test('formulas carry the result of an empty form, so viewers that do not calculate show zeros', () => {
    const formulas = [...readSheet(parts).cells.values()].filter((cell) => cell.formula !== undefined);
    assert.ok(formulas.length > 0);
    for (const cell of formulas) assert.equal(cell.stored, '0');
  });
});

describe('tracker XLSX text', () => {
  test('escapes the characters XML reserves', () => {
    const label = 'Tom & Jerry <b>"quoted"</b> it\'s > that';
    const model = challengeOf(7, { title: 'Fish & Chips <2026>', subtitle: '"Q4"', activities: [{ tier: 'daily', label, points: 1 }] });
    const parts = readParts(renderTrackerXlsx(model));
    for (const [name, xml] of parts) scanXml(xml, name);
    const raw = parts.get('xl/sharedStrings.xml');
    assert.ok(raw.includes('Tom &amp; Jerry &lt;b&gt;&quot;quoted&quot;&lt;/b&gt; it&apos;s &gt; that'));
    assert.ok(raw.includes('Fish &amp; Chips &lt;2026&gt; &quot;Q4&quot;'));
    const { strings } = readSheet(parts);
    assert.ok(strings.includes(label));
    assert.ok(strings.includes(model.name));
  });

  test('drops characters XML cannot hold and keeps the rest of the label', () => {
    const label = `bell\x07 null\x00 half\ud83c pair 🎄 tab\x0bdone`;
    const parts = readParts(renderTrackerXlsx(challengeOf(7, { activities: [{ tier: 'daily', label, points: 1 }] })));
    for (const [name, xml] of parts) scanXml(xml, name);
    assert.ok(readSheet(parts).strings.includes('bell null half\ufffd pair 🎄 tab done'));
  });

  test('labels of the maximum length get a taller row so the wrapped text shows', () => {
    const long = 'Spend fifteen slow, deliberate minutes on practice and write down what you learned today!!';
    assert.equal(long.length, 90);
    const model = challengeOf(31, { activities: [{ tier: 'daily', label: 'Short', points: 1 }, { tier: 'daily', label: long, points: 1 }] });
    const sheet = sheetOf(model);
    const heightOf = (label) => sheet.rows.find((row) => row.number === rowOfLabel(sheet, label)).height;
    assert.ok(heightOf(long) >= heightOf('Short') * 1.5);
  });
});

describe('tracker XLSX sheet for a 31-day challenge', () => {
  const model = challengeOf(31, { activities: SMALL_LIST });
  const sheet = sheetOf(model);
  const [firstDaily, firstWeekly, onlyMonthly] = ['daily activity 1', 'weekly activity 1', 'monthly activity 1']
    .map((label) => rowOfLabel(sheet, label));

  test('has a numbered column for every day, from C to AG', () => {
    const headRow = firstDaily - 1;
    model.days.forEach((day, index) => {
      assert.equal(sheet.cells.get(`${columnLetters(3 + index)}${headRow}`).value, day.dayOfMonth);
      assert.equal(sheet.cells.get(`${columnLetters(3 + index)}${headRow - 1}`).value, day.weekday);
    });
    assert.equal(columnLetters(3 + 30), 'AG');
    assert.deepEqual(boxesOf(sheet, firstDaily), model.days.map((_, index) => `${columnLetters(3 + index)}${firstDaily}`));
    assert.equal(elements(sheet.xml, 'col').length, 2 + 31 + 2);
  });

  test('has one merged box for every week, under the days of that week', () => {
    const spans = sheet.merges.filter((merge) => merge.row === firstWeekly).map((merge) => (
      `${columnLetters(merge.first)}:${columnLetters(merge.last)}`
    ));
    assert.deepEqual(spans, ['C:I', 'J:P', 'Q:W', 'X:AD', 'AE:AG']);
    assert.deepEqual(boxesOf(sheet, firstWeekly), ['C', 'J', 'Q', 'X', 'AE'].map((column) => `${column}${firstWeekly}`));
    model.weeks.forEach((week, index) => {
      const column = ['C', 'J', 'Q', 'X', 'AE'][index];
      assert.equal(sheet.cells.get(`${column}${firstWeekly - 2}`).value, `Wk ${week.number}`);
      assert.equal(sheet.cells.get(`${column}${firstWeekly - 1}`).value, week.range);
    });
  });

  test('has a single box for a monthly activity', () => {
    assert.deepEqual(boxesOf(sheet, onlyMonthly), [`C${onlyMonthly}`]);
  });

  test('row formulas count exactly the row\'s boxes and multiply by its points', () => {
    for (const row of [firstDaily, firstDaily + 1, firstWeekly, firstWeekly + 1]) {
      assert.equal(sheet.cells.get(`AH${row}`).formula, `COUNTA(C${row}:AG${row})`);
      assert.equal(sheet.cells.get(`AI${row}`).formula, `AH${row}*B${row}`);
    }
    assert.equal(sheet.cells.get(`AH${onlyMonthly}`).formula, `COUNTA(C${onlyMonthly}:I${onlyMonthly})`);
    assert.equal(sheet.cells.get(`AI${onlyMonthly}`).formula, `AH${onlyMonthly}*B${onlyMonthly}`);
    assert.equal(sheet.cells.get(`B${firstDaily}`).value, SMALL_LIST[0].points);
    assert.equal(sheet.cells.get(`B${onlyMonthly}`).value, SMALL_LIST.at(-1).points);
  });

  test('subtotals add up their own tier and the total adds the subtotals', () => {
    const subtotalRows = [firstDaily + 2, firstWeekly + 2, onlyMonthly + 1];
    assert.equal(sheet.cells.get(`AH${subtotalRows[0]}`).formula, `SUM(AH${firstDaily}:AH${firstDaily + 1})`);
    assert.equal(sheet.cells.get(`AI${subtotalRows[0]}`).formula, `SUM(AI${firstDaily}:AI${firstDaily + 1})`);
    assert.equal(sheet.cells.get(`AI${subtotalRows[1]}`).formula, `SUM(AI${firstWeekly}:AI${firstWeekly + 1})`);
    assert.equal(sheet.cells.get(`AI${subtotalRows[2]}`).formula, `SUM(AI${onlyMonthly}:AI${onlyMonthly})`);
    const total = totalRef(sheet);
    assert.equal(sheet.cells.get(total).formula, subtotalRows.map((row) => `AI${row}`).join('+'));
    assert.ok(total.startsWith('AI'));
  });

  test('the running total beside the name repeats the grand total, with the maximum next to it', () => {
    const total = totalRef(sheet);
    const copies = [...sheet.cells.entries()].filter(([, cell]) => cell.formula === total);
    assert.equal(copies.length, 1);
    const { row, column } = splitRef(copies[0][0]);
    assert.ok(row < firstDaily - 2);
    assert.equal(sheet.cells.get(`${columnLetters(column + 1)}${row}`).value, `of ${model.maxPoints}`);
    assert.ok([...sheet.cells.values()].some((cell) => cell.row > onlyMonthly && cell.value === model.maxPoints));
  });

  test('has a merged cell for the name above the grid', () => {
    assert.ok(sheet.merges.some((merge) => merge.row < firstDaily - 2 && merge.first === 2));
  });

  test('freezes the label columns and everything down to the day numbers', () => {
    const pane = attributesOf(sheet.xml, 'pane');
    assert.deepEqual(
      { ...pane },
      { xSplit: '2', ySplit: String(firstDaily - 1), topLeftCell: `C${firstDaily}`, activePane: 'bottomRight', state: 'frozen' },
    );
    assert.equal(attributesOf(sheet.xml, 'sheetView').showGridLines, '0');
  });

  test('prints landscape, one page wide', () => {
    const setup = attributesOf(sheet.xml, 'pageSetup');
    assert.deepEqual({ ...setup }, { paperSize: '1', orientation: 'landscape', fitToWidth: '1', fitToHeight: '0' });
    assert.equal(attributesOf(sheet.xml, 'pageSetUpPr').fitToPage, '1');
  });

  test('has a wide label column and narrow day columns', () => {
    const widths = elements(sheet.xml, 'col').map((col) => attributesOf(col, 'col'));
    assert.deepEqual(widths.map((col) => Number(col.min)), widths.map((_, index) => index + 1));
    assert.ok(widths.every((col) => col.min === col.max && col.customWidth === '1'));
    const [label, pts, ...rest] = widths.map((col) => Number(col.width));
    const days = rest.slice(0, 31);
    assert.ok(label >= 40);
    assert.ok(pts <= 8);
    assert.ok(days.every((width) => width === days[0] && width <= 4));
    assert.ok(rest.slice(31).every((width) => width >= 6));
  });

  test('tier headings are bold on three different fills, and boxes have borders', () => {
    const styles = readParts(renderTrackerXlsx(model)).get('xl/styles.xml');
    const part = (name) => elements(new RegExp(`<${name}s count="\\d+">(.*?)</${name}s>`, 's').exec(styles)[1], name);
    const formats = elements(/<cellXfs count="\d+">(.*?)<\/cellXfs>/s.exec(styles)[1], 'xf').map((xf) => attributesOf(xf, 'xf'));
    const formatOf = (ref) => formats[sheet.cells.get(ref).style];
    const headings = [firstDaily, firstWeekly, onlyMonthly].map((row) => formatOf(`A${row - 2}`));
    for (const heading of headings) {
      assert.match(part('font')[Number(heading.fontId)], /<b\/>/);
      assert.match(part('fill')[Number(heading.fillId)], /patternType="solid"><fgColor rgb="FF[0-9A-F]{6}"/);
    }
    assert.equal(new Set(headings.map((heading) => heading.fillId)).size, 3);
    const boxBorder = part('border')[Number(formatOf(`D${firstDaily}`).borderId)];
    for (const side of ['left', 'right', 'top', 'bottom']) assert.match(boxBorder, new RegExp(`<${side} style="thin">`));
    // The first day of a later week is marked with a heavier left edge.
    assert.match(part('border')[Number(formatOf(`J${firstDaily}`).borderId)], /<left style="medium">/);
  });
});

describe('tracker XLSX sheet for a 3-day challenge', () => {
  const model = challengeOf(3, { activities: SMALL_LIST });
  const sheet = sheetOf(model);
  const [daily, weekly, monthly] = ['daily activity 1', 'weekly activity 1', 'monthly activity 1'].map((label) => rowOfLabel(sheet, label));

  test('has three day columns, C to E, and one week over them', () => {
    assert.deepEqual(boxesOf(sheet, daily), [`C${daily}`, `D${daily}`, `E${daily}`]);
    assert.deepEqual(boxesOf(sheet, weekly), [`C${weekly}`]);
    assert.deepEqual(boxesOf(sheet, monthly), [`C${monthly}`]);
    assert.ok(sheet.merges.some((merge) => merge.row === weekly && merge.first === 3 && merge.last === 5));
    assert.equal(elements(sheet.xml, 'col').length, 2 + 3 + 2);
  });

  test('formulas reference exactly those columns', () => {
    for (const row of [daily, weekly, monthly]) {
      assert.equal(sheet.cells.get(`F${row}`).formula, `COUNTA(C${row}:E${row})`);
      assert.equal(sheet.cells.get(`G${row}`).formula, `F${row}*B${row}`);
    }
    assert.match(sheet.cells.get(totalRef(sheet)).formula, /^G\d+\+G\d+\+G\d+$/);
    assert.equal(attributesOf(sheet.xml, 'dimension').ref.split(':')[1].replace(/\d+/, ''), 'G');
  });
});

describe('tracker XLSX scoring', () => {
  const score = (sheet, ticked) => calculator(sheet, new Set(ticked))(totalRef(sheet));
  const allBoxes = (sheet, model) => model.tiers.flatMap((tier) => (
    tier.activities.flatMap((activity) => boxesOf(sheet, rowOfLabel(sheet, activity.label)))
  ));

  test('an empty tracker scores nothing', () => {
    const sheet = sheetOf(modelFor());
    assert.equal(score(sheet, []), 0);
  });

  test('each box is worth its activity\'s points', () => {
    const model = challengeOf(31, { activities: listOf({ daily: 2, weekly: 2, monthly: 2 }, (tier, index) => (TIERS.indexOf(tier) + 1) * 10 + index) });
    const sheet = sheetOf(model);
    for (const tier of model.tiers) {
      for (const activity of tier.activities) {
        const boxes = boxesOf(sheet, rowOfLabel(sheet, activity.label));
        assert.equal(score(sheet, [boxes[0]]), activity.points, activity.label);
        assert.equal(score(sheet, [boxes[0], boxes.at(-1)]), activity.points * Math.min(boxes.length, 2), activity.label);
      }
    }
  });

  test('the default tracker has a box per day, per week and one per monthly activity', () => {
    const model = modelFor();
    const sheet = sheetOf(model);
    const expected = { daily: model.days.length, weekly: model.weeks.length, monthly: 1 };
    for (const tier of model.tiers) {
      for (const activity of tier.activities) {
        assert.equal(boxesOf(sheet, rowOfLabel(sheet, activity.label)).length, expected[tier.key], activity.label);
      }
    }
  });

  test('ticking every box of the default tracker scores exactly the maximum', () => {
    const model = modelFor();
    const sheet = sheetOf(model);
    assert.equal(score(sheet, allBoxes(sheet, model)), model.maxPoints);
  });

  test('every challenge length from 1 to 62 days is a sound workbook whose full score is the maximum', () => {
    const activities = listOf({ daily: 3, weekly: 2, monthly: 2 }, (tier, index) => index + TIERS.indexOf(tier) + 1);
    for (let dayCount = 1; dayCount <= 62; dayCount++) {
      const model = challengeOf(dayCount, { activities });
      const parts = readParts(renderTrackerXlsx(model));
      for (const [name, xml] of parts) scanXml(xml, `${name} for ${dayCount} days`);
      const sheet = readSheet(parts);
      const boxes = allBoxes(sheet, model);
      assert.equal(boxes.length, 3 * dayCount + 2 * model.weeks.length + 2, `${dayCount} days`);
      assert.equal(score(sheet, boxes), model.maxPoints, `${dayCount} days`);
    }
  });

  test('copes with thirty activities in every tier and with tiers left empty', () => {
    const lists = [
      listOf({ daily: 30, weekly: 30, monthly: 30 }),
      listOf({ daily: 1 }),
      listOf({ weekly: 4 }),
      listOf({ monthly: 3 }),
      listOf({ daily: 2, monthly: 2 }),
    ];
    for (const activities of lists) {
      const model = challengeOf(62, { activities });
      const parts = readParts(renderTrackerXlsx(model));
      assert.deepEqual(scanXml(parts.get('xl/worksheets/sheet1.xml'), 'sheet1'), WORKSHEET_ORDER);
      const sheet = readSheet(parts);
      assert.equal(score(sheet, allBoxes(sheet, model)), model.maxPoints);
    }
  });

  test('with no activities there is still a sheet, a name cell and a total of zero', () => {
    const model = challengeOf(31, { activities: [] });
    const parts = readParts(renderTrackerXlsx(model));
    for (const [name, xml] of parts) scanXml(xml, name);
    const sheet = readSheet(parts);
    assert.equal(sheet.cells.get(totalRef(sheet)).formula, '0');
    assert.equal(calculator(sheet)(totalRef(sheet)), 0);
    assert.equal(attributesOf(sheet.xml, 'pane').state, 'frozen');
  });
});
