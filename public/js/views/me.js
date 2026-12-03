// "My December": who you are, how you are doing, and the month at a glance. It is the
// screen a person lands on straight after joining, so with nothing logged yet it reads
// as a welcome rather than an empty report.

import { avatar, cameraBadge } from '../avatar.js';
import { buildCalendar, heatLevel } from '../calendar.js';
import { el, fill, icon } from '../dom.js';
import { refitOnResize } from '../fit.js';
import {
  EMAIL_INPUT, createField, createFormAlert, digitsOnly, isValidPin, looksLikeEmail, pinInput, showServerError, withBusyButton,
} from '../forms.js';
import {
  addDays, challengeDayLabel, dateOfInstant, formatNumber, listDates, monthName, openingParts, plural, shortDate, weekdayDate,
} from '../format.js';
import { onRemindersChange, refreshStatus } from '../reminders.js';
import { buildStartLine, fitStartLine } from '../startline.js';
import { statTiles } from '../stats.js';
import { removePhoto, store, updateAccount } from '../store.js';
import { toast } from '../toast.js';
import { createRemindersRow } from './reminders-row.js';

const GOAL_MAX_LENGTH = 140;

/** The first day that counts as "since joining": the join date, or an earlier day logged afterwards. */
function firstDayOf(me, settings) {
  const joined = dateOfInstant(me.user.joined_at, settings.timezone);
  const firstLogged = Object.keys(me.checkins).sort()[0];
  return firstLogged && firstLogged < joined ? firstLogged : joined;
}

/** An email that, when it has to wrap, wraps after the @ rather than mid-word. */
function breakableEmail(email) {
  const at = email.lastIndexOf('@');
  return at === -1 ? email : [email.slice(0, at + 1), el('wbr'), email.slice(at + 1)];
}

function missedSinceFirstCheckin(me, phase) {
  const logged = Object.keys(me.checkins).sort();
  if (logged.length === 0) return 0;
  const yesterday = addDays(phase.today, -1);
  return listDates(logged[0], yesterday).filter((date) => !me.checkins[date]).length;
}

function statusLine(me, { phase }) {
  const line = (kind, lead, rest) => el('p', { class: kind === 'nudge' ? 'status is-nudge' : 'status' },
    el('span', { class: 'status-ic', 'aria-hidden': 'true' }, icon(kind === 'nudge' ? 'arrow' : 'check')),
    el('span', {}, el('b', {}, lead), rest));
  const days = me.user.days;

  if (phase.status === 'after') {
    if (days === 0) return line('ok', 'The challenge has ended.', ' Thank you for being part of it.');
    return line('ok', 'Finished strong:', ` you logged ${plural(days, 'day')} of ${phase.total_days}.`);
  }
  if (days === 0) return line('ok', "You're in!", ' Your calendar fills in as you check in each day.');
  const missed = missedSinceFirstCheckin(me, phase);
  if (missed === 0) return line('ok', 'On track:', ' no missed days since you started.');
  return line('nudge', `${plural(missed, 'missed day')} since you started`, ' — jump back in, every day you log counts.');
}

export function createMeView({ navigate, signOut, choosePhoto, remindersSheet }) {
  const title = el('h1', { class: 'page-title' });
  const dayChip = el('span', { class: 'daychip' });
  // The identity bar is built once and kept, so a refresh never takes focus from its buttons.
  const photoButton = el('button', { class: 'avatar-btn', type: 'button', onclick: () => choosePhoto() });
  const identName = el('strong');
  const identEmail = el('span');
  const ident = el('div', { class: 'ident' },
    photoButton,
    el('div', { class: 'ident-text' }, identName, identEmail),
    el('button', { class: 'btn btn-ghost btn-compact', type: 'button', onclick: signOut }, 'Sign out'));
  const statsSlot = el('div', {});
  const calendarSlot = el('div', {});
  const detailSlot = el('div', { 'aria-live': 'polite' });
  const statusSlot = el('div', {});
  const ctaSlot = el('div', {});
  const account = buildAccount();

  const root = el('div', { class: 'view view-me' },
    el('header', { class: 'page-head' }, title, dayChip),
    ident, statsSlot, calendarSlot, detailSlot, statusSlot, ctaSlot,
    account.toggle, account.panel);

  let pickedDate = null;
  let opensLine = null;
  let identityKey = '';
  let ctaKey = '';
  const stopFitting = refitOnResize(root, () => fitStartLine(opensLine));
  const stopFollowingReminders = onRemindersChange(() => account.reminders.render());
  refreshStatus();

  // ---------------------------------------------------------------- identity and numbers

  function renderHead(state) {
    title.textContent = `My ${monthName(state.settings.start_date)}`;
    dayChip.textContent = challengeDayLabel(state);
  }

  /** The circle is the button that adds or changes the photo; a small camera says so. */
  function renderIdentity({ user }) {
    const key = JSON.stringify([user.name, user.email, user.avatar_url]);
    if (key === identityKey) return;
    identityKey = key;
    photoButton.setAttribute('aria-label', user.avatar_url ? 'Change your profile photo' : 'Add a profile photo');
    fill(photoButton, avatar(user, { 'aria-hidden': 'true' }), cameraBadge());
    identName.textContent = user.name;
    fill(identEmail, breakableEmail(user.email));
  }

  function renderStats({ user }, { phase }) {
    fill(statsSlot, statTiles(user, { showRank: phase.checkins_open }));
  }

  // ---------------------------------------------------------------- calendar

  function describeDay(date, me, state, firstDay) {
    const { phase, scoring } = state;
    const name = weekdayDate(date);
    const isToday = phase.checkins_open && date === phase.today;
    const logged = me.checkins[date];
    if (logged) {
      return {
        className: `l${heatLevel(logged.daily, scoring.daily_count)}${isToday ? ' today' : ''}`,
        label: `${name}${isToday ? ', today' : ''}: ${plural(logged.points, 'point')} logged`,
      };
    }
    if (!phase.checkins_open || date > phase.today) return { className: 'fut', label: name };
    if (isToday) return { className: 'open today', label: `${name}, today: nothing logged yet` };
    if (date >= firstDay) return { className: 'miss', label: `${name}: missed` };
    return { className: 'pre', label: `${name}: before you joined` };
  }

  function renderCalendar(me, state) {
    const { settings, phase } = state;
    const firstDay = firstDayOf(me, settings);
    const months = buildCalendar({
      startDate: settings.start_date,
      endDate: settings.end_date,
      describe: (date) => describeDay(date, me, state, firstDay),
      isPickable: (date) => phase.checkins_open && date <= phase.today,
      onPick: pickDay,
    });
    // Picking a day and every refresh redraw the grid; the day that had keyboard focus keeps it.
    const focusedDate = calendarSlot.contains(document.activeElement) ? document.activeElement.dataset.date : null;
    fill(calendarSlot, months);
    if (pickedDate) calendarSlot.querySelector(`[data-date="${pickedDate}"]`)?.classList.add('is-picked');
    if (focusedDate) calendarSlot.querySelector(`[data-date="${focusedDate}"]`)?.focus({ preventScroll: true });
  }

  /** A day that can still be edited opens in the check-in; any other shows what was logged. */
  function pickDay(date) {
    if (store.state.phase.editable_dates.includes(date)) {
      navigate(`today/${date}`);
      return;
    }
    pickedDate = pickedDate === date ? null : date;
    renderCalendar(store.me, store.state);
    renderDetail(store.me, store.state);
  }

  function loggedActivities(ids, activities) {
    const known = activities.filter((activity) => ids.includes(activity.id));
    const retired = ids.length - known.length;
    const item = (tier, text) => el('li', { class: `tier-${tier}` }, icon('check'), el('span', {}, text));
    return el('ul', {},
      known.map((activity) => item(activity.tier, activity.label)),
      retired > 0 && item('daily', `${plural(retired, 'activity', 'activities')} no longer on the list`));
  }

  function renderDetail(me, state) {
    if (!pickedDate) {
      fill(detailSlot);
      return;
    }
    const logged = me.checkins[pickedDate];
    fill(detailSlot, el('div', { class: 'daydetail' },
      el('div', { class: 'daydetail-head' },
        el('strong', {}, weekdayDate(pickedDate)),
        logged && el('span', {}, `+${formatNumber(logged.points)} pts`)),
      logged
        ? loggedActivities(logged.activities, state.activities)
        : el('p', {}, 'Nothing was logged this day, and it can no longer be filled in.')));
  }

  // ---------------------------------------------------------------- what to do next

  function renderCta(state) {
    const { phase } = state;
    // Redrawn only when what it shows changes, so a background refresh does not take focus from the button.
    const key = JSON.stringify([
      phase.checkins_open, phase.checkins_open_at, phase.timezone_label, state.settings.timezone, phase.editable_dates, phase.today,
    ]);
    if (key === ctaKey) return;
    ctaKey = key;
    opensLine = null;
    if (!phase.checkins_open) {
      opensLine = buildStartLine('Check-ins open', openingParts(state));
      fill(ctaSlot, el('div', { class: 'me-opens' }, opensLine));
      fitStartLine(opensLine);
      return;
    }
    const primary = (href, label) => el('a', { class: 'btn btn-primary me-cta', href }, el('span', {}, label), icon('arrow'));
    if (phase.editable_dates.includes(phase.today)) fill(ctaSlot, primary('#today', 'Check in for today'));
    else if (phase.editable_dates.length > 0) fill(ctaSlot, primary('#today', `Log ${shortDate(phase.editable_dates.at(-1))}`));
    else fill(ctaSlot, primary('#board', 'Final leaderboard'));
  }

  // ---------------------------------------------------------------- account settings

  function buildAccount() {
    const photoLabel = el('span', { class: 'photo-row-label', id: 'account-photo-label' }, 'Profile photo');
    const photoChange = el('button', { class: 'btn btn-ghost btn-compact', type: 'button', onclick: () => choosePhoto() });
    const photoRemove = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' }, 'Remove photo');
    const photoHint = el('p', { class: 'hint' });
    const photoAlert = createFormAlert();
    const photoRow = el('div', { class: 'photo-row', role: 'group', 'aria-labelledby': 'account-photo-label' },
      photoLabel, el('div', { class: 'photo-row-actions' }, photoChange, photoRemove), photoAlert.root, photoHint);
    const reminders = createRemindersRow({ sheet: remindersSheet });

    function renderPhoto(user) {
      const hasPhoto = user.avatar_url !== null;
      photoChange.textContent = hasPhoto ? 'Change photo' : 'Add photo';
      photoRemove.hidden = !hasPhoto;
      photoHint.textContent = hasPhoto
        ? 'Your photo shows on the leaderboard in place of your initial.'
        : 'Add one to show on the leaderboard in place of your initial.';
    }

    photoRemove.addEventListener('click', () => {
      photoAlert.clear();
      withBusyButton(photoRemove, async () => {
        try {
          await removePhoto();
          toast('Your photo is removed.');
          // The Remove button has gone with the photo; continue from the one that adds a new one.
          photoChange.focus();
        } catch (error) {
          photoAlert.show(error.message);
        }
      });
    });

    const name = createField({
      id: 'account-name', label: 'Display name', hint: 'Shown on the leaderboard.',
      input: { type: 'text', autocomplete: 'name', maxlength: 30, required: true },
    });
    const email = createField({
      id: 'account-email', label: 'Email', hint: 'Never shown publicly — only the organizer sees it.', input: EMAIL_INPUT,
    });
    const goal = createField({
      id: 'account-goal', label: 'Goal', note: '(optional)', multiline: true,
      hint: 'One line about what you are working toward. Shown on your profile.',
      input: { maxlength: GOAL_MAX_LENGTH, rows: 3 },
    });
    const goalCount = el('span', { class: 'counter', 'aria-hidden': 'true' });
    goal.root.querySelector('.hint').prepend(goalCount);
    const countGoal = () => {
      goalCount.textContent = `${[...goal.value].length}/${GOAL_MAX_LENGTH}`;
    };
    goal.control.addEventListener('input', countGoal);

    const profileAlert = createFormAlert();
    const profileSave = el('button', { class: 'btn btn-ghost', type: 'submit' }, 'Save changes');
    const profileForm = el('form', { class: 'form', novalidate: true }, name.root, email.root, goal.root, profileAlert.root, profileSave);

    const currentPin = createField({ id: 'account-current-pin', label: 'Current PIN', input: pinInput('current-password') });
    const newPin = createField({ id: 'account-new-pin', label: 'New PIN', note: '(4–8 digits)', input: pinInput('new-password') });
    const confirmPin = createField({ id: 'account-confirm-pin', label: 'Confirm new PIN', input: pinInput('new-password') });
    [currentPin, newPin, confirmPin].forEach(digitsOnly);
    const pinAlert = createFormAlert();
    const pinSave = el('button', { class: 'btn btn-ghost', type: 'submit' }, 'Change PIN');
    const pinForm = el('form', { class: 'form', novalidate: true },
      currentPin.root, el('div', { class: 'field-row' }, newPin.root, confirmPin.root), pinAlert.root, pinSave);

    const panel = el('div', { class: 'account', id: 'account-panel', hidden: true },
      photoRow, reminders.root, profileForm, el('h2', { class: 'account-sub' }, 'Change PIN'), pinForm);
    const toggle = el('button', { class: 'disclose', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'account-panel' },
      el('span', {}, 'Account settings'), icon('chev'));

    function fillFromUser(user) {
      name.value = user.name;
      email.value = user.email;
      goal.value = user.goal;
      countGoal();
    }

    toggle.addEventListener('click', () => {
      const opening = panel.hidden;
      if (opening) {
        fillFromUser(store.me.user);
        profileAlert.clear();
        pinAlert.clear();
        photoAlert.clear();
      }
      panel.hidden = !opening;
      toggle.setAttribute('aria-expanded', String(opening));
    });

    function profileChanges(user) {
      const changes = {};
      if (name.value.trim() !== user.name) changes.name = name.value.trim();
      if (email.value.trim() !== user.email) changes.email = email.value.trim();
      if (goal.value.trim() !== user.goal) changes.goal = goal.value.trim();
      return changes;
    }

    function profileIsValid() {
      const nameLength = [...name.value.trim()].length;
      if (nameLength < 2 || nameLength > 30) name.setError('Use 2 to 30 characters for your name.');
      else if (!looksLikeEmail(email.value)) email.setError("That doesn't look like an email address.");
      else return true;
      profileForm.querySelector('[aria-invalid="true"]').focus();
      return false;
    }

    profileForm.addEventListener('submit', (event) => {
      event.preventDefault();
      profileAlert.clear();
      if (!profileIsValid()) return;
      const changes = profileChanges(store.me.user);
      if (Object.keys(changes).length === 0) {
        profileAlert.show('Nothing has changed.', 'info');
        return;
      }
      withBusyButton(profileSave, async () => {
        try {
          const body = await updateAccount(changes);
          fillFromUser(body.user);
          profileAlert.show('Saved.', 'ok');
        } catch (error) {
          showServerError(error, { name, email, goal }, profileAlert);
        }
      });
    });

    function pinIsValid() {
      if (currentPin.value === '') currentPin.setError('Enter your current PIN.');
      else if (!isValidPin(newPin.value)) newPin.setError('Use 4 to 8 digits.');
      else if (confirmPin.value !== newPin.value) confirmPin.setError("The two PINs don't match.");
      else return true;
      pinForm.querySelector('[aria-invalid="true"]').focus();
      return false;
    }

    pinForm.addEventListener('submit', (event) => {
      event.preventDefault();
      pinAlert.clear();
      if (!pinIsValid()) return;
      withBusyButton(pinSave, async () => {
        try {
          await updateAccount({ current_pin: currentPin.value, new_pin: newPin.value });
          pinForm.reset();
          pinAlert.show('Your PIN has been changed. Other devices have been signed out.', 'ok');
          toast('PIN changed.');
        } catch (error) {
          showServerError(error, { current_pin: currentPin, new_pin: newPin }, pinAlert);
        }
      });
    });

    return { toggle, panel, renderPhoto, reminders };
  }

  // ---------------------------------------------------------------- lifecycle

  function update() {
    const { state, me } = store;
    if (pickedDate && state.phase.editable_dates.includes(pickedDate)) pickedDate = null;
    renderHead(state);
    renderIdentity(me);
    account.renderPhoto(me.user);
    account.reminders.render();
    renderStats(me, state);
    renderCalendar(me, state);
    renderDetail(me, state);
    fill(statusSlot, statusLine(me, state));
    renderCta(state);
  }

  function destroy() {
    stopFitting();
    stopFollowingReminders();
  }

  return { el: root, update, destroy };
}
