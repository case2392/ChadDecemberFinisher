// Participants: the searchable, sortable table and the actions on each row.

import { openCheckinEditor } from './checkin-editor.js';
import { fill, h, icon } from './dom.js';
import { addDays, formatDay, formatInstantDay, formatNumber, formatShortDay, plural, relativeDay } from './format.js';
import { confirmRemoveParticipant, openEditParticipant, openResetPin, unlockParticipant } from './participant-dialogs.js';
import { getOverview } from './store.js';
import { button } from './ui.js';

// `first` is the direction a column sorts in when it is first chosen.
const COLUMNS = [
  { key: 'rank', label: '#', name: 'Rank', first: 'asc' },
  { key: 'name', label: 'Name', name: 'Name', first: 'asc' },
  { key: 'points', label: 'Points', name: 'Points', first: 'desc' },
  { key: 'days', label: 'Days', name: 'Days logged', first: 'desc' },
  { key: 'streak', label: 'Streak', name: 'Streak', first: 'desc' },
  { key: 'last_date', label: 'Last logged', name: 'Last logged', first: 'asc' },
  { key: 'joined_at', label: 'Joined', name: 'Joined', first: 'desc' },
  { key: 'email', label: 'Email', name: 'Email', first: 'asc' },
  { key: 'upload_count', label: 'Files', name: 'Uploaded files', first: 'desc' },
  { key: 'locked', label: 'Locked', name: 'Locked out', first: 'desc' },
];

// The same sorts by name, for the phone layout where there are no column headings to press.
const SORT_CHOICES = [
  { key: 'rank', direction: 'asc', label: 'Leaderboard order' },
  { key: 'name', direction: 'asc', label: 'Name, A to Z' },
  { key: 'last_date', direction: 'asc', label: 'Longest since last check-in' },
  { key: 'days', direction: 'desc', label: 'Most days logged' },
  { key: 'streak', direction: 'desc', label: 'Longest streak' },
  { key: 'joined_at', direction: 'desc', label: 'Newest first' },
  { key: 'upload_count', direction: 'desc', label: 'Most uploaded files' },
  { key: 'locked', direction: 'desc', label: 'Locked out first' },
];

let nodes;
let query = '';
let sort = { key: 'rank', direction: 'asc' };
// Rows are built once per overview and after that only filtered and re-ordered, which
// keeps typing in the search box instant with hundreds of participants.
let rowsBuiltFor = null;
let rowByUserId = new Map();

function sortValue(user, key) {
  const value = user[key];
  if (typeof value === 'string') return value.toLowerCase();
  if (typeof value === 'boolean') return value ? 1 : 0;
  // Someone who never logged sorts before every date.
  return value ?? '';
}

function sortedUsers(users) {
  const sign = sort.direction === 'asc' ? 1 : -1;
  // Users arrive in leaderboard order, which also settles every tie.
  return users
    .map((user, position) => ({ user, position, value: sortValue(user, sort.key) }))
    .sort((a, b) => {
      if (a.value < b.value) return -sign;
      if (a.value > b.value) return sign;
      return a.position - b.position;
    })
    .map((entry) => entry.user);
}

function matches(user, needle) {
  return user.name.toLowerCase().includes(needle) || user.email.toLowerCase().includes(needle);
}

function setSort(key, direction) {
  sort = { key, direction };
  render(getOverview());
}

function chooseColumn(column) {
  const flipped = sort.direction === 'asc' ? 'desc' : 'asc';
  setSort(column.key, sort.key === column.key ? flipped : column.first);
  // The headings were rebuilt: put the keyboard back on the one that was pressed.
  nodes.head.querySelector(`.c-${column.key} .th-sort`).focus();
}

/** Used by the overview's "locked out" link. */
export function showLockedFirst() {
  query = '';
  sort = { key: 'locked', direction: 'desc' };
}

function headerCell(column) {
  const active = sort.key === column.key;
  const direction = active ? sort.direction : null;
  return h('th', {
    scope: 'col', class: `c-${column.key}`,
    'aria-sort': direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none',
  }, h('button', {
    type: 'button', class: 'th-sort', title: `Sort by ${column.name.toLowerCase()}`,
    onClick: () => chooseColumn(column),
  }, h('span', null, column.label), icon(direction === 'desc' ? 'down' : 'up', `ic sort-arrow${active ? ' is-active' : ''}`)));
}

function lastLoggedCell(user, today) {
  if (!user.last_date) return h('span', { class: 'muted' }, 'Never');
  // "Today" and "Yesterday" read faster than a date; anything older is shown as the date itself.
  const isRecent = user.last_date >= addDays(today, -1);
  const text = isRecent ? relativeDay(user.last_date, today) : formatShortDay(user.last_date);
  return h('span', { title: formatDay(user.last_date), class: user.last_date === today ? 'is-today' : null }, text);
}

function pointsCell(user) {
  return [
    h('b', { class: 'num' }, formatNumber(user.points)),
    user.bonus_points > 0 && h('small', { title: `Includes ${formatNumber(user.bonus_points)} points from an uploaded tracker` },
      `incl. ${formatNumber(user.bonus_points)} tracker`),
  ];
}

/**
 * Every control of a row has a stable id. The table is rebuilt whenever fresh data
 * arrives, and the id is how keyboard focus finds the same control again afterwards.
 */
const actionId = (user, action) => `participant-${user.id}-${action}`;

/** Only locked-out people get anything in this column: a lock that is also the way to open it. */
function lockedCell(user) {
  if (!user.locked) return null;
  return h('button', {
    type: 'button', class: 'unlock', id: actionId(user, 'unlock'), 'aria-label': `Unlock ${user.name}`,
    title: 'Locked out after too many wrong PINs. Press to let them sign in again.',
    onClick: async (event) => {
      // The lock disappears with the unlock; the keyboard moves on to the row's first action.
      if (await unlockParticipant(user.id, event.currentTarget)) document.getElementById(actionId(user, 'checkins'))?.focus();
    },
  }, icon('lock'), 'Unlock');
}

function rowActions(user) {
  const named = (label) => `${label} for ${user.name}`;
  const action = (name, label, props) => button(label, { class: 'btn-quiet', id: actionId(user, name), ...props });
  return h('div', { class: 'row-actions' },
    action('checkins', 'Check-ins', { 'aria-label': named('Edit check-ins'), onClick: () => openCheckinEditor(user.id) }),
    action('edit', 'Edit', { 'aria-label': named('Edit details and tracker points'), onClick: () => openEditParticipant(user.id) }),
    action('pin', 'Reset PIN', { 'aria-label': named('Reset the PIN'), onClick: () => openResetPin(user.id) }),
    action('remove', 'Remove', {
      class: 'btn-quiet btn-quiet-danger', 'aria-label': `Remove ${user.name}`, onClick: () => confirmRemoveParticipant(user.id),
    }));
}

function row(user, { phase, settings }) {
  const loggedToday = user.last_date === phase.today;
  return h('tr', { dataset: { userId: user.id } },
    h('td', { class: 'c-rank num' }, user.rank),
    h('td', { class: 'c-name' },
      h('span', { class: 'cell-clip', title: user.name }, user.name),
      loggedToday && h('i', { class: 'dot', title: 'Logged today', role: 'img', 'aria-label': 'Logged today' })),
    h('td', { class: 'c-points' }, pointsCell(user)),
    h('td', { class: 'c-days num', dataset: { label: 'Days' } }, user.days),
    h('td', { class: 'c-streak num', dataset: { label: 'Streak' } },
      user.streak, user.streak > 0 && icon('flame', 'ic flame')),
    h('td', { class: 'c-last_date', dataset: { label: 'Last logged' } }, lastLoggedCell(user, phase.today)),
    h('td', { class: 'c-joined_at', dataset: { label: 'Joined' } }, formatInstantDay(user.joined_at, settings.timezone)),
    h('td', { class: 'c-email' }, h('span', { class: 'cell-clip', title: user.email }, user.email)),
    h('td', { class: 'c-upload_count num', dataset: { label: 'Files' } }, user.upload_count > 0 ? user.upload_count : h('span', { class: 'muted' }, '–')),
    h('td', { class: 'c-locked', dataset: user.locked ? { label: 'Locked out' } : null }, lockedCell(user)),
    h('td', { class: 'c-actions' }, rowActions(user)));
}

function rowsFor(data) {
  if (rowsBuiltFor !== data) {
    rowsBuiltFor = data;
    rowByUserId = new Map(data.users.map((user) => [user.id, row(user, data)]));
  }
  return rowByUserId;
}

function emptyMessage(total) {
  if (total === 0) {
    return h('div', { class: 'empty-state' },
      h('p', { class: 'empty-title' }, 'Nobody has joined yet'),
      h('p', null, 'People appear here as soon as they join on the public site.'));
  }
  return h('div', { class: 'empty-state' },
    h('p', { class: 'empty-title' }, 'No one matches that search'),
    h('p', null, `Nothing found for “${query.trim()}”. Check the spelling or search by email instead.`),
    button('Clear search', {
      class: 'btn-ghost btn-small',
      onClick: () => {
        query = '';
        nodes.search.value = '';
        render(getOverview());
        nodes.search.focus();
      },
    }));
}

function sortChoiceIndex() {
  return SORT_CHOICES.findIndex((choice) => choice.key === sort.key && choice.direction === sort.direction);
}

export function mount(root) {
  rowsBuiltFor = null;
  const search = h('input', {
    id: 'participant-search', type: 'search', placeholder: 'Find a name or email…', autocomplete: 'off',
    'aria-label': 'Find a participant by name or email', value: query,
    onInput: (event) => {
      query = event.target.value;
      render(getOverview());
    },
  });
  const sortSelect = h('select', {
    id: 'participant-sort', class: 'input',
    onChange: (event) => {
      const choice = SORT_CHOICES[Number(event.target.value)];
      if (choice) setSort(choice.key, choice.direction);
    },
  },
  h('option', { value: '-1', disabled: true, hidden: true }, 'Custom order'),
  SORT_CHOICES.map((choice, index) => h('option', { value: index }, choice.label)));

  nodes = {
    search,
    sortSelect,
    count: h('p', { class: 'result-count', role: 'status' }),
    head: h('tr'),
    body: h('tbody'),
    empty: h('div'),
  };
  nodes.table = h('table', { class: 'table ptable' },
    h('colgroup', null, [...COLUMNS.map((column) => column.key), 'actions'].map((key) => h('col', { class: `c-${key}` }))),
    h('thead', null, nodes.head),
    nodes.body);

  fill(root,
    h('header', { class: 'view-head' },
      h('h1', { class: 'view-title', id: 'title-participants' }, 'Participants'),
      h('p', { class: 'view-lead' },
        "Everyone who has joined. Use a row's buttons to fix a check-in, edit details or tracker points, give a new PIN, or remove someone.")),
    h('div', { class: 'toolbar' },
      h('label', { class: 'search' }, icon('search'), search),
      h('label', { class: 'sort-pick' }, h('span', null, 'Sort by'), sortSelect),
      nodes.count),
    h('div', { class: 'table-wrap' }, nodes.table),
    nodes.empty);
}

export function render(data) {
  const needle = query.trim().toLowerCase();
  const found = needle ? data.users.filter((user) => matches(user, needle)) : data.users;
  const total = data.users.length;

  fill(nodes.head, COLUMNS.map(headerCell), h('th', { scope: 'col', class: 'c-actions' }, h('span', { class: 'visually-hidden' }, 'Actions')));
  const rows = rowsFor(data);
  fill(nodes.body, sortedUsers(found).map((user) => rows.get(user.id)));
  nodes.table.hidden = found.length === 0;
  fill(nodes.empty, found.length === 0 && emptyMessage(total));
  nodes.count.textContent = found.length === total
    ? plural(total, 'participant')
    : `${found.length} of ${plural(total, 'participant')}`;
  nodes.sortSelect.value = String(sortChoiceIndex());
}
