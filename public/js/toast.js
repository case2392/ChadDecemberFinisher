// Short messages that appear above the tab bar and leave by themselves. The container
// in index.html is a polite live region, so each toast is read out once.

import { el } from './dom.js';

const PLAIN_MS = 5_000;
const WITH_ACTION_MS = 9_000;
const MAX_VISIBLE = 3;

/**
 * Shows a toast. `action` is an optional `{ label, run }` button, e.g. Undo. A `sticky`
 * toast stays until it is dismissed. Returns the function that dismisses it.
 */
export function toast(message, { error = false, action = null, sticky = false } = {}) {
  const host = document.getElementById('toasts');
  const classes = ['toast', error && 'is-error', action && 'has-action'].filter(Boolean).join(' ');
  const node = el('div', { class: classes }, el('span', { class: 'toast-text' }, message));
  const timer = sticky ? null : setTimeout(dismiss, action ? WITH_ACTION_MS : PLAIN_MS);

  function dismiss() {
    clearTimeout(timer);
    node.remove();
  }

  if (action) {
    node.append(el('button', {
      type: 'button',
      onclick: () => {
        dismiss();
        action.run();
      },
    }, action.label));
  }
  host.append(node);
  while (host.children.length > MAX_VISIBLE) host.firstElementChild.remove();
  return dismiss;
}
