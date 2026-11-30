// The hero's centrepiece: time elapsed since the kickoff, in four tiles.
//
// There is no countdown anywhere. Before the kickoff the tiles are replaced by one
// static line saying when it kicks off. Every reading is derived from timestamps
// (server clock minus the kickoff), never by counting ticks, so the tiles are right
// again the moment a backgrounded tab comes back.

import { el, fill } from './dom.js';
import { kickoffParts, plural } from './format.js';
import { buildStartLine, fitStartLine } from './startline.js';
import { now } from './store.js';

const SECOND = 1000;
const UNITS = [
  { key: 'days', label: 'Days', ms: 86_400_000 },
  { key: 'hours', label: 'Hrs', ms: 3_600_000 },
  { key: 'minutes', label: 'Min', ms: 60_000 },
  { key: 'seconds', label: 'Sec', ms: SECOND },
];
const DENSE_BAR_DAYS = 40;

function splitElapsed(elapsedMs) {
  let rest = Math.max(0, elapsedMs);
  const reading = {};
  for (const { key, ms } of UNITS) {
    reading[key] = Math.floor(rest / ms);
    rest -= reading[key] * ms;
  }
  return reading;
}

const twoDigits = (value) => String(value).padStart(2, '0');

function spokenElapsed({ days, hours, minutes }) {
  return `${plural(days, 'day')}, ${plural(hours, 'hour')} and ${plural(minutes, 'minute')} since the kickoff.`;
}

function dayBar({ day_number: dayNumber, total_days: totalDays, status }) {
  const bar = el('span', {
    class: totalDays > DENSE_BAR_DAYS ? 'daybar is-dense' : 'daybar',
    role: 'progressbar',
    'aria-valuemin': 0,
    'aria-valuemax': totalDays,
    'aria-valuenow': dayNumber,
    'aria-label': `Day ${dayNumber} of ${totalDays}`,
  });
  for (let day = 1; day <= totalDays; day++) {
    const classes = [day <= dayNumber && 'on', status === 'live' && day === dayNumber && 'now'].filter(Boolean);
    bar.append(el('i', { class: classes.join(' ') || null }));
  }
  return bar;
}

export function createTicker() {
  const root = el('section', { class: 'elapsed' });
  let state = null;
  let layoutKey = '';
  let timer = null;
  let digits = {};
  let spoken = null;
  let spokenMinute = -1;
  let startLine = null;

  function buildBefore() {
    startLine = buildStartLine('Kicks off', kickoffParts(state));
    root.setAttribute('aria-label', 'Kickoff');
    fill(
      root,
      el('div', { class: 'elapsed-head' },
        el('span', { class: 'caps' }, 'Kickoff'),
        state.settings.registration_open && el('span', { class: 'live' }, el('i'), 'Sign-ups open')),
      startLine,
      state.phase.checkins_open && el('p', { class: 'openline' }, el('i', { class: 'dot' }), 'Check-ins are open.'),
    );
    fitStartLine(startLine);
  }

  function buildTiles() {
    const { phase } = state;
    const finished = phase.status === 'after';
    const heading = finished ? 'Challenge complete' : 'Time elapsed';
    root.setAttribute('aria-label', heading);
    digits = {};
    const tiles = el('div', { class: 'tiles', 'aria-hidden': 'true' });
    for (const { key, label } of UNITS) {
      digits[key] = el('b', {}, '00');
      tiles.append(el('div', { class: key === 'seconds' ? 'tile tile-sec' : 'tile' }, digits[key], el('span', {}, label)));
    }
    spoken = el('p', { class: 'sr-only' });
    spokenMinute = -1;
    startLine = null;
    fill(
      root,
      el('div', { class: 'elapsed-head' },
        el('span', { class: 'caps' }, heading),
        el('span', { class: finished ? 'live is-final' : 'live is-running' }, el('i'), finished ? 'Final' : 'Live')),
      tiles,
      spoken,
      el('div', { class: 'dayline' },
        el('span', { class: 'dayline-label', 'aria-hidden': 'true' }, `Day ${phase.day_number} of ${phase.total_days}`),
        dayBar(phase)),
    );
  }

  /** Writes the current reading into the tiles, touching only the digits that changed. */
  function paint() {
    const { phase } = state;
    const startsAt = Date.parse(phase.starts_at);
    const endsAt = Date.parse(phase.ends_at);
    const reference = phase.status === 'after' ? endsAt : Math.min(now(), endsAt);
    const reading = splitElapsed(reference - startsAt);
    for (const { key } of UNITS) {
      const text = twoDigits(reading[key]);
      if (digits[key].textContent !== text) digits[key].textContent = text;
    }
    // Screen readers get a sentence that changes once a minute, not a number every second.
    const minuteStamp = reading.days * 1440 + reading.hours * 60 + reading.minutes;
    if (minuteStamp !== spokenMinute) {
      spokenMinute = minuteStamp;
      spoken.textContent = spokenElapsed(reading);
    }
    return reference - startsAt;
  }

  function tick() {
    clearTimeout(timer);
    if (!state || state.phase.status === 'before') return;
    const elapsed = paint();
    if (state.phase.status !== 'live' || document.hidden) return;
    // Wake just after the next whole second of the server clock.
    timer = setTimeout(tick, SECOND - (Math.max(0, elapsed) % SECOND) + 15);
  }

  function update(nextState) {
    state = nextState;
    const { phase, settings } = state;
    const key = [phase.status, phase.day_number, phase.total_days, phase.starts_at, phase.ends_at,
      phase.checkins_open, settings.timezone, phase.timezone_label, settings.registration_open].join('|');
    if (key !== layoutKey) {
      layoutKey = key;
      if (phase.status === 'before') buildBefore();
      else buildTiles();
    }
    tick();
  }

  document.addEventListener('visibilitychange', tick);

  return {
    el: root,
    update,
    /** Re-sizes the static line after the column changed width. */
    fit() {
      fitStartLine(startLine);
    },
    destroy() {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    },
  };
}
