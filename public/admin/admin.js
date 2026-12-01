// Entry point of the organizer panel: sign-in state, the section tabs, and keeping the
// screen in step with the overview the server sends back after every change.

import { api, setSessionEndedHandler } from './js/api.js';
import { closeAllDialogs, confirmAction } from './js/dialog.js';
import { fill, h, icon } from './js/dom.js';
import { hideGate, initGate, showGate } from './js/gate.js';
import { clearOverview, getOverview, loadOverview, subscribe } from './js/store.js';
import { busyWhile, toast } from './js/ui.js';
import * as activities from './js/activities.js';
import * as danger from './js/danger.js';
import * as overview from './js/overview.js';
import * as participants from './js/participants.js';
import * as settings from './js/settings.js';
import * as trackers from './js/trackers.js';

const VIEWS = { overview, participants, trackers, activities, settings, danger };
const DEFAULT_VIEW = 'overview';
const STALE_AFTER_MS = 30_000;

const byId = (id) => document.getElementById(id);
// The title the page comes with, which is right for the gate.
const GATE_TITLE = document.title;
let signedIn = false;
let loadedAt = 0;

function currentView() {
  const name = location.hash.slice(1);
  return name in VIEWS ? name : DEFAULT_VIEW;
}

/** "Settings · Organizer · December Finisher 2026": the browser tab and the history say which section is open. */
function showTitle() {
  const { title, subtitle } = getOverview().settings;
  const section = byId(`title-${currentView()}`).textContent;
  document.title = `${section} · Organizer · ${title} ${subtitle}`.trim();
}

function showCurrentView() {
  const name = currentView();
  for (const key of Object.keys(VIEWS)) byId(`view-${key}`).hidden = key !== name;
  for (const tab of byId('tabs').querySelectorAll('.tab')) {
    if (tab.dataset.view === name) {
      tab.setAttribute('aria-current', 'page');
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else {
      tab.removeAttribute('aria-current');
    }
  }
  VIEWS[name].render(getOverview());
  showTitle();
}

function renderMasthead({ settings: challenge, users, uploads }) {
  byId('brand-title').textContent = challenge.title;
  byId('brand-subtitle').textContent = challenge.subtitle;
  byId('count-participants').textContent = users.length;
  byId('count-trackers').textContent = uploads.length;
}

function enterApp() {
  signedIn = true;
  hideGate();
  byId('boot').hidden = true;
  for (const [key, view] of Object.entries(VIEWS)) view.mount(fill(byId(`view-${key}`)));
  byId('app').hidden = false;
  renderMasthead(getOverview());
  showCurrentView();
  // The gate's button, which had the keyboard, is gone: carry on from the top of the section.
  byId('main').focus({ preventScroll: true });
}

/**
 * Back to the gate, leaving no participant data in the page behind it. With
 * `keepSettingsEdits`, what was typed under Settings and not saved comes back after the
 * next sign-in.
 */
function leaveApp(reason, { keepSettingsEdits = false } = {}) {
  signedIn = false;
  closeAllDialogs();
  settings.setAside({ keepEdits: keepSettingsEdits });
  clearOverview();
  byId('app').hidden = true;
  for (const key of Object.keys(VIEWS)) fill(byId(`view-${key}`));
  fill(byId('toasts'));
  document.title = GATE_TITLE;
  showGate(reason);
}

function showBootError(message) {
  byId('boot-status').textContent = message;
  byId('boot-retry').hidden = false;
}

/**
 * Start-up. The public state says whether this browser holds an organizer session
 * cookie at all; without one the gate is shown straight away, rather than asking for
 * the overview only to be told 401.
 */
async function boot() {
  byId('boot-status').textContent = 'Loading…';
  byId('boot-retry').hidden = true;
  try {
    const { session_hint: sessionHint, settings: publicSettings } = await api.get('/api/state');
    if (!sessionHint.organizer) {
      showGate(null, publicSettings);
      return;
    }
    await loadOverview();
    enterApp();
  } catch (error) {
    if (error.status === 401) showGate();
    else showBootError(error.message);
  }
}

async function signOut() {
  if (settings.hasUnsavedChanges()) {
    const leave = await confirmAction({
      title: 'Sign out without saving?',
      body: h('p', null, 'You changed something under Settings and have not saved it. Signing out discards those changes.'),
      confirmLabel: 'Sign out',
      cancelLabel: 'Keep editing',
      run: async () => {},
    });
    if (!leave) return;
  }
  try {
    await api.post('/api/admin/logout');
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  leaveApp('You are signed out.');
}

async function refreshNow() {
  try {
    await loadOverview();
    toast('Everything is up to date.');
  } catch (error) {
    if (signedIn) toast(error.message, 'error');
  }
}

/**
 * Coming back to the tab or opening another section after a while: quietly fetch fresh
 * numbers, unless a dialog is open. A failed background refresh leaves the last numbers
 * on screen; a 401 still returns to the gate.
 */
function refreshIfStale() {
  if (!signedIn || document.visibilityState !== 'visible') return;
  if (performance.now() - loadedAt < STALE_AFTER_MS || document.querySelector('dialog[open]')) return;
  loadOverview().catch(() => {});
}

/** Redraws the current section without taking the keyboard away from a field being typed in. */
function renderKeepingFocus(data) {
  const focused = document.activeElement;
  const selection = focused?.matches('input, textarea') ? [focused.selectionStart, focused.selectionEnd] : null;
  VIEWS[currentView()].render(data);
  if (!focused?.id || focused.isConnected) return;
  const replacement = byId(focused.id);
  replacement?.focus();
  if (selection && replacement?.matches('input, textarea')) replacement.setSelectionRange(...selection);
}

subscribe((data) => {
  loadedAt = performance.now();
  if (!signedIn) return;
  renderMasthead(data);
  renderKeepingFocus(data);
  showTitle();
});
setSessionEndedHandler(() => {
  // Nobody chose this moment: a text being typed when the 12 hours ran out must not be lost.
  if (signedIn) leaveApp('Your session has ended. Sign in again to carry on.', { keepSettingsEdits: true });
});
initGate(async () => {
  await loadOverview();
  enterApp();
});

window.addEventListener('hashchange', () => {
  if (!signedIn) return;
  showCurrentView();
  window.scrollTo(0, 0);
  refreshIfStale();
});
document.addEventListener('visibilitychange', refreshIfStale);
// Closing the tab with half-edited settings asks first; the browser words the question itself.
window.addEventListener('beforeunload', (event) => {
  if (signedIn && settings.hasUnsavedChanges()) event.preventDefault();
});
byId('sign-out').addEventListener('click', signOut);
// The sections are picked by the address's hash, so following "#main" would leave the
// section that is open. The skip link moves the keyboard and nothing else.
document.querySelector('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  byId('main').focus();
});
byId('refresh').prepend(icon('refresh'));
byId('refresh').addEventListener('click', (event) => busyWhile(event.currentTarget, refreshNow));
byId('boot-retry').addEventListener('click', boot);

boot();
