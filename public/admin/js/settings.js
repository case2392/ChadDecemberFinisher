// Settings: the words on the public page, when the challenge runs, who can join, and
// the organizer password.

import { api } from './api.js';
import { confirmAction } from './dialog.js';
import { fill, h } from './dom.js';
import { characterCount, diffDays, formatDay, formatNumber, isDate, plural } from './format.js';
import { getOverview, setOverview } from './store.js';
import { busyWhile, button, clearFieldErrors, field, formError, showFieldErrors, showFormError, toast } from './ui.js';

const MAX_CHALLENGE_DAYS = 62;
const MIN_PASSWORD_LENGTH = 10;
// Changing any of these moves which check-ins count, so it gets a warning once people have logged.
const CALENDAR_KEYS = ['start_date', 'end_date', 'timezone'];

const FIELDS = {
  title: { label: 'Title', kind: 'text', min: 1, max: 60, hint: 'The big headline on the public page.' },
  subtitle: { label: 'Subtitle', kind: 'text', max: 40, hint: 'Shown next to the title, usually the year.' },
  eyebrow: {
    label: 'Line above the title', kind: 'text', max: 60,
    hint: 'A small line above the title, such as your team name. Leave it empty to hide it.',
  },
  tagline: { label: 'Tagline', kind: 'text', max: 140, hint: 'Shown after the dates on the home page.' },
  why_text: {
    label: '“Why we do this”', kind: 'textarea', rows: 10, max: 2000,
    hint: 'Shown on the home page and under Rules. Leave an empty line between paragraphs. Leave it all empty to hide the section.',
  },
  announcement: {
    label: 'Announcement', kind: 'textarea', rows: 3, max: 280,
    hint: 'Shows as a banner across the top of the public page. Leave it empty for no banner.',
  },
  prize_1: { label: '1st place', kind: 'text', max: 80, limitTyping: true },
  prize_2: { label: '2nd place', kind: 'text', max: 80, limitTyping: true },
  prize_3: { label: '3rd place', kind: 'text', max: 80, limitTyping: true },
  start_date: { label: 'First day', kind: 'date' },
  end_date: { label: 'Last day', kind: 'date', hint: `Both days count. A challenge can run for at most ${MAX_CHALLENGE_DAYS} days.` },
  checkin_open_time: {
    label: 'Check-ins open at', kind: 'time',
    hint: 'On the first day, in the timezone below. People can log from this moment, so it is usually earlier than the kickoff.',
  },
  kickoff_time: {
    label: 'Kickoff time', kind: 'time',
    hint: 'On the first day, in the timezone below. The elapsed timer on the public page starts at this moment.',
  },
  timezone: {
    label: 'Timezone', kind: 'timezone',
    hint: 'Decides when each day starts and ends for everyone. Start typing a city, for example Chicago.',
  },
  grace_days: {
    label: 'Days people can go back', kind: 'number', min: 0, max: 7,
    hint: '1 means people can still fill in yesterday. 0 means today only.',
  },
  registration_open: {
    label: 'New people can join', kind: 'switch',
    hint: 'Turn this off to stop new sign-ups. People who already joined can still sign in and check in.',
  },
  join_code: {
    label: 'Join code', kind: 'text', max: 40,
    hint: 'If you set one, people must type it to join (capital letters do not matter). Leave it empty so anyone with the link can join.',
  },
  max_participants: { label: 'Most participants allowed', kind: 'number', min: 1, max: 2000, hint: 'Joining stops once this many people have joined.' },
};

const GROUPS = [
  {
    title: 'What people see',
    lead: 'The words on the public page.',
    keys: ['title', 'subtitle', 'eyebrow', 'tagline', 'why_text', 'announcement'],
  },
  {
    title: 'Prizes',
    lead: 'Shown on the home page and the Rules page. Leave a place empty to hide it; leave all three empty to hide the section.',
    keys: ['prize_1', 'prize_2', 'prize_3'],
  },
  {
    title: 'When it runs',
    lead: 'Dates, when check-ins open, the kickoff and how far back people can log.',
    keys: ['start_date', 'end_date', 'checkin_open_time', 'kickoff_time', 'timezone', 'grace_days'],
  },
  { title: 'Who can join', lead: 'Open or close sign-ups.', keys: ['registration_open', 'join_code', 'max_participants'] },
];

let nodes;
let baseline = null;
// Edits that were in the form when the organizer session ran out, by key. They go back
// into the form after the next sign-in.
let setAsideEdits = {};

function isTimeZone(value) {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function timeZoneNames() {
  // Older browsers lack the list; the field then works as a plain text input and the server still checks it.
  return typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
}

function control(key) {
  const { kind, rows, max, limitTyping } = FIELDS[key];
  const id = `setting-${key}`;
  if (kind === 'textarea') return h('textarea', { id, class: 'input', rows });
  if (kind === 'switch') return h('input', { id, class: 'switch', type: 'checkbox', role: 'switch' });
  if (kind === 'timezone') {
    return h('input', { id, class: 'input', type: 'text', list: 'timezone-list', autocomplete: 'off', spellcheck: 'false' });
  }
  if (kind === 'number') return h('input', { id, class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off' });
  return h('input', { id, class: kind === 'text' ? 'input' : 'input input-short', type: kind, autocomplete: 'off', maxlength: limitTyping ? max : null });
}

function fieldNode(key) {
  const definition = FIELDS[key];
  const input = control(key);
  nodes.inputs[key] = input;
  const node = field({ label: definition.label, hint: definition.hint, control: input, key });
  if (definition.kind === 'switch') node.classList.add('field-switch');
  if (definition.kind === 'textarea') {
    // Hidden from assistive technology: inside the label it would become part of the field's
    // name, a number that changes with every key. Going over the limit is said by the error line.
    const counter = h('span', { class: 'counter', 'aria-hidden': 'true' });
    nodes.counters[key] = counter;
    node.querySelector('label').append(counter);
  }
  return node;
}

function readValue(key) {
  const { kind } = FIELDS[key];
  const input = nodes.inputs[key];
  if (kind === 'switch') return input.checked;
  if (kind === 'textarea') return input.value.replace(/\r\n?/g, '\n').trim();
  const text = input.value.trim();
  if (kind === 'number') return /^\d+$/.test(text) ? Number(text) : text;
  return text;
}

function readValues() {
  return Object.fromEntries(Object.keys(FIELDS).map((key) => [key, readValue(key)]));
}

function writeValue(key, value) {
  if (FIELDS[key].kind === 'switch') nodes.inputs[key].checked = value;
  else nodes.inputs[key].value = String(value);
}

function writeValues(settings) {
  for (const key of Object.keys(FIELDS)) writeValue(key, settings[key]);
}

function changedKeys(values) {
  return Object.keys(FIELDS).filter((key) => values[key] !== baseline[key]);
}

function problemsIn(values) {
  const problems = {};
  for (const [key, { kind, label, min = 0, max }] of Object.entries(FIELDS)) {
    const value = values[key];
    if (kind === 'text' || kind === 'textarea') {
      const length = characterCount(value);
      if (length < min) problems[key] = `${label} can't be empty.`;
      else if (length > max) problems[key] = `${label} can be at most ${formatNumber(max)} characters long (it is ${formatNumber(length)}).`;
    } else if (kind === 'number' && (!Number.isInteger(value) || value < min || value > max)) {
      problems[key] = `Enter a whole number from ${min} to ${formatNumber(max)}.`;
    } else if (kind === 'date' && !isDate(value)) {
      problems[key] = 'Choose a date.';
    } else if (kind === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      problems[key] = 'Choose a time.';
    } else if (kind === 'timezone' && !isTimeZone(value)) {
      problems[key] = 'Pick a timezone from the list, such as America/Chicago.';
    }
  }
  if (!problems.start_date && !problems.end_date) {
    if (values.end_date < values.start_date) problems.end_date = 'The last day must be on or after the first day.';
    else if (diffDays(values.end_date, values.start_date) + 1 > MAX_CHALLENGE_DAYS) {
      problems.end_date = `A challenge can run for at most ${MAX_CHALLENGE_DAYS} days.`;
    }
  }
  return problems;
}

/** "31 days in 5 weeks: Tue, Dec 1 through Thu, Dec 31", from what is typed right now. */
function showSpan(values) {
  const valid = isDate(values.start_date) && isDate(values.end_date) && values.end_date >= values.start_date;
  if (!valid) {
    nodes.span.textContent = '';
    return;
  }
  const days = diffDays(values.end_date, values.start_date) + 1;
  nodes.span.textContent = `${plural(days, 'day')} in ${plural(Math.ceil(days / 7), 'week')}: `
    + `${formatDay(values.start_date)} through ${formatDay(values.end_date)}.`;
}

function refreshFormState() {
  const values = readValues();
  const changed = changedKeys(values);
  nodes.saveBar.classList.toggle('is-dirty', changed.length > 0);
  nodes.saveStatus.textContent = changed.length > 0 ? plural(changed.length, 'unsaved change') : 'No unsaved changes';
  nodes.discard.disabled = changed.length === 0;
  for (const [key, counter] of Object.entries(nodes.counters)) {
    counter.textContent = `${formatNumber(characterCount(values[key]))} / ${formatNumber(FIELDS[key].max)}`;
    counter.classList.toggle('is-over', characterCount(values[key]) > FIELDS[key].max);
  }
  showSpan(values);
}

function describe(key, value) {
  return FIELDS[key].kind === 'date' ? formatDay(value) : value;
}

/** What the organizer must knowingly accept before the dates or timezone change under logged check-ins. */
function calendarWarning(values, calendarChanges, loggedActivities) {
  const datesChange = calendarChanges.some((key) => key !== 'timezone');
  return [
    h('ul', { class: 'loss-list' }, calendarChanges.map((key) => h('li', null,
      h('b', null, `${FIELDS[key].label}: `), `${describe(key, baseline[key])} → ${describe(key, values[key])}`))),
    h('p', null, `${plural(loggedActivities, 'activity', 'activities')} ${loggedActivities === 1 ? 'has' : 'have'} already been logged. If you go ahead:`),
    h('ul', { class: 'loss-list' },
      datesChange
        && h('li', null, 'Check-ins on days outside the new dates stop counting. They are kept, and count again if you change the dates back.'),
      calendarChanges.includes('start_date')
        && h('li', null, 'Challenge weeks are counted from the first day, so a new first day moves which days share a week.'),
      calendarChanges.includes('timezone')
        && h('li', null, "Every day, the check-in opening, the kickoff and what counts as today follow the new timezone's clock from now on."),
      h('li', null, "Everyone's points, days and streaks are worked out again straight away, so the leaderboard can change.")),
  ];
}

async function sendChanges(changes) {
  const data = await api.put('/api/admin/settings', changes);
  // What was sent is saved now, so it no longer counts as an edit. render() then shows each
  // of those fields the way the server stored it (it tidies spaces, line breaks and timezone
  // names), unless the organizer typed on in it while the save was under way.
  baseline = { ...baseline, ...changes };
  setOverview(data);
  toast('Settings saved.');
}

function showSaveFailure(failure) {
  if (failure.field in FIELDS) showFieldErrors(nodes.form, { [failure.field]: failure.message });
  else showFormError(nodes.error, failure.message);
}

async function save() {
  showFormError(nodes.error, null);
  const values = readValues();
  const problems = problemsIn(values);
  if (Object.keys(problems).length > 0) {
    showFieldErrors(nodes.form, problems);
    showFormError(nodes.error, 'Some settings need fixing before they can be saved. They are marked above.');
    return;
  }
  clearFieldErrors(nodes.form);

  const changed = changedKeys(values);
  if (changed.length === 0) {
    toast('Nothing was changed.');
    return;
  }
  const changes = Object.fromEntries(changed.map((key) => [key, values[key]]));
  const calendarChanges = changed.filter((key) => CALENDAR_KEYS.includes(key));
  const loggedActivities = getOverview().stats.total_activities;

  if (calendarChanges.length > 0 && loggedActivities > 0) {
    // On failure the confirmation shows the server's message itself and stays open.
    await confirmAction({
      eyebrow: 'Check-ins already exist',
      title: 'Change when the challenge runs?',
      body: calendarWarning(values, calendarChanges, loggedActivities),
      confirmLabel: 'Yes, change it',
      cancelLabel: 'Go back',
      run: () => sendChanges(changes),
    });
    return;
  }
  try {
    await busyWhile(nodes.save, () => sendChanges(changes));
  } catch (failure) {
    showSaveFailure(failure);
  }
}

function discard() {
  writeValues(baseline);
  clearFieldErrors(nodes.form);
  showFormError(nodes.error, null);
  refreshFormState();
}

function passwordSection() {
  const fresh = h('input', { id: 'password-new', class: 'input', type: 'password', autocomplete: 'new-password' });
  const repeat = h('input', { id: 'password-repeat', class: 'input', type: 'password', autocomplete: 'new-password' });
  const error = formError();
  const submit = h('button', { type: 'submit', class: 'btn btn-ghost' }, h('span', null, 'Change password'));
  nodes.passwordSource = h('p', { class: 'group-lead' });

  const form = h('form', {
    class: 'settings-group', id: 'password-form', novalidate: true,
    onSubmit: async (event) => {
      event.preventDefault();
      showFormError(error, null);
      const problems = {};
      if (fresh.value.length < MIN_PASSWORD_LENGTH) problems['password-new'] = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
      else if (repeat.value !== fresh.value) problems['password-repeat'] = 'The two passwords are not the same.';
      showFieldErrors(form, problems);
      if (Object.keys(problems).length > 0) return;
      try {
        setOverview(await busyWhile(submit, () => api.put('/api/admin/password', { new_password: fresh.value })));
        form.reset();
        toast('Password changed. Anyone else signed in as organizer has been signed out.');
      } catch (failure) {
        showFormError(error, failure.message);
      }
    },
  },
  h('div', { class: 'group-intro' },
    h('h2', { class: 'group-title' }, 'Organizer password'),
    nodes.passwordSource),
  h('div', { class: 'group-fields' },
    // Lets a password manager file the new password under the same account as the gate.
    h('input', {
      class: 'visually-hidden', type: 'text', name: 'username', value: 'organizer', autocomplete: 'username',
      tabindex: '-1', 'aria-hidden': 'true', readonly: true,
    }),
    field({
      label: 'New password', control: fresh,
      hint: `At least ${MIN_PASSWORD_LENGTH} characters. You stay signed in here; anyone else is signed out.`,
    }),
    field({ label: 'New password again', control: repeat }),
    error,
    h('div', null, submit)));
  return form;
}

/** True while the settings form holds edits that have not been saved, or is still to get back ones that were set aside. */
export function hasUnsavedChanges() {
  if (baseline === null) return Object.keys(setAsideEdits).length > 0;
  return changedKeys(readValues()).length > 0;
}

/**
 * Called as the panel returns to the gate. `keepEdits` remembers the unsaved edits for the
 * next sign-in (the session ended underneath the form); otherwise they are dropped (the
 * organizer signed out).
 */
export function setAside({ keepEdits }) {
  if (!keepEdits) {
    setAsideEdits = {};
  } else if (baseline !== null) {
    const values = readValues();
    setAsideEdits = Object.fromEntries(changedKeys(values).map((key) => [key, values[key]]));
  }
  // Otherwise the form was never filled in since the last sign-in, and what was set aside then is still waiting.
}

export function mount(root) {
  baseline = null;
  nodes = {
    inputs: {},
    counters: {},
    span: h('p', { class: 'span-line', 'aria-live': 'polite' }),
    error: formError(),
    saveStatus: h('span', { class: 'save-status', role: 'status' }),
    save: h('button', { type: 'submit', class: 'btn btn-primary' }, h('span', null, 'Save settings')),
    discard: button('Discard changes', { class: 'btn-ghost', onClick: discard }),
  };
  nodes.saveBar = h('div', { class: 'save-bar' }, nodes.saveStatus, nodes.discard, nodes.save);

  const group = ({ title, lead, keys }) => h('section', { class: 'settings-group' },
    h('div', { class: 'group-intro' }, h('h2', { class: 'group-title' }, title), h('p', { class: 'group-lead' }, lead)),
    h('div', { class: 'group-fields' }, keys.map((key) => [fieldNode(key), key === 'end_date' && nodes.span])));

  nodes.form = h('form', {
    id: 'settings-form', novalidate: true,
    onSubmit: (event) => {
      event.preventDefault();
      save();
    },
    onInput: refreshFormState,
  },
  GROUPS.map(group),
  h('datalist', { id: 'timezone-list' }, timeZoneNames().map((name) => h('option', { value: name }))),
  nodes.error,
  nodes.saveBar);

  fill(root,
    h('header', { class: 'view-head' },
      h('h1', { class: 'view-title', id: 'title-settings' }, 'Settings'),
      h('p', { class: 'view-lead' }, 'Changes take effect on the public site as soon as you save.')),
    nodes.form,
    passwordSection());
}

export function render(data) {
  // Fresh data must not wipe out what the organizer is in the middle of typing, so a field
  // he has edited keeps his text. Every other field follows the server: a setting saved from
  // another tab or device shows up here, instead of being sent back as it was by the next Save.
  const previous = baseline;
  baseline = data.settings;
  if (previous === null) {
    writeValues({ ...baseline, ...setAsideEdits });
    setAsideEdits = {};
  } else {
    const values = readValues();
    for (const key of Object.keys(FIELDS)) {
      if (values[key] === previous[key] && baseline[key] !== previous[key]) writeValue(key, baseline[key]);
    }
  }
  nodes.passwordSource.textContent = data.admin_password_source === 'database'
    ? 'You are using a password that was saved from this panel.'
    : 'You are using the password that was set when the site was installed. Changing it here replaces it.';
  refreshFormState();
}
