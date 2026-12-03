// Notifications: everything about push in one place, from the overview's `push`. How
// many members have notifications on, the automatic notifications (each sent every
// check-in day at its own time: add, edit, switch off and on, delete), and one-time
// messages that go out straight away, with how the recent ones are getting on.
// A message may hold two placeholders, filled in for each member when it is sent:
// {first_name} and {top_3} (the top three on the leaderboard, with medals, a line each).

import { api } from './api.js';
import { confirmAction, openDialog } from './dialog.js';
import { fill, h, icon } from './dom.js';
import { characterCount, formatClockTime, formatInstant, formatNumber, plural } from './format.js';
import { getOverview, loadOverview, setOverview } from './store.js';
import { busyWhile, button, field, formError, notice, showFieldErrors, showFormError, toast } from './ui.js';

// The server's limits (src/lib/push-schedule.js and src/lib/validate.js).
const MAX_MESSAGE_LENGTH = 160;
const MAX_SCHEDULES = 10;
const EARLIEST = 5 * 60;
const LATEST = 23 * 60;
const STEP = 15;
const FIRST_NAME = '{first_name}';
const TOP_3 = '{top_3}';
// Either placeholder, as one pattern. Split with it, a message's placeholders are every
// second part, so both are filled in one pass and the words put in for one (a name, the
// standings) are never read as a placeholder themselves.
const PLACEHOLDERS = /(\{first_name\}|\{top_3\})/u;
const TIP = `Tip: ${FIRST_NAME} is replaced with each member's first name, and ${TOP_3} with the top three on the leaderboard, with medals, when it's sent.`;
// What the preview says, under a message with {top_3} in it, about the standings it shows.
const STANDINGS_NOTE = "The standings are filled in when it's sent.";
// What a member's phone calls the app once it is on the Home Screen (the manifest's short_name).
const APP_NAME = 'Finisher';
const APP_ICON = '/icons/icon-192.png';
// Who an example in the preview is when nobody has joined yet.
const FALLBACK_NAME = 'Sam';
const NEW_SCHEDULE = { time: '12:00', audience: 'not_checked_in', message: '' };
const NOBODY = 'Nobody has notifications on yet, so there is no one to send this to.';
// While a one-time message is still going out, the section asks for fresh numbers this often.
const SENDING_REFRESH_MS = 15_000;
const FIRST_REFRESH_MS = 3_000;

const AUDIENCES = {
  not_checked_in: {
    label: "Members who haven't checked in yet",
    detail: "Only those who haven't logged anything yet that day.",
  },
  everyone: {
    label: 'Everyone with notifications on',
    detail: 'Whether they have checked in or not.',
  },
};

/** Every time a notification can be set for: "05:00" to "23:00" in steps of 15 minutes. */
const TIMES = Array.from({ length: (LATEST - EARLIEST) / STEP + 1 }, (_, index) => {
  const minutes = EARLIEST + index * STEP;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});

let root;
// What has been typed into the one-time message box, kept across redraws.
let messageDraft = '';
// A sentence for the one-time form that is not an error: "Nobody has notifications on yet…".
let sendNote = '';
let busySwitch = null;
let refreshTimer = null;

/** The text as the server stores it: every run of whitespace (line breaks too) one space, trimmed. */
function tidy(text) {
  return text.replace(/\s+/gu, ' ').trim();
}

function messageProblem(text) {
  if (text === '') return 'Write the message.';
  if (characterCount(text) > MAX_MESSAGE_LENGTH) return `The message can be at most ${MAX_MESSAGE_LENGTH} characters long.`;
  // The standings are long: the server takes them once per message.
  if (text.split(TOP_3).length > 2) return `Use ${TOP_3} only once in a message.`;
  return null;
}

/** A first name to show in place of {first_name}: the first word of the top member's name. */
function exampleName(data) {
  const first = (data.users[0]?.name ?? '').trim().split(/\s+/u)[0];
  return first || FALLBACK_NAME;
}

/** The time a notification goes out at, in the challenge timezone's words: "7:00 PM". */
const timeWords = (schedule) => formatClockTime(schedule.time);

/** "(Central time)": the challenge timezone, as the sentences of this section name it. */
function zoneWords(phase) {
  return phase.timezone_label.replace(/ Time$/, ' time');
}

/** The message as written, with each {first_name} and {top_3} marked so it reads as a placeholder. */
function messageWithTokens(text) {
  return text.split(PLACEHOLDERS).map((part, index) => (index % 2 === 1 ? h('span', { class: 'token' }, part) : part));
}

/**
 * The message as a member reads it, filled in the way the server fills it
 * (src/lib/push-text.js): `{first_name}` becomes `name` and `{top_3}` the standings,
 * which always stand on lines of their own. The space before them, when something comes
 * first, becomes a line break, and so does the space after them, when something follows;
 * at the very start or end nothing is added. One pass: a name such as "$&" or "{top_3}"
 * stays exactly as written. Without standings to show, {top_3} is left as it is.
 */
function fillIn(text, name, standings) {
  let filled = '';
  let afterStandings = false;
  text.split(PLACEHOLDERS).forEach((part, index) => {
    if (index % 2 === 1 && part === TOP_3 && standings !== null) {
      filled = filled.trimEnd();
      filled += `${filled === '' ? '' : '\n'}${standings}`;
      afterStandings = true;
      return;
    }
    let words = index % 2 === 1 && part === FIRST_NAME ? name : part;
    if (afterStandings) {
      words = words.trimStart();
      if (words === '') return;
      filled += '\n';
      afterStandings = false;
    }
    filled += words;
  });
  return filled;
}

/**
 * Puts `token` into `textarea` where the caret is, over anything selected, as if it had
 * been typed there: the caret ends up after it, the keyboard stays in the box, and the
 * same input event as typing updates the count, the preview and what is kept of the text.
 */
function insertAtCaret(textarea, token) {
  const { selectionStart: start, selectionEnd: end } = textarea;
  textarea.focus();
  textarea.setSelectionRange(start, end);
  // insertText keeps the box's undo history; where a browser refuses it, the same by hand.
  if (!document.execCommand('insertText', false, token)) {
    textarea.setRangeText(token, start, end, 'end');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/** A small button under the message box that adds a placeholder to it. */
function insertButton(label, token, textarea) {
  return button(label, {
    iconName: 'plus', class: 'btn-quiet', 'aria-label': `${label} to the message`, 'aria-controls': textarea.id,
    // A press with the mouse leaves the keyboard (and the selection) in the box.
    onMousedown: (event) => event.preventDefault(),
    onClick: () => insertAtCaret(textarea, token),
  });
}

function counterText(text) {
  return `${formatNumber(characterCount(tidy(text)))} / ${MAX_MESSAGE_LENGTH}`;
}

/** The message box with its live count, as used by both forms. `onText` gets every change. */
function messageField({ id, value, onText }) {
  const counter = h('span', { class: 'counter', 'aria-hidden': 'true' });
  const showCount = (text) => {
    counter.textContent = counterText(text);
    counter.classList.toggle('is-over', characterCount(tidy(text)) > MAX_MESSAGE_LENGTH);
  };
  const textarea = h('textarea', {
    id, class: 'input', rows: 3, autocomplete: 'off', value,
    onInput: (event) => {
      showCount(event.target.value);
      onText(event.target.value);
    },
  });
  showCount(value);
  const node = field({ label: 'Message', control: textarea, key: 'message', hint: messageWithTokens(TIP) });
  node.querySelector('label').append(counter);
  // Braces are awkward to type on a phone: these put the placeholders in for you.
  textarea.after(h('div', { class: 'token-tools' },
    insertButton('Add first name', FIRST_NAME, textarea),
    insertButton('Add top 3', TOP_3, textarea)));
  return { node, textarea };
}

/**
 * The notification drawn the way a phone shows it: the app's icon and name, the
 * challenge's title, and the message with {first_name} filled in for an example member
 * and {top_3} with the standings as they are now (the overview's `push.top_3`). With
 * {top_3} in the message a quiet line says the standings are filled in when it's sent.
 * Returns `{ node, update(text) }`.
 */
function notificationPreview(data) {
  const name = exampleName(data);
  const standings = typeof data.push.top_3 === 'string' ? data.push.top_3 : null;
  const body = h('p', { class: 'phone-body' });
  const note = h('p', { class: 'hint preview-note', hidden: true }, STANDINGS_NOTE);
  const update = (text) => {
    const message = tidy(text);
    body.classList.toggle('is-empty', message === '');
    body.textContent = message === '' ? 'Your message shows here.' : fillIn(message, name, standings);
    note.hidden = !message.includes(TOP_3);
  };
  const node = h('figure', { class: 'notif-preview' },
    h('figcaption', { class: 'preview-caption' }, h('span', { class: 'caps' }, 'Preview'), h('span', null, `as ${name} sees it`)),
    h('div', { class: 'phone-notif' },
      h('img', { class: 'phone-icon', src: APP_ICON, alt: '', width: 38, height: 38 }),
      h('div', { class: 'phone-text' },
        h('p', { class: 'phone-app' }, h('span', null, APP_NAME), h('span', null, 'now')),
        h('p', { class: 'phone-title' }, data.settings.title),
        body)),
    note);
  return { node, update };
}

/* ---------- automatic notifications ---------- */

function scheduleUrl(schedule) {
  return `/api/admin/push/schedules/${schedule.id}`;
}

/** Opens the form for a new automatic notification, or for changing `schedule`. */
function openScheduleForm(schedule = null) {
  const data = getOverview();
  const start = schedule ? { time: schedule.time, audience: schedule.audience, message: schedule.message } : { ...NEW_SCHEDULE };
  const preview = notificationPreview(data);
  const message = messageField({ id: 'schedule-message', value: start.message, onText: preview.update });
  preview.update(start.message);

  const time = h('select', { id: 'schedule-time', class: 'input input-short', value: start.time },
    TIMES.map((value) => h('option', { value }, formatClockTime(value))));
  const choice = (value) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'schedule-audience', value, checked: value === start.audience }),
    h('span', { class: 'choice-text' }, h('b', null, AUDIENCES[value].label), h('span', null, AUDIENCES[value].detail)));
  const audience = h('fieldset', { class: 'field choices choices-pair', dataset: { field: 'audience' } },
    h('legend', { class: 'legend' }, 'Who gets it'),
    Object.keys(AUDIENCES).map(choice),
    h('p', { class: 'field-error', role: 'alert', hidden: true }));
  const error = formError();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, h('span', null, schedule ? 'Save changes' : 'Add notification'));

  const read = () => ({
    time: time.value,
    audience: audience.querySelector('input:checked').value,
    message: tidy(message.textarea.value),
  });
  const changes = () => {
    const values = read();
    return Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== start[key]));
  };

  const dialog = openDialog({
    eyebrow: schedule ? 'Edit automatic notification' : 'Automatic notifications',
    title: schedule ? timeWords(schedule) : 'Add a notification',
    body: [
      h('div', { class: 'form-grid' },
        field({ label: 'Time', control: time, key: 'time', hint: `Every day of the challenge, ${zoneWords(data.phase)}.` }),
        audience,
        message.node,
        preview.node),
      error,
    ],
    footer: [
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => dialog.close() }, h('span', null, 'Cancel')),
      submit,
    ],
    onSubmit: async () => {
      showFormError(error, null);
      const values = read();
      const problem = messageProblem(values.message);
      showFieldErrors(dialog.body, problem ? { message: problem } : {});
      if (problem) return;

      const changed = changes();
      if (schedule && Object.keys(changed).length === 0) {
        dialog.close();
        toast('Nothing was changed.');
        return;
      }
      try {
        const result = await busyWhile(submit, () => (schedule
          ? api.patch(scheduleUrl(schedule), changed)
          : api.post('/api/admin/push/schedules', { ...values, enabled: true })));
        setOverview(result);
        dialog.close();
        toast(schedule ? `Saved the ${formatClockTime(values.time)} notification.` : `Added the ${formatClockTime(values.time)} notification.`);
      } catch (failure) {
        if (['time', 'audience', 'message'].includes(failure.field)) showFieldErrors(dialog.body, { [failure.field]: failure.message });
        else showFormError(error, failure.message);
      }
    },
    // As with a participant's details: closing with something typed asks first.
    mayClose: async () => Object.keys(changes()).length === 0 || confirmAction({
      title: 'Discard your changes?',
      body: h('p', null, schedule ? `You changed the ${timeWords(schedule)} notification but have not saved it.` : 'You have not added this notification yet.'),
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      run: async () => {},
    }),
  });
  time.focus();
}

async function confirmDeleteSchedule(schedule) {
  const deleted = await confirmAction({
    eyebrow: 'Automatic notification',
    title: `Delete the ${timeWords(schedule)} notification?`,
    body: [
      h('p', null, 'It stops being sent.'),
      h('blockquote', { class: 'quote' }, messageWithTokens(schedule.message)),
    ],
    confirmLabel: 'Delete notification',
    run: async () => setOverview(await api.delete(scheduleUrl(schedule))),
  });
  if (deleted) toast(`Deleted the ${timeWords(schedule)} notification.`);
}

/** Switches a notification on or off straight from its row. */
async function setEnabled(schedule, input) {
  const enabled = input.checked;
  busySwitch = schedule.id;
  input.setAttribute('aria-busy', 'true');
  try {
    setOverview(await api.patch(scheduleUrl(schedule), { enabled }));
    toast(`The ${timeWords(schedule)} notification is ${enabled ? 'on' : 'off'}.`);
  } catch (failure) {
    toast(failure.message, 'error');
    input.checked = !enabled;
  } finally {
    busySwitch = null;
    input.removeAttribute('aria-busy');
    // The row was drawn again: the keyboard stays on its switch.
    document.getElementById(`schedule-switch-${schedule.id}`)?.focus();
  }
}

function scheduleRow(schedule) {
  const named = (verb) => `${verb} the ${timeWords(schedule)} notification`;
  const toggle = h('input', {
    id: `schedule-switch-${schedule.id}`, class: 'switch', type: 'checkbox', role: 'switch', checked: schedule.enabled,
    'aria-label': named('Send'),
    onClick: (event) => {
      // One change at a time: a second press while the first is on its way does nothing.
      if (busySwitch !== null) event.preventDefault();
    },
    onChange: (event) => setEnabled(schedule, event.target),
  });
  return h('li', { class: `sched-row${schedule.enabled ? '' : ' is-off'}`, dataset: { scheduleId: schedule.id } },
    h('p', { class: 'sched-time' }, timeWords(schedule)),
    h('div', { class: 'sched-main' },
      h('p', { class: 'sched-audience' }, AUDIENCES[schedule.audience].label),
      h('p', { class: 'sched-message' }, messageWithTokens(schedule.message)),
      h('div', { class: 'sched-foot' },
        h('span', { class: 'sched-meta' }, `Sent today: ${formatNumber(schedule.sent_today)}`),
        h('div', { class: 'act-tools' },
          button('Edit', {
            class: 'btn-quiet', id: `schedule-edit-${schedule.id}`, 'aria-label': named('Edit'), onClick: () => openScheduleForm(schedule),
          }),
          button('Delete', {
            class: 'btn-quiet btn-quiet-danger', id: `schedule-delete-${schedule.id}`, 'aria-label': named('Delete'),
            onClick: () => confirmDeleteSchedule(schedule),
          })))),
    h('label', { class: 'sched-switch', for: toggle.id },
      toggle,
      h('span', { class: 'sched-state', 'aria-hidden': 'true' }, schedule.enabled ? 'On' : 'Off')));
}

function addButton(schedules) {
  const full = schedules.length >= MAX_SCHEDULES;
  return h('div', { class: 'sched-add' },
    button('Add an automatic notification', {
      iconName: 'plus', class: 'btn-ghost', id: 'schedule-add', disabled: full, onClick: () => openScheduleForm(),
    }),
    full && h('p', { class: 'hint', id: 'schedule-limit' },
      `You have ${MAX_SCHEDULES} automatic notifications, the most there can be. Delete one you no longer need to add another.`));
}

function schedulesBlock(data) {
  const schedules = [...data.push.schedules].sort((a, b) => (a.time === b.time ? a.id - b.id : a.time < b.time ? -1 : 1));
  const content = schedules.length === 0
    ? h('div', { class: 'empty-state' },
      h('p', { class: 'empty-title' }, 'No automatic notifications'),
      h('p', null, 'Add one to remind members to check in, or to cheer everyone on at the same time each day.'),
      addButton(schedules))
    : [
      h('ul', { class: 'sched-list' }, schedules.map(scheduleRow)),
      h('p', { class: 'hint sched-when' }, `Sent every day of the challenge at the time shown (${zoneWords(data.phase)}).`),
      addButton(schedules),
    ];
  return h('section', { class: 'block', id: 'push-schedules', 'aria-labelledby': 'push-schedules-title' },
    h('div', { class: 'block-head' },
      h('h2', { class: 'block-title', id: 'push-schedules-title' }, 'Automatic notifications'),
      h('span', { class: 'block-count' }, `${schedules.length} of ${MAX_SCHEDULES}`)),
    content);
}

/* ---------- one-time messages ---------- */

/** How a one-time message is getting on: `{ state, label, detail }`. */
function messageStatus(message) {
  const of = plural(message.total, 'device');
  if (message.pending > 0) return { state: 'sending', label: 'Still sending', detail: `${formatNumber(message.sent)} of ${of} so far` };
  if (message.sent === 0 && message.failed > 0) {
    return { state: 'failed', label: 'Failed', detail: `None of the ${of} took it` };
  }
  if (message.sent === 0) return { state: 'failed', label: 'Not sent', detail: 'Those devices turned notifications off first' };
  const failed = message.failed > 0 ? ` · ${formatNumber(message.failed)} failed` : '';
  return { state: 'sent', label: 'Sent', detail: `to ${plural(message.sent, 'device')}${failed}` };
}

function messageRow(message, timeZone) {
  const status = messageStatus(message);
  return h('li', { class: 'msg-row', dataset: { messageId: message.id, state: status.state } },
    h('p', { class: 'msg-body' }, messageWithTokens(message.body)),
    h('p', { class: 'msg-meta' },
      h('span', { class: `msg-state state-${status.state}` }, h('i'), status.label),
      h('span', { class: 'msg-detail' }, status.detail),
      h('span', { class: 'msg-when' }, formatInstant(message.created_at, timeZone))));
}

async function refresh(trigger) {
  try {
    await busyWhile(trigger, loadOverview);
    toast('Everything is up to date.');
  } catch (failure) {
    toast(failure.message, 'error');
  }
}

function recentBlock(data) {
  const { messages } = data.push;
  return h('div', { class: 'recent' },
    h('div', { class: 'recent-head' },
      h('h3', { class: 'recent-title' }, 'Recent messages'),
      button('Refresh', {
        iconName: 'refresh', class: 'btn-ghost btn-small', id: 'push-refresh',
        'aria-label': 'Refresh the recent messages', onClick: (event) => refresh(event.currentTarget),
      })),
    messages.length === 0
      ? h('p', { class: 'empty' }, 'No one-time notifications sent yet.')
      : h('ul', { class: 'msg-list' }, messages.map((message) => messageRow(message, data.settings.timezone))));
}

/** Quietly asks for fresh numbers while a message is still going out and this section is in view. */
function keepSendingFresh(delay = SENDING_REFRESH_MS) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    const data = getOverview();
    if (!data || !data.push.messages.some((message) => message.pending > 0)) return;
    const watching = location.hash === '#notifications' && document.visibilityState === 'visible'
      && !document.querySelector('dialog[open]');
    if (watching) loadOverview().catch(() => {});
    else keepSendingFresh();
  }, delay);
}

/** Shows a sentence under the one-time form that answers the organizer without being an error. */
function showSendNote(form, text) {
  sendNote = text;
  const slot = form.querySelector('.send-note');
  fill(slot, text ? notice('info', h('p', null, text)) : []);
  slot.hidden = !text;
}

async function sendMessage(form) {
  const data = getOverview();
  const text = tidy(messageDraft);
  showSendNote(form, '');
  showFormError(form.querySelector('.form-error'), null);
  const problem = messageProblem(text);
  showFieldErrors(form, problem ? { message: problem } : {});
  if (problem) return;
  if (data.push.members === 0) {
    showSendNote(form, NOBODY);
    return;
  }

  const preview = notificationPreview(data);
  preview.update(text);
  let nobody = null;
  const sent = await confirmAction({
    eyebrow: 'One-time notification',
    title: `Send this to ${plural(data.push.members, 'member')} now?`,
    body: [
      preview.node,
      h('p', null, `It goes to their ${plural(data.push.devices, 'device')} straight away and can't be taken back.`),
    ],
    confirmLabel: 'Send now',
    tone: 'primary',
    run: async () => {
      try {
        setOverview(await api.post('/api/admin/push/messages', { message: text }));
      } catch (failure) {
        // Everyone turned notifications off in the meantime: an answer, not a fault.
        if (failure.code !== 'conflict') throw failure;
        nobody = failure.message;
      }
    },
  });
  if (!sent) return;
  if (nobody) {
    sendNote = nobody;
    loadOverview().catch(() => {});
    redraw();
    return;
  }
  messageDraft = '';
  redraw();
  toast(`Sending to ${plural(data.push.members, 'member')} now.`);
  keepSendingFresh(FIRST_REFRESH_MS);
}

function sendBlock(data) {
  const { members, devices } = data.push;
  const preview = notificationPreview(data);
  const message = messageField({
    id: 'push-message',
    value: messageDraft,
    onText: (text) => {
      messageDraft = text;
      preview.update(text);
    },
  });
  preview.update(messageDraft);
  const note = h('div', { class: 'send-note', role: 'status', hidden: !sendNote }, sendNote && notice('info', h('p', null, sendNote)));

  return h('section', { class: 'block', id: 'push-send', 'aria-labelledby': 'push-send-title' },
    h('div', { class: 'block-head' }, h('h2', { class: 'block-title', id: 'push-send-title' }, 'Send a one-time notification')),
    h('p', { class: 'block-lead' }, members === 0
      ? 'Nobody has notifications on yet. Once members turn them on, you can send them a message here.'
      : `Goes out right away to the ${plural(members, 'member')} with notifications on (${plural(devices, 'device')}).`),
    h('form', {
      class: 'send-form', id: 'push-send-form', novalidate: true,
      onSubmit: (event) => {
        event.preventDefault();
        sendMessage(event.currentTarget);
      },
    },
    message.node,
    preview.node,
    note,
    formError(),
    h('button', { type: 'submit', class: 'btn btn-primary', id: 'push-send-button' }, icon('bell'), h('span', null, 'Send now'))),
    recentBlock(data));
}

/* ---------- the section ---------- */

function statusBlock({ push }) {
  const figure = push.members === 0
    ? h('p', { class: 'push-figure' }, 'Nobody has notifications on yet')
    : h('p', { class: 'push-figure' },
      h('b', null, formatNumber(push.members)),
      ` ${push.members === 1 ? 'member has' : 'members have'} notifications on `,
      h('span', { class: 'push-devices' }, `(${plural(push.devices, 'device')})`));
  return h('div', { class: 'push-status', id: 'push-status' },
    figure,
    h('p', { class: 'push-how' },
      'Members turn notifications on in the app, on each phone or computer they use. On an iPhone or iPad they first add the site to their Home Screen and open it from there.'));
}

function offNote() {
  return h('div', { class: 'push-off', id: 'push-off' },
    icon('bellOff'),
    h('div', null,
      h('h2', { class: 'push-off-title' }, 'Notifications are off'),
      h('p', null, "This site's notification keys haven't been set up, so members can't turn notifications on and nothing is sent."),
      h('p', { class: 'hint' }, 'Whoever installed the site can add them as the secrets ', h('code', null, 'VAPID_PUBLIC_KEY'), ' and ',
        h('code', null, 'VAPID_PRIVATE_KEY'), ' (see “Deploying” in the README).')));
}

function redraw() {
  const data = getOverview();
  if (data) render(data);
}

export function mount(node) {
  root = node;
  sendNote = '';
  busySwitch = null;
  clearTimeout(refreshTimer);
}

export function render(data) {
  const head = h('header', { class: 'view-head' },
    h('h1', { class: 'view-title', id: 'title-notifications' }, 'Notifications'),
    h('p', { class: 'view-lead' }, "Reminders and messages that pop up on members' phones."));
  if (!data.push.configured) {
    fill(root, head, offNote());
    return;
  }
  fill(root,
    head,
    statusBlock(data),
    h('div', { class: 'cols-push' }, schedulesBlock(data), sendBlock(data)));
  if (data.push.messages.some((message) => message.pending > 0)) keepSendingFresh();
}
