// A minimal PDF writer: pages of black text and rules and grey fills in the standard
// Helvetica fonts. It writes the file by hand (objects, uncompressed content streams,
// cross-reference table, trailer), which is all a printable form needs.
//
// Coordinates are in points from the top-left corner of the page, y growing downwards,
// and are flipped to PDF's bottom-left origin as they are written. Text must already be
// WinAnsi-encoded (see pdf-fonts.js).

import { HELVETICA, HELVETICA_BOLD, textWidth } from './pdf-fonts.js';

const FONT_RESOURCES = { [HELVETICA]: 'F1', [HELVETICA_BOLD]: 'F2' };
// Operators selecting black for filling (text) and for stroking (rules).
const BLACK_FILL = '0 g';
const BLACK_STROKE = '0 G';

// Fixed object numbers; each page then takes two more (the page and its content stream).
const CATALOG = 1;
const PAGE_TREE = 2;
const INFO = 3;
const FIRST_FONT = 4;
const FIRST_PAGE = FIRST_FONT + Object.keys(FONT_RESOURCES).length;

function number(value) {
  const rounded = Number(value.toFixed(2));
  return String(rounded === 0 ? 0 : rounded);
}

/** A PDF literal string. Everything outside printable ASCII is written as an octal escape. */
function literal(encoded) {
  let escaped = '';
  for (let index = 0; index < encoded.length; index++) {
    const code = encoded.charCodeAt(index);
    if (code === 0x28 || code === 0x29 || code === 0x5c) escaped += `\\${encoded[index]}`;
    else if (code < 0x20 || code > 0x7e) escaped += `\\${code.toString(8).padStart(3, '0')}`;
    else escaped += encoded[index];
  }
  return `(${escaped})`;
}

/** A PDF text string for document metadata: UTF-16BE with a byte order mark, as hex. */
function hexText(text) {
  let hex = 'FEFF';
  for (let index = 0; index < text.length; index++) hex += text.charCodeAt(index).toString(16).padStart(4, '0');
  return `<${hex.toUpperCase()}>`;
}

class PdfPage {
  #height;
  #operators = [];

  constructor(height) {
    this.#height = height;
  }

  #y(top) {
    return number(this.#height - top);
  }

  /** Text with its baseline at `y`; `x` is its left edge, centre or right edge according to `align`. */
  text(encoded, x, y, { font = HELVETICA, size, align = 'left' }) {
    if (!encoded) return;
    const width = textWidth(encoded, font, size);
    const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    const setFont = `/${FONT_RESOURCES[font]} ${number(size)} Tf`;
    this.#operators.push(`BT ${setFont} ${BLACK_FILL} ${number(left)} ${this.#y(y)} Td ${literal(encoded)} Tj ET`);
  }

  /** Straight lines, each `[x1, y1, x2, y2]`, stroked together in one weight. */
  lines(segments, { width }) {
    if (segments.length === 0) return;
    const path = segments
      .map(([x1, y1, x2, y2]) => `${number(x1)} ${this.#y(y1)} m ${number(x2)} ${this.#y(y2)} l`)
      .join(' ');
    this.#operators.push(`${number(width)} w ${BLACK_STROKE} ${path} S`);
  }

  /** A rectangle filled with a grey from 0 (black) to 1 (white). */
  fillRect(x, y, width, height, gray) {
    this.#operators.push(`${number(gray)} g ${this.#rect(x, y, width, height)} f`);
  }

  strokeRect(x, y, width, height, { width: lineWidth }) {
    this.#operators.push(`${number(lineWidth)} w ${BLACK_STROKE} ${this.#rect(x, y, width, height)} S`);
  }

  #rect(x, y, width, height) {
    return `${number(x)} ${this.#y(y + height)} ${number(width)} ${number(height)} re`;
  }

  contentStream() {
    return this.#operators.join('\n');
  }
}

export class PdfDocument {
  #title;
  #width;
  #height;
  #pages = [];

  /** `title` is plain (not encoded) text for the document properties. */
  constructor({ title, width, height }) {
    this.#title = title;
    this.#width = width;
    this.#height = height;
  }

  get pageCount() {
    return this.#pages.length;
  }

  /** The pages added so far, in order. */
  get pages() {
    return [...this.#pages];
  }

  addPage() {
    const page = new PdfPage(this.#height);
    this.#pages.push(page);
    return page;
  }

  #objects() {
    const pageIds = this.#pages.map((_, index) => FIRST_PAGE + index * 2);
    const fonts = Object.entries(FONT_RESOURCES);
    const fontReferences = fonts.map(([, resource], index) => `/${resource} ${FIRST_FONT + index} 0 R`).join(' ');
    // The page size and the fonts are set once on the page tree; every page inherits them.
    const objects = [
      `<< /Type /Catalog /Pages ${PAGE_TREE} 0 R >>`,
      `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}]`
        + ` /MediaBox [0 0 ${number(this.#width)} ${number(this.#height)}]`
        + ` /Resources << /ProcSet [/PDF /Text] /Font << ${fontReferences} >> >> >>`,
      `<< /Title ${hexText(this.#title)} >>`,
      ...fonts.map(([name]) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`),
    ];
    this.#pages.forEach((page, index) => {
      const stream = page.contentStream();
      objects.push(
        `<< /Type /Page /Parent ${PAGE_TREE} 0 R /Contents ${pageIds[index] + 1} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      );
    });
    return objects;
  }

  /** The finished file. */
  toBytes() {
    const objects = this.#objects();
    // The comment of four high bytes on line two marks the file as binary for transfer tools.
    let file = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets = objects.map((body, index) => {
      const offset = file.length;
      file += `${index + 1} 0 obj\n${body}\nendobj\n`;
      return offset;
    });
    const xrefOffset = file.length;
    // Every cross-reference entry is exactly 20 bytes, including its two-byte line end.
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) file += `${String(offset).padStart(10, '0')} 00000 n \n`;
    file += `trailer\n<< /Size ${objects.length + 1} /Root ${CATALOG} 0 R /Info ${INFO} 0 R >>\n`;
    file += `startxref\n${xrefOffset}\n%%EOF\n`;

    // Every character written above is a single byte, so string offsets are byte offsets.
    const bytes = new Uint8Array(file.length);
    for (let index = 0; index < file.length; index++) bytes[index] = file.charCodeAt(index);
    return bytes;
  }
}
