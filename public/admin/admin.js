// Entry point of the organizer panel: sign-in state, the section tabs, and keeping the
// screen in step with the overview the server sends back after every change.

import { api, setSessionEndedHandler } from './js/api.js';
import { closeAllDialogs } from './js/dialog.js';
import { fill } from './js/dom.js';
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
const STALE_AFTER_MS = 60_000;

const byId = (id) => document.getElementById(id);
let signedIn = false;
let loadedAt = 0;

function currentView() {
  const name = location.hash.slice(1);
  return name in VIEWS ? name : DEFAULT_VIEW;
}

function showCurrentView() {
  const name = currentView();
  for (const key of Object.keys(VIEWS)) byId(`view-${key}`).hidden = key !== name;
  for (const tab of byId('tabs').querySelectorAll('.tab')) {
    const active = tab.dataset.view === name;
    tab.toggleAttribute('aria-current', active);
    if (active) {
      tab.setAttribute('aria-current', 'page');
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  VIEWS[name].render(getOverview());
}

function renderMasthead({ settings: challenge, users, uploads }) {
  byId('brand-title').textContent = challenge.title;
  byId('brand-subtitle').textContent = challenge.subtitle;
  byId('count-participants').textContent = users.length;
  byId('count-trackers').textContent = uploads.length;
  document.title = `Organizer · ${challenge.title} ${challenge.subtitle}`.trim();
}

function enterApp() {
  signedIn = true;
  hideGate();
  byId('boot').hidden = true;
  for (const [key, view] of Object.entries(VIEWS)) view.mount(fill(byId(`view-${key}`)));
  byId('app').hidden = false;
  renderMasthead(getOverview());
  showCurrentView();
}

/** Back to the gate, leaving no participant data in the page behind it. */
function leaveApp(reason) {
  signedIn = false;
  closeAllDialogs();
  clearOverview();
  byId('app').hidden = true;
  for (const key of Object.keys(VIEWS)) fill(byId(`view-${key}`));
  showGate(reason);
}

function showBootError(message) {
  byId('boot-status').textContent = message;
  byId('boot-retry').hidden = false;
}

async function boot() {
  byId('boot-status').textContent = 'Loading…';
  byId('boot-retry').hidden = true;
  try {
    await loadOverview();
    enterApp();
  } catch (error) {
    if (error.status === 401) showGate();
    else showBootError(error.message);
  }
}

async function signOut() {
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

/** Coming back to the tab after a while: quietly fetch fresh numbers unless the organizer is mid-task. */
function refreshIfStale() {
  if (!signedIn || document.visibilityState !== 'visible') return;
  if (performance.now() - loadedAt < STALE_AFTER_MS) return;
  if (document.querySelector('dialog[open]') || document.activeElement?.matches('input, textarea, select')) return;
  // A failed background refresh leaves the last numbers on screen; a 401 still returns to the gate.
  loadOverview().catch(() => {});
}

subscribe((data) => {
  loadedAt = performance.now();
  if (!signedIn) return;
  renderMasthead(data);
  VIEWS[currentView()].render(data);
});
setSessionEndedHandler(() => {
  if (signedIn) leaveApp('Your session has ended. Sign in again to carry on.');
});
initGate(async () => {
  await loadOverview();
  enterApp();
});

window.addEventListener('hashchange', () => {
  if (!signedIn) return;
  showCurrentView();
  window.scrollTo(0, 0);
});
document.addEventListener('visibilitychange', refreshIfStale);
byId('sign-out').addEventListener('click', signOut);
byId('refresh').addEventListener('click', (event) => busyWhile(event.currentTarget, refreshNow));
byId('boot-retry').addEventListener('click', boot);

boot();
