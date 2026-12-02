// Small building blocks shared by every screen of the panel.

import { fill, h, icon } from './dom.js';
import { loadOverview } from './store.js';

/** The three tiers in display order, with the words the panel uses for them. */
export const TIERS = [
  { key: 'daily', name: 'Daily', rule: 'every day' },
  { key: 'weekly', name: 'Weekly', rule: 'once per challenge week' },
  { key: 'monthly', name: 'Monthly', rule: 'once in the whole challenge' },
];

const TOAST_MS = { ok: 4500, error: 9000 };
const COPIED_MS = 2000;

/** A short message at the bottom of the screen. Errors stay longer and are announced at once. */
export function toast(message, kind = 'ok') {
  // When the session has just ended the gate explains it; a leftover "that failed" would only confuse.
  if (document.getElementById('app').hidden) return;
  const node = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    icon(kind === 'error' ? 'alert' : 'check'),
    h('span', { class: 'toast-text' }, message),
    h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Dismiss message', onClick: () => node.remove() }, icon('x')));
  document.getElementById('toasts').append(node);
  setTimeout(() => node.remove(), TOAST_MS[kind]);
}

/** Disables `button` and marks it busy while `work` runs, whatever the outcome. */
export async function busyWhile(button, work) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/** A button with an optional leading icon. `props.class` is added to "btn". */
export function button(label, { iconName, class: className = 'btn-ghost', ...props } = {}) {
  return h('button', { type: 'button', class: `btn ${className}`, ...props }, iconName && icon(iconName), h('span', null, label));
}

/** Starts a download the way a pressed link would, from a link of its own that no redraw can remove. */
function startDownload(href) {
  const link = h('a', { href, download: '', hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * A link, looking like a button, that downloads an export only the organizer may have.
 * A plain link cannot tell that the session has run out, and the browser would save the
 * server's error message as if it were the file. So a press first asks the server for
 * the overview: that refreshes the numbers, and without a session it sends the panel
 * back to the gate instead of downloading anything. `props.class` is added to "btn".
 */
export function downloadLink(label, href, { class: className, ...props }) {
  return h('a', {
    class: `btn ${className}`,
    href,
    download: '',
    ...props,
    onClick: async (event) => {
      event.preventDefault();
      try {
        await loadOverview();
      } catch (failure) {
        toast(failure.message, 'error');
        return;
      }
      startDownload(href);
    },
  }, icon('download'), h('span', null, label));
}

/**
 * A labelled form field. `control` is the input, textarea or select and must carry an
 * id. The returned node holds the hint and an initially hidden error line.
 */
export function field({ label, note, hint, control, key = control.id }) {
  const hintId = `${control.id}-hint`;
  const errorId = `${control.id}-error`;
  control.setAttribute('aria-describedby', hint ? `${hintId} ${errorId}` : errorId);
  return h('div', { class: 'field', dataset: { field: key } },
    h('label', { for: control.id }, label, note && h('span', { class: 'label-note' }, ` ${note}`)),
    control,
    hint && h('p', { class: 'hint', id: hintId }, hint),
    h('p', { class: 'field-error', id: errorId, role: 'alert', hidden: true }));
}

/** Shows `message` under the field named `key` inside `scope`, or clears it when empty. */
function setFieldError(scope, key, message) {
  const node = scope.querySelector(`[data-field="${key}"]`);
  const error = node.querySelector('.field-error');
  const control = node.querySelector('input, textarea, select');
  error.textContent = message ?? '';
  error.hidden = !message;
  if (message) control.setAttribute('aria-invalid', 'true');
  else control.removeAttribute('aria-invalid');
}

export function clearFieldErrors(scope) {
  for (const node of scope.querySelectorAll('[data-field]')) setFieldError(scope, node.dataset.field, null);
}

/** Puts every problem next to its field and moves focus to the first one. */
export function showFieldErrors(scope, errors) {
  clearFieldErrors(scope);
  const keys = Object.keys(errors);
  if (keys.length === 0) return;
  for (const key of keys) setFieldError(scope, key, errors[key]);
  const first = scope.querySelector(`[data-field="${keys[0]}"]`);
  first.querySelector('input, textarea, select').focus({ preventScroll: true });
  first.scrollIntoView({ block: 'center' });
}

/** A boxed message: `kind` is info, ok, warn or danger. */
export function notice(kind, ...children) {
  const iconName = kind === 'ok' ? 'check' : 'alert';
  return h('div', { class: `notice notice-${kind}` }, icon(iconName), h('div', { class: 'notice-body' }, children));
}

/** A general error line for a form or dialog; hidden until `showFormError` fills it. */
export function formError() {
  return h('p', { class: 'form-error', role: 'alert', hidden: true });
}

export function showFormError(node, message) {
  fill(node, message ? [icon('alert'), h('span', null, message)] : []);
  node.hidden = !message;
}

/** The first letter of a name, as the public site puts it in a member's circle. */
function initialOf(name) {
  const first = [...name.trim()][0];
  return first ? first.toUpperCase() : '?';
}

/**
 * A member's circle: their profile photo, or their initial when they have none.
 * `avatar_url` is used exactly as the server sent it. The initial is always there under
 * the photo, so a photo that cannot be loaded (one taken down since this data arrived
 * answers 404) leaves the initial showing. Decorative: the name is always written beside it.
 */
export function avatar(user, className = '') {
  const circle = h('span', { class: `avatar ${className}`.trim(), 'aria-hidden': 'true' }, initialOf(user.name));
  if (user.avatar_url) {
    // Lazy: with hundreds of rows, only the photos scrolled into view are fetched.
    circle.append(h('img', { alt: '', loading: 'lazy', src: user.avatar_url, onError: (event) => event.target.remove() }));
  }
  return circle;
}

/** The small numbered square in a tier's colour. */
export function tierBadge(tierKey, text) {
  return h('span', { class: `tier-badge tier-${tierKey}`, 'aria-hidden': 'true' }, text);
}

/** What goes inside a tier's badge: the points when every activity agrees, otherwise the tier's initial. */
export function tierBadgeText(tier, activities) {
  const values = new Set(activities.map((activity) => activity.points));
  return values.size === 1 ? String([...values][0]) : tier.name[0];
}

export function pointsLabel(points) {
  return points === 1 ? '1 pt' : `${points} pts`;
}

/**
 * A button that copies `text` to the clipboard and says so on itself for a moment.
 * Where the browser refuses, `fallbackField` (if any) is selected so it can be copied by hand.
 */
export function copyButton(label, text, fallbackField) {
  const caption = h('span', { 'aria-live': 'polite' }, label);
  const node = h('button', { type: 'button', class: 'btn btn-ghost btn-small' }, icon('copy'), caption);
  node.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      caption.textContent = 'Copied';
    } catch {
      fallbackField?.focus();
      fallbackField?.select();
      caption.textContent = fallbackField ? 'Selected: copy it by hand' : "Couldn't copy";
    }
    setTimeout(() => { caption.textContent = label; }, COPIED_MS);
  });
  return node;
}
