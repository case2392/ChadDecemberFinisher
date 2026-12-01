// Dialogs that act on one participant: edit details and tracker points, reset the PIN,
// unlock, and remove.

import { api } from './api.js';
import { confirmAction, openDialog } from './dialog.js';
import { fill, h, icon } from './dom.js';
import { characterCount, formatBytes, formatInstantDay, formatNumber, plural } from './format.js';
import { findUser, getOverview, setOverview, uploadsOf } from './store.js';
import {
  busyWhile, copyButton, downloadLink, field, formError, notice, showFieldErrors, showFormError, toast,
} from './ui.js';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_SHAPE = /^\d{4,8}$/;
const MAX_TRACKER_POINTS = 100_000;
const RANDOM_PIN_DIGITS = 4;

const userPath = (id) => `/api/admin/users/${id}`;

function tidy(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** Problems with the edit form, keyed by field. Mirrors the server's rules so most mistakes never leave the page. */
function editProblems(values) {
  const problems = {};
  const nameLength = characterCount(values.name);
  if (nameLength < 2 || nameLength > 30) problems.name = 'Name must be 2 to 30 characters long.';
  if (values.email === '') problems.email = 'Enter an email address.';
  else if (characterCount(values.email) > 120) problems.email = 'Email can be at most 120 characters long.';
  else if (!EMAIL_SHAPE.test(values.email)) problems.email = "That email address doesn't look right.";
  if (characterCount(values.goal) > 140) problems.goal = 'Goal can be at most 140 characters long.';
  if (!/^\d+$/.test(values.bonus_points) || Number(values.bonus_points) > MAX_TRACKER_POINTS) {
    problems.bonus_points = `Enter a whole number from 0 to ${formatNumber(MAX_TRACKER_POINTS)}.`;
  }
  if (characterCount(values.bonus_note) > 140) problems.bonus_note = 'Note can be at most 140 characters long.';
  return problems;
}

/** Only what actually differs from the saved participant, in the shape the server expects. */
function editChanges(values, user) {
  const changes = {};
  for (const key of ['name', 'email', 'goal', 'bonus_note']) {
    if (values[key] !== user[key]) changes[key] = values[key];
  }
  if (Number(values.bonus_points) !== user.bonus_points) changes.bonus_points = Number(values.bonus_points);
  return changes;
}

function uploadedFiles(user, timeZone) {
  const files = uploadsOf(user.id);
  if (files.length === 0) {
    return h('p', { class: 'files-none' }, `${user.name} hasn't uploaded a file.`);
  }
  return h('ul', { class: 'files' }, files.map((file) => h('li', null,
    icon('file', 'ic file-ic'),
    h('span', { class: 'file-text' },
      h('b', { title: file.filename }, file.filename),
      h('span', null, `${formatBytes(file.size)} · uploaded ${formatInstantDay(file.created_at, timeZone)}`)),
    downloadLink('Download', `/api/admin/uploads/${file.id}`, {
      class: 'btn-ghost btn-small', 'aria-label': `Download ${file.filename}`,
    }))));
}

/**
 * Edit a participant's details and their "Points from an uploaded tracker".
 * `focusTrackerPoints` opens it ready to credit a tracker (the shortcut from the uploads list).
 */
export function openEditParticipant(userId, { focusTrackerPoints = false } = {}) {
  const user = findUser(userId);
  const { settings } = getOverview();
  const loggedOnline = user.points - user.bonus_points;

  const inputs = {
    name: h('input', { id: 'edit-name', class: 'input', type: 'text', autocomplete: 'off', value: user.name }),
    email: h('input', { id: 'edit-email', class: 'input', type: 'email', autocomplete: 'off', spellcheck: 'false', value: user.email }),
    goal: h('input', { id: 'edit-goal', class: 'input', type: 'text', autocomplete: 'off', value: user.goal }),
    bonus_points: h('input', {
      id: 'edit-bonus-points', class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off',
      value: String(user.bonus_points),
    }),
    bonus_note: h('input', { id: 'edit-bonus-note', class: 'input', type: 'text', autocomplete: 'off', value: user.bonus_note }),
  };
  const sum = h('p', { class: 'sum', 'aria-live': 'polite' });
  const error = formError();
  const save = h('button', { type: 'submit', class: 'btn btn-primary' }, h('span', null, 'Save changes'));

  const showSum = () => {
    const typed = inputs.bonus_points.value.trim();
    const tracker = /^\d+$/.test(typed) ? Number(typed) : 0;
    fill(sum,
      h('span', null, `Logged online ${formatNumber(loggedOnline)}`), ' + ',
      h('span', null, `tracker ${formatNumber(tracker)}`), ' = ',
      h('b', null, `${plural(loggedOnline + tracker, 'point')} on the leaderboard`));
  };
  inputs.bonus_points.addEventListener('input', showSum);
  showSum();

  const readValues = () => ({
    name: tidy(inputs.name.value),
    email: tidy(inputs.email.value),
    goal: tidy(inputs.goal.value),
    bonus_points: inputs.bonus_points.value.trim(),
    bonus_note: tidy(inputs.bonus_note.value),
  });

  const dialog = openDialog({
    eyebrow: 'Edit participant',
    title: user.name,
    body: [
      h('div', { class: 'form-grid' },
        field({ label: 'Name', hint: 'Shown on the leaderboard.', control: inputs.name, key: 'name' }),
        field({ label: 'Email', hint: 'What they sign in with. Only you can see it.', control: inputs.email, key: 'email' }),
        field({ label: 'Goal', note: 'optional', control: inputs.goal, key: 'goal' })),
      h('section', { class: 'group' },
        h('h3', { class: 'group-title' }, 'Points from an uploaded tracker'),
        h('p', { class: 'group-lead' },
          'For someone who tracked on paper or in Excel: open their file, read the total, and type it here. It is added to whatever they logged online.'),
        uploadedFiles(user, settings.timezone),
        h('div', { class: 'form-grid form-grid-bonus' },
          field({ label: 'Tracker points', control: inputs.bonus_points, key: 'bonus_points' }),
          field({
            label: 'Note', note: 'optional', control: inputs.bonus_note, key: 'bonus_note',
            hint: 'Where the points came from, such as “Paper tracker, counted by hand”.',
          })),
        sum),
      error,
    ],
    footer: [
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => dialog.close() }, h('span', null, 'Cancel')),
      save,
    ],
    onSubmit: async () => {
      showFormError(error, null);
      const values = readValues();
      const problems = editProblems(values);
      showFieldErrors(dialog.body, problems);
      if (Object.keys(problems).length > 0) return;

      const changes = editChanges(values, user);
      if (Object.keys(changes).length === 0) {
        dialog.close();
        toast('Nothing was changed.');
        return;
      }
      try {
        setOverview(await busyWhile(save, () => api.patch(userPath(user.id), changes)));
        dialog.close();
        toast(`${values.name}: changes saved.`);
      } catch (failure) {
        if (failure.field in inputs) showFieldErrors(dialog.body, { [failure.field]: failure.message });
        else showFormError(error, failure.message);
      }
    },
    // Escape and the close button ask before throwing away what was typed, as the check-in editor does.
    mayClose: async () => Object.keys(editChanges(readValues(), user)).length === 0 || confirmAction({
      title: 'Discard your changes?',
      body: h('p', null, `You changed the details of ${user.name} but have not saved them.`),
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      run: async () => {},
    }),
  });

  if (focusTrackerPoints) {
    inputs.bonus_points.focus();
    inputs.bonus_points.select();
    inputs.bonus_points.scrollIntoView({ block: 'center' });
  }
}

/** PINs a stranger would try first: one digit repeated, or a straight run such as 1234. */
function isEasyToGuess(pin) {
  return /^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin);
}

function randomPin() {
  const range = 10 ** RANDOM_PIN_DIGITS;
  // Values above the last full multiple of `range` are thrown away so every PIN is equally likely.
  const limit = Math.floor(2 ** 32 / range) * range;
  const draw = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(draw);
    if (draw[0] >= limit) continue;
    const pin = String(draw[0] % range).padStart(RANDOM_PIN_DIGITS, '0');
    if (!isEasyToGuess(pin)) return pin;
  }
}

/** Shows a freshly set PIN once, with a ready-made message to pass on. `opener` gets the keyboard back afterwards. */
function showNewPin(user, pin, opener) {
  const { settings } = getOverview();
  const challenge = `${settings.title} ${settings.subtitle}`.trim();
  const text = `Hi ${user.name}, your new PIN for ${challenge} is ${pin}. Sign in at ${location.origin}/ with your email and this PIN.`;
  const message = h('textarea', { id: 'pin-message', class: 'input', rows: 4, readonly: true }, text);
  const pinField = h('input', {
    id: 'pin-value', class: 'pin-value', type: 'text', readonly: true, value: pin,
    'aria-label': `New PIN for ${user.name}`, size: pin.length,
  });

  const dialog = openDialog({
    eyebrow: 'New PIN for',
    title: user.name,
    opener,
    body: [
      notice('ok', h('p', null, 'Done. The old PIN no longer works and they have been signed out on every device.')),
      h('div', { class: 'pin-show' }, pinField, copyButton('Copy PIN', pin, pinField)),
      h('p', { class: 'hint' }, 'This is the only time the PIN is shown. If it gets lost, simply reset it again.'),
      h('div', { class: 'field pin-message' },
        h('label', { for: message.id }, `A message you can send to ${user.name}`),
        message,
        h('div', { class: 'field-tools' }, copyButton('Copy message', text, message))),
    ],
    footer: h('button', { type: 'button', class: 'btn btn-primary', onClick: () => dialog.close() }, h('span', null, 'Done')),
  });
}

/** Give a participant a new PIN: a random one, or one the organizer types. */
export function openResetPin(userId) {
  const user = findUser(userId);
  const opener = document.activeElement;
  const typed = h('input', {
    id: 'pin-typed', class: 'input pin-input', type: 'text', inputmode: 'numeric', autocomplete: 'off',
    placeholder: '4 to 8 digits', 'aria-label': 'The PIN to set',
  });
  const choice = (value, label, detail, extra) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'pin-mode', value, checked: value === 'random' }),
    h('span', { class: 'choice-text' }, h('b', null, label), h('span', null, detail), extra));
  const error = formError();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, icon('key'), h('span', null, 'Reset PIN'));

  const dialog = openDialog({
    eyebrow: 'Reset PIN for',
    title: user.name,
    body: [
      h('p', { class: 'lead' },
        `Use this when ${user.name} has forgotten their PIN${user.locked ? ' or is locked out' : ''}. `
        + 'Their old PIN stops working, they are signed out on every device, and a locked account is unlocked.'),
      h('fieldset', { class: 'choices' },
        h('legend', { class: 'visually-hidden' }, 'How to choose the new PIN'),
        choice('random', `Make a random ${RANDOM_PIN_DIGITS}-digit PIN`, 'You will see it on the next screen.'),
        choice('typed', 'Choose the PIN myself', 'For when they asked for a particular one.', typed)),
      error,
    ],
    footer: [
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => dialog.close() }, h('span', null, 'Cancel')),
      submit,
    ],
    onSubmit: async () => {
      showFormError(error, null);
      const ownChoice = dialog.body.querySelector('input[name="pin-mode"]:checked').value === 'typed';
      const pin = ownChoice ? typed.value.trim() : randomPin();
      if (!PIN_SHAPE.test(pin)) {
        showFormError(error, 'The PIN must be 4 to 8 digits, with nothing else in it.');
        typed.focus();
        return;
      }
      try {
        setOverview(await busyWhile(submit, () => api.patch(userPath(user.id), { new_pin: pin })));
        dialog.close();
        showNewPin(user, pin, opener);
      } catch (failure) {
        showFormError(error, failure.message);
      }
    },
  });
  // Typing a PIN means "I want to choose it": pick that option for them.
  typed.addEventListener('focus', () => {
    dialog.body.querySelector('input[value="typed"]').checked = true;
  });
}

/** Lets a locked-out participant sign in again. Resolves to whether it worked. */
export async function unlockParticipant(userId, trigger) {
  const user = findUser(userId);
  try {
    setOverview(await busyWhile(trigger, () => api.patch(userPath(userId), { unlock: true })));
    toast(`${user.name} can sign in again.`);
    return true;
  } catch (failure) {
    toast(failure.message, 'error');
    return false;
  }
}

function lossList(user) {
  const items = [`their account and sign-in (${user.email})`];
  if (user.days > 0) {
    items.push(`${plural(user.days, 'day')} of check-ins, worth ${plural(user.points - user.bonus_points, 'point')}`);
  }
  if (user.bonus_points > 0) items.push(`${plural(user.bonus_points, 'point')} credited from an uploaded tracker`);
  if (user.upload_count > 0) items.push(plural(user.upload_count, 'uploaded file'));
  return h('ul', { class: 'loss-list' }, items.map((item) => h('li', null, item)));
}

export async function confirmRemoveParticipant(userId) {
  const user = findUser(userId);
  const removed = await confirmAction({
    eyebrow: 'Remove participant',
    title: `Remove ${user.name}?`,
    body: [
      h('p', null, 'This permanently deletes:'),
      lossList(user),
      h('p', null, `${user.name} disappears from the leaderboard and would have to join again from zero. This cannot be undone.`),
    ],
    confirmLabel: `Remove ${user.name}`,
    run: async () => setOverview(await api.delete(userPath(userId))),
  });
  if (removed) toast(`${user.name} was removed.`);
}
