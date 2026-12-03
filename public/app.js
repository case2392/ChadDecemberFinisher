// December Finisher — participant app entry point: loads the challenge, routes between
// the four views by URL hash, keeps the page fresh, and owns the bits of chrome around
// the views (tab bar, announcement, connection notice) and the one-time questions.

import { createCheckinSaver } from './js/checkin-saver.js';
import { el, fill, icon } from './js/dom.js';
import { monthName, weekdayDate } from './js/format.js';
import { forgetBeforeSignOut, isStandalone, registerServiceWorker, resyncSubscription } from './js/reminders.js';
import {
  hasSignedInBefore, loadEverything, now, refreshMe, refreshState, saveCheckin, signOut, store, subscribe,
} from './js/store.js';
import { monthScope } from './js/tiers.js';
import { toast } from './js/toast.js';
import { createAuthView } from './js/views/auth.js';
import { createBoardView } from './js/views/board.js';
import { createMeView } from './js/views/me.js';
import { createPhotoPrompt } from './js/views/photo-prompt.js';
import { createPhotoSheet } from './js/views/photo.js';
import { createProfileSheet } from './js/views/profile.js';
import { createRemindersSheet } from './js/views/reminders-sheet.js';
import { createRulesView } from './js/views/rules.js';
import { createTodayView } from './js/views/today.js';

const REFRESH_EVERY_MS = 60_000;
const MIN_REFRESH_GAP_MS = 5_000;
const LONGEST_TIMER_MS = 3_600_000;
const BOUNDARY_RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];
const DISMISSED_ANNOUNCEMENT_KEY = 'df:dismissed-announcement';
const TOAST_LABEL_LENGTH = 48;

// Run as an app from the Home Screen, the page clears the status bar (see styles.css).
if (isStandalone()) document.documentElement.classList.add('is-standalone');
registerServiceWorker();

const main = document.getElementById('main');
const notices = document.getElementById('notices');
const announcementSlot = el('div', {});
const connectionSlot = el('div', {});
notices.append(announcementSlot, connectionSlot);

const profileSheet = createProfileSheet();
const photoSheet = createPhotoSheet();
/** The view on screen: `{ name, view }`. */
let current = null;
/**
 * Where to go the moment the next sign-in or sign-out comes through, as
 * `{ signedIn, hash }`, so that the change of account and of view happen in one render.
 */
let landing = null;
let lastRefreshAt = 0;

// ---------------------------------------------------------------- saving check-ins

function activityLabel(id) {
  const label = store.state.activities.find((activity) => activity.id === id)?.label;
  if (!label) return 'An activity';
  return `“${label.length > TOAST_LABEL_LENGTH ? `${label.slice(0, TOAST_LABEL_LENGTH).trimEnd()}…` : label}”`;
}

/** Tells the person why something they ticked was not counted. */
function explainIgnored(ignored) {
  for (const { id, reason, on } of ignored) {
    if (reason === 'weekly_done') {
      toast(`${activityLabel(id)} already counted on ${weekdayDate(on)}. Weekly activities count once per week.`);
    } else if (reason === 'monthly_done') {
      toast(`${activityLabel(id)} already counted on ${weekdayDate(on)}. It counts once ${monthScope(store.state.settings)}.`);
    } else {
      toast(`${activityLabel(id)} is no longer on the list, so it was not saved.`);
    }
  }
  // The list on screen was out of date; fetch the current one.
  if (ignored.some(({ reason }) => reason === 'archived' || reason === 'unknown')) refreshState();
}

let saveFailureNotice = null;

/** While a save is failing, one notice stays up: the taps are safe, and Retry is one touch away. */
function renderSaveFailure() {
  if (saver.isFailing() && !saveFailureNotice) {
    saveFailureNotice = toast("Couldn't save. Your ticks are still here and we'll keep trying.", {
      error: true,
      sticky: true,
      action: { label: 'Retry', run: () => saver.flush() },
    });
  } else if (!saver.isFailing() && saveFailureNotice) {
    saveFailureNotice();
    saveFailureNotice = null;
  }
}

const saver = createCheckinSaver({
  save: saveCheckin,
  onIgnored: (date, ignored) => explainIgnored(ignored),
  onRefused: (date, error) => {
    toast(error.message, { error: true });
    refreshState();
    if (store.me) refreshMe().catch(() => {});
  },
  onSettled: () => refreshState(),
});
saver.subscribe(renderSaveFailure);

const isSaving = () => saver.hasUnsaved() || saver.isFailing();
const photoPrompt = createPhotoPrompt({ choosePhoto: photoSheet.choose, isSaving });
const remindersSheet = createRemindersSheet({ isSaving });
/** The member the one-time questions were last considered for. */
let promptConsideredFor = null;

/**
 * A member who has just come in (back to the app, or by signing in) may be asked once
 * about reminders, and otherwise once for a photo: never both in one page load. Their
 * notification subscription, if this device has one, is sent to the server again when
 * it is due (once a day).
 */
async function considerPrompts() {
  const memberId = store.me?.user.id ?? null;
  if (memberId === promptConsideredFor) return;
  promptConsideredFor = memberId;
  if (memberId === null) {
    photoPrompt.withdraw();
    remindersSheet.withdraw();
    return;
  }
  const { push } = store.state;
  if (push?.enabled) resyncSubscription(memberId, push.public_key);
  const remindersOffered = await remindersSheet.offer();
  if (!remindersOffered && promptConsideredFor === memberId) photoPrompt.offer();
}

// ---------------------------------------------------------------- routing

const TITLES = { today: 'Today', board: 'Leaderboard', rules: 'Rules', auth: 'Join' };

function navigate(route) {
  location.hash = `#${route}`;
}

async function handleSignOut() {
  landing = { signedIn: false, hash: 'board' };
  try {
    await saver.flush();
    // While still signed in: this device stops getting the member's notifications.
    await forgetBeforeSignOut();
    await signOut();
    toast('You are signed out.');
  } catch (error) {
    landing = null;
    toast(error.message, { error: true });
  }
}

/** Where the address points: which view, which tab is lit, and any extra such as a date. */
function resolveRoute() {
  const [name, extra] = location.hash.slice(1).split('/');
  const signedIn = store.me !== null;
  if (name === 'rules') return { view: 'rules', tab: 'rules' };
  if (name === 'board') return { view: 'board', tab: 'board' };
  if (name === 'me') return signedIn ? { view: 'me', tab: 'me' } : { view: 'auth', tab: 'me', mode: 'signin' };
  if (name === 'today' || name === 'join') {
    if (signedIn) return { view: 'today', tab: 'today', extra };
    // A browser that has been signed in belongs to a member whose session ended: offer sign-in first.
    return { view: 'auth', tab: 'today', mode: name === 'join' || !hasSignedInBefore() ? 'join' : 'signin' };
  }
  return signedIn ? { view: 'today', tab: 'today' } : { view: 'board', tab: 'board' };
}

function createView(route) {
  switch (route.view) {
    case 'today': return createTodayView({ saver, openDate: route.extra });
    case 'me': return createMeView({ navigate, signOut: handleSignOut, choosePhoto: photoSheet.choose, remindersSheet });
    case 'rules': return createRulesView();
    case 'auth': return createAuthView({ mode: route.mode, landAfterSignIn: (hash) => { landing = hash ? { signedIn: true, hash } : null; } });
    default: return createBoardView({ openProfile: profileSheet.open });
  }
}

function renderChrome(route) {
  const { settings } = store.state;
  const name = [settings.title, settings.subtitle].filter(Boolean).join(' ');
  const isFrontDoor = route.view === 'board' && store.me === null;
  const viewTitle = route.view === 'me' ? `My ${monthName(settings.start_date)}` : TITLES[route.view];
  document.title = isFrontDoor ? name : `${viewTitle} · ${name}`;
  document.querySelector('[data-brand-title]').textContent = settings.title;
  document.querySelector('[data-brand-subtitle]').textContent = settings.subtitle;

  for (const tab of document.querySelectorAll('.tab')) {
    const isCurrent = tab.dataset.tab === route.tab;
    tab.classList.toggle('is-on', isCurrent);
    if (isCurrent) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

/**
 * Brings the page in line with the address and the store. `addressChanged` is true when
 * the person navigated, as opposed to fresh data arriving for the view they are on.
 */
function render({ addressChanged = false } = {}) {
  let moved = addressChanged;
  if (landing && (store.me !== null) === landing.signedIn) {
    history.replaceState(null, '', `#${landing.hash}`);
    landing = null;
    moved = true;
  }
  const route = resolveRoute();
  const isFirstRender = current === null;
  renderChrome(route);
  if (current?.name !== route.view) {
    current?.view.destroy();
    current = { name: route.view, view: createView(route) };
    fill(main, current.view.el);
    moved = true;
  } else if (moved) {
    current.view.onRoute?.(route);
  }
  current.view.update();
  if (moved && !isFirstRender) {
    window.scrollTo(0, 0);
    // Keyboard and screen-reader users continue from the top of the new view.
    main.focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------- announcement and connection notices

function dismissedAnnouncement() {
  try {
    return localStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
}

function dismissAnnouncement(text) {
  try {
    localStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, text);
  } catch {
    // Private browsing can refuse storage; the banner then simply comes back next visit.
  }
  fill(announcementSlot);
}

let shownAnnouncement = null;

function renderAnnouncement() {
  const text = store.state.settings.announcement.trim();
  const visible = text !== '' && dismissedAnnouncement() !== text ? text : '';
  if (visible === shownAnnouncement) return;
  shownAnnouncement = visible;
  fill(announcementSlot, visible && el('div', { class: 'banner', role: 'region', 'aria-label': 'Announcement' },
    icon('megaphone'),
    el('p', { class: 'banner-text' }, visible),
    el('button', {
      class: 'iconbtn',
      type: 'button',
      'aria-label': 'Dismiss announcement',
      onclick: () => {
        shownAnnouncement = '';
        dismissAnnouncement(visible);
        // The button that had focus is gone with the banner; continue from the top of the view.
        main.focus({ preventScroll: true });
      },
    }, icon('x'))));
}

function renderConnection() {
  const failed = store.refreshError !== null;
  if (failed === (connectionSlot.childElementCount > 0)) return;
  fill(connectionSlot, failed && el('div', { class: 'offline', role: 'status' },
    icon('alert'),
    el('span', {}, "Can't refresh right now. Showing the last update."),
    el('button', { class: 'linkbtn', type: 'button', onclick: () => refresh({ force: true }) }, 'Retry')));
}

// ---------------------------------------------------------------- keeping fresh

/** Reloads what is on screen: on a timer, when the tab comes back, and after going online. */
function refresh({ force = false } = {}) {
  if (document.hidden) return;
  if (!force && Date.now() - lastRefreshAt < MIN_REFRESH_GAP_MS) return;
  lastRefreshAt = Date.now();
  refreshState();
  // While a check-in is still being saved, its answer is the fresher truth about the participant.
  if (store.me && !saver.hasUnsaved()) refreshMe().catch(() => {});
}

let boundaryTimer = null;
let boundaryRetries = 0;
let watchedBoundary = null;

/** The next moment at which the page has to change by itself, as epoch milliseconds, or null. */
function nextBoundary(phase) {
  const moments = [];
  if (!phase.checkins_open) moments.push(phase.checkins_open_at);
  if (phase.status === 'before') moments.push(phase.starts_at);
  if (phase.status === 'live') moments.push(phase.ends_at);
  return moments.length > 0 ? Math.min(...moments.map((moment) => Date.parse(moment))) : null;
}

/**
 * Check-ins opening, the kickoff and the end are the moments the page must change by
 * itself: when one passes while the page is open, the state is fetched again so the
 * check-in unlocks or the ticker appears (or freezes) without a reload. If the server
 * does not report the change yet, ask again shortly.
 */
function watchPhaseBoundary() {
  clearTimeout(boundaryTimer);
  const boundary = nextBoundary(store.state.phase);
  if (boundary !== watchedBoundary) {
    watchedBoundary = boundary;
    boundaryRetries = 0;
  }
  if (boundary === null) return;
  const remaining = boundary - now();
  let wait = Math.min(remaining + 250, LONGEST_TIMER_MS);
  if (remaining <= 0) {
    wait = BOUNDARY_RETRY_MS[Math.min(boundaryRetries, BOUNDARY_RETRY_MS.length - 1)];
    boundaryRetries += 1;
  }
  boundaryTimer = setTimeout(() => {
    if (boundary - now() <= 0) refreshState();
    else watchPhaseBoundary();
  }, wait);
}

// ---------------------------------------------------------------- start-up

function onStoreChange() {
  if (store.me) saver.sync(store.me.checkins);
  else saver.reset();
  renderAnnouncement();
  renderConnection();
  watchPhaseBoundary();
  render();
  considerPrompts();
}

function showStartupError(error) {
  fill(main, el('div', { class: 'view fullstate' },
    el('p', { class: 'eyebrow' }, el('i'), 'No connection'),
    el('h1', { class: 'page-title' }, "Can't load the challenge"),
    el('p', {}, error.message),
    el('button', { class: 'btn btn-primary', type: 'button', onclick: start }, el('span', {}, 'Try again'), icon('retry'))));
}

async function start() {
  const retryButton = main.querySelector('.fullstate .btn');
  if (retryButton) {
    retryButton.disabled = true;
    retryButton.setAttribute('aria-busy', 'true');
  }
  let meError = null;
  await loadEverything().catch((error) => { meError = error; });
  if (!store.state || meError) {
    showStartupError(store.refreshError ?? meError);
    return;
  }
  subscribe(onStoreChange);
  onStoreChange();

  window.addEventListener('hashchange', () => {
    // Going back with a sheet open leaves the sheet too, instead of leaving it over the next view.
    profileSheet.close();
    photoSheet.close();
    photoPrompt.withdraw();
    remindersSheet.withdraw();
    render({ addressChanged: true });
  });
  // The address hash is the route, so "skip to content" moves focus without touching it.
  document.querySelector('.skip-link').addEventListener('click', (event) => {
    event.preventDefault();
    main.focus();
  });
  window.addEventListener('focus', () => refresh());
  window.addEventListener('online', () => {
    refresh({ force: true });
    saver.flush();
  });
  window.addEventListener('pagehide', () => saver.flush({ keepalive: true }));
  // Ticks that could not be saved yet live only in this page: ask before it is closed.
  window.addEventListener('beforeunload', (event) => {
    if (saver.isFailing()) event.preventDefault();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saver.flush({ keepalive: true });
    else refresh();
  });
  setInterval(refresh, REFRESH_EVERY_MS);
}

start();
