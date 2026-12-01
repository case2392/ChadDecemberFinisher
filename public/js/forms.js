// Form fields with their label, hint and inline error, wired for screen readers.

import { el, icon } from './dom.js';

/**
 * Builds one labelled field. `input` holds the attributes of the <input> (or <textarea>
 * when `multiline`); `note` is the grey text after the label, `hint` the line under the field.
 */
export function createField({ id, label, note = null, hint = null, multiline = false, input = {} }) {
  const errorId = `${id}-error`;
  const hintId = hint ? `${id}-hint` : null;
  const control = el(multiline ? 'textarea' : 'input', { id, name: id, 'aria-describedby': hintId, ...input });
  const error = el('p', { class: 'field-error', id: errorId, hidden: true });
  const root = el('div', { class: 'field' },
    el('label', { for: id }, label, note && [' ', el('span', { class: 'label-note' }, note)]),
    control,
    error,
    hint && el('p', { class: 'hint', id: hintId }, hint));

  function setError(message) {
    root.classList.toggle('is-invalid', Boolean(message));
    error.hidden = !message;
    error.replaceChildren();
    if (message) {
      error.append(icon('alert'), el('span', {}, message));
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', [errorId, hintId].filter(Boolean).join(' '));
    } else {
      control.removeAttribute('aria-invalid');
      if (hintId) control.setAttribute('aria-describedby', hintId);
      else control.removeAttribute('aria-describedby');
    }
  }

  control.addEventListener('input', () => setError(null));
  return { root, control, setError, get value() { return control.value; }, set value(text) { control.value = text; } };
}

/** Attributes of an email field: the right keyboard, no auto-capitals, and a name password managers recognise. */
export const EMAIL_INPUT = {
  type: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none', spellcheck: 'false', maxlength: 120, required: true,
};

// What a password manager may suggest for a new PIN. Safari follows these rules; without
// them it offers a "strong password" of letters and hyphens, which a PIN field cannot keep.
const NEW_PIN_RULES = 'required: digit; allowed: digit; minlength: 4; maxlength: 8;';

/** Attributes of a PIN field: masked, numeric keypad, and `new-password` or `current-password` for password managers. */
export function pinInput(autocomplete) {
  return {
    type: 'password', inputmode: 'numeric', pattern: '[0-9]*', autocomplete, maxlength: 8, class: 'pin', required: true,
    passwordrules: autocomplete === 'new-password' ? NEW_PIN_RULES : null,
  };
}

/** PIN fields accept digits only, whatever the keyboard offers. */
export function digitsOnly(field) {
  field.control.addEventListener('input', () => {
    const digits = field.control.value.replace(/\D/g, '');
    if (digits !== field.control.value) field.control.value = digits;
  });
}

/** A message block for errors that belong to the whole form rather than one field. */
export function createFormAlert() {
  const root = el('div', { class: 'notice notice-error', role: 'alert', hidden: true });
  return {
    root,
    show(message, kind = 'error') {
      root.className = `notice notice-${kind}`;
      root.replaceChildren(icon(kind === 'ok' ? 'check' : 'alert'), el('span', {}, message));
      root.hidden = false;
    },
    clear() {
      root.hidden = true;
      root.replaceChildren();
    },
  };
}

/** Puts a server error next to the field it names, or in the form's alert when it names none we show. */
export function showServerError(error, fields, alert) {
  const field = fields[error.field];
  if (field) {
    field.setError(error.message);
    field.control.focus();
  } else {
    alert.show(error.message);
  }
}

/** Shows a busy state on a submit button while `task` runs, and blocks double submits. */
export async function withBusyButton(button, task) {
  if (button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  button.disabled = true;
  try {
    await task();
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_SHAPE = /^\d{4,8}$/;

export const looksLikeEmail = (value) => EMAIL_SHAPE.test(value.trim());
export const isValidPin = (value) => PIN_SHAPE.test(value);
