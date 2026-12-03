// Dialogs that act on one participant: edit details, reset the PIN, unlock, and remove.

import { api } from './api.js';
import { confirmAction, openDialog } from './dialog.js';
import { fill, h, icon } from './dom.js';
import { characterCount, plural } from './format.js';
import { findUser, getOverview, setOverview } from './store.js';
import {
  avatar, busyWhile, button, copyButton, field, formError, notice, showFieldErrors, showFormError, toast,
} from './ui.js';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_SHAPE = /^\d{4,8}$/;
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
  return problems;
}

/** Only what actually differs from the saved participant, in the shape the server expects. */
function editChanges(values, user) {
  const changes = {};
  for (const key of ['name', 'email', 'goal']) {
    if (values[key] !== user[key]) changes[key] = values[key];
  }
  return changes;
}

/**
 * The member's profile photo in the edit dialog, with the one thing the organizer can do
 * to it: take it down (members add and change their own). Asks first; afterwards the
 * block shows the initial that replaces the photo and says so, and the keyboard goes to
 * that sentence because the button it was on has gone. Null when there is no photo: the
 * dialog then says nothing about photos. `onRemoved` runs once the photo is gone.
 */
function photoBlock(user, onRemoved) {
  if (!user.avatar_url) return null;
  const remove = button('Remove photo', {
    iconName: 'trash', class: 'btn-danger-outline btn-small', id: 'edit-photo-remove',
    onClick: async () => {
      const removed = await confirmAction({
        eyebrow: 'Profile photo',
        title: `Remove ${user.name}'s profile photo?`,
        body: h('p', null, 'They can add another.'),
        confirmLabel: 'Remove photo',
        run: async () => setOverview(await api.delete(`${userPath(user.id)}/avatar`)),
      });
      if (!removed) return;
      onRemoved();
      const done = h('p', { class: 'photo-done', role: 'status', tabindex: '-1' },
        icon('check'), h('span', null, 'Photo removed. Their initial shows in its place.'));
      fill(block, avatar({ ...user, avatar_url: null }, 'avatar-lg'), done);
      done.focus();
    },
  });
  const block = h('div', { class: 'photo-block' },
    avatar(user, 'avatar-lg'),
    h('p', { class: 'photo-text' },
      h('b', null, 'Profile photo'),
      h('span', null, 'Shown on the leaderboard in place of their initial.')),
    remove);
  return block;
}

/**
 * "Notifications: on (2 devices)" or "Notifications: off": whether the member gets
 * reminders anywhere. Nothing at all while notifications are not set up for the site.
 */
function notificationsLine(user) {
  if (!getOverview().push.configured) return null;
  const on = user.push_devices > 0;
  return h('p', { class: 'push-line', id: 'edit-push-line' },
    icon(on ? 'bell' : 'bellOff'),
    h('span', null, on ? `Notifications: on (${plural(user.push_devices, 'device')})` : 'Notifications: off'));
}

/** Edit a participant's name, email and goal. */
export function openEditParticipant(userId) {
  const user = findUser(userId);

  const inputs = {
    name: h('input', { id: 'edit-name', class: 'input', type: 'text', autocomplete: 'off', value: user.name }),
    email: h('input', { id: 'edit-email', class: 'input', type: 'email', autocomplete: 'off', spellcheck: 'false', value: user.email }),
    goal: h('input', { id: 'edit-goal', class: 'input', type: 'text', autocomplete: 'off', value: user.goal }),
  };
  const error = formError();
  const save = h('button', { type: 'submit', class: 'btn btn-primary' }, h('span', null, 'Save changes'));
  // A photo removed in this dialog is already saved, so "Nothing was changed" would be wrong.
  let photoRemoved = false;

  const readValues = () => ({
    name: tidy(inputs.name.value),
    email: tidy(inputs.email.value),
    goal: tidy(inputs.goal.value),
  });

  const dialog = openDialog({
    eyebrow: 'Edit participant',
    title: user.name,
    body: [
      photoBlock(user, () => { photoRemoved = true; }),
      h('div', { class: 'form-grid' },
        field({ label: 'Name', hint: 'Shown on the leaderboard.', control: inputs.name, key: 'name' }),
        field({ label: 'Email', hint: 'What they sign in with. Only you can see it.', control: inputs.email, key: 'email' }),
        field({ label: 'Goal', note: 'optional', control: inputs.goal, key: 'goal' })),
      notificationsLine(user),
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
        if (!photoRemoved) toast('Nothing was changed.');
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
  if (user.days > 0) items.push(`${plural(user.days, 'day')} of check-ins, worth ${plural(user.points, 'point')}`);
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
