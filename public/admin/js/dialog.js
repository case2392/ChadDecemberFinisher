// Modal dialogs built on the native <dialog>, which traps focus and handles Escape.

import { h, icon } from './dom.js';
import { busyWhile, formError, showFormError } from './ui.js';

let nextId = 1;

/**
 * Opens a modal dialog and returns `{ element, body, close, requestClose }`; `requestClose`
 * closes it the way the close button does, asking `mayClose` first.
 *
 * - `size`: "confirm" stays a centred box on a phone; "form" and "wide" fill the phone screen.
 * - `onSubmit`: when given, the dialog is a form and footer buttons of type "submit" trigger it.
 * - `mayClose`: asked (and awaited) before the close button or Escape closes the dialog.
 * - `onClosed`: runs once the dialog has gone, however it was closed.
 */
export function openDialog({ title, eyebrow, size = 'form', body, footer, onSubmit, mayClose, onClosed }) {
  const titleId = `dialog-title-${nextId++}`;
  const requestClose = async () => {
    if (!mayClose || (await mayClose())) element.close();
  };

  const bodyNode = h('div', { class: 'dlg-body' }, body);
  const frame = h(onSubmit ? 'form' : 'div', { class: 'dlg-frame', novalidate: Boolean(onSubmit) },
    h('header', { class: 'dlg-head' },
      h('div', { class: 'dlg-heading' },
        eyebrow && h('p', { class: 'caps' }, eyebrow),
        h('h2', { class: 'dlg-title', id: titleId }, title)),
      h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Close', onClick: requestClose }, icon('x'))),
    bodyNode,
    footer && h('footer', { class: 'dlg-foot' }, footer));
  const element = h('dialog', { class: `dlg dlg-${size}`, 'aria-labelledby': titleId }, frame);

  if (onSubmit) {
    frame.addEventListener('submit', (event) => {
      event.preventDefault();
      onSubmit(event);
    });
  }
  element.addEventListener('cancel', (event) => {
    event.preventDefault();
    requestClose();
  });
  element.addEventListener('close', () => {
    element.remove();
    onClosed?.();
  });

  document.body.append(element);
  element.showModal();
  return { element, body: bodyNode, close: () => element.close(), requestClose };
}

/** Closes whatever is open, for when the session ends underneath a dialog. */
export function closeAllDialogs() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

/**
 * Asks before doing something that cannot be undone. `body` says exactly what will be
 * lost. With `typeToConfirm` the confirm button stays off until that word is typed
 * (capitals or not: the field shows it in capitals either way).
 * `run` does the work; if it throws, its message is shown and the dialog stays open.
 * Resolves true when the action ran, false when the organizer backed out.
 */
export function confirmAction({ title, eyebrow, body, confirmLabel, cancelLabel = 'Cancel', tone = 'danger', typeToConfirm, run }) {
  return new Promise((resolve) => {
    let confirmed = false;
    const error = formError();
    const confirmButton = h('button', { type: 'submit', class: `btn btn-${tone}` }, h('span', null, confirmLabel));
    const cancelButton = h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => dialog.close() }, h('span', null, cancelLabel));

    let typed = null;
    if (typeToConfirm) {
      typed = h('input', {
        id: `confirm-word-${nextId++}`, class: 'input input-confirm', type: 'text', autocomplete: 'off',
        autocapitalize: 'characters', spellcheck: 'false', placeholder: typeToConfirm,
      });
      confirmButton.disabled = true;
      typed.addEventListener('input', () => {
        confirmButton.disabled = typed.value.trim().toUpperCase() !== typeToConfirm;
      });
    }

    const dialog = openDialog({
      title,
      eyebrow,
      size: 'confirm',
      body: [
        body,
        typed && h('div', { class: 'confirm-word' },
          h('label', { for: typed.id }, 'To confirm, type ', h('b', null, typeToConfirm), ' here'),
          typed),
        error,
      ],
      footer: [cancelButton, confirmButton],
      onSubmit: async () => {
        if (confirmButton.disabled) return;
        showFormError(error, null);
        cancelButton.disabled = true;
        try {
          await busyWhile(confirmButton, run);
          confirmed = true;
          dialog.close();
        } catch (failure) {
          showFormError(error, failure.message);
        } finally {
          cancelButton.disabled = false;
        }
      },
      onClosed: () => resolve(confirmed),
    });
    (typed ?? cancelButton).focus();
  });
}
