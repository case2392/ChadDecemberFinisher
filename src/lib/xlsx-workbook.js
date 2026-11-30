// A one-sheet .xlsx workbook written by hand: the sheet's cells and layout as XML, the
// few fixed parts every workbook needs, and a stored ZIP around them. It covers what a
// printable form uses (text, numbers, formulas, merged cells, frozen panes, landscape
// fit-to-width printing) and nothing else.

import { zipStore } from './zip-store.js';

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONSHIPS_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPE_PREFIX = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const US_LETTER = 1;

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
// Control characters and non-characters are not allowed in XML at all, even escaped.
const NOT_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f\p{Noncharacter_Code_Point}]/gu;

function escapeXml(text) {
  return String(text).toWellFormed().replace(NOT_XML, '').replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);
}

/** Spreadsheet column letters for a 1-based column number: 1 → A, 27 → AA. */
function columnName(column) {
  let name = '';
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

export function cellRef(row, column) {
  return `${columnName(column)}${row}`;
}

export function rangeRef(firstRow, firstColumn, lastRow, lastColumn) {
  return `${cellRef(firstRow, firstColumn)}:${cellRef(lastRow, lastColumn)}`;
}

/** The workbook's table of distinct text values; cells refer to them by index. */
class SharedStrings {
  #indexes = new Map();
  #references = 0;

  index(text) {
    this.#references += 1;
    if (!this.#indexes.has(text)) this.#indexes.set(text, this.#indexes.size);
    return this.#indexes.get(text);
  }

  toXml() {
    const items = [...this.#indexes.keys()].map((text) => `<si><t xml:space="preserve">${escapeXml(text)}</t></si>`);
    return `${XML_HEADER}<sst xmlns="${MAIN_NAMESPACE}" count="${this.#references}" uniqueCount="${items.length}">`
      + `${items.join('')}</sst>`;
  }
}

/**
 * A worksheet under construction. Rows and columns are numbered from 1; styles are
 * indexes from Styles. The first `frozenRows` rows and `frozenColumns` columns (at
 * least one of each) stay in view while the rest scrolls.
 */
export class Sheet {
  #defaultRowHeight;
  #frozenRows;
  #frozenColumns;
  #rows = new Map();
  #heights = new Map();
  #widths = new Map();
  #merges = [];

  constructor({ defaultRowHeight, frozenRows, frozenColumns }) {
    this.#defaultRowHeight = defaultRowHeight;
    this.#frozenRows = frozenRows;
    this.#frozenColumns = frozenColumns;
  }

  #put(row, column, cell) {
    if (!this.#rows.has(row)) this.#rows.set(row, new Map());
    this.#rows.get(row).set(column, cell);
  }

  text(row, column, value, style) {
    this.#put(row, column, { style, text: value });
  }

  number(row, column, value, style) {
    this.#put(row, column, { style, number: value });
  }

  /** A formula (written without the leading "="). Its stored result is 0, right for an empty form. */
  formula(row, column, expression, style) {
    this.#put(row, column, { style, formula: expression });
  }

  /** Empty styled cells from `firstColumn` to `lastColumn`. */
  blank(row, firstColumn, lastColumn, style) {
    for (let column = firstColumn; column <= lastColumn; column++) this.#put(row, column, { style });
  }

  /** Merges the cells of one row from `firstColumn` to `lastColumn`. */
  merge(row, firstColumn, lastColumn) {
    if (lastColumn > firstColumn) this.#merges.push(rangeRef(row, firstColumn, row, lastColumn));
  }

  /** Width in characters of the default font, as spreadsheets measure columns. */
  columnWidth(column, width) {
    this.#widths.set(column, width);
  }

  /** Height in points. */
  rowHeight(row, height) {
    this.#heights.set(row, height);
  }

  #cellXml(row, column, cell, strings) {
    const attributes = `r="${cellRef(row, column)}" s="${cell.style}"`;
    if (cell.text !== undefined) return `<c ${attributes} t="s"><v>${strings.index(cell.text)}</v></c>`;
    if (cell.number !== undefined) return `<c ${attributes}><v>${cell.number}</v></c>`;
    if (cell.formula !== undefined) return `<c ${attributes}><f>${escapeXml(cell.formula)}</f><v>0</v></c>`;
    return `<c ${attributes}/>`;
  }

  #rowXml(row, strings) {
    const cells = [...(this.#rows.get(row) ?? [])].sort(([first], [second]) => first - second);
    const height = this.#heights.has(row) ? ` ht="${this.#heights.get(row)}" customHeight="1"` : '';
    if (cells.length === 0) return `<row r="${row}"${height}/>`;
    const cellsXml = cells.map(([column, cell]) => this.#cellXml(row, column, cell, strings));
    return `<row r="${row}"${height}>${cellsXml.join('')}</row>`;
  }

  #viewXml() {
    const [rows, columns] = [this.#frozenRows, this.#frozenColumns];
    const topLeft = cellRef(rows + 1, columns + 1);
    const besideFrozenRows = cellRef(1, columns + 1);
    const belowFrozenColumns = cellRef(rows + 1, 1);
    return '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0">'
      + `<pane xSplit="${columns}" ySplit="${rows}" topLeftCell="${topLeft}" activePane="bottomRight" state="frozen"/>`
      + `<selection pane="topRight" activeCell="${besideFrozenRows}" sqref="${besideFrozenRows}"/>`
      + `<selection pane="bottomLeft" activeCell="${belowFrozenColumns}" sqref="${belowFrozenColumns}"/>`
      + `<selection pane="bottomRight" activeCell="${topLeft}" sqref="${topLeft}"/>`
      + '</sheetView></sheetViews>';
  }

  #columnsXml() {
    const columns = [...this.#widths].sort(([first], [second]) => first - second);
    if (columns.length === 0) return '';
    const widths = columns.map(([column, width]) => `<col min="${column}" max="${column}" width="${width}" customWidth="1"/>`);
    return `<cols>${widths.join('')}</cols>`;
  }

  #mergesXml() {
    if (this.#merges.length === 0) return '';
    const ranges = this.#merges.map((range) => `<mergeCell ref="${range}"/>`);
    return `<mergeCells count="${ranges.length}">${ranges.join('')}</mergeCells>`;
  }

  /** The worksheet part. Elements appear in the order the file format requires. */
  toXml(strings) {
    const rowNumbers = [...new Set([...this.#rows.keys(), ...this.#heights.keys()])].sort((first, second) => first - second);
    const lastRow = rowNumbers.at(-1) ?? 1;
    const lastColumn = Math.max(1, ...[...this.#rows.values()].flatMap((cells) => [...cells.keys()]));
    return `${XML_HEADER}<worksheet xmlns="${MAIN_NAMESPACE}" xmlns:r="${RELATIONSHIPS_NAMESPACE}">`
      + '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
      + `<dimension ref="${rangeRef(1, 1, lastRow, lastColumn)}"/>`
      + this.#viewXml()
      + `<sheetFormatPr defaultRowHeight="${this.#defaultRowHeight}" customHeight="1"/>`
      + this.#columnsXml()
      + `<sheetData>${rowNumbers.map((row) => this.#rowXml(row, strings)).join('')}</sheetData>`
      + this.#mergesXml()
      + '<printOptions horizontalCentered="1"/>'
      + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
      // Landscape, as wide as one page and as many pages tall as the rows need.
      + `<pageSetup paperSize="${US_LETTER}" orientation="landscape" fitToWidth="1" fitToHeight="0"/>`
      + '</worksheet>';
  }
}

function contentTypesXml() {
  return `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + `<Override PartName="/xl/workbook.xml" ContentType="${CONTENT_TYPE_PREFIX}.sheet.main+xml"/>`
    + `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CONTENT_TYPE_PREFIX}.worksheet+xml"/>`
    + `<Override PartName="/xl/styles.xml" ContentType="${CONTENT_TYPE_PREFIX}.styles+xml"/>`
    + `<Override PartName="/xl/sharedStrings.xml" ContentType="${CONTENT_TYPE_PREFIX}.sharedStrings+xml"/>`
    + '</Types>';
}

function relationshipsXml(targets) {
  const relationships = targets.map(([type, target], index) => (
    `<Relationship Id="rId${index + 1}" Type="${RELATIONSHIPS_NAMESPACE}/${type}" Target="${target}"/>`
  ));
  return `${XML_HEADER}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${relationships.join('')}</Relationships>`;
}

function workbookXml(sheetName) {
  return `${XML_HEADER}<workbook xmlns="${MAIN_NAMESPACE}" xmlns:r="${RELATIONSHIPS_NAMESPACE}">`
    + '<workbookPr/>'
    + '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15600"/></bookViews>'
    + `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>`
    // The stored formula results are those of an empty form; this makes every app
    // work them out afresh on opening.
    + '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
    + '</workbook>';
}

/** The finished .xlsx file for one sheet and the styles its cells use. */
export function buildWorkbook({ sheetName, sheet, styles }) {
  const strings = new SharedStrings();
  const sheetXml = sheet.toXml(strings);
  const parts = [
    ['[Content_Types].xml', contentTypesXml()],
    ['_rels/.rels', relationshipsXml([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', workbookXml(sheetName)],
    ['xl/_rels/workbook.xml.rels', relationshipsXml([
      ['worksheet', 'worksheets/sheet1.xml'],
      ['styles', 'styles.xml'],
      ['sharedStrings', 'sharedStrings.xml'],
    ])],
    ['xl/styles.xml', styles.toXml()],
    ['xl/sharedStrings.xml', strings.toXml()],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ];
  const encoder = new TextEncoder();
  return zipStore(parts.map(([name, xml]) => ({ name, data: encoder.encode(xml) })));
}
