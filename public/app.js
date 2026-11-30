// December Finisher — participant app entry point: loads the challenge, routes between
// the four views by URL hash, keeps the page fresh, and owns the bits of chrome around
// the views (tab bar, announcement, connection notice).

import { createCheckinSaver } from './js/checkin-saver.js';
import { el, fill, icon } from './js/dom.js';
import { monthName, weekdayDate } from './js/format.js';
import { loadMe, now, refreshMe, refreshState, saveCheckin, signOut, store, subscribe } from './js/store.js';
import { monthScope } from './js/tiers.js';
import { toast } from './js/toast.js';
import { createAuthView } from './js/views/auth.js';
import { createBoardView } from './js/views/board.js';
import { createMeView } from './js/views/me.js';
import { createProfileSheet } from './js/views/profile.js';
import { createRulesView } from './js/views/rules.js';
import { createTodayView } from './js/views/today.js';

const REFRESH_EVERY_MS = 60_000;
const MIN_REFRESH_GAP_MS = 5_000;
const LONGEST_TIMER_MS = 3_600_000;
const BOUNDARY_RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];
const DISMISSED_ANNOUNCEMENT_KEY = 'df:dismissed-announcement';
const TOAST_LABEL_LENGTH = 48;

const main = document.getElementById('main');
const notices = document.getElementById('notices');
const announcementSlot = el('div', {});
const connectionSlot = el('div', {});
notices.append(announcementSlot, connectionSlot);

const profileSheet = createProfileSheet();
let current = null;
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

// ---------------------------------------------------------------- routing

const TITLES = { today: 'Today', board: 'Leaderboard', rules: 'Rules', auth: 'Join' };

function navigate(route) {
  location.hash = `#${route}`;
}

async function handleSignOut() {
  try {
    await saver.flush();
    await signOut();
    toast('You are signed out.');
    navigate('board');
  } catch (error) {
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
    return signedIn ? { view: 'today', tab: 'today', extra } : { view: 'auth', tab: 'today', mode: 'join' };
  }
  return signedIn ? { view: 'today', tab: 'today' } : { view: 'board', tab: 'board' };
}

function createView(route) {
  switch (route.view) {
    case 'today': return createTodayView({ saver, openDate: route.extra });
    case 'me': return createMeView({ navigate, signOut: handleSignOut });
    case 'rules': return createRulesView();
    case 'auth': return createAuthView({ mode: route.mode, landAfterSignIn: (target) => { landing = target; } });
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

function render({ routeChanged = false } = {}) {
  // A join or sign-in that just succeeded goes to its landing view in the same pass.
  if (landing && store.me) {
    if (location.hash !== `#${landing}`) history.replaceState(null, '', `#${landing}`);
    landing = null;
    routeChanged = true;
  }
  const route = resolveRoute();
  const key = `${route.view}:${route.mode ?? ''}:${route.extra ?? ''}`;
  renderChrome(route);
  if (!current || current.key !== key) {
    current?.view.destroy();
    current = { key, view: createView(route) };
    fill(main, current.view.el);
    routeChanged = true;
  }
  current.view.update();
  if (routeChanged) {
    window.scrollTo(0, 0);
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

/**
 * The kickoff and the end are the two moments the page must change by itself: when one
 * passes while the page is open, the state is fetched again so the ticker appears (or
 * freezes) without a reload. If the server still reports the old phase, ask again shortly.
 */
function watchPhaseBoundary() {
  clearTimeout(boundaryTimer);
  const { phase } = store.state;
  const boundary = phase.status === 'before' ? phase.starts_at : phase.status === 'live' ? phase.ends_at : null;
  if (boundary !== watchedBoundary) {
    watchedBoundary = boundary;
    boundaryRetries = 0;
  }
  if (!boundary) return;
  const remaining = Date.parse(boundary) - now();
  let wait = Math.min(remaining + 250, LONGEST_TIMER_MS);
  if (remaining <= 0) {
    wait = BOUNDARY_RETRY_MS[Math.min(boundaryRetries, BOUNDARY_RETRY_MS.length - 1)];
    boundaryRetries += 1;
  }
  boundaryTimer = setTimeout(() => {
    if (Date.parse(boundary) - now() <= 0) refreshState();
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
  await Promise.all([refreshState(), loadMe().catch((error) => { meError = error; })]);
  if (!store.state || meError) {
    showStartupError(store.refreshError ?? meError);
    return;
  }
  subscribe(onStoreChange);
  onStoreChange();

  window.addEventListener('hashchange', () => render({ routeChanged: true }));
  window.addEventListener('focus', () => refresh());
  window.addEventListener('online', () => {
    refresh({ force: true });
    saver.flush();
  });
  window.addEventListener('pagehide', () => saver.flush({ keepalive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saver.flush({ keepalive: true });
    else refresh();
  });
  setInterval(refresh, REFRESH_EVERY_MS);
}

start();
