// Overview: where the challenge stands, who has gone quiet, and the CSV downloads.

import { openCheckinEditor } from './checkin-editor.js';
import { fill, h, icon } from './dom.js';
import {
  formatCheckinOpening, formatDay, formatInstant, formatKickoff, formatNumber, plural, relativeDay,
} from './format.js';
import { showLockedFirst } from './participants.js';
import { getOverview } from './store.js';
import { button, copyButton, downloadLink } from './ui.js';

const LIST_PREVIEW = 8;
const LIST_TOGGLE_ID = 'people-list-toggle';
const EXPORTS = [
  { type: 'leaderboard', title: 'Leaderboard', text: 'One row per person: rank, score, streaks and email.' },
  { type: 'checkins', title: 'Every logged activity', text: 'One row for each activity someone logged, with its date and points.' },
  { type: 'daily', title: 'Day-by-day grid', text: "One row per person with a column for each day's points." },
];

let root;
let showFullList = false;

function phaseWords({ phase, settings }) {
  const lastDay = formatDay(settings.end_date);
  const opening = `Check-ins open ${formatCheckinOpening(phase, settings)}.`;
  if (phase.status === 'before') {
    return {
      chip: phase.checkins_open ? 'Check-ins open' : 'Not started',
      headline: `Kicks off ${formatKickoff(phase, settings)}`,
      detail: phase.checkins_open
        ? 'People can join and check in already. The elapsed timer on the public page starts at the kickoff.'
        : `People can already join. ${opening}`,
    };
  }
  if (phase.status === 'live') {
    const today = `Today is ${formatDay(phase.today)} (${phase.timezone_label}). The challenge runs through ${lastDay}.`;
    return {
      chip: 'Live',
      headline: `Day ${phase.day_number} of ${phase.total_days}`,
      detail: phase.checkins_open ? today : `${today} ${opening}`,
    };
  }
  const stillOpen = phase.editable_dates.map(formatDay).join(' and ');
  return {
    chip: 'Finished',
    headline: 'Challenge complete',
    detail: stillOpen
      ? `It ended ${lastDay}. People can still fill in ${stillOpen}.`
      : `It ended ${lastDay}. Check-ins are closed.`,
  };
}

function dayBar(phase) {
  const segments = Array.from({ length: phase.total_days }, (_, index) => {
    const day = index + 1;
    const state = day < phase.day_number ? 'on' : day === phase.day_number ? 'on now' : '';
    return h('i', { class: phase.status === 'after' ? 'on' : state });
  });
  return h('div', {
    class: 'daybar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': phase.total_days,
    'aria-valuenow': phase.day_number, 'aria-label': `Day ${phase.day_number} of ${phase.total_days}`,
  }, segments);
}

/** The head of the page: where the challenge stands takes the place of a plain "Overview" title. */
function phaseBlock(data) {
  const words = phaseWords(data);
  return h('header', { class: `phase phase-${data.phase.status}` },
    h('h1', { class: 'visually-hidden', id: 'title-overview' }, 'Overview'),
    h('p', { class: 'phase-chip' }, h('i'), words.chip),
    h('p', { class: 'phase-headline' }, words.headline),
    h('p', { class: 'phase-detail' }, words.detail),
    data.phase.status !== 'before' && dayBar(data.phase));
}

function stat(label, value, detail) {
  return h('div', null,
    h('dt', null, label),
    h('dd', null, value, detail && [' ', h('small', null, detail)]));
}

function statsRow({ stats, users, scoring }) {
  const topScore = users.length > 0 ? formatNumber(users[0].points) : '–';
  return h('dl', { class: 'stats stats-4' },
    stat('Participants', formatNumber(stats.participants)),
    stat('Check-ins today', formatNumber(stats.checkins_today)),
    stat('Activities logged', formatNumber(stats.total_activities)),
    stat('Top score', topScore, `of ${formatNumber(scoring.max_points)}`));
}

function personRow({ name, detail, figure, action }) {
  return h('li', { class: 'person' },
    h('div', { class: 'person-text' },
      h('b', { class: 'person-name', title: name }, name),
      h('span', { class: 'person-detail' }, detail)),
    figure && h('span', { class: 'person-figure' }, figure),
    action);
}

/** A list that shows its first few rows until the organizer asks for all of them. */
function previewList(rows) {
  const visible = showFullList ? rows : rows.slice(0, LIST_PREVIEW);
  const toggle = rows.length > LIST_PREVIEW && h('button', {
    type: 'button', class: 'linkbtn', id: LIST_TOGGLE_ID,
    onClick: () => {
      showFullList = !showFullList;
      render(getOverview());
      // The whole section was redrawn: put the keyboard back on this control.
      document.getElementById(LIST_TOGGLE_ID)?.focus();
    },
  }, showFullList ? 'Show fewer' : `Show all ${rows.length}`);
  return [h('ul', { class: 'people' }, visible), toggle];
}

function block(title, count, ...children) {
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' },
      h('h2', { class: 'block-title' }, title),
      count && h('span', { class: 'block-count' }, count)),
    children);
}

/** Longest silence first: people who never logged, then the oldest last check-in. */
function quietFirst(a, b) {
  if (a.last_date !== b.last_date) return (a.last_date ?? '') < (b.last_date ?? '') ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function notLoggedBlock({ users, phase }) {
  const quiet = users.filter((user) => user.last_date !== phase.today).sort(quietFirst);
  const count = `${quiet.length} of ${users.length}`;
  if (users.length === 0) {
    return block("Hasn't logged today", null, h('p', { class: 'empty' }, 'Nobody has joined yet.'));
  }
  if (quiet.length === 0) {
    return block("Hasn't logged today", count,
      h('p', { class: 'all-clear' }, icon('check'), `All ${plural(users.length, 'participant')} have logged today.`));
  }
  const rows = quiet.map((user) => personRow({
    name: user.name,
    detail: user.last_date
      ? `Last logged ${formatDay(user.last_date)} · ${relativeDay(user.last_date, phase.today).toLowerCase()}`
      : 'Has not logged a day yet',
    figure: `${formatNumber(user.points)} pts`,
    // The id lets keyboard focus find the same button again after the list is redrawn behind the editor.
    action: button('Log for them', {
      class: 'btn-ghost btn-small', id: `log-for-${user.id}`,
      'aria-label': `Log today's check-in for ${user.name}`,
      // No date is passed on: the editor asks the server what today is, in case this list is from yesterday.
      onClick: () => openCheckinEditor(user.id),
    }),
  }));
  return block("Hasn't logged today", count,
    h('p', { class: 'block-lead' }, 'Longest silence first. If someone texts you their day, log it for them here.'),
    previewList(rows));
}

function joinedBlock({ users, settings }) {
  if (users.length === 0) {
    return block('Joined so far', null, h('p', { class: 'empty' }, 'Nobody has joined yet. Share the link to get your team in.'));
  }
  const newestFirst = [...users].sort((a, b) => (a.joined_at < b.joined_at ? 1 : -1));
  const rows = newestFirst.map((user) => personRow({
    name: user.name,
    detail: `Joined ${formatInstant(user.joined_at, settings.timezone)}`,
  }));
  return block('Joined so far', String(users.length), previewList(rows));
}

function standingsBlock({ users }) {
  if (users.length === 0) {
    return block('Final standings', null, h('p', { class: 'empty' }, 'Nobody took part.'));
  }
  const rows = users.map((user) => personRow({
    name: `${user.rank}. ${user.name}`,
    detail: `${plural(user.days, 'day')} logged · best streak ${user.best_streak}`,
    figure: `${formatNumber(user.points)} pts`,
  }));
  return block('Final standings', String(users.length), previewList(rows));
}

/** Who has joined until check-ins open, who is quiet today while they run, the standings once it is over. */
function peopleBlock(data) {
  if (!data.phase.checkins_open) return joinedBlock(data);
  if (data.phase.status === 'after') return standingsBlock(data);
  return notLoggedBlock(data);
}

function attentionItems({ users, uploads }) {
  const creditedIds = new Set(users.filter((user) => user.bonus_points > 0).map((user) => user.id));
  const uncredited = new Set(uploads.filter((upload) => !creditedIds.has(upload.user_id)).map((upload) => upload.user_id));
  const locked = users.filter((user) => user.locked);
  const items = [];
  if (uncredited.size > 0) {
    items.push(h('li', null,
      h('span', null, h('b', null, plural(uncredited.size, 'person', 'people')),
        ` uploaded a tracker and ${uncredited.size === 1 ? 'has' : 'have'} no tracker points yet.`),
      h('a', { class: 'textlink', href: '#trackers' }, 'Review uploaded trackers')));
  }
  if (locked.length > 0) {
    items.push(h('li', null,
      h('span', null, h('b', null, plural(locked.length, 'person', 'people')),
        ` ${locked.length === 1 ? 'is' : 'are'} locked out after too many wrong PINs.`),
      h('a', { class: 'textlink', href: '#participants', onClick: showLockedFirst }, 'Show who')));
  }
  return items;
}

function attentionBlock(data) {
  const items = attentionItems(data);
  return block('Needs your attention', null,
    items.length > 0
      ? h('ul', { class: 'attention' }, items)
      : h('p', { class: 'all-clear' }, icon('check'), 'Nothing right now.'));
}

function exportsBlock() {
  return block('Download the numbers', null,
    h('ul', { class: 'exports' }, EXPORTS.map(({ type, title, text }) => h('li', null,
      h('div', { class: 'export-text' }, h('b', null, title), h('span', null, text)),
      downloadLink('CSV', `/api/admin/export?type=${type}`, {
        class: 'btn-ghost btn-small', id: `export-${type}`, 'aria-label': `Download the ${title} CSV`,
      })))),
    h('p', { class: 'hint' }, 'CSV files open in Excel, Numbers and Google Sheets.'));
}

function shareBlock() {
  const address = `${location.origin}/`;
  return block('The public site', null,
    h('p', { class: 'block-lead' }, 'This is the page your team joins and checks in on.'),
    h('div', { class: 'share' },
      h('a', { class: 'share-link', href: '/', target: '_blank', rel: 'noopener' }, h('span', null, address), icon('external')),
      copyButton('Copy link', address)));
}

export function mount(node) {
  root = node;
}

export function render(data) {
  fill(root,
    phaseBlock(data),
    statsRow(data),
    h('div', { class: 'cols-overview' },
      peopleBlock(data),
      h('div', { class: 'stack' }, attentionBlock(data), exportsBlock(), shareBlock())));
}
