// The spreadsheet tracker: one sheet with a block per tier. People type an x (anything
// at all) in a box; each row counts its boxes and multiplies by the activity's points,
// each block has a subtotal, and the total sits both at the foot and beside the name.
//
// Day columns are shared by all three blocks. A week's box in the weekly block spans
// exactly that week's day columns, so the weeks line up under the days they cover.

import { HELVETICA, toWinAnsi, wrapText } from './pdf-fonts.js';
import { Styles } from './xlsx-styles.js';
import { Sheet, buildWorkbook, cellRef, rangeRef } from './xlsx-workbook.js';

const SHEET_NAME = 'Tracker';

const LABEL_COLUMN = 1;
const PTS_COLUMN = 2;
const FIRST_DAY_COLUMN = 3;

// Column widths, in characters of the default font.
const LABEL_WIDTH = 50;
const PTS_WIDTH = 6;
const DAY_WIDTH = 3.3;
// A last week of one or two days still needs room for its heading ("Dec 31–Jan 1").
const SHORT_WEEK_DAY_WIDTH = { 1: 7, 2: 6 };
const DONE_WIDTH = 7.5;
const SCORE_WIDTH = 9;
const NAME_FIELD_COLUMNS = 13;

// Row heights, in points.
const ROW_HEIGHT = 18;
const TITLE_HEIGHT = 26;
const FIELD_HEIGHT = 22;
const SPACER_HEIGHT = 8;
const LABEL_LINE_HEIGHT = 13;
// Labels wrap inside their column. The default font shares Helvetica's metrics, so the
// PDF's measurements say how many lines a label takes; the width is the label column
// less its indent, with some margin for fonts that run wider.
const LABEL_FONT_SIZE = 10;
const LABEL_WRAP_WIDTH = 235;

const TITLE_ROW = 1;
const INTRO_ROW = 2;
const NAME_ROW = 3;
const TOTAL_ROW = 4;
const FIRST_BLOCK_ROW = 6;

// The site's "Daylight" palette (public/tokens.css), as the ARGB values a workbook needs.
const INK = 'FF17160F';
const PAPER = 'FFFFFDF8';
const MUTED = 'FF6A6558';
const FIELD_FILL = 'FFEDE6D8';
// Cobalt for daily, pine for weekly, amber for monthly, as on the site: the tier's own
// colour for the block's heading, with the text colour that reads on it, and its pale
// wash for the counts.
const TIER_FILLS = {
  daily: { head: 'FF2438DC', text: PAPER, tint: 'FFE3E6F8' },
  weekly: { head: 'FF14694F', text: PAPER, tint: 'FFDCEBE1' },
  monthly: { head: 'FFB87800', text: INK, tint: 'FFF4E6C4' },
};

const GRID_LINE = { style: 'thin', color: 'FF8E8573' };
const WEEK_LINE = { style: 'medium', color: INK };
const GRID_BORDER = { left: GRID_LINE, right: GRID_LINE, top: GRID_LINE, bottom: GRID_LINE };
const BOLD = { bold: true };
const CENTRED = { horizontal: 'center', vertical: 'center' };
// Text in the label column and the name field, set in a little from the cell's edge.
const INSET = { horizontal: 'left', vertical: 'center', indent: 1 };

function commonLook(styles) {
  return {
    title: styles.id({ font: { bold: true, size: 16 }, align: INSET }),
    intro: styles.id({ font: { size: 9, color: MUTED }, align: INSET }),
    fieldLabel: styles.id({ font: BOLD, align: { horizontal: 'right', vertical: 'center' } }),
    nameField: styles.id({
      font: { bold: true, size: 11 },
      fill: FIELD_FILL,
      border: { bottom: { style: 'medium', color: INK } },
      align: INSET,
    }),
    runningTotal: styles.id({ font: { bold: true, size: 11 }, fill: FIELD_FILL, align: CENTRED }),
    outOf: styles.id({ align: { vertical: 'center' } }),
    label: styles.id({ border: GRID_BORDER, align: { ...INSET, wrap: true } }),
    pts: styles.id({ border: GRID_BORDER, align: CENTRED }),
    box: styles.id({ font: BOLD, border: GRID_BORDER, align: CENTRED }),
    boxWeekStart: styles.id({ font: BOLD, border: { ...GRID_BORDER, left: WEEK_LINE }, align: CENTRED }),
    totalBand: styles.id({ font: { bold: true, size: 12, color: PAPER }, fill: INK, align: INSET }),
    totalValue: styles.id({ font: { bold: true, size: 12, color: PAPER }, fill: INK, align: CENTRED }),
    maximumLabel: styles.id({ align: INSET }),
    maximumValue: styles.id({ font: BOLD, align: CENTRED }),
    note: styles.id({ font: { italic: true, size: 9, color: MUTED }, align: INSET }),
  };
}

function tierLook(styles, key) {
  const { head, text, tint } = TIER_FILLS[key];
  const headFont = { bold: true, size: 9, color: text };
  return {
    name: styles.id({ font: { bold: true, size: 11, color: text }, fill: head, align: INSET }),
    rule: styles.id({ font: { size: 9, color: text }, fill: head, align: INSET }),
    head: styles.id({ font: headFont, fill: head, align: CENTRED }),
    headWeekStart: styles.id({ font: headFont, fill: head, border: { left: WEEK_LINE }, align: CENTRED }),
    count: styles.id({ font: BOLD, fill: tint, border: GRID_BORDER, align: CENTRED }),
    band: styles.id({ font: BOLD, fill: tint, align: INSET }),
    bandValue: styles.id({ font: BOLD, fill: tint, align: CENTRED }),
  };
}

/** Which columns hold what, for a challenge of the model's length. */
function planColumns(model) {
  const lastDay = FIRST_DAY_COLUMN + model.days.length - 1;
  return {
    firstDay: FIRST_DAY_COLUMN,
    lastDay,
    done: lastDay + 1,
    score: lastDay + 2,
    weeks: model.weeks.map((week) => ({
      first: FIRST_DAY_COLUMN + week.firstDay,
      last: FIRST_DAY_COLUMN + week.firstDay + week.dayCount - 1,
      dayWidth: SHORT_WEEK_DAY_WIDTH[week.dayCount] ?? DAY_WIDTH,
    })),
  };
}

function setColumnWidths(sheet, columns) {
  sheet.columnWidth(LABEL_COLUMN, LABEL_WIDTH);
  sheet.columnWidth(PTS_COLUMN, PTS_WIDTH);
  for (const week of columns.weeks) {
    for (let column = week.first; column <= week.last; column++) sheet.columnWidth(column, week.dayWidth);
  }
  sheet.columnWidth(columns.done, DONE_WIDTH);
  sheet.columnWidth(columns.score, SCORE_WIDTH);
}

// The boxes of a block's rows, left to right. Each is one or more day columns wide
// (merged when more), with two lines of heading; `weekStart` draws the heavier rule.

function dailyBoxes(model, columns) {
  return model.days.map((day, index) => ({
    first: columns.firstDay + index,
    last: columns.firstDay + index,
    weekStart: index > 0 && day.weekIndex !== model.days[index - 1].weekIndex,
    heading: [day.weekday, day.dayOfMonth],
  }));
}

function weeklyBoxes(model, columns) {
  return model.weeks.map((week, index) => ({
    first: columns.weeks[index].first,
    last: columns.weeks[index].last,
    weekStart: index > 0,
    heading: [`Wk ${week.number}`, week.range],
  }));
}

function monthlyBoxes(_model, columns) {
  const { first, last } = columns.weeks[0];
  return [{ first, last, weekStart: false, heading: ['', 'Mark x'] }];
}

const BOXES = { daily: dailyBoxes, weekly: weeklyBoxes, monthly: monthlyBoxes };

function writeValue(sheet, row, column, value, style) {
  if (typeof value === 'number') sheet.number(row, column, value, style);
  else if (value) sheet.text(row, column, value, style);
}

function labelRowHeight(label) {
  const lines = wrapText(toWinAnsi(label), HELVETICA, LABEL_FONT_SIZE, LABEL_WRAP_WIDTH).length;
  return lines > 1 ? lines * LABEL_LINE_HEIGHT + 4 : ROW_HEIGHT;
}

/**
 * One tier's block starting at row `top`: two heading rows, a row per activity and a
 * subtotal. Returns the subtotal row.
 */
function writeBlock({ sheet, model, columns, look }, tier, top) {
  const tierStyle = look[tier.key];
  const boxes = BOXES[tier.key](model, columns);
  const boxSpan = { first: boxes[0].first, last: boxes.at(-1).last };

  [top, top + 1].forEach((row, line) => {
    sheet.blank(row, PTS_COLUMN, columns.score, tierStyle.head);
    for (const box of boxes) {
      if (box.weekStart) sheet.blank(row, box.first, box.first, tierStyle.headWeekStart);
      writeValue(sheet, row, box.first, box.heading[line], box.weekStart ? tierStyle.headWeekStart : tierStyle.head);
      sheet.merge(row, box.first, box.last);
    }
  });
  sheet.text(top, LABEL_COLUMN, tier.name.toUpperCase(), tierStyle.name);
  sheet.text(top + 1, LABEL_COLUMN, tier.rule, tierStyle.rule);
  sheet.text(top + 1, PTS_COLUMN, 'Pts', tierStyle.head);
  sheet.text(top + 1, columns.done, 'Done', tierStyle.head);
  sheet.text(top + 1, columns.score, 'Points', tierStyle.head);

  const firstRow = top + 2;
  tier.activities.forEach((activity, index) => {
    const row = firstRow + index;
    sheet.rowHeight(row, labelRowHeight(activity.label));
    sheet.text(row, LABEL_COLUMN, activity.label, look.label);
    sheet.number(row, PTS_COLUMN, activity.points, look.pts);
    for (const box of boxes) {
      sheet.blank(row, box.first, box.last, look.box);
      if (box.weekStart) sheet.blank(row, box.first, box.first, look.boxWeekStart);
      sheet.merge(row, box.first, box.last);
    }
    sheet.formula(row, columns.done, `COUNTA(${rangeRef(row, boxSpan.first, row, boxSpan.last)})`, tierStyle.count);
    sheet.formula(row, columns.score, `${cellRef(row, columns.done)}*${cellRef(row, PTS_COLUMN)}`, tierStyle.count);
  });

  const lastRow = firstRow + tier.activities.length - 1;
  const subtotalRow = lastRow + 1;
  sheet.blank(subtotalRow, PTS_COLUMN, columns.lastDay, tierStyle.band);
  sheet.text(subtotalRow, LABEL_COLUMN, `${tier.name} subtotal`, tierStyle.band);
  for (const column of [columns.done, columns.score]) {
    sheet.formula(subtotalRow, column, `SUM(${rangeRef(firstRow, column, lastRow, column)})`, tierStyle.bandValue);
  }
  return subtotalRow;
}

function writeTop({ sheet, model, columns, look }, totalCell) {
  sheet.rowHeight(TITLE_ROW, TITLE_HEIGHT);
  sheet.text(TITLE_ROW, LABEL_COLUMN, model.name, look.title);
  const intro = `${model.dateRange} · Type an x in a box each time you complete an activity. Anything you type counts.`;
  sheet.text(INTRO_ROW, LABEL_COLUMN, intro, look.intro);

  const nameFieldEnd = Math.min(columns.score, PTS_COLUMN + NAME_FIELD_COLUMNS - 1);
  sheet.rowHeight(NAME_ROW, FIELD_HEIGHT);
  sheet.text(NAME_ROW, LABEL_COLUMN, 'Name', look.fieldLabel);
  sheet.blank(NAME_ROW, PTS_COLUMN, nameFieldEnd, look.nameField);
  sheet.merge(NAME_ROW, PTS_COLUMN, nameFieldEnd);

  sheet.rowHeight(TOTAL_ROW, FIELD_HEIGHT);
  sheet.text(TOTAL_ROW, LABEL_COLUMN, 'Total points', look.fieldLabel);
  sheet.formula(TOTAL_ROW, PTS_COLUMN, totalCell, look.runningTotal);
  sheet.text(TOTAL_ROW, FIRST_DAY_COLUMN, `of ${model.maxPoints}`, look.outOf);
  sheet.rowHeight(TOTAL_ROW + 1, SPACER_HEIGHT);
}

/** The grand total, the maximum and the upload note, from row `top`. Returns the total's cell. */
function writeTotals({ sheet, model, columns, look }, subtotalRows, top) {
  sheet.rowHeight(top, FIELD_HEIGHT);
  sheet.blank(top, PTS_COLUMN, columns.done, look.totalBand);
  sheet.text(top, LABEL_COLUMN, 'TOTAL POINTS', look.totalBand);
  const sum = subtotalRows.map((row) => cellRef(row, columns.score)).join('+') || '0';
  sheet.formula(top, columns.score, sum, look.totalValue);

  sheet.text(top + 1, LABEL_COLUMN, 'Maximum possible', look.maximumLabel);
  sheet.number(top + 1, columns.score, model.maxPoints, look.maximumValue);

  sheet.rowHeight(top + 2, SPACER_HEIGHT);
  const note = `When you finish, upload this file at ${model.upload.url} and name it \u201c${model.upload.fileName}\u201d.`;
  sheet.text(top + 3, LABEL_COLUMN, note, look.note);
  return cellRef(top, columns.score);
}

/** A blank tracker for the given model (see tracker.js) as a complete .xlsx file. */
export function renderTrackerXlsx(model) {
  const styles = new Styles();
  // The name, the running total and the first block's headings stay in view, with the labels.
  const sheet = new Sheet({
    defaultRowHeight: ROW_HEIGHT,
    frozenRows: model.tiers.length ? FIRST_BLOCK_ROW + 1 : TOTAL_ROW,
    frozenColumns: PTS_COLUMN,
  });
  const columns = planColumns(model);
  const look = { ...commonLook(styles) };
  for (const tier of model.tiers) look[tier.key] = tierLook(styles, tier.key);
  const context = { sheet, model, columns, look };
  setColumnWidths(sheet, columns);

  let row = FIRST_BLOCK_ROW;
  const subtotalRows = [];
  for (const tier of model.tiers) {
    const subtotalRow = writeBlock(context, tier, row);
    subtotalRows.push(subtotalRow);
    sheet.rowHeight(subtotalRow + 1, SPACER_HEIGHT);
    row = subtotalRow + 2;
  }
  const totalCell = writeTotals(context, subtotalRows, row);
  writeTop(context, totalCell);

  return buildWorkbook({ sheetName: SHEET_NAME, sheet, styles });
}
