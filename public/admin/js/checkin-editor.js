// The check-in editor: pick any challenge day up to today for one participant and set
// what they did. Used when someone asks the organizer to log a day for them.

import { api } from './api.js';
import { confirmAction, openDialog } from './dialog.js';
import { fill, h, icon } from './dom.js';
import {
  dayOfMonth, diffDays, formatCheckinOpening, formatDay, formatMonthName, formatNumber, listDates, weekdayOf,
} from './format.js';
import { findUser, getOverview, loadOverview, overviewIsStale } from './store.js';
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

class CheckinEditor {
  constructor(user, initialDate) {
    this.user = user;
    this.initialDate = initialDate;
    this.checkins = {};
    this.ticked = new Set();
    this.outcome = null;

    this.nodes = {
      totals: h('dl', { class: 'mini-stats' }),
      calendar: h('div', { class: 'cal' }),
      day: h('div', { class: 'day-panel' }),
      status: h('p', { class: 'save-status', role: 'status' }),
      error: formError(),
      save: h('button', { type: 'submit', class: 'btn btn-primary', disabled: true }, h('span', null, 'Save this day')),
    };
    this.dialog = openDialog({
      eyebrow: 'Check-ins for',
      title: user.name,
      size: 'wide',
      body: h('p', { class: 'loading' }, 'Loading check-ins…'),
      footer: [
        this.nodes.status,
        h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => this.dialog.requestClose() }, h('span', null, 'Close')),
        this.nodes.save,
      ],
      onSubmit: () => this.save(),
      mayClose: () => this.mayDiscard(),
    });
  }

  /** Takes the activities, the calendar and what "today" is from an overview, and settles the day to show. */
  adopt({ activities, phase, settings, scoring }) {
    Object.assign(this, { activities, phase, settings, scoring });
    this.activityById = new Map(activities.map((activity) => [activity.id, activity]));
    this.challengeDays = listDates(settings.start_date, settings.end_date);
    this.lastOpenDay = phase.today < settings.end_date ? phase.today : settings.end_date;
    this.spansMonths = settings.start_date.slice(0, 7) !== settings.end_date.slice(0, 7);
    // A requested day outside the challenge, or still ahead, falls back to the latest day that can be edited.
    const wanted = this.initialDate;
    this.date = this.challengeDays.includes(wanted) && wanted <= this.lastOpenDay ? wanted : this.lastOpenDay;
  }

  async load() {
    try {
      // What "today" is, and whether check-ins have opened, comes from the overview. One that
      // has been on screen for a while is asked for again first: a panel left open overnight
      // still believes it is yesterday, and "today" would be logged on the wrong day.
      this.adopt(overviewIsStale() ? await loadOverview() : getOverview());
      if (!this.phase.checkins_open) {
        fill(this.dialog.body, notice('info',
          h('p', null, h('b', null, 'Nothing can be logged yet.')),
          h('p', null, `Check-ins open ${formatCheckinOpening(this.phase, this.settings)}. Until then this goes for you as well as for participants.`)));
        return;
      }
      const { user, checkins } = await api.get(`/api/admin/users/${this.user.id}/checkins`);
      Object.assign(this, { user, checkins });
    } catch (failure) {
      fill(this.dialog.body, notice('danger', h('p', null, failure.message)));
      return;
    }
    fill(this.dialog.body,
      this.nodes.totals,
      h('div', { class: 'editor' }, this.nodes.calendar, h('div', { class: 'editor-day' }, this.nodes.day, this.nodes.error)));
    this.renderTotals();
    this.showDay(this.date);
  }

  get savedIds() {
    return this.checkins[this.date]?.activities ?? [];
  }

  get isDirty() {
    return !sameMembers(this.ticked, this.savedIds);
  }

  weekOf(date) {
    return Math.floor(diffDays(date, this.settings.start_date) / 7);
  }

  /** The other date on which a weekly or monthly activity already counts, if any. */
  countedElsewhere(activity) {
    if (activity.tier === 'daily') return null;
    const clash = Object.entries(this.checkins).find(([date, day]) =>
      date !== this.date
      && day.activities.includes(activity.id)
      && (activity.tier === 'monthly' || this.weekOf(date) === this.weekOf(this.date)));
    return clash ? clash[0] : null;
  }

  /** Active activities of a tier, plus archived ones already saved on this day (those may stay). */
  activitiesFor(tierKey) {
    const saved = new Set(this.savedIds);
    return this.activities.filter((activity) => activity.tier === tierKey && (!activity.archived || saved.has(activity.id)));
  }

  renderTotals() {
    const cell = (label, value) => h('div', null, h('dt', null, label), h('dd', null, value));
    fill(this.nodes.totals,
      cell('Points', formatNumber(this.user.points)),
      cell('Rank', `#${this.user.rank}`),
      cell('Days', this.user.days),
      cell('Streak', this.user.streak));
  }

  dayButton(date, index) {
    const logged = this.checkins[date];
    const future = date > this.lastOpenDay;
    const classes = ['day'];
    if (future) classes.push('is-future');
    if (logged) classes.push(`heat-${heatLevel(logged, this.scoring.daily_count)}`);
    if (date === this.phase.today) classes.push('is-today');
    if (date === this.date) classes.push('is-selected');
    const showMonth = this.spansMonths && (index === 0 || dayOfMonth(date) === 1);
    const summary = future ? 'not reached yet' : logged ? `${pointsLabel(logged.points)} logged` : 'nothing logged';
    return h('button', {
      type: 'button', class: classes.join(' '), disabled: future,
      'aria-pressed': date === this.date ? 'true' : 'false',
      'aria-label': `${formatDay(date)}: ${summary}`,
      dataset: { date },
      onClick: () => this.selectDay(date),
    },
    showMonth && h('span', { class: 'day-month' }, formatMonthName(date)),
    h('b', null, dayOfMonth(date)),
    h('small', null, logged ? logged.points : ''));
  }

  renderCalendar() {
    const leadingGaps = Array.from({ length: weekdayOf(this.settings.start_date) }, () => h('span'));
    fill(this.nodes.calendar,
      h('div', { class: 'cal-grid' },
        WEEKDAY_INITIALS.map((initial) => h('span', { class: 'wd', 'aria-hidden': 'true' }, initial)),
        leadingGaps,
        this.challengeDays.map((date, index) => this.dayButton(date, index))),
      h('p', { class: 'hint' }, 'The small number is the points logged that day and the dot marks today. Days after today cannot be logged yet.'));
  }

  activityRow(activity) {
    const elsewhere = this.countedElsewhere(activity);
    const on = this.ticked.has(activity.id);
    if (elsewhere && !on) {
      return h('li', { class: 'act is-locked' },
        h('span', { class: 'box' }, icon('lock')),
        h('span', { class: 'act-label' }, activity.label,
          h('span', { class: 'act-note' }, `Already counted on ${formatDay(elsewhere)}`)),
        button('Go to that day', { class: 'btn-quiet', onClick: () => this.selectDay(elsewhere) }));
    }
    const row = h('button', {
      type: 'button', class: `act${on ? ' is-on' : ''}`, 'aria-pressed': on ? 'true' : 'false',
      dataset: { activityId: activity.id },
      onClick: () => this.toggle(activity.id, row),
    },
    h('span', { class: 'box' }, icon('check')),
    h('span', { class: 'act-label' }, activity.label,
      activity.archived && h('span', { class: 'act-note' }, 'Archived: if you untick it, it cannot be added back.')),
    h('span', { class: 'act-pts' }, `+${activity.points}`));
    return h('li', null, row);
  }

  tierSection(tier) {
    const tierActivities = this.activitiesFor(tier.key);
    if (tierActivities.length === 0) return null;
    return h('section', { class: `tier tier-${tier.key}`, dataset: { tier: tier.key } },
      h('div', { class: 'tier-head' },
        tierBadge(tier.key, tierBadgeText(tier, tierActivities)),
        h('h4', null, tier.name),
        h('span', { class: 'tier-rule' }, tier.rule),
        h('span', { class: 'tier-tally' })),
      h('ul', { class: 'acts' }, tierActivities.map((activity) => this.activityRow(activity))));
  }

  /** What the last save did, shown above the list of the day it was for. */
  outcomeNotice() {
    if (this.outcome?.date !== this.date) return null;
    const day = formatDay(this.date);
    if (this.outcome.changedElsewhere) {
      return notice('warn',
        h('p', null, h('b', null, `Not saved: ${day} was changed while you had it open.`)),
        h('p', null, `Most likely ${this.user.name} has just logged it. Below is what is saved now. If your change is still needed, make it again and save.`));
    }
    const { ignored, points } = this.outcome;
    if (ignored.length === 0) {
      return notice('ok', h('p', null, `Saved for ${this.user.name}: ${day} now counts ${pointsLabel(points)}.`));
    }
    return notice('warn',
      h('p', null, h('b', null, `Saved, but ${ignored.length === 1 ? 'one activity was' : `${ignored.length} activities were`} not counted:`)),
      h('ul', { class: 'ignored' }, ignored.map((entry) => h('li', null,
        h('b', null, this.activityById.get(entry.id)?.label ?? `Activity ${entry.id}`), ` ${ignoredReason(entry)}.`))),
      h('p', null, `${day} counts ${pointsLabel(points)}.`));
  }

  renderDay() {
    const dayNumber = diffDays(this.date, this.settings.start_date) + 1;
    const hasDaily = this.activitiesFor('daily').length > 0;
    fill(this.nodes.day,
      h('div', { class: 'day-head' },
        h('div', null,
          h('p', { class: 'caps' }, `Day ${dayNumber} · Week ${this.weekOf(this.date) + 1}`),
          h('h3', { class: 'day-title' }, formatDay(this.date))),
        h('p', { class: 'day-points' }, h('b'), h('span', null, 'pts this day'))),
      this.outcomeNotice(),
      TIERS.map((tier) => this.tierSection(tier)),
      h('div', { class: 'day-tools' },
        hasDaily && button('Tick all daily', {
          iconName: 'check', class: 'btn-quiet', dataset: { tool: 'tick-all' }, onClick: () => this.tickAllDaily(),
        }),
        button('Clear this day', { iconName: 'x', class: 'btn-quiet', dataset: { tool: 'clear' }, onClick: () => this.clearDay() })));
    this.renderDaySummary();
  }

  /** Redraws the day after one of the two shortcuts and puts the keyboard back on it: the redraw replaced the button. */
  renderDayKeepingTool(tool) {
    this.renderDay();
    this.nodes.day.querySelector(`[data-tool="${tool}"]`).focus();
  }

  /** The parts of the day panel that change with every tick: points, tallies and the save state. */
  renderDaySummary() {
    const points = [...this.ticked].reduce((sum, id) => sum + (this.activityById.get(id)?.points ?? 0), 0);
    this.nodes.day.querySelector('.day-points b').textContent = `+${points}`;
    for (const section of this.nodes.day.querySelectorAll('.tier')) {
      const tierActivities = this.activitiesFor(section.dataset.tier);
      const done = tierActivities.filter((activity) => this.ticked.has(activity.id)).length;
      fill(section.querySelector('.tier-tally'), h('b', null, done), `/${tierActivities.length}`);
    }
    const dirty = this.isDirty;
    // What the last save came to, for as long as this day still shows it untouched.
    const outcome = !dirty && this.outcome?.date === this.date ? this.outcome : null;
    const heldBack = Boolean(outcome?.changedElsewhere);
    const justSaved = Boolean(outcome) && !heldBack;
    this.nodes.save.disabled = !dirty;
    this.nodes.status.textContent = dirty ? 'Not saved yet' : justSaved ? 'Saved' : heldBack ? 'Not saved' : '';
    this.nodes.status.classList.toggle('is-dirty', dirty || heldBack);
    this.nodes.status.classList.toggle('is-saved', justSaved);
  }

  /** Ticking only touches the row itself, so the keyboard stays where it is. */
  toggle(id, row) {
    if (this.ticked.has(id)) this.ticked.delete(id);
    else this.ticked.add(id);
    const on = this.ticked.has(id);
    row.classList.toggle('is-on', on);
    row.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.renderDaySummary();
  }

  tickAllDaily() {
    for (const activity of this.activitiesFor('daily')) this.ticked.add(activity.id);
    this.renderDayKeepingTool('tick-all');
  }

  clearDay() {
    this.ticked.clear();
    this.renderDayKeepingTool('clear');
  }

  showDay(date) {
    this.date = date;
    this.ticked = new Set(this.savedIds);
    showFormError(this.nodes.error, null);
    this.renderCalendar();
    this.renderDay();
  }

  async mayDiscard() {
    if (!this.isDirty) return true;
    return confirmAction({
      title: 'Discard your changes?',
      body: h('p', null, `You changed ${formatDay(this.date)} for ${this.user.name} but have not saved it.`),
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      run: async () => {},
    });
  }

  async selectDay(date) {
    if (date === this.date || !(await this.mayDiscard())) return;
    this.showDay(date);
    this.nodes.calendar.querySelector('.day.is-selected').focus();
  }

  async save() {
    showFormError(this.nodes.error, null);
    const date = this.date;
    const path = `/api/admin/users/${this.user.id}/checkins`;
    let result;
    try {
      result = await busyWhile(this.nodes.save, async () => {
        // A save replaces the whole day. If the participant logged it themselves after this
        // editor loaded it, that would wipe out their entries, so look before saving.
        const latest = await api.get(path);
        const savedNow = latest.checkins[date]?.activities ?? [];
        if (!sameMembers(new Set(this.savedIds), savedNow)) return { ...latest, changedElsewhere: true };
        return api.put(`${path}/${date}`, { activities: [...this.ticked] });
      });
    } catch (failure) {
      showFormError(this.nodes.error, failure.message);
      this.renderDaySummary();
      return;
    }
    this.user = result.user;
    this.checkins = result.checkins;
    this.outcome = result.changedElsewhere
      ? { date, changedElsewhere: true }
      : { date, ignored: result.saved.ignored, points: result.saved.points };
    this.renderTotals();
    this.showDay(date);
    // The outcome sits above the list, which may be scrolled out of sight after ticking the last rows.
    this.nodes.day.querySelector('.notice').scrollIntoView({ block: 'center' });
    // The table behind this dialog shows ranks and totals too; bring it up to date.
    loadOverview().catch(() => {});
  }
}

/**
 * Opens the editor for one participant. `initialDate` is the day to show first; by
 * default it is today (or the last day once the challenge is over).
 */
export function openCheckinEditor(userId, initialDate) {
  new CheckinEditor(findUser(userId), initialDate).load();
}
