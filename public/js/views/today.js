// The daily check-in. Someone opens this late in the evening and wants to tick a
// handful of rows with one thumb and know it saved: taps show instantly, rows never
// move when they toggle, and every change is saved in the background by the saver.

import { el, fill, icon, svgEl } from '../dom.js';
import { fitText, refitOnResize } from '../fit.js';
import {
  addDays, dateRange, diffDays, formatNumber, longDate, openingParts, plural, relativeDay, shortDate, weekdayDate, weekdayName,
} from '../format.js';
import { buildStartLine, fitStartLine } from '../startline.js';
import { statTiles } from '../stats.js';
import { store } from '../store.js';
import {
  TIER_KEYS, badgeText, groupByTier, hasMixedPoints, monthScope, monthlyTierNames, pointsEach, weekIndexOf,
} from '../tiers.js';
import { toast } from '../toast.js';

const RING_RADIUS = 52;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const CELEBRATION_MS = 2300;
const CONFETTI_PIECES = 14;
const STANDING_NOTE = 'This challenge is for everyone. Adapt any activity to your ability.';
const DATE_TITLE_SIZE = { minSize: 30, maxSize: 51 };
/** Someone who tapped this recently is in the middle of logging a day. */
const MID_ENTRY_MS = 120_000;

function ringGap(segments) {
  if (segments <= 1) return 0;
  if (segments <= 12) return 4;
  return segments <= 20 ? 3 : 2;
}

/** The dash pattern that lights the first `done` of `segments` equal arcs. */
function ringDashes(done, segments) {
  if (segments === 0 || done === 0) return `0 ${RING_LENGTH}`;
  const gap = ringGap(segments);
  const dash = RING_LENGTH / segments - gap;
  const lit = Array.from({ length: done }, () => `${dash} ${gap}`).join(' ');
  return `${lit} 0 ${RING_LENGTH}`;
}

function buildRing(segments) {
  const gap = ringGap(segments);
  const dash = segments > 0 ? RING_LENGTH / segments - gap : RING_LENGTH;
  const circle = (className) => svgEl('circle', { class: className, cx: 60, cy: 60, r: RING_RADIUS, 'stroke-dashoffset': -gap / 2 });
  const track = circle('ring-track');
  track.setAttribute('stroke-dasharray', `${dash} ${gap}`);
  const done = circle('ring-done');
  const group = svgEl('g', { transform: 'rotate(-90 60 60)', fill: 'none', 'stroke-width': 11 });
  group.append(track, done);
  const svg = svgEl('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' });
  svg.append(group);

  const count = el('b', {});
  const root = el('div', { class: 'ring', role: 'img' }, svg, el('div', { class: 'ring-label' }, count, el('span', {}, 'Daily')));
  return {
    root,
    set(doneCount) {
      done.setAttribute('stroke-dasharray', ringDashes(doneCount, segments));
      fill(count, String(doneCount), el('small', {}, `/${segments}`));
      root.classList.toggle('is-full', segments > 0 && doneCount === segments);
      root.setAttribute('aria-label', `${doneCount} of ${segments} daily activities done`);
    },
  };
}

function tierHeading(tier, date, state) {
  const { phase, settings } = state;
  if (tier === 'daily') return 'Daily';
  if (tier === 'monthly') return monthlyTierNames(settings).heading;
  const week = phase.weeks[weekIndexOf(date, settings.start_date)];
  return week && week.index !== phase.week_index ? `Week of ${dateRange(week.start, week.end)}` : 'This week';
}

function tierRule(tier, activities, settings) {
  const each = pointsEach(activities);
  if (tier === 'weekly') return `${each}, once per week`;
  if (tier === 'monthly') return `${each}, once ${monthScope(settings)}`;
  return each;
}

function tierBadge(activities) {
  const text = badgeText(activities);
  return el('span', { class: text.length > 2 ? 'tier-badge is-wide' : 'tier-badge', 'aria-hidden': 'true' }, text);
}

export function createTodayView({ saver, openDate }) {
  const root = el('div', { class: 'view view-today' });
  let selectedDate = openDate ?? null;
  let structureKey = '';
  let parts = null;
  let statusKey = '';
  let celebration = null;
  let seenToday = null;
  let lastTapAt = 0;
  let opensLine = null;
  const savedThisVisit = new Set();

  // ---------------------------------------------------------------- reading the data

  const serverIds = (date) => store.me.checkins[date]?.activities ?? [];

  /** What is ticked on `date`: the saver's set for days that can be edited, the server's otherwise. */
  function tickedOn(date) {
    if (store.state.phase.editable_dates.includes(date)) return saver.ids(date, serverIds(date));
    return new Set(serverIds(date));
  }

  /** The other date on which a weekly or monthly activity already counts, or null. */
  function lockedOn(activity, date) {
    if (activity.tier === 'daily') return null;
    const { settings, phase } = store.state;
    const week = weekIndexOf(date, settings.start_date);
    const candidates = new Set([...Object.keys(store.me.checkins), ...phase.editable_dates]);
    for (const other of [...candidates].sort()) {
      if (other === date) continue;
      if (activity.tier === 'weekly' && weekIndexOf(other, settings.start_date) !== week) continue;
      if (tickedOn(other).has(activity.id)) return other;
    }
    return null;
  }

  /**
   * Midnight passed while this view was open. Someone in the middle of logging stays on
   * the day they were filling in (and is told so); otherwise the view moves to the new day.
   */
  function crossMidnight(phase) {
    const midEntry = Date.now() - lastTapAt < MID_ENTRY_MS && phase.editable_dates.includes(selectedDate);
    if (midEntry) {
      toast(`It is past midnight. You are still logging ${weekdayDate(selectedDate)}; switch to Today when you are done.`);
    } else {
      selectedDate = null;
    }
  }

  function pickDate(phase) {
    if (selectedDate && phase.editable_dates.includes(selectedDate)) return selectedDate;
    return phase.editable_dates.includes(phase.today) ? phase.today : phase.editable_dates.at(-1);
  }

  // ---------------------------------------------------------------- before the kickoff and after the end

  function previewRow(activity) {
    return el('li', {},
      el('div', { class: 'act is-preview' },
        el('span', { class: 'box' }),
        el('span', { class: 'act-label' }, el('span', {}, activity.label))));
  }

  function previewTier(tier, activities, state) {
    return el('section', { class: `tier tier-${tier}` },
      el('header', { class: 'tier-head' },
        tierBadge(activities),
        el('span', { class: 'tier-name' },
          el('h2', {}, tierHeading(tier, state.settings.start_date, state)),
          el('span', { class: 'tier-rule' }, `· ${tierRule(tier, activities, state.settings)}`))),
      el('ul', { class: 'acts' }, activities.map(previewRow)));
  }

  function renderPreview(state) {
    const groups = groupByTier(state.activities);
    opensLine = buildStartLine('Check-ins open', openingParts(state));
    root.className = 'view view-today';
    fill(root,
      el('header', { class: 'page-head' }, el('h1', { class: 'page-title' }, 'Get ready'), el('span', { class: 'daychip' }, 'Preview')),
      el('div', { class: 'today-notice' }, opensLine),
      el('p', { class: 'quiet today-notice' }, `Here is what you will tick off each day. ${STANDING_NOTE}`),
      TIER_KEYS.filter((tier) => groups[tier].length > 0).map((tier) => previewTier(tier, groups[tier], state)));
    fitStartLine(opensLine);
  }

  function renderFinal(state) {
    const { user } = store.me;
    const { settings, phase } = state;
    const name = [settings.title, settings.subtitle].filter(Boolean).join(' ');
    const summary = user.days > 0
      ? `You logged ${plural(user.days, 'day')} of ${phase.total_days} and finished #${formatNumber(user.rank)} with ${plural(user.points, 'point')}.`
      : 'You did not log any days this time.';
    root.className = 'view view-today';
    fill(root,
      el('header', { class: 'page-head' }, el('h1', { class: 'page-title' }, 'Finished'), el('span', { class: 'daychip' }, 'Check-ins closed')),
      el('div', { class: 'final-note' }, el('strong', {}, `${name} ended on ${longDate(settings.end_date)}.`), el('p', {}, summary)),
      statTiles(user),
      el('div', { class: 'cta' },
        el('a', { class: 'btn btn-primary', href: '#board' }, el('span', {}, 'Final leaderboard'), icon('arrow')),
        el('a', { class: 'btn btn-ghost', href: '#me' }, 'My month')));
  }

  // ---------------------------------------------------------------- the check-in

  function dayLabel(date, phase) {
    if (date === phase.today) return 'Today';
    if (date === addDays(phase.today, -1)) return 'Yesterday';
    return shortDate(date);
  }

  function pointsCaption(date, phase) {
    if (date === phase.today) return 'pts today';
    if (date === addDays(phase.today, -1)) return 'pts yesterday';
    return `pts on ${shortDate(date)}`;
  }

  function dateSwitcher(phase) {
    const dates = [...phase.editable_dates].reverse();
    if (dates.length === 1) return el('p', { class: 'caps' }, relativeDay(dates[0], phase.today));
    return el('div', { class: 'seg', role: 'group', 'aria-label': 'Day to log' },
      dates.map((date) => el('button', {
        type: 'button',
        class: date === selectedDate ? 'is-on' : null,
        'aria-pressed': String(date === selectedDate),
        onclick: () => selectDate(date),
      }, dayLabel(date, phase))));
  }

  /** One day needs no switcher; two sit beside the save state; more get a row of their own. */
  function barClass(dayCount) {
    if (dayCount === 1) return 'today-bar';
    return dayCount === 2 ? 'today-bar has-seg' : 'today-bar has-seg has-many';
  }

  /** "Thursday, / Dec 10", with the other pickable days as invisible stand-ins that hold the size. */
  function dateTitle(phase) {
    const lines = (date) => [`${weekdayName(date)},`, el('br'), shortDate(date)];
    const others = phase.editable_dates.filter((date) => date !== selectedDate);
    return el('h1', { class: 'page-title today-date' },
      el('span', {}, lines(selectedDate)),
      others.map((date) => el('span', { 'aria-hidden': 'true' }, lines(date))));
  }

  function fitDateTitle() {
    if (!parts?.dateTitle.isConnected) return;
    for (const day of parts.dateTitle.children) fitText(day, DATE_TITLE_SIZE);
  }

  function fitHeadlines() {
    fitDateTitle();
    fitStartLine(opensLine);
  }

  function selectDate(date) {
    if (date === selectedDate) return;
    saver.flush();
    selectedDate = date;
    update();
    // The switcher was redrawn with the rest of the view; focus stays on the chosen day.
    root.querySelector('.seg [aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  function lockedRow(activity, otherDate) {
    return el('li', {},
      el('div', { class: 'act is-locked' },
        el('span', { class: 'box' }, icon('check')),
        el('span', { class: 'act-label' },
          activity.label,
          el('span', { class: 'act-note' }, icon('lock'), `Done ${weekdayDate(otherDate)}`))));
  }

  function tappableRow(activity, showPointsHint) {
    // Always in the row, shown once ticked, so its width never changes the label's wrapping.
    const points = el('span', { class: showPointsHint ? 'act-pts is-hint' : 'act-pts', 'aria-hidden': 'true' }, `+${activity.points}`);
    const button = el('button', { class: 'act', type: 'button', 'aria-pressed': 'false', dataset: { id: activity.id }, onclick: () => toggle(activity) },
      el('span', { class: 'box' }, icon('check')),
      el('span', { class: 'act-label', dataset: { label: activity.label } }, el('span', {}, activity.label)),
      // In a tier of mixed values the heading cannot say what a row is worth, so the row's own name does.
      showPointsHint && el('span', { class: 'sr-only' }, `, ${plural(activity.points, 'point')}`),
      points);
    parts.rows.set(activity.id, { activity, button });
    return el('li', {}, button);
  }

  function dailyTools(dailyIds) {
    return el('div', { class: 'tier-tools' },
      el('button', { class: 'linkbtn', type: 'button', onclick: () => markAllDaily(dailyIds) }, icon('check'), 'Mark all daily'),
      el('button', { class: 'linkbtn', type: 'button', onclick: () => clearDaily(dailyIds) }, icon('x'), 'Clear'));
  }

  function tierSection(tier, activities, state) {
    const showPointsHint = hasMixedPoints(activities);
    const tally = tier === 'daily' ? el('span', { class: 'tier-tally' }) : null;
    if (tally) parts.tally = tally;
    const rows = activities.map((activity) => {
      const otherDate = lockedOn(activity, selectedDate);
      return otherDate ? lockedRow(activity, otherDate) : tappableRow(activity, showPointsHint);
    });
    return el('section', { class: `tier tier-${tier}` },
      el('header', { class: 'tier-head' },
        tierBadge(activities),
        el('span', { class: 'tier-name' },
          el('h2', {}, tierHeading(tier, selectedDate, state)),
          el('span', { class: 'tier-rule' }, `· ${tierRule(tier, activities, state.settings)}`)),
        tally),
      el('ul', { class: 'acts' }, rows),
      tier === 'daily' && dailyTools(activities.map((activity) => activity.id)));
  }

  /** After the end, the last days stay open for the grace period: says until when the chosen day does. */
  function lastCallNotice(state) {
    if (state.phase.status !== 'after') return null;
    const closes = addDays(selectedDate, state.settings.grace_days);
    const until = closes === state.phase.today ? 'today' : longDate(closes);
    return el('p', { class: 'notice notice-info today-notice' }, icon('alert'),
      el('span', {}, el('b', {}, 'The challenge has ended.'), ` You can still log ${longDate(selectedDate)} until the end of ${until}.`));
  }

  function renderCheckin(state) {
    const { phase } = state;
    const groups = groupByTier(state.activities);
    const dayNumber = diffDays(selectedDate, state.settings.start_date) + 1;
    parts = {
      rows: new Map(),
      ring: buildRing(groups.daily.length),
      tally: null,
      points: el('b', {}),
      saveSlot: el('div', { class: 'save-slot', role: 'status', 'aria-live': 'polite' }),
      announcer: el('p', { class: 'sr-only', role: 'status' }),
      dateTitle: dateTitle(phase),
    };
    statusKey = '';

    root.className = 'view view-today is-checkin';
    fill(root,
      el('div', { class: 'today-side' },
        el('header', { class: 'today-head' },
          el('div', { class: 'today-title' },
            el('p', { class: 'daychip' }, `Day ${dayNumber} of ${phase.total_days}`),
            parts.dateTitle,
            el('p', { class: 'today-pts' }, parts.points, el('span', {}, pointsCaption(selectedDate, phase)))),
          parts.ring.root),
        el('div', { class: barClass(phase.editable_dates.length) }, dateSwitcher(phase), parts.saveSlot),
        el('p', { class: 'quiet' }, STANDING_NOTE),
        lastCallNotice(state),
        parts.announcer),
      el('div', { class: 'today-main' },
        state.activities.length === 0 && el('p', { class: 'tier-empty' }, 'The organizer has not added any activities yet.'),
        TIER_KEYS.filter((tier) => groups[tier].length > 0).map((tier) => tierSection(tier, groups[tier], state))));
  }

  /** Brings rows, ring, tally and points in line with the ticked set, without rebuilding anything. */
  function syncTicks(state) {
    const ticked = tickedOn(selectedDate);
    let dailyDone = 0;
    let points = 0;
    for (const { activity, button } of parts.rows.values()) {
      const on = ticked.has(activity.id);
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
      if (on) points += activity.points;
      if (on && activity.tier === 'daily') dailyDone += 1;
    }
    parts.ring.set(dailyDone);
    parts.points.textContent = `+${formatNumber(points)}`;
    if (parts.tally) fill(parts.tally, el('b', {}, dailyDone), `/${state.scoring.daily_count}`);
  }

  function syncStatus() {
    const status = saver.status(selectedDate);
    if (status === 'saved' && statusKey.startsWith('saving')) savedThisVisit.add(selectedDate);
    const hasEntry = serverIds(selectedDate).length > 0 || savedThisVisit.has(selectedDate);
    const key = `${status}:${status === 'saved' && !hasEntry ? 'empty' : ''}`;
    if (key === statusKey) return;
    statusKey = key;

    if (status === 'saving') {
      fill(parts.saveSlot, el('span', { class: 'saved is-saving' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Saving…'));
    } else if (status === 'error') {
      // Beside the day switcher on a phone there is only room for the short form.
      fill(parts.saveSlot, el('button', { class: 'saved is-error', type: 'button', 'aria-label': "Couldn't save — retry", onclick: () => saver.flush() },
        icon('retry'), el('span', { class: 'saved-long' }, "Couldn't save — retry"), el('span', { class: 'saved-short' }, 'Retry')));
    } else if (hasEntry) {
      fill(parts.saveSlot, el('span', { class: 'saved' }, 'Saved', icon('check')));
    } else {
      fill(parts.saveSlot, el('span', { class: 'saved is-idle' }, 'Nothing logged yet'));
    }
  }

  // ---------------------------------------------------------------- taps

  const dailyIdsOf = (state) => state.activities.filter((activity) => activity.tier === 'daily').map((activity) => activity.id);
  const isFullHouse = (ticked, dailyIds) => dailyIds.length > 0 && dailyIds.every((id) => ticked.has(id));

  /** Stores the new ticked set and celebrates if this tap completed the daily list. */
  function commit(next) {
    const dailyIds = dailyIdsOf(store.state);
    const wasFull = isFullHouse(tickedOn(selectedDate), dailyIds);
    lastTapAt = Date.now();
    saver.set(selectedDate, next);
    if (!wasFull && isFullHouse(next, dailyIds)) celebrate(dailyIds.length);
  }

  function toggle(activity) {
    const next = new Set(tickedOn(selectedDate));
    if (!next.delete(activity.id)) next.add(activity.id);
    commit(next);
  }

  function markAllDaily(dailyIds) {
    commit(new Set([...tickedOn(selectedDate), ...dailyIds]));
  }

  function clearDaily(dailyIds) {
    const date = selectedDate;
    const before = tickedOn(date);
    const removed = dailyIds.filter((id) => before.has(id));
    if (removed.length === 0) return;
    commit(new Set([...before].filter((id) => !dailyIds.includes(id))));
    toast(`Cleared ${plural(removed.length, 'daily activity', 'daily activities')}.`, {
      action: { label: 'Undo', run: () => saver.set(date, new Set([...tickedOn(date), ...removed])) },
    });
  }

  function celebrate(dailyCount) {
    celebration?.remove();
    const pieces = Array.from({ length: CONFETTI_PIECES }, (_, index) => {
      const angle = (index / CONFETTI_PIECES) * 2 * Math.PI;
      const distance = 110 + (index % 3) * 34;
      const piece = el('i', {});
      piece.style.setProperty('--dx', `${Math.round(Math.cos(angle) * distance)}px`);
      piece.style.setProperty('--dy', `${Math.round(Math.sin(angle) * distance * 0.7)}px`);
      piece.style.setProperty('--spin', `${index % 2 === 0 ? 220 : -260}deg`);
      return piece;
    });
    celebration = el('div', { class: 'celebrate', 'aria-hidden': 'true' },
      pieces, el('b', {}, 'Perfect day'), el('span', {}, `${dailyCount} of ${dailyCount} daily`));
    document.body.append(celebration);
    const shown = celebration;
    setTimeout(() => shown.remove(), CELEBRATION_MS);
    // The animation is decoration; this sentence is what a screen reader hears.
    parts.announcer.textContent = `Perfect day: all ${dailyCount} daily activities done.`;
  }

  // ---------------------------------------------------------------- lifecycle

  function update() {
    // The saver can report a change in the instant between signing out and this view being replaced.
    if (!store.me) return;
    const { state } = store;
    const { phase } = state;
    if (!phase.checkins_open) {
      const key = JSON.stringify(['preview', phase.checkins_open_at, phase.timezone_label, state.activities]);
      if (key !== structureKey) renderPreview(state);
      structureKey = key;
      return;
    }
    if (phase.editable_dates.length === 0) {
      structureKey = '';
      renderFinal(state);
      return;
    }
    if (seenToday && seenToday !== phase.today) crossMidnight(phase);
    seenToday = phase.today;
    selectedDate = pickDate(phase);
    const locks = state.activities.map((activity) => lockedOn(activity, selectedDate));
    const key = JSON.stringify(['checkin', selectedDate, phase.today, phase.status, phase.editable_dates, phase.week_index, state.activities, locks]);
    if (key !== structureKey) {
      renderCheckin(state);
      fitDateTitle();
      // With many days open the switcher scrolls sideways; the chosen day is never left out of sight.
      root.querySelector('.seg .is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    structureKey = key;
    syncTicks(state);
    syncStatus();
  }

  const stopListening = saver.subscribe(update);
  const stopFitting = refitOnResize(root, fitHeadlines);

  return {
    el: root,
    update,
    /** "#today/2026-12-09" opens that day; plain "#today" goes back to the default. */
    onRoute(route) {
      saver.flush();
      selectedDate = route.extra ?? null;
    },
    destroy() {
      stopListening();
      stopFitting();
      celebration?.remove();
      saver.flush();
    },
  };
}
