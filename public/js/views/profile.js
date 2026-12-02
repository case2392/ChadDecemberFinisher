// The profile sheet: tap anyone on the leaderboard to see their month. A native
// <dialog> gives the focus trap, Escape to close and the backdrop for free.

import { ApiError } from '../api.js';
import { avatar } from '../avatar.js';
import { buildCalendar, heatLevel } from '../calendar.js';
import { el, fill, icon } from '../dom.js';
import { dateOfInstant, plural, shortDate, weekdayDate } from '../format.js';
import { sheetBehaviour } from '../sheet.js';
import { statTiles } from '../stats.js';
import { loadProfile, store } from '../store.js';

function describeDay(date, days, state) {
  const logged = days[date];
  const name = weekdayDate(date);
  if (logged) {
    return {
      className: `l${heatLevel(logged.daily, state.scoring.daily_count)}`,
      label: `${name}: ${plural(logged.points, 'point')}`,
    };
  }
  const isAhead = !state.phase.checkins_open || date > state.phase.today;
  return { className: isAhead ? 'fut' : 'pre', label: isAhead ? name : `${name}: nothing logged` };
}

export function createProfileSheet() {
  const body = el('div', { class: 'sheet-body' });
  const dialog = el('dialog', { class: 'sheet', 'aria-label': 'Participant profile' }, body);
  let openedFor = null;
  const show = sheetBehaviour(dialog, {
    onClose() {
      // The browser hands focus back to the row that opened the sheet. If a refresh has
      // redrawn the board meanwhile that row is gone and focus is left on nothing (for a
      // moment still on the closed sheet's own button), so it goes to the person's new row.
      if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
        document.querySelector(`#leaderboard [data-user-id="${openedFor}"]`)?.focus({ preventScroll: true });
      }
      openedFor = null;
    },
  });

  function close() {
    dialog.close();
  }

  function header(title) {
    return el('div', { class: 'sheet-top' },
      el('span', { class: 'caps' }, title),
      el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x')));
  }

  /**
   * Draws one state of the sheet. Every state brings its own Close button, so in an open
   * sheet focus moves to the new one instead of being dropped together with the old.
   */
  function draw(...children) {
    fill(body, ...children);
    if (dialog.open) body.querySelector('.iconbtn').focus();
  }

  function renderLoading() {
    draw(header('Profile'),
      el('p', { class: 'sheet-loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Loading…'));
  }

  function renderError(userId, error) {
    draw(header('Profile'),
      el('p', { class: 'notice notice-error', role: 'alert' }, icon('alert'), el('span', {}, error.message)),
      el('button', { class: 'btn btn-ghost sheet-retry', type: 'button', onclick: () => open(userId) }, icon('retry'), 'Try again'));
  }

  function renderProfile({ user, days }) {
    const { state } = store;
    const isYou = store.me?.user.id === user.id;
    const joined = `Joined ${shortDate(dateOfInstant(user.joined_at, state.settings.timezone))}`;
    dialog.setAttribute('aria-label', `${user.name}'s profile`);
    draw(
      header(isYou ? 'Your profile' : 'Profile'),
      el('div', { class: 'ident' },
        avatar(user, { className: isYou ? 'avatar is-you' : 'avatar', 'aria-hidden': 'true' }),
        el('div', { class: 'ident-text' }, el('strong', {}, user.name), el('span', {}, joined))),
      user.goal && el('p', { class: 'sheet-goal' }, el('small', {}, 'Goal'), user.goal),
      statTiles(user, { showRank: state.phase.checkins_open }),
      buildCalendar({
        startDate: state.settings.start_date,
        endDate: state.settings.end_date,
        describe: (date) => describeDay(date, days, state),
      }));
  }

  async function open(userId) {
    openedFor = userId;
    renderLoading();
    show();
    try {
      const profile = await loadProfile(userId);
      if (openedFor === userId) renderProfile(profile);
    } catch (error) {
      if (openedFor !== userId) return;
      renderError(userId, error instanceof ApiError ? error : new ApiError(0, 'unknown', 'Something went wrong. Please try again.'));
    }
  }

  return { open, close };
}
