import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DEFAULT_ACTIVITIES, DEFAULT_SETTINGS } from '../../src/defaults.js';
import { addDays } from '../../src/lib/dates.js';
import { ELLIPSIS, HELVETICA, HELVETICA_BOLD, textWidth, toWinAnsi } from '../../src/lib/pdf-fonts.js';
import { renderTrackerPdf } from '../../src/lib/pdf-tracker.js';
import { buildTrackerModel } from '../../src/lib/tracker.js';

const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;
const TIERS = ['daily', 'weekly', 'monthly'];
const LONG_LABEL = 'Spend fifteen slow, deliberate minutes on practice & write down what you learned (no phone!)';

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

/** `counts` activities per tier, every third one with a label of the maximum length. */
function listOf(counts, pointsOf = (tier) => TIERS.indexOf(tier) * 2 + 1) {
  return TIERS.flatMap((tier) => Array.from({ length: counts[tier] ?? 0 }, (_, index) => ({
    tier,
    label: index % 3 === 0 ? `${tier} ${index + 1} ${LONG_LABEL}`.slice(0, 90) : `${tier} activity ${index + 1}`,
    points: pointsOf(tier, index),
  })));
}

function challengeOf(dayCount, overrides = {}) {
  return modelFor({ startDate: '2026-12-01', endDate: addDays('2026-12-01', dayCount - 1), ...overrides });
}

// ---- Reading a PDF back --------------------------------------------------------------

function latin1(bytes) {
  return Buffer.from(bytes).toString('latin1');
}

/** Follows startxref to the cross-reference table and loads every object through it. */
function readPdf(bytes) {
  const file = latin1(bytes);
  const startxref = /\nstartxref\n(\d+)\n%%EOF\n$/.exec(file);
  assert.ok(startxref, 'the file ends with startxref, an offset and %%EOF');
  const tableOffset = Number(startxref[1]);
  const tableHead = /^xref\n0 (\d+)\n/.exec(file.slice(tableOffset, tableOffset + 32));
  assert.ok(tableHead, 'startxref points at the cross-reference table');
  const entryCount = Number(tableHead[1]);
  const entriesStart = tableOffset + tableHead[0].length;
  const entries = Array.from({ length: entryCount }, (_, index) => file.substr(entriesStart + index * 20, 20));
  const trailer = file.slice(entriesStart + entryCount * 20, startxref.index);

  const objects = new Map();
  entries.slice(1).forEach((entry, index) => {
    const number = index + 1;
    assert.match(entry, /^\d{10} 00000 n \n$/, `entry ${number}`);
    const offset = Number(entry.slice(0, 10));
    const head = `${number} 0 obj\n`;
    assert.equal(file.substr(offset, head.length), head, `entry ${number} points at its object`);
    objects.set(number, file.slice(offset + head.length, file.indexOf('\nendobj\n', offset)));
  });
  return { file, entries, trailer, objects };
}

function reference(body, key) {
  const match = new RegExp(`/${key} (\\d+) 0 R`).exec(body);
  assert.ok(match, `/${key} refers to an object`);
  return Number(match[1]);
}

function pageTree(pdf) {
  return pdf.objects.get(reference(pdf.objects.get(reference(pdf.trailer, 'Root')), 'Pages'));
}

function isPage(body) {
  return body.startsWith('<< /Type /Page ');
}

/** The content stream of every page, in page order. */
function pageStreams(pdf) {
  const kids = /\/Kids \[([^\]]*)\]/.exec(pageTree(pdf))[1];
  return [...kids.matchAll(/(\d+) 0 R/g)].map(([, kid]) => {
    const page = pdf.objects.get(Number(kid));
    assert.ok(isPage(page), `object ${kid} is a page`);
    const body = pdf.objects.get(reference(page, 'Contents'));
    const head = /^<< \/Length (\d+) >>\nstream\n/.exec(body);
    assert.ok(head, 'page contents are a stream');
    const stream = body.substr(head[0].length, Number(head[1]));
    assert.equal(body.slice(head[0].length + stream.length), '\nendstream', '/Length is the length of the stream');
    return stream;
  });
}

function fontNames(pdf) {
  const fonts = /\/Font << ([^>]*) >>/.exec(pageTree(pdf))[1];
  return Object.fromEntries([...fonts.matchAll(/\/(\w+) (\d+) 0 R/g)].map(([, resource, id]) => (
    [resource, /\/BaseFont \/([\w-]+)/.exec(pdf.objects.get(Number(id)))[1]]
  )));
}

function decodeLiteral(literal) {
  return literal.replace(/\\([0-7]{3}|[()\\])/g, (_, escaped) => (
    escaped.length === 3 ? String.fromCharCode(parseInt(escaped, 8)) : escaped
  ));
}

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const TEXT_OPERATOR = new RegExp(`^BT /(\\w+) ${NUMBER} Tf ${NUMBER} g ${NUMBER} ${NUMBER} Td \\((.*)\\) Tj ET$`);
const LINES_OPERATOR = new RegExp(`^${NUMBER} w ${NUMBER} G ((?:${NUMBER} ${NUMBER} m ${NUMBER} ${NUMBER} l ?)+)S$`);
const SEGMENT = new RegExp(`${NUMBER} ${NUMBER} m ${NUMBER} ${NUMBER} l`, 'g');
const RECT_OPERATOR = new RegExp(`^(?:${NUMBER} w )?${NUMBER} [gG] ${NUMBER} ${NUMBER} ${NUMBER} ${NUMBER} re ([fS])$`);

/**
 * Everything drawn on a page, in PDF coordinates (origin bottom-left): text runs with
 * their measured width, and straight segments with their line weight (rules and the
 * edges of rectangles; a filled rectangle's edges have no weight).
 */
function drawingsOf(stream, fonts) {
  const texts = [];
  const segments = [];
  for (const line of stream.split('\n')) {
    const text = TEXT_OPERATOR.exec(line);
    const lines = LINES_OPERATOR.exec(line);
    const rect = RECT_OPERATOR.exec(line);
    if (text) {
      const [, resource, size, , x, y, literal] = text;
      const encoded = decodeLiteral(literal);
      const font = fonts[resource];
      texts.push({ text: encoded, font, size: Number(size), x: Number(x), y: Number(y), width: textWidth(encoded, font, Number(size)) });
    } else if (lines) {
      const weight = Number(lines[1]);
      for (const [, x1, y1, x2, y2] of lines[3].matchAll(SEGMENT)) {
        segments.push({ x1: Number(x1), y1: Number(y1), x2: Number(x2), y2: Number(y2), weight });
      }
    } else if (rect) {
      const weight = rect[7] === 'S' ? Number(rect[1]) : 0;
      const [left, bottom, width, height] = rect.slice(3, 7).map(Number);
      const [right, top] = [left + width, bottom + height];
      segments.push(
        { x1: left, y1: bottom, x2: right, y2: bottom, weight },
        { x1: left, y1: top, x2: right, y2: top, weight },
        { x1: left, y1: bottom, x2: left, y2: top, weight },
        { x1: right, y1: bottom, x2: right, y2: top, weight },
      );
    } else {
      assert.fail(`unexpected content stream operator: ${line}`);
    }
  }
  return { texts, segments };
}

/** True when every byte after the binary marker comment on line two is printable ASCII or a line feed. */
function isAsciiAfterMarker(bytes) {
  const secondLineEnd = bytes.indexOf(0x0a, bytes.indexOf(0x0a) + 1);
  return bytes.subarray(secondLineEnd).every((byte) => byte === 0x0a || (byte >= 0x20 && byte <= 0x7e));
}

function pagesOf(bytes) {
  const pdf = readPdf(bytes);
  const fonts = fontNames(pdf);
  return pageStreams(pdf).map((stream) => drawingsOf(stream, fonts));
}

/** All text of a page as one string, in drawing order (wrapped lines come back together). */
function printed(page) {
  return page.texts.map((item) => item.text).join(' ');
}

// ---- Tests ---------------------------------------------------------------------------

describe('tracker PDF file structure', () => {
  const bytes = renderTrackerPdf(modelFor());
  const pdf = readPdf(bytes);

  test('is a Uint8Array that starts with the PDF header and ends with the end-of-file marker', () => {
    assert.ok(bytes instanceof Uint8Array);
    assert.ok(pdf.file.startsWith('%PDF-1.4\n'));
    assert.ok(pdf.file.endsWith('\n%%EOF\n'));
  });

  test('every cross-reference entry points at the object it claims', () => {
    // readPdf has checked each in-use entry against its "N 0 obj"; here, that none is missing.
    assert.equal(pdf.entries[0], '0000000000 65535 f \n');
    assert.equal(pdf.objects.size, pdf.entries.length - 1);
    assert.equal(pdf.file.match(/^\d+ 0 obj$/gm).length, pdf.objects.size);
    assert.match(pdf.trailer, new RegExp(`/Size ${pdf.entries.length} `));
  });

  test('the catalog leads to a page tree whose /Count matches its pages', () => {
    const tree = pageTree(pdf);
    const count = Number(/\/Count (\d+)/.exec(tree)[1]);
    const pageObjects = [...pdf.objects.values()].filter(isPage);
    assert.equal(count, pageObjects.length);
    assert.equal(pageStreams(pdf).length, count);
    for (const page of pageObjects) assert.equal(pdf.objects.get(reference(page, 'Parent')), tree);
  });

  test('pages are US Letter landscape and use the two standard Helvetica fonts in WinAnsi', () => {
    assert.match(pageTree(pdf), new RegExp(`/MediaBox \\[0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}\\]`));
    assert.deepEqual(Object.values(fontNames(pdf)).sort(), [HELVETICA, HELVETICA_BOLD].sort());
    const fontObjects = [...pdf.objects.values()].filter((body) => body.includes('/Type /Font'));
    assert.equal(fontObjects.length, 2);
    for (const font of fontObjects) assert.match(font, /\/Subtype \/Type1 .*\/Encoding \/WinAnsiEncoding/);
  });

  test('the document title is the challenge name', () => {
    const info = pdf.objects.get(reference(pdf.trailer, 'Info'));
    const hex = /\/Title <FEFF([0-9A-F]*)>/.exec(info)[1];
    const title = hex.match(/.{4}/g).map((unit) => String.fromCharCode(parseInt(unit, 16))).join('');
    assert.ok(title.startsWith(modelFor().name));
  });

  test('is plain ASCII after the binary marker on its second line', () => {
    assert.ok(bytes.subarray(9, 15).some((byte) => byte > 0x7f));
    assert.ok(isAsciiAfterMarker(bytes));
  });
});

describe('tracker PDF pagination', () => {
  const pageCount = (model) => pagesOf(renderTrackerPdf(model)).length;

  test('a short list fits on one page and the page count grows with the list', () => {
    const counts = [1, 12, 30, 60].map((daily) => pageCount(challengeOf(31, { activities: listOf({ daily, weekly: 4, monthly: 2 }) })));
    assert.equal(counts[0], 1);
    assert.ok(counts.at(-1) > 2);
    assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  });

  test('the organizer\'s example of 20 daily, 10 weekly and 10 monthly activities with long labels paginates', () => {
    const pages = pagesOf(renderTrackerPdf(challengeOf(31, { activities: listOf({ daily: 20, weekly: 10, monthly: 10 }) })));
    assert.ok(pages.length >= 2);
    for (const tier of TIERS) {
      const first = toWinAnsi(`${tier} activity 2`);
      const last = toWinAnsi(`${tier} activity ${tier === 'daily' ? 20 : 9}`);
      assert.ok(pages.some((page) => printed(page).includes(first)), first);
      assert.ok(pages.some((page) => printed(page).includes(last)), last);
    }
  });

  test('a grid that continues on the next page repeats its column heads', () => {
    const model = challengeOf(31, { activities: listOf({ daily: 45 }) });
    const pages = pagesOf(renderTrackerPdf(model));
    assert.ok(pages.length >= 2);
    const dayNumbers = model.days.map((day) => String(day.dayOfMonth));
    for (const page of pages) {
      if (!printed(page).includes(toWinAnsi('daily activity'))) continue;
      const heads = page.texts.filter((item) => item.font === HELVETICA_BOLD && dayNumbers.includes(item.text));
      assert.deepEqual(heads.map((item) => item.text), dayNumbers);
    }
  });

  test('every page says which page it is, out of how many', () => {
    const pages = pagesOf(renderTrackerPdf(challengeOf(31, { activities: listOf({ daily: 30, weekly: 30, monthly: 30 }) })));
    pages.forEach((page, index) => {
      assert.ok(page.texts.some((item) => item.text === `Page ${index + 1} of ${pages.length}`), `page ${index + 1}`);
    });
  });

  test('every activity appears exactly once per grid, whatever the page breaks', () => {
    const activities = listOf({ daily: 30, weekly: 30, monthly: 30 });
    const everything = pagesOf(renderTrackerPdf(challengeOf(31, { activities }))).map(printed).join(' ');
    for (const tier of TIERS) {
      for (let number = 2; number <= 30; number += 3) {
        const label = toWinAnsi(`${tier} activity ${number}`);
        assert.equal(everything.split(`${label} `).length - 1, 1, label);
      }
    }
  });
});

describe('tracker PDF text', () => {
  test('prints the challenge name, the dates, every activity and the maximum score', () => {
    const model = modelFor();
    const everything = pagesOf(renderTrackerPdf(model)).map(printed).join(' ');
    for (const expected of [model.name, model.dateRange, `of ${model.maxPoints}`, model.upload.address, model.upload.fileName]) {
      assert.ok(everything.includes(toWinAnsi(expected)), expected);
    }
    for (const tier of model.tiers) {
      assert.ok(everything.includes(toWinAnsi(tier.rule)), tier.rule);
      for (const { label } of tier.activities) {
        const opening = toWinAnsi(label).slice(0, 20);
        assert.ok(everything.includes(opening), label);
      }
    }
  });

  test('heads the day columns with the day of the month and the week columns with their dates', () => {
    const model = challengeOf(31, { activities: listOf({ daily: 2, weekly: 2, monthly: 1 }) });
    const [page] = pagesOf(renderTrackerPdf(model));
    const boldTexts = page.texts.filter((item) => item.font === HELVETICA_BOLD).map((item) => item.text);
    for (const day of model.days) assert.ok(boldTexts.includes(String(day.dayOfMonth)), `day ${day.dayOfMonth}`);
    for (const week of model.weeks) {
      assert.ok(boldTexts.includes(toWinAnsi(`Wk ${week.number} · ${week.range}`)), week.range);
    }
  });

  test('narrow week columns put the week number and its dates on two lines', () => {
    const model = challengeOf(62, { activities: listOf({ weekly: 2 }) });
    const texts = pagesOf(renderTrackerPdf(model)).flatMap((page) => page.texts.map((item) => item.text));
    for (const week of model.weeks) {
      assert.ok(texts.includes(`Wk ${week.number}`), `week ${week.number}`);
      assert.ok(texts.includes(toWinAnsi(week.range)), week.range);
    }
  });

  test('escapes parentheses and backslashes in labels', () => {
    const label = 'Stretch (both sides) \\ breathe :-)';
    const bytes = renderTrackerPdf(challengeOf(7, { activities: [{ tier: 'daily', label, points: 1 }] }));
    assert.ok(latin1(bytes).includes('(Stretch \\(both sides\\) \\\\ breathe :-\\)) Tj'));
    assert.ok(pagesOf(bytes)[0].texts.some((item) => item.text === label));
  });

  test('keeps curly quotes, dashes and accents as WinAnsi characters', () => {
    const label = 'Don\u2019t stop \u2013 \u201cfinish\u201d café';
    const bytes = renderTrackerPdf(challengeOf(7, { activities: [{ tier: 'daily', label, points: 1 }] }));
    assert.ok(latin1(bytes).includes('(Don\\222t stop \\226 \\223finish\\224 caf\\351) Tj'));
  });

  test('characters outside WinAnsi are replaced without corrupting the file', () => {
    const activities = [
      { tier: 'daily', label: 'Run 5 km 🏃\u200d♂\ufe0f 日本語 \x00\x07 done', points: 1 },
      { tier: 'weekly', label: '🎄'.repeat(45), points: 3 },
      { tier: 'monthly', label: '\ud83c lone surrogate ) ( \\', points: 5 },
    ];
    const bytes = renderTrackerPdf(challengeOf(31, { title: '🎄 Décembre ☃', subtitle: '２０２６', activities }));
    const pages = pagesOf(bytes);
    assert.equal(pages.length, 1);
    assert.ok(printed(pages[0]).includes('Run 5 km ?? ??? done'));
    assert.ok(isAsciiAfterMarker(bytes));
  });

  test('a label of the maximum length wraps onto two lines', () => {
    const label = LONG_LABEL.slice(0, 90);
    const [page] = pagesOf(renderTrackerPdf(challengeOf(31, { activities: [{ tier: 'daily', label, points: 1 }] })));
    const first = page.texts.findIndex((item) => label.startsWith(item.text) && item.text.length > 10);
    const [lineOne, lineTwo] = page.texts.slice(first, first + 2);
    assert.equal(`${lineOne.text} ${lineTwo.text}`, toWinAnsi(label));
    assert.equal(lineOne.x, lineTwo.x);
    assert.ok(lineOne.y > lineTwo.y);
  });

  test('a label too wide for two lines is shortened with an ellipsis', () => {
    const label = 'WWWW MMMM '.repeat(9).trim();
    const [page] = pagesOf(renderTrackerPdf(challengeOf(31, { activities: [{ tier: 'daily', label, points: 1 }] })));
    const lines = page.texts.filter((item) => item.text.startsWith('WWWW') && item.font === HELVETICA);
    assert.equal(lines.length, 2);
    assert.ok(lines[1].text.endsWith(ELLIPSIS));
    assert.ok(label.startsWith(`${lines[0].text} ${lines[1].text.slice(0, -1)}`));
  });

  test('a tier without activities has no section', () => {
    const full = challengeOf(31, { activities: listOf({ daily: 1, weekly: 1, monthly: 1 }) });
    const onlyDaily = challengeOf(31, { activities: listOf({ daily: 1 }) });
    const heads = (model) => pagesOf(renderTrackerPdf(model))[0].texts.map((item) => item.text)
      .filter((text) => full.tiers.some((tier) => text === tier.name.toUpperCase()));
    assert.deepEqual(heads(full), full.tiers.map((tier) => tier.name.toUpperCase()));
    assert.deepEqual(heads(onlyDaily), [full.tiers[0].name.toUpperCase()]);
  });

  test('a tier with mixed point values shows each activity\'s points', () => {
    const activities = [{ tier: 'weekly', label: 'cheap', points: 2 }, { tier: 'weekly', label: 'dear', points: 7 }];
    const [page] = pagesOf(renderTrackerPdf(challengeOf(31, { activities })));
    const texts = page.texts.map((item) => item.text);
    assert.ok(texts.includes('2 pts') && texts.includes('7 pts'));
  });

  test('renders with no activities at all', () => {
    const pages = pagesOf(renderTrackerPdf(challengeOf(31, { activities: [] })));
    assert.equal(pages.length, 1);
    assert.ok(printed(pages[0]).includes('of 0'));
  });
});

/** Where the day columns of a one-grid page sit, from the day numbers that head them. */
function dayGridOf(page, model) {
  const heads = model.days.map((day) => page.texts.find((item) => (
    item.font === HELVETICA_BOLD && item.text === String(day.dayOfMonth)
  )));
  const centres = heads.map((item) => item.x + item.width / 2);
  const strokes = page.segments.map((segment) => segment.weight).filter((weight) => weight > 0);
  return { firstCentre: centres[0], boxWidth: centres[1] - centres[0], lightest: Math.min(...strokes) };
}

describe('tracker PDF layout', () => {
  const LENGTHS = [1, 2, 3, 6, 7, 8, 14, 15, 28, 29, 30, 31, 35, 36, 42, 43, 50, 57, 62];
  const LISTS = {
    default: DEFAULT_ACTIVITIES.map(({ tier, label, points }) => ({ tier, label, points })),
    'full with long labels': listOf({ daily: 30, weekly: 30, monthly: 30 }),
    'mixed points': listOf({ daily: 4, weekly: 3, monthly: 3 }, (tier, index) => index * 33 + 1),
    'wide letters': TIERS.map((tier, index) => ({ tier, label: 'MW'.repeat(45), points: index + 1 })),
  };
  const everyCase = (check) => {
    for (const [listName, activities] of Object.entries(LISTS)) {
      for (const dayCount of LENGTHS) {
        const model = challengeOf(dayCount, { title: 'W'.repeat(60), subtitle: 'M'.repeat(60), activities });
        pagesOf(renderTrackerPdf(model)).forEach((page, index) => check(page, `${listName}, ${dayCount} days, page ${index + 1}`));
      }
    }
  };

  test('nothing is drawn outside half-inch side margins or off the page', () => {
    const [left, right, bottom, top] = [36, PAGE_WIDTH - 36, 18, PAGE_HEIGHT - 24];
    const tolerance = 0.01;
    everyCase((page, where) => {
      for (const item of page.texts) {
        assert.ok(item.x >= left - tolerance && item.x + item.width <= right + tolerance, `${where}: "${item.text}" at x ${item.x}`);
        assert.ok(item.y >= bottom && item.y + item.size <= top, `${where}: "${item.text}" at y ${item.y}`);
      }
      for (const { x1, y1, x2, y2 } of page.segments) {
        assert.ok(Math.min(x1, x2) >= left - tolerance && Math.max(x1, x2) <= right + tolerance, `${where}: rule from x ${x1} to ${x2}`);
        assert.ok(Math.min(y1, y2) >= bottom && Math.max(y1, y2) <= top, `${where}: rule from y ${y1} to ${y2}`);
      }
    });
  });

  test('no text runs across a rule into the next cell', () => {
    everyCase((page, where) => {
      const verticals = page.segments.filter((segment) => segment.x1 === segment.x2);
      const horizontals = page.segments.filter((segment) => segment.y1 === segment.y2);
      for (const item of page.texts) {
        const [textLeft, textRight] = [item.x + 0.3, item.x + item.width - 0.3];
        const [textBottom, textTop] = [item.y, item.y + item.size * 0.7];
        for (const { x1: x, y1, y2 } of verticals) {
          const crosses = x > textLeft && x < textRight && Math.min(y1, y2) < textTop && Math.max(y1, y2) > textBottom;
          assert.ok(!crosses, `${where}: "${item.text}" crosses the rule at x ${x}`);
        }
        for (const { y1: y, x1, x2 } of horizontals) {
          const crosses = y > textBottom && y < textTop && Math.min(x1, x2) < textRight && Math.max(x1, x2) > textLeft;
          assert.ok(!crosses, `${where}: "${item.text}" crosses the rule at y ${y}`);
        }
      }
    });
  });

  test('a 31-day grid has tick boxes of a comfortable size for a pen', () => {
    const model = challengeOf(31, { activities: listOf({ daily: 5 }) });
    const [page] = pagesOf(renderTrackerPdf(model));
    const grid = dayGridOf(page, model);
    assert.ok(grid.boxWidth >= 14 && grid.boxWidth <= 16, `boxes are ${grid.boxWidth} pt wide`);
    const rowRules = page.segments
      .filter((segment) => segment.y1 === segment.y2 && segment.weight === grid.lightest && segment.x2 - segment.x1 > 400)
      .map((segment) => segment.y1)
      .sort((a, b) => b - a);
    assert.equal(rowRules.length, 4);
    rowRules.slice(1).forEach((y, index) => {
      const height = rowRules[index] - y;
      assert.ok(height >= 14 && height <= 24, `a row is ${height} pt tall`);
    });
  });

  test('challenge weeks in the day grid are separated by a heavier rule than days', () => {
    const model = challengeOf(31, { activities: listOf({ daily: 5 }) });
    const [page] = pagesOf(renderTrackerPdf(model));
    const grid = dayGridOf(page, model);
    const weightAt = (dayIndex) => {
      const x = grid.firstCentre + (dayIndex - 0.5) * grid.boxWidth;
      const rules = page.segments.filter((segment) => segment.x1 === segment.x2 && Math.abs(segment.x1 - x) < 0.05);
      assert.ok(rules.length > 0, `a rule before day ${dayIndex + 1}`);
      return Math.max(...rules.map((segment) => segment.weight));
    };
    model.days.forEach((day, index) => {
      if (index === 0) return;
      const startsWeek = day.weekIndex !== model.days[index - 1].weekIndex;
      if (startsWeek) assert.ok(weightAt(index) > grid.lightest, `day ${index + 1} starts a week`);
      else assert.equal(weightAt(index), grid.lightest, `day ${index + 1} is inside a week`);
    });
  });
});
