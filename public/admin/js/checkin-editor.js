// The check-in editor: pick any challenge day up to today for one participant and set
// what they did. Used when someone asks the organizer to log a day for them.

import { api } from './api.js';
import { confirmAction, openDialog } from './dialog.js';
import { fill, h, icon } from './dom.js';
import {
  dayOfMonth, diffDays, formatDay, formatKickoff, formatMonthName, formatNumber, listDates, weekdayOf,
} from './format.js';
import { getOverview, loadOverview } from './store.js';
import { TIERS, busyWhile, button, formError, notice, pointsLabel, showFormError, tierBadge, tierBadgeText } from './ui.js';

const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const HEAT_STEPS = 4;

/** Why the server left an activity out of a save, in words. */
function ignoredReason(entry) {
  if (entry.reason === 'weekly_done') return `already counted this week, on ${formatDay(entry.on)}`;
  if (entry.reason === 'monthly_done') return `counts once in the whole challenge and is already logged on ${formatDay(entry.on)}`;
  if (entry.reason === 'archived') return 'has been archived, so it can no longer be added';
  return 'no longer exists';
}

/** Calendar shading step (1–4) for a logged day, by how many of the daily activities were done. */
function heatLevel(day, dailyTotal) {
  if (dailyTotal === 0 || day.daily === 0) return 1;
  return Math.max(1, Math.ceil((day.daily / dailyTotal) * HEAT_STEPS));
}

function sameMembers(set, list) {
  return set.size === list.length && list.every((id) => set.has(id));
}

/**
 * Opens the editor for one participant. `initialDate` is the day to show first; by
 * default it is today (or the last day once the challenge is over).
 */
export function openCheckinEditor(userId, initialDate) {
  const { activities, phase, settings, scoring } = getOverview();
  const listed = getOverview().users.find((user) => user.id === userId);
  const activityById = new Map(activities.map((activity) => [activity.id, activity]));
  const lastOpenDay = phase.today < settings.end_date ? phase.today : settings.end_date;
  const challengeDays = listDates(settings.start_date, settings.end_date);
  const spansMonths = settings.start_date.slice(0, 7) !== settings.end_date.slice(0, 7);

  const state = {
    user: listed,
    checkins: {},
    date: initialDate ?? lastOpenDay,
    ticked: new Set(),
    outcome: null,
  };

  const nodes = {
    totals: h('dl', { class: 'mini-stats' }),
    calendar: h('div', { class: 'cal' }),
    day: h('div', { class: 'day-panel' }),
    status: h('p', { class: 'save-status', role: 'status' }),
    error: formError(),
    save: h('button', { type: 'submit', class: 'btn btn-primary' }, h('span', null, 'Save this day')),
  };

  const savedIds = () => state.checkins[state.date]?.activities ?? [];
  const isDirty = () => !sameMembers(state.ticked, savedIds());
  const weekOf = (date) => Math.floor(diffDays(date, settings.start_date) / 7);
  const tickedPoints = () => [...state.ticked].reduce((sum, id) => sum + (activityById.get(id)?.points ?? 0), 0);

  /** The other date on which a weekly or monthly activity already counts, if any. */
  function countedElsewhere(activity) {
    if (activity.tier === 'daily') return null;
    const clash = Object.entries(state.checkins).find(([date, day]) =>
      date !== state.date
      && day.activities.includes(activity.id)
      && (activity.tier === 'monthly' || weekOf(date) === weekOf(state.date)));
    return clash ? clash[0] : null;
  }

  /** Active activities of a tier, plus archived ones already saved on this day (those may stay). */
  function activitiesFor(tierKey) {
    const saved = new Set(savedIds());
    return activities.filter((activity) => activity.tier === tierKey && (!activity.archived || saved.has(activity.id)));
  }

  function renderTotals() {
    const { user } = state;
    const cell = (label, value) => h('div', null, h('dt', null, label), h('dd', null, value));
    fill(nodes.totals,
      cell('Points', formatNumber(user.points)),
      cell('Rank', `#${user.rank}`),
      cell('Days', user.days),
      cell('Streak', user.streak));
  }

  function dayButton(date, index) {
    const logged = state.checkins[date];
    const future = date > lastOpenDay;
    const classes = ['day'];
    if (future) classes.push('is-future');
    if (logged) classes.push(`heat-${heatLevel(logged, scoring.daily_count)}`);
    if (date === phase.today) classes.push('is-today');
    if (date === state.date) classes.push('is-selected');
    const showMonth = spansMonths && (index === 0 || dayOfMonth(date) === 1);
    const summary = future ? 'not reached yet' : logged ? `${pointsLabel(logged.points)} logged` : 'nothing logged';
    return h('button', {
      type: 'button', class: classes.join(' '), disabled: future,
      'aria-pressed': date === state.date ? 'true' : 'false',
      'aria-label': `${formatDay(date)}: ${summary}`,
      dataset: { date },
      onClick: () => selectDay(date),
    },
    showMonth && h('span', { class: 'day-month' }, formatMonthName(date)),
    h('b', null, dayOfMonth(date)),
    h('small', null, logged ? logged.points : ''));
  }

  function renderCalendar() {
    const leading = Array.from({ length: weekdayOf(settings.start_date) }, () => h('span', { class: 'day-gap' }));
    fill(nodes.calendar,
      h('div', { class: 'cal-grid' },
        WEEKDAY_INITIALS.map((initial) => h('span', { class: 'wd', 'aria-hidden': 'true' }, initial)),
        leading,
        challengeDays.map(dayButton)),
      h('p', { class: 'hint' }, 'The small number is the points logged that day and the dot marks today. Days after today cannot be logged yet.'));
  }

  function activityRow(activity) {
    const elsewhere = countedElsewhere(activity);
    const on = state.ticked.has(activity.id);
    if (elsewhere && !on) {
      return h('li', { class: 'act is-locked' },
        h('span', { class: 'box' }, icon('lock')),
        h('span', { class: 'act-label' }, activity.label,
          h('span', { class: 'act-note' }, `Already counted on ${formatDay(elsewhere)}`)),
        button('Go to that day', { class: 'btn-quiet', onClick: () => selectDay(elsewhere) }));
    }
    const row = h('button', {
      type: 'button', class: `act${on ? ' is-on' : ''}`, 'aria-pressed': on ? 'true' : 'false',
      dataset: { activityId: activity.id },
      onClick: () => toggle(activity.id, row),
    },
    h('span', { class: 'box' }, icon('check')),
    h('span', { class: 'act-label' }, activity.label,
      activity.archived && h('span', { class: 'act-note' }, 'Archived: if you untick it, it cannot be added back.')),
    h('span', { class: 'act-pts' }, `+${activity.points}`));
    return h('li', null, row);
  }

  function tierSection(tier) {
    const tierActivities = activitiesFor(tier.key);
    if (tierActivities.length === 0) return null;
    return h('section', { class: `tier tier-${tier.key}`, dataset: { tier: tier.key } },
      h('div', { class: 'tier-head' },
        tierBadge(tier.key, tierBadgeText(tier, tierActivities)),
        h('h4', null, tier.name),
        h('span', { class: 'tier-rule' }, tier.rule),
        h('span', { class: 'tier-tally' })),
      h('ul', { class: 'acts' }, tierActivities.map(activityRow)));
  }

  function renderDay() {
    const dayNumber = diffDays(state.date, settings.start_date) + 1;
    const hasDaily = activitiesFor('daily').length > 0;
    fill(nodes.day,
      h('div', { class: 'day-head' },
        h('div', null,
          h('p', { class: 'caps' }, `Day ${dayNumber} · Week ${weekOf(state.date) + 1}`),
          h('h3', { class: 'day-title' }, formatDay(state.date))),
        h('p', { class: 'day-points' }, h('b'), h('span', null, 'pts this day'))),
      outcomeNotice(),
      TIERS.map(tierSection),
      h('div', { class: 'day-tools' },
        hasDaily && button('Tick all daily', { iconName: 'check', class: 'btn-quiet', onClick: tickAllDaily }),
        button('Clear this day', { iconName: 'x', class: 'btn-quiet', onClick: clearDay })));
    renderDaySummary();
  }

  /** The parts of the day panel that change with every tick: points, tallies and the save state. */
  function renderDaySummary() {
    nodes.day.querySelector('.day-points b').textContent = `+${tickedPoints()}`;
    for (const section of nodes.day.querySelectorAll('.tier')) {
      const tierActivities = activitiesFor(section.dataset.tier);
      const done = tierActivities.filter((activity) => state.ticked.has(activity.id)).length;
      fill(section.querySelector('.tier-tally'), h('b', null, done), `/${tierActivities.length}`);
    }
    const dirty = isDirty();
    const justSaved = !dirty && state.outcome?.date === state.date;
    nodes.save.disabled = !dirty;
    nodes.status.textContent = dirty ? 'Not saved yet' : justSaved ? 'Saved' : '';
    nodes.status.classList.toggle('is-dirty', dirty);
    nodes.status.classList.toggle('is-saved', justSaved);
  }

  function outcomeNotice() {
    if (!state.outcome || state.outcome.date !== state.date) return null;
    const { ignored, points } = state.outcome;
    if (ignored.length === 0) {
      return notice('ok', h('p', null, `Saved for ${state.user.name}: ${formatDay(state.date)} now counts ${pointsLabel(points)}.`));
    }
    return notice('warn',
      h('p', null, h('b', null, `Saved, but ${ignored.length === 1 ? 'one activity was' : `${ignored.length} activities were`} not counted:`)),
      h('ul', { class: 'ignored' }, ignored.map((entry) => h('li', null,
        h('b', null, activityById.get(entry.id)?.label ?? `Activity ${entry.id}`), ` ${ignoredReason(entry)}.`))),
      h('p', null, `${formatDay(state.date)} counts ${pointsLabel(points)}.`));
  }

  function toggle(id, row) {
    if (state.ticked.has(id)) state.ticked.delete(id);
    else state.ticked.add(id);
    const on = state.ticked.has(id);
    row.classList.toggle('is-on', on);
    row.setAttribute('aria-pressed', on ? 'true' : 'false');
    renderDaySummary();
  }

  function tickAllDaily() {
    for (const activity of activitiesFor('daily')) state.ticked.add(activity.id);
    renderDay();
  }

  function clearDay() {
    state.ticked.clear();
    renderDay();
  }

  function showDay(date) {
    state.date = date;
    state.ticked = new Set(savedIds());
    showFormError(nodes.error, null);
    renderCalendar();
    renderDay();
  }

  async function mayDiscard() {
    if (!isDirty()) return true;
    return confirmAction({
      title: 'Discard your changes?',
      body: h('p', null, `You changed ${formatDay(state.date)} for ${state.user.name} but have not saved it.`),
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      run: async () => {},
    });
  }

  async function selectDay(date) {
    if (date === state.date || !(await mayDiscard())) return;
    showDay(date);
    nodes.calendar.querySelector('.day.is-selected')?.focus();
  }

  async function save() {
    showFormError(nodes.error, null);
    const date = state.date;
    try {
      const result = await busyWhile(nodes.save, () =>
        api.put(`/api/admin/users/${userId}/checkins/${date}`, { activities: [...state.ticked] }));
      state.user = result.user;
      state.checkins = result.checkins;
      state.outcome = { date, ignored: result.saved.ignored, points: result.saved.points };
      renderTotals();
      showDay(date);
      // The outcome sits above the list, which may be scrolled out of sight after ticking the last rows.
      nodes.day.querySelector('.notice').scrollIntoView({ block: 'center' });
      // The table behind this dialog shows ranks and totals too; bring it up to date.
      loadOverview().catch(() => {});
    } catch (failure) {
      showFormError(nodes.error, failure.message);
      renderDaySummary();
    }
  }

  const dialog = openDialog({
    eyebrow: 'Check-ins for',
    title: listed.name,
    size: 'wide',
    body: h('p', { class: 'loading' }, 'Loading check-ins…'),
    footer: [
      nodes.status,
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => dialog.requestClose() }, h('span', null, 'Close')),
      nodes.save,
    ],
    onSubmit: save,
    mayClose: mayDiscard,
  });
  nodes.save.disabled = true;

  if (phase.status === 'before') {
    fill(dialog.body, notice('info',
      h('p', null, h('b', null, 'Nothing can be logged yet.')),
      h('p', null, `Check-ins open ${formatKickoff(phase, settings)}. Until then this goes for you as well as for participants.`)));
    return;
  }

  api.get(`/api/admin/users/${userId}/checkins`).then((result) => {
    state.user = result.user;
    state.checkins = result.checkins;
    // An initial date outside the challenge (or still ahead) falls back to the latest day that can be edited.
    if (!challengeDays.includes(state.date) || state.date > lastOpenDay) state.date = lastOpenDay;
    fill(dialog.body,
      nodes.totals,
      h('div', { class: 'editor' }, nodes.calendar, h('div', { class: 'editor-day' }, nodes.day, nodes.error)));
    renderTotals();
    showDay(state.date);
  }).catch((failure) => {
    fill(dialog.body, notice('danger', h('p', null, failure.message)));
  });
}
