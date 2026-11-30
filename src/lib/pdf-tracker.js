// The printable tracker: a US Letter landscape form in black and white. A grid of tick
// boxes per tier (a column per day, per week, or one box), a score box and a footer
// saying where to upload the finished sheet. Sections flow down the page and continue
// on further pages, repeating their column heads.

import {
  CAP_HEIGHT,
  HELVETICA as REGULAR,
  HELVETICA_BOLD as BOLD,
  fitSize,
  fitText,
  textWidth,
  toWinAnsi,
  wrapText,
} from './pdf-fonts.js';
import { PdfDocument } from './pdf-writer.js';
import { formatPoints } from './tracker.js';

const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;
const LEFT = 36;
const RIGHT = PAGE_WIDTH - 36;
const TOP = 32;
const CONTENT_WIDTH = RIGHT - LEFT;

// Rules are solid black in two weights: greys print as dots on a laser printer.
const HAIRLINE = { width: 0.35 };
const RULE = { width: 0.9 };
const WRITE_IN_LINE = { width: 0.5 };
const HEAD_FILL = 0.88;

// Grid geometry. With 31 days this gives tick boxes 15 pt wide, comfortable for a pen.
const MIN_LABEL_WIDTH = 227;
const MAX_LABEL_WIDTH = 300;
const MAX_CELL_WIDTH = 18;
const MIN_WEEK_WIDTH = 56;
const MAX_MONTHLY_BOX_WIDTH = 96;
const DONE_WIDTH = 28;
// Longer challenges get a second day grid rather than boxes too small to tick.
const MAX_DAYS_PER_GRID = 35;

const ROW_HEIGHT = 17;
const TALL_ROW_HEIGHT = 23;
const LABEL_SIZE = 8.5;
const LABEL_LEADING = 9.5;
const LABEL_MAX_LINES = 2;
const CELL_PADDING = 5;
const TAG_SIZE = 7;
const TAG_WIDTH = 34;

const HEAD_TITLE_SIZE = 9.5;
const HEAD_NOTE_SIZE = 8;
const HEAD_HEIGHT = 16;
const TALL_HEAD_HEIGHT = 22;
const COLUMN_HEAD_SIZE = 7.5;
const MONTH_MARK_SIZE = 6.5;
const MONTH_MARK_ROOM = 9;
const SECTION_GAP = 12;

const SCORE_WIDTH = 300;
const SCORE_ROW_HEIGHT = 17;
const SCORE_TOTAL_HEIGHT = 22;

const FOOTER_SIZE = 7.5;
const FOOTER_LEADING = 9.5;
const FOOTER_BASELINE = PAGE_HEIGHT - 24;
const PAGE_LABEL_ROOM = 70;

const CONTINUED = toWinAnsi('continued');
const DONE = toWinAnsi('Done');
const NAME = toWinAnsi('Name');

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

/** Baseline that centres capital letters of `size` in a band starting at `top`. */
function centredBaseline(top, height, size) {
  return top + (height + size * CAP_HEIGHT) / 2;
}

/** Where sections go next: the current page and how far down it is filled. */
class Flow {
  #doc;
  #startPage;

  constructor(doc, bottom, startPage) {
    this.#doc = doc;
    this.bottom = bottom;
    this.#startPage = startPage;
    this.nextPage();
  }

  nextPage() {
    this.page = this.#doc.addPage();
    this.y = this.#startPage(this.page, this.#doc.pageCount === 1);
    this.pageTop = this.y;
  }

  get room() {
    return this.bottom - this.y;
  }

  /** Moves to a new page unless `height` still fits on this one. */
  reserve(height) {
    if (height > this.room) this.nextPage();
  }

  /** Leaves the gap between sections, or starts a new page when `height` would not fit after it. */
  beginSection(height) {
    if (this.y === this.pageTop) return;
    if (SECTION_GAP + height > this.room) this.nextPage();
    else this.y += SECTION_GAP;
  }
}

// ---- Page furniture ----------------------------------------------------------------

function drawNameField(page, baseline, width, size) {
  const left = RIGHT - width;
  page.text(NAME, left, baseline, { font: BOLD, size });
  page.lines([[left + textWidth(NAME, BOLD, size) + 6, baseline + 2, RIGHT, baseline + 2]], WRITE_IN_LINE);
}

/** The full heading of page one. Returns where the content starts. */
function drawTitleBlock(page, model) {
  const nameFieldWidth = 220;
  const titleRoom = CONTENT_WIDTH - nameFieldWidth - 24;
  const title = toWinAnsi(model.name);
  const titleSize = fitSize(title, BOLD, titleRoom, 20, 12);
  page.text(fitText(title, BOLD, titleSize, titleRoom), LEFT, TOP + 16, { font: BOLD, size: titleSize });
  page.text(toWinAnsi(model.dateRange), LEFT, TOP + 29, { size: 9.5 });
  drawNameField(page, TOP + 16, nameFieldWidth, 10);
  page.lines([[LEFT, TOP + 36, RIGHT, TOP + 36]], { width: 1.2 });

  const sentences = ['Tick a box each time you complete an activity.'];
  if (model.pointsSummary) sentences.push(`${model.pointsSummary}.`);
  const instructions = toWinAnsi(sentences.join(' '));
  const size = fitSize(instructions, REGULAR, CONTENT_WIDTH, 8.5, 7);
  page.text(fitText(instructions, REGULAR, size, CONTENT_WIDTH), LEFT, TOP + 47.5, { size });
  return TOP + 58;
}

/** The slim heading of later pages: enough to reunite a loose sheet with its owner. */
function drawRunningHead(page, model) {
  const nameFieldWidth = 170;
  const size = 9;
  const baseline = TOP + 8;
  const range = toWinAnsi(model.dateRange);
  const rangeWidth = textWidth(range, REGULAR, size);
  const title = fitText(toWinAnsi(model.name), BOLD, size, CONTENT_WIDTH - nameFieldWidth - rangeWidth - 32);
  page.text(title, LEFT, baseline, { font: BOLD, size });
  page.text(range, LEFT + textWidth(title, BOLD, size) + 8, baseline, { size });
  drawNameField(page, baseline, nameFieldWidth, size);
  page.lines([[LEFT, TOP + 14, RIGHT, TOP + 14]], RULE);
  return TOP + 24;
}

/** The upload note at the foot of every page: one line when it fits, otherwise two. */
function planFooter(model) {
  const room = CONTENT_WIDTH - PAGE_LABEL_ROOM;
  const where = `Finished? Upload a photo or scan of this tracker at ${model.upload.address}`;
  const fileName = `\u201c${model.upload.fileName}\u201d`;
  const oneLine = toWinAnsi(`${where} and name the file ${fileName}.`);
  const lines = textWidth(oneLine, REGULAR, FOOTER_SIZE) <= room
    ? [oneLine]
    : [`${where}.`, `Name the file ${fileName}.`].map((line) => fitText(toWinAnsi(line), REGULAR, FOOTER_SIZE, room));
  const firstBaseline = FOOTER_BASELINE - (lines.length - 1) * FOOTER_LEADING;
  return { lines, firstBaseline, contentBottom: firstBaseline - FOOTER_SIZE * CAP_HEIGHT - 8 };
}

function drawFooters(doc, footer) {
  doc.pages.forEach((page, index) => {
    footer.lines.forEach((line, lineIndex) => {
      page.text(line, LEFT, footer.firstBaseline + lineIndex * FOOTER_LEADING, { size: FOOTER_SIZE });
    });
    const label = toWinAnsi(`Page ${index + 1} of ${doc.pageCount}`);
    page.text(label, RIGHT, FOOTER_BASELINE, { size: FOOTER_SIZE, align: 'right' });
  });
}

// ---- Tables ------------------------------------------------------------------------
//
// Every tier is drawn as the same kind of table: a label column, tick-box columns and
// (for the grids people have to count) a "Done" column to write the row's count in.
//
//   { labelWidth, columns: [{ width, major, head: [{ text, font, size, y }] }],
//     doneWidth, title, rule, headHeight, marks: [{ column, text }], rows }
//
// `major` puts a heavier rule on a column's left edge; `marks` are small captions
// printed above the head (month names); `head[].y` is a baseline below the head's top.

/** Label rows for a tier, wrapped to the label column. */
function buildRows(tier, labelWidth) {
  const showPoints = tier.pointsEach === null;
  const room = labelWidth - 2 * CELL_PADDING - (showPoints ? TAG_WIDTH : 0);
  return tier.activities.map((activity) => {
    const lines = wrapText(toWinAnsi(activity.label), REGULAR, LABEL_SIZE, room, LABEL_MAX_LINES);
    return {
      lines,
      // Only needed when the activities of a tier are worth different amounts.
      tag: showPoints ? toWinAnsi(formatPoints(activity.points)) : '',
      height: lines.length > 1 ? TALL_ROW_HEIGHT : ROW_HEIGHT,
    };
  });
}

function drawRow(page, row, table, top) {
  const block = (row.lines.length - 1) * LABEL_LEADING;
  const firstBaseline = centredBaseline(top, row.height - block, LABEL_SIZE);
  row.lines.forEach((line, index) => {
    page.text(line, LEFT + CELL_PADDING, firstBaseline + index * LABEL_LEADING, { size: LABEL_SIZE });
  });
  const tagRight = LEFT + table.labelWidth - CELL_PADDING;
  page.text(row.tag, tagRight, centredBaseline(top, row.height, TAG_SIZE), { font: BOLD, size: TAG_SIZE, align: 'right' });
}

function drawHeadLabel(page, table, top, continued) {
  const baseline = centredBaseline(top, table.headHeight, HEAD_TITLE_SIZE);
  const titleLeft = LEFT + CELL_PADDING;
  page.text(table.title, titleLeft, baseline, { font: BOLD, size: HEAD_TITLE_SIZE });
  const noteLeft = titleLeft + textWidth(table.title, BOLD, HEAD_TITLE_SIZE) + 6;
  const noteRoom = LEFT + table.labelWidth - CELL_PADDING - noteLeft;
  const note = fitText(continued ? CONTINUED : table.rule, REGULAR, HEAD_NOTE_SIZE, noteRoom);
  page.text(note, noteLeft, baseline, { size: HEAD_NOTE_SIZE });
}

/** One page's worth of a table: head, the given rows and all the rules around them. */
function drawTableSegment(page, table, { top, rows, continued }) {
  const { labelWidth, columns, doneWidth, headHeight } = table;
  const gridLeft = LEFT + labelWidth;
  const columnLefts = [];
  let gridRight = gridLeft;
  for (const column of columns) {
    columnLefts.push(gridRight);
    gridRight += column.width;
  }
  const right = gridRight + doneWidth;
  const bodyTop = top + headHeight;

  for (const mark of table.marks) {
    page.text(mark.text, columnLefts[mark.column] + 1, top - 3, { font: BOLD, size: MONTH_MARK_SIZE });
  }
  page.fillRect(LEFT, top, right - LEFT, headHeight, HEAD_FILL);
  drawHeadLabel(page, table, top, continued);
  columns.forEach((column, index) => {
    const centre = columnLefts[index] + column.width / 2;
    for (const { text, font, size, y } of column.head) page.text(text, centre, top + y, { font, size, align: 'center' });
  });
  if (doneWidth) {
    // On the same baseline as the last line of the column heads beside it.
    const baseline = top + columns[0].head.at(-1).y;
    page.text(DONE, gridRight + doneWidth / 2, baseline, { font: BOLD, size: COLUMN_HEAD_SIZE, align: 'center' });
  }

  const hairlines = [];
  let bottom = bodyTop;
  for (const row of rows) {
    if (bottom > bodyTop) hairlines.push([LEFT, bottom, right, bottom]);
    drawRow(page, row, table, bottom);
    bottom += row.height;
  }

  const rules = [[LEFT, bodyTop, right, bodyTop], [gridLeft, top, gridLeft, bottom]];
  if (doneWidth) rules.push([gridRight, top, gridRight, bottom]);
  columns.forEach((column, index) => {
    if (index === 0) return;
    (column.major ? rules : hairlines).push([columnLefts[index], top, columnLefts[index], bottom]);
  });
  page.lines(hairlines, HAIRLINE);
  page.lines(rules, RULE);
  page.strokeRect(LEFT, top, right - LEFT, bottom - top, RULE);
  return bottom;
}

/** Height a table needs before it is worth starting on a page: marks, head and its first row. */
function tableStartHeight(table) {
  return markRoom(table) + table.headHeight + table.rows[0].height;
}

function markRoom(table) {
  return table.marks.length ? MONTH_MARK_ROOM : 0;
}

/** Draws a table from the flow's position, continuing on new pages as needed. */
function drawTable(flow, table) {
  let next = 0;
  while (next < table.rows.length) {
    flow.reserve(markRoom(table) + table.headHeight + table.rows[next].height);
    const top = flow.y + markRoom(table);
    const first = next;
    let height = table.headHeight;
    while (next < table.rows.length && top + height + table.rows[next].height <= flow.bottom) {
      height += table.rows[next].height;
      next += 1;
    }
    flow.y = drawTableSegment(flow.page, table, { top, rows: table.rows.slice(first, next), continued: first > 0 });
  }
}

// ---- The three tiers -----------------------------------------------------------------

/**
 * Column widths shared by the tables so their edges line up, and the day grids: one
 * for a challenge of up to five weeks, otherwise two with the weeks divided evenly.
 */
function planGrid(model) {
  const gridCount = Math.ceil(model.days.length / MAX_DAYS_PER_GRID);
  const weeksPerGrid = Math.ceil(model.weeks.length / gridCount);
  const dayGrids = [];
  for (let first = 0; first < model.weeks.length; first += weeksPerGrid) {
    const weeks = model.weeks.slice(first, first + weeksPerGrid);
    const firstDay = weeks[0].firstDay;
    dayGrids.push(model.days.slice(firstDay, firstDay + sum(weeks.map((week) => week.dayCount))));
  }
  const mostDays = Math.max(...dayGrids.map((days) => days.length));
  // Boxes are as wide as the page allows up to a comfortable maximum. A challenge of
  // only a few days gets wider ones, so the week columns below them have room for
  // their heads and both grids still end on the same edge.
  const widthForWeekHeads = (MIN_WEEK_WIDTH * model.weeks.length) / mostDays;
  const cellWidth = Math.min(
    (CONTENT_WIDTH - DONE_WIDTH - MIN_LABEL_WIDTH) / mostDays,
    Math.max(MAX_CELL_WIDTH, widthForWeekHeads),
  );
  const gridWidth = cellWidth * mostDays;
  const labelWidth = Math.min(MAX_LABEL_WIDTH, CONTENT_WIDTH - DONE_WIDTH - gridWidth);
  const weekWidth = gridWidth / model.weeks.length;
  return { dayGrids, cellWidth, labelWidth, weekWidth };
}

function tableBase(tier, grid) {
  return {
    labelWidth: grid.labelWidth,
    title: toWinAnsi(tier.name.toUpperCase()),
    rule: toWinAnsi(tier.rule),
    marks: [],
    rows: buildRows(tier, grid.labelWidth),
  };
}

/** Month captions for a day grid that crosses months, skipping one that would run into the next. */
function monthMarks(days, cellWidth) {
  const marks = [];
  days.forEach((day, column) => {
    const startsMonth = column === 0 || day.month !== days[column - 1].month;
    if (startsMonth) marks.push({ column, text: toWinAnsi(day.month.toUpperCase()) });
  });
  return marks.filter((mark, index) => {
    const following = marks[index + 1];
    const room = following ? (following.column - mark.column) * cellWidth : Infinity;
    return textWidth(mark.text, BOLD, MONTH_MARK_SIZE) + 3 <= room;
  });
}

function dailyTable(tier, days, grid, crossesMonths) {
  return {
    ...tableBase(tier, grid),
    columns: days.map((day, index) => ({
      width: grid.cellWidth,
      major: index > 0 && day.weekIndex !== days[index - 1].weekIndex,
      head: [
        { text: toWinAnsi(day.weekday), font: REGULAR, size: 6, y: 8.5 },
        { text: String(day.dayOfMonth), font: BOLD, size: 8, y: 18 },
      ],
    })),
    doneWidth: DONE_WIDTH,
    headHeight: TALL_HEAD_HEIGHT,
    marks: crossesMonths ? monthMarks(days, grid.cellWidth) : [],
  };
}

function weeklyTable(tier, weeks, grid) {
  const room = grid.weekWidth - 6;
  const heads = weeks.map((week) => {
    const number = `Wk ${week.number}`;
    return {
      number: toWinAnsi(number),
      range: toWinAnsi(week.range),
      combined: toWinAnsi(`${number} · ${week.range}`),
    };
  });
  const fitsOneLine = heads.every((head) => textWidth(head.combined, BOLD, COLUMN_HEAD_SIZE) <= room);
  return {
    ...tableBase(tier, grid),
    columns: heads.map((head) => ({
      width: grid.weekWidth,
      major: false,
      head: fitsOneLine
        ? [{ text: head.combined, font: BOLD, size: COLUMN_HEAD_SIZE, y: 10.5 }]
        : [
          { text: head.number, font: BOLD, size: COLUMN_HEAD_SIZE, y: 9.5 },
          { text: fitText(head.range, REGULAR, 6.5, room), font: REGULAR, size: 6.5, y: 18 },
        ],
    })),
    doneWidth: DONE_WIDTH,
    headHeight: fitsOneLine ? HEAD_HEIGHT : TALL_HEAD_HEIGHT,
  };
}

function monthlyTable(tier, grid) {
  return {
    ...tableBase(tier, grid),
    columns: [{
      width: Math.min(grid.weekWidth, MAX_MONTHLY_BOX_WIDTH),
      major: false,
      head: [{ text: DONE, font: BOLD, size: COLUMN_HEAD_SIZE, y: 10.5 }],
    }],
    doneWidth: 0,
    headHeight: HEAD_HEIGHT,
  };
}

// ---- Score box -----------------------------------------------------------------------

function scoreHeight(model) {
  return HEAD_HEIGHT + model.tiers.length * SCORE_ROW_HEIGHT + SCORE_TOTAL_HEIGHT;
}

/**
 * One line of the score box, with blanks to write in: boxes ticked × points = subtotal,
 * or just the subtotal when the tier's activities are worth different amounts.
 */
function drawScoreRow(page, tier, left, top) {
  const right = left + SCORE_WIDTH;
  const baseline = centredBaseline(top, SCORE_ROW_HEIGHT, LABEL_SIZE);
  const blankY = baseline + 2.5;
  const countLeft = left + 62;
  const subtotalLeft = right - 96;
  const blanks = [[subtotalLeft, blankY, right - CELL_PADDING, blankY]];
  page.text(toWinAnsi(tier.name), left + CELL_PADDING, baseline, { font: BOLD, size: LABEL_SIZE });
  if (tier.pointsEach === null) {
    page.text(toWinAnsi('pts of every ticked box'), countLeft, baseline, { size: LABEL_SIZE });
  } else {
    blanks.push([countLeft, blankY, countLeft + 50, blankY]);
    const sums = toWinAnsi(`boxes × ${formatPoints(tier.pointsEach)}`);
    page.text(sums, countLeft + 55, baseline, { size: LABEL_SIZE });
  }
  page.text(toWinAnsi('='), subtotalLeft - 6, baseline, { size: LABEL_SIZE, align: 'right' });
  page.lines(blanks, WRITE_IN_LINE);
}

function drawScore(page, model, top) {
  const left = RIGHT - SCORE_WIDTH;
  const height = scoreHeight(model);
  page.fillRect(left, top, SCORE_WIDTH, HEAD_HEIGHT, HEAD_FILL);
  const headBaseline = centredBaseline(top, HEAD_HEIGHT, HEAD_TITLE_SIZE);
  const title = toWinAnsi('SCORE');
  page.text(title, left + CELL_PADDING, headBaseline, { font: BOLD, size: HEAD_TITLE_SIZE });
  const noteLeft = left + CELL_PADDING + textWidth(title, BOLD, HEAD_TITLE_SIZE) + 6;
  page.text(toWinAnsi('add it up when you finish'), noteLeft, headBaseline, { size: HEAD_NOTE_SIZE });

  let rowTop = top + HEAD_HEIGHT;
  const hairlines = [];
  for (const tier of model.tiers) {
    if (rowTop > top + HEAD_HEIGHT) hairlines.push([left, rowTop, RIGHT, rowTop]);
    drawScoreRow(page, tier, left, rowTop);
    rowTop += SCORE_ROW_HEIGHT;
  }

  const totalSize = 10;
  const totalBaseline = centredBaseline(rowTop, SCORE_TOTAL_HEIGHT, totalSize);
  const outOf = toWinAnsi(`of ${model.maxPoints}`);
  const blankRight = RIGHT - CELL_PADDING - textWidth(outOf, BOLD, totalSize) - 6;
  page.text(toWinAnsi('TOTAL'), left + CELL_PADDING, totalBaseline, { font: BOLD, size: totalSize });
  page.text(outOf, RIGHT - CELL_PADDING, totalBaseline, { font: BOLD, size: totalSize, align: 'right' });

  page.lines(hairlines, HAIRLINE);
  page.lines([
    [left, top + HEAD_HEIGHT, RIGHT, top + HEAD_HEIGHT],
    [left, rowTop, RIGHT, rowTop],
    [blankRight - 84, totalBaseline + 2.5, blankRight, totalBaseline + 2.5],
  ], RULE);
  page.strokeRect(left, top, SCORE_WIDTH, height, RULE);
}

// ---- The document --------------------------------------------------------------------

/** A blank tracker for the given model (see tracker.js) as a complete PDF file. */
export function renderTrackerPdf(model) {
  const doc = new PdfDocument({ title: `${model.name} Tracker`, width: PAGE_WIDTH, height: PAGE_HEIGHT });
  const footer = planFooter(model);
  const flow = new Flow(doc, footer.contentBottom, (page, isFirst) => (
    isFirst ? drawTitleBlock(page, model) : drawRunningHead(page, model)
  ));
  const grid = planGrid(model);
  const tiers = Object.fromEntries(model.tiers.map((tier) => [tier.key, tier]));
  const crossesMonths = model.days.some((day) => day.month !== model.days[0].month);

  const tables = [
    ...(tiers.daily ? grid.dayGrids.map((days) => dailyTable(tiers.daily, days, grid, crossesMonths)) : []),
    ...(tiers.weekly ? [weeklyTable(tiers.weekly, model.weeks, grid)] : []),
  ];
  for (const table of tables) {
    flow.beginSection(tableStartHeight(table));
    drawTable(flow, table);
  }

  // The once-only activities and the score box share the last band, side by side.
  const monthly = tiers.monthly ? monthlyTable(tiers.monthly, grid) : null;
  flow.beginSection(Math.max(scoreHeight(model), monthly ? tableStartHeight(monthly) : 0));
  drawScore(flow.page, model, flow.y);
  if (monthly) drawTable(flow, monthly);

  drawFooters(doc, footer);
  return doc.toBytes();
}
