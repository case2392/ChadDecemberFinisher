// Rules: why the challenge exists, how it works and what the top three win, written from
// the live settings and activity list, so it stays true when the organizer edits them.

import { el, fill } from '../dom.js';
import {
  challengeDayLabel, formatNumber, kickoffParts, longDate, openingParts, plural, weekRanges,
} from '../format.js';
import { prizesSection } from '../prizes.js';
import { store } from '../store.js';
import {
  TIER_KEYS, badgeText, groupByTier, hasMixedPoints, monthScope, monthlyTierNames, pointsEach,
} from '../tiers.js';
import { whySection } from '../why.js';

function graceSentence(graceDays) {
  if (graceDays === 0) return 'log each day before midnight';
  if (graceDays === 1) return 'you can still fill in yesterday';
  return `you can still fill in the previous ${graceDays} days`;
}

function tierLine(tier, activities, state) {
  const count = activities.length;
  const noun = { daily: 'daily', weekly: 'weekly', monthly: monthlyTierNames(state.settings).adjective }[tier];
  const each = pointsEach(activities, { long: true });
  const rule = {
    daily: 'every day',
    weekly: 'once per week',
    monthly: `once ${monthScope(state.settings)}`,
  }[tier];
  const weeks = tier === 'weekly' && [' ', el('span', { class: 'nowrap' }, `(${weekRanges(state.phase.weeks)})`)];
  const badge = badgeText(activities);
  return el('li', { class: `t-${tier}` },
    el('span', { class: badge.length > 2 ? 'tier-badge is-wide' : 'tier-badge', 'aria-hidden': 'true' }, badge),
    el('span', {}, el('b', {}, `${count} ${noun} ${count === 1 ? 'activity' : 'activities'}`), ` — ${each}, ${rule}`, weeks));
}

/** "Runs December 1 through December 31. Check-ins open December 1 at 8:00 AM Central Time; kickoff is at 3:00 PM." */
function whenItRuns(state) {
  const { settings, phase } = state;
  const opening = openingParts(state);
  const kickoff = kickoffParts(state);
  const span = `Runs ${longDate(settings.start_date)} through ${longDate(settings.end_date)}.`;
  if (phase.checkins_open_at === phase.starts_at) {
    return `${span} Check-ins open at the kickoff, ${kickoff.longDay} at ${kickoff.time} ${kickoff.zone}.`;
  }
  return `${span} Check-ins open ${opening.longDay} at ${opening.time} ${opening.zone}; kickoff is at ${kickoff.time}.`;
}

const pointsShort = (points) => `${formatNumber(points)} ${points === 1 ? 'pt' : 'pts'}`;

/**
 * How one tier's share of the maximum is reached, as `{ sum, total }`:
 * "Daily 11 × 1 pt × 31 days" and 341. A tier whose activities are worth different
 * amounts is given as its points per day (or week) instead of count × points.
 */
function tierWorking(tier, activities, state) {
  const { scoring, phase, settings } = state;
  const count = activities.length;
  const perRound = activities.reduce((sum, activity) => sum + activity.points, 0);
  const each = hasMixedPoints(activities) ? null : `${formatNumber(count)} × ${pointsShort(activities[0].points)}`;
  if (tier === 'daily') {
    return { sum: `Daily ${each ?? `${pointsShort(perRound)} a day`} × ${plural(phase.total_days, 'day')}`, total: scoring.max_daily };
  }
  if (tier === 'weekly') {
    return { sum: `Weekly ${each ?? `${pointsShort(perRound)} a week`} × ${plural(phase.weeks.length, 'week')}`, total: scoring.max_weekly };
  }
  const name = monthlyTierNames(settings).short;
  return { sum: `${name} ${each ?? plural(count, 'activity', 'activities')}`, total: scoring.max_monthly };
}

/** The maximum score with its working beneath it: one part per tier, adding up to the total. */
function maximumScore(state, groups) {
  const parts = TIER_KEYS.filter((tier) => groups[tier].length > 0).map((tier) => {
    const { sum, total } = tierWorking(tier, groups[tier], state);
    return el('span', { class: 'max-part', dataset: { tier } }, `${sum} = `, el('b', {}, formatNumber(total)));
  });
  return el('li', { class: 'max' },
    el('span', { class: 'max-line' },
      el('span', {}, 'Maximum possible score:'),
      el('b', { class: 'max-total' }, plural(state.scoring.max_points, 'point'))),
    parts.length > 0 && el('span', { class: 'max-working' }, el('span', { class: 'max-parts' }, parts)));
}

function howItWorks(state) {
  const { settings, phase } = state;
  const groups = groupByTier(state.activities);
  return el('section', { class: 'rules-sec' },
    el('h2', { class: 'sec-head' }, 'How it works'),
    el('ul', { class: 'rules-list' },
      el('li', {}, whenItRuns(state)),
      el('li', {}, 'Join anytime, even mid-month'),
      el('li', {}, 'Adapt any activity to your ability'),
      el('li', {}, `Check in each day (${phase.timezone_label}); ${graceSentence(settings.grace_days)}`),
      TIER_KEYS.filter((tier) => groups[tier].length > 0).map((tier) => tierLine(tier, groups[tier], state)),
      maximumScore(state, groups)));
}

export function createRulesView() {
  const dayChip = el('span', { class: 'daychip' });
  const whySlot = el('div', {});
  const howSlot = el('div', {});

  const root = el('div', { class: 'view view-rules' },
    el('header', { class: 'page-head' }, el('h1', { class: 'page-title' }, 'Rules'), dayChip),
    whySlot, howSlot);

  let whyKey = null;

  function update() {
    const { state } = store;
    dayChip.textContent = challengeDayLabel(state);
    if (state.settings.why_text !== whyKey) {
      whyKey = state.settings.why_text;
      fill(whySlot, whySection(whyKey));
    }
    // The prizes follow "How it works"; with none set, that section closes the page as it always did.
    fill(howSlot, howItWorks(state), prizesSection(state.settings));
  }

  return { el: root, update, destroy() {} };
}
