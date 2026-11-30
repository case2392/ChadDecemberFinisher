// The styles part of a workbook. Cell formats are described as plain objects and
// registered as they are used; the registry hands back the index a cell refers to and
// writes styles.xml with every font, fill and border those formats need, once each.
//
//   { font: { bold, italic, size, color }, fill: 'FFRRGGBB',
//     border: { left, right, top, bottom }   each { style: 'thin' | 'medium', color },
//     align: { horizontal, vertical, wrap, indent } }
//
// Colours are eight hex digits: opacity, red, green, blue.

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const FONT_NAME = 'Arial';
const DEFAULT_FONT_SIZE = 10;
const BORDER_SIDES = ['left', 'right', 'top', 'bottom'];

function fontXml({ bold = false, italic = false, size = DEFAULT_FONT_SIZE, color = null } = {}) {
  return '<font>'
    + (bold ? '<b/>' : '')
    + (italic ? '<i/>' : '')
    + `<sz val="${size}"/>`
    + (color ? `<color rgb="${color}"/>` : '')
    + `<name val="${FONT_NAME}"/><family val="2"/></font>`;
}

function fillXml(color) {
  return `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
}

function borderXml(border = {}) {
  const sides = BORDER_SIDES.map((side) => {
    const line = border[side];
    return line ? `<${side} style="${line.style}"><color rgb="${line.color}"/></${side}>` : `<${side}/>`;
  });
  return `<border>${sides.join('')}<diagonal/></border>`;
}

function alignmentXml({ horizontal, vertical, wrap, indent }) {
  return '<alignment'
    + (horizontal ? ` horizontal="${horizontal}"` : '')
    + (vertical ? ` vertical="${vertical}"` : '')
    + (wrap ? ' wrapText="1"' : '')
    + (indent ? ` indent="${indent}"` : '')
    + '/>';
}

/** A list of distinct XML fragments; adding one again returns the index it already has. */
class Collection {
  #items;

  constructor(initial) {
    this.#items = [...initial];
  }

  add(xml) {
    const existing = this.#items.indexOf(xml);
    return existing >= 0 ? existing : this.#items.push(xml) - 1;
  }

  toXml(tag) {
    return `<${tag} count="${this.#items.length}">${this.#items.join('')}</${tag}>`;
  }
}

export class Styles {
  #fonts = new Collection([fontXml()]);
  // A workbook's first two fills are fixed by the file format: none, then 12.5% grey.
  #fills = new Collection([
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ]);
  #borders = new Collection([borderXml()]);
  #formats = new Collection(['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']);

  /** The cell format index for a style description, registering whatever it needs. */
  id({ font, fill, border, align } = {}) {
    const fontId = this.#fonts.add(fontXml(font));
    const fillId = fill ? this.#fills.add(fillXml(fill)) : 0;
    const borderId = this.#borders.add(borderXml(border));
    return this.#formats.add(
      `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"`
      + (fontId ? ' applyFont="1"' : '')
      + (fillId ? ' applyFill="1"' : '')
      + (borderId ? ' applyBorder="1"' : '')
      + (align ? ` applyAlignment="1">${alignmentXml(align)}</xf>` : '/>'),
    );
  }

  toXml() {
    return `${XML_HEADER}<styleSheet xmlns="${MAIN_NAMESPACE}">`
      + this.#fonts.toXml('fonts')
      + this.#fills.toXml('fills')
      + this.#borders.toXml('borders')
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + this.#formats.toXml('cellXfs')
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '<dxfs count="0"/>'
      + '</styleSheet>';
  }
}
