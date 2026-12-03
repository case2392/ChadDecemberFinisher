// The Leaderboard view: the hero with the elapsed ticker, the team's logo, "Why we do
// this" for visitors, the prizes, the podium and ranked list, and the recent-activity
// feed. It is the first thing anyone sees when the link is shared, and it refreshes
// itself in place.

import { avatar } from '../avatar.js';
import { el, fill, icon, scrollToElement } from '../dom.js';
import { refitOnResize } from '../fit.js';
import {
  dateOfInstant, dateRange, formatNumber, formatTally, openingSentence, plural, shortDate, timeAgo,
} from '../format.js';
import { buildLockup, fitLockup } from '../lockup.js';
import { logoBand, logoMarquee } from '../logo.js';
import { prizesKey, prizesSection } from '../prizes.js';
import { deviceNow, isStandalone } from '../reminders.js';
import { now, store } from '../store.js';
import { createTicker } from '../ticker.js';
import { whySection } from '../why.js';

const TOOLS_MIN_PARTICIPANTS = 8;
const FEED_PREVIEW_LENGTH = 8;
const PODIUM_SIZE = 3;
/** Characters that fit in a hero stat tile, and on a podium block, at full size. */
const STAT_ROOM = 4;
const PODIUM_ROOM = 3;

const POD_CLASSES = ['pod pod-1', 'pod pod-2', 'pod pod-3'];

function youTag() {
  return el('em', { class: 'you' }, 'You');
}

function streakBits(person) {
  if (person.days === 0) return ['No days logged yet'];
  const bits = [plural(person.days, 'day')];
  if (person.streak > 0) {
    bits.push(' ', el('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), ' ', icon('flame', 'flame'), String(person.streak));
  }
  return bits;
}

function rowLabel(person, isYou) {
  const parts = [
    `Rank ${person.rank}`,
    isYou ? `${person.name} (you)` : person.name,
    plural(person.points, 'point'),
    `${plural(person.days, 'day')} logged`,
  ];
  if (person.streak > 0) parts.push(`${person.streak}-day streak`);
  if (person.logged_today) parts.push('logged today');
  return `${parts.join(', ')}. Open profile.`;
}

export function createBoardView({ openProfile }) {
  const ticker = createTicker();
  const identity = el('div', {});
  const heroSub = el('p', { class: 'hero-sub' });
  const stats = el('dl', { class: 'stats stats-3' });
  const cta = el('div', { class: 'cta' });
  const hero = el('header', { class: 'hero' }, identity, heroSub, ticker.el, stats, cta);
  const whySlot = el('div', {});

  const search = el('input', { type: 'search', placeholder: 'Find a name…', 'aria-label': 'Find a name', autocomplete: 'off', enterkeyhint: 'search' });
  const jump = el('button', { class: 'btn btn-ghost btn-jump', type: 'button' }, 'Jump to me', icon('down'));
  const tools = el('div', { class: 'board-tools' }, el('label', { class: 'search' }, icon('search'), search), jump);
  const boardMeta = el('span', { class: 'sec-meta' });
  const podiumSlot = el('div', {});
  const listSlot = el('div', {});
  const board = el('section', { class: 'board', id: 'leaderboard', tabindex: '-1', 'aria-label': 'Leaderboard' },
    el('div', { class: 'sec-head sec-head-row' }, el('h2', {}, 'Leaderboard'), boardMeta),
    podiumSlot, tools, listSlot);
  const feedSlot = el('div', {});

  const heroColumn = el('div', { class: 'col-hero' }, hero, logoBand(), whySlot);
  const root = el('div', { class: 'view view-board' },
    heroColumn,
    el('div', { class: 'col-board' }, board, feedSlot),
    logoMarquee());
  // On a desktop screen the hero column stays put beside a long board. The stylesheet
  // needs the column's height for that, to keep its foot in view on a short window.
  const heroColumnSize = new ResizeObserver(() => {
    heroColumn.style.setProperty('--column-height', `${heroColumn.offsetHeight}px`);
  });
  heroColumnSize.observe(heroColumn);

  let identityKey = '';
  let ctaKey = '';
  let whyKey = null;
  let prizes = null;
  let prizesShown = null;
  let lockup = null;
  let feedExpanded = false;
  const stopFitting = refitOnResize(hero, () => {
    if (lockup) fitLockup(lockup);
    ticker.fit();
  });

  // ---------------------------------------------------------------- hero

  function renderIdentity({ settings }) {
    const key = JSON.stringify([settings.eyebrow, settings.title, settings.subtitle]);
    if (key === identityKey) return;
    identityKey = key;
    lockup = buildLockup(settings.title, settings.subtitle);
    fill(identity, settings.eyebrow && el('p', { class: 'eyebrow' }, el('i'), settings.eyebrow), lockup);
    fitLockup(lockup);
  }

  function renderHeroSub({ settings }) {
    const range = dateRange(settings.start_date, settings.end_date);
    fill(heroSub, range, settings.tagline && [' ', el('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), ' ', el('b', {}, settings.tagline)]);
  }

  function renderStats({ stats: figures }) {
    const stat = (label, value) => {
      const figure = formatTally(value);
      return el('div', { class: figure.length > STAT_ROOM ? 'is-long' : null }, el('dt', {}, label), el('dd', {}, figure));
    };
    fill(stats,
      stat('Participants', figures.participants),
      stat('Check-ins today', figures.checkins_today),
      stat('Activities logged', figures.total_activities));
  }

  /** The main button: join or check in while that is possible, results or sign-in once check-ins have closed. */
  function primaryAction({ phase }) {
    const signedIn = store.me !== null;
    const closed = phase.status === 'after' && phase.editable_dates.length === 0;
    if (closed) return signedIn ? { href: '#today', label: 'My results' } : { href: '#me', label: 'Sign in' };
    return { href: '#today', label: signedIn ? 'Check in' : 'Join / Check in' };
  }

  /**
   * Someone who has just added the site to their Home Screen opens it there signed out
   * (on an iPhone the app keeps its own sign-in): one quiet line says what is left to do.
   */
  function remindersSetupLeft(state) {
    return store.me === null && state.push?.enabled === true && isStandalone() && deviceNow() === 'ready';
  }

  function renderCta(state) {
    const { href, label } = primaryAction(state);
    const setupLeft = remindersSetupLeft(state);
    // Redrawn only when it changes, so a background refresh does not take focus from these buttons.
    const key = `${href} ${label} ${setupLeft}`;
    if (key === ctaKey) return;
    ctaKey = key;
    fill(cta,
      el('a', { class: 'btn btn-primary', href }, el('span', {}, label), icon('arrow')),
      setupLeft && el('p', { class: 'cta-note' }, icon('bell'), el('span', {}, el('a', { href: '#me' }, 'Sign in'), ' to finish setting up reminders.')),
      el('div', { class: 'cta-row' },
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: showBoard }, 'Leaderboard'),
        el('a', { class: 'btn btn-ghost', href: '#rules' }, 'Rules')));
  }

  function showBoard() {
    scrollToElement(board);
    board.focus({ preventScroll: true });
  }

  function renderWhy({ settings }) {
    const key = store.me ? '' : settings.why_text;
    if (key === whyKey) return;
    whyKey = key;
    fill(whySlot, key && whySection(key));
  }

  /** The prizes stand right in front of the leaderboard; with none set, nothing is there at all. */
  function renderPrizes({ settings }) {
    const key = prizesKey(settings);
    if (key === prizesShown) return;
    prizesShown = key;
    prizes?.remove();
    prizes = prizesSection(settings);
    if (prizes) board.before(prizes);
  }

  // ---------------------------------------------------------------- leaderboard

  function renderMeta({ phase, stats: figures }) {
    const count = plural(figures.participants, 'participant');
    if (phase.status === 'after') fill(boardMeta, el('i', { class: 'dot dot-quiet' }), `Final · ${count}`);
    else if (phase.checkins_open) fill(boardMeta, el('i', { class: 'dot' }), `Live · ${count}`);
    else fill(boardMeta, el('i', { class: 'dot dot-quiet' }), `${formatNumber(figures.participants)} signed up`);
  }

  /** What every button that opens someone's profile has in common. */
  function profileButton(person, className, label) {
    return { class: className, type: 'button', 'aria-label': label, dataset: { userId: person.id }, onclick: () => openProfile(person.id) };
  }

  /** The medal and the height of the block follow the rank, not the place in the row: people who are level look level. */
  function podiumItem(person, myId) {
    const isYou = person.id === myId;
    const score = formatTally(person.points);
    return el('li', { class: 'pod-slot' },
      el('button', profileButton(person, POD_CLASSES[Math.min(person.rank, PODIUM_SIZE) - 1], rowLabel(person, isYou)),
        avatar(person, { className: 'pod-avatar' }, el('i', {}, person.rank)),
        el('span', { class: 'pod-name' }, person.name),
        isYou && youTag(),
        el('span', { class: score.length > PODIUM_ROOM ? 'pod-block is-long' : 'pod-block' },
          el('b', {}, score), el('small', {}, 'pts'))));
  }

  function rankRow(person, leaderPoints, myId) {
    const isYou = person.id === myId;
    const share = leaderPoints > 0 ? (person.points / leaderPoints) * 100 : 0;
    const bar = el('i');
    bar.style.width = `${share.toFixed(1)}%`;
    return el('li', {},
      el('button', profileButton(person, isYou ? 'rank is-you' : 'rank', rowLabel(person, isYou)),
        el('span', { class: 'rank-n' }, person.rank),
        avatar(person, { className: 'rank-mini', loading: 'lazy' }),
        el('span', { class: 'rank-body' },
          el('span', { class: 'rank-name' }, el('span', {}, person.name), isYou && youTag(), person.logged_today && el('i', { class: 'dot' })),
          el('span', { class: 'rank-meta' }, streakBits(person)),
          el('span', { class: 'rank-bar' }, bar)),
        el('span', { class: 'rank-pts' }, formatNumber(person.points))));
  }

  /** Before anyone has scored there is nothing to rank: the list is simply who is in. */
  function rosterRow(person, myId, timeZone) {
    const isYou = person.id === myId;
    const joined = `Joined ${shortDate(dateOfInstant(person.joined_at, timeZone))}`;
    return el('li', {},
      el('button', profileButton(person, isYou ? 'rank is-roster is-you' : 'rank is-roster', `${person.name}, ${joined}. Open profile.`),
        avatar(person, { className: 'rank-mini', loading: 'lazy' }),
        el('span', { class: 'rank-body' },
          el('span', { class: 'rank-name' }, el('span', {}, person.name), isYou && youTag()),
          el('span', { class: 'rank-meta' }, joined))));
  }

  function emptyBoard(state) {
    const before = !state.phase.checkins_open;
    const canJoin = state.settings.registration_open && !store.me;
    return el('div', { class: 'empty' },
      el('p', { class: 'empty-title' }, before ? 'Be the first one in.' : 'The board is wide open.'),
      el('p', {}, 'No one has joined yet. Add your name and it will be the first one on the leaderboard.'),
      canJoin && el('a', { class: 'btn btn-primary', href: '#join' }, el('span', {}, 'Join the challenge'), icon('arrow')));
  }

  function rosterNote(state) {
    if (!state.phase.checkins_open) return `Check-ins open ${openingSentence(state)}. Here's who is in so far.`;
    return 'No points on the board yet. The first check-ins will show up here.';
  }

  function renderBoard(state) {
    const people = state.leaderboard;
    const myId = store.me?.user.id ?? null;
    const query = search.value.trim().toLowerCase();
    const leaderPoints = people[0]?.points ?? 0;
    const isRoster = leaderPoints === 0;
    const showPodium = !isRoster && query === '' && people.length >= PODIUM_SIZE && people[PODIUM_SIZE - 1].points > 0;

    // A refresh rebuilds the rows; whoever had keyboard focus keeps it.
    const focusedId = board.contains(document.activeElement) ? document.activeElement.dataset.userId : undefined;

    renderMeta(state);
    tools.hidden = people.length < TOOLS_MIN_PARTICIPANTS;
    jump.hidden = myId === null;

    fill(podiumSlot, showPodium && el('ol', { class: 'podium', 'aria-label': 'Top three' },
      people.slice(0, PODIUM_SIZE).map((person) => podiumItem(person, myId))));

    if (people.length === 0) {
      fill(listSlot, emptyBoard(state));
      return;
    }
    const matching = query === '' ? people : people.filter((person) => person.name.toLowerCase().includes(query));
    const listed = showPodium ? matching.slice(PODIUM_SIZE) : matching;
    const rows = isRoster
      ? listed.map((person) => rosterRow(person, myId, state.settings.timezone))
      : listed.map((person) => rankRow(person, leaderPoints, myId));

    fill(listSlot,
      isRoster && el('p', { class: 'board-note' }, rosterNote(state)),
      !isRoster && listed.length > 0 && el('div', { class: 'ranks-cols', 'aria-hidden': 'true' },
        el('span', {}, 'Rank'), el('span', {}, 'Name'),
        el('span', { class: 'key' }, el('i', { class: 'dot' }), 'Logged today'), el('span', {}, 'Pts')),
      el('ol', { class: 'ranks' }, rows),
      query !== '' && matching.length === 0 && el('p', { class: 'no-match', role: 'status' }, `No one called “${search.value.trim()}” has joined.`));
    if (focusedId) board.querySelector(`[data-user-id="${focusedId}"]`)?.focus({ preventScroll: true });
  }

  function flash(node) {
    node.classList.remove('is-flash');
    // Reading a layout property restarts the animation when the class comes back.
    void node.offsetWidth;
    node.classList.add('is-flash');
  }

  function jumpToMe() {
    if (search.value !== '') {
      search.value = '';
      renderBoard(store.state);
    }
    const mine = board.querySelector(`[data-user-id="${store.me.user.id}"]`);
    if (!mine) return;
    scrollToElement(mine, 'center');
    mine.focus({ preventScroll: true });
    if (mine.classList.contains('rank')) flash(mine);
  }

  // ---------------------------------------------------------------- feed

  function feedItem(item, state) {
    const ago = timeAgo(item.at, now(), state.settings.timezone);
    if (item.type === 'join') {
      return el('li', { class: 'feed-item' },
        el('span', { class: 'feed-name' }, el('span', {}, item.name)),
        el('span', { class: 'feed-meta' }, `Joined the challenge · ${ago}`),
        el('span', { class: 'feed-pts is-join' }, 'New'));
    }
    const extras = item.extras > 0 ? ` + ${item.extras} weekly/monthly` : '';
    const day = item.date === state.phase.today ? '' : ` for ${shortDate(item.date)}`;
    return el('li', { class: 'feed-item' },
      el('span', { class: 'feed-name' }, el('span', {}, item.name), item.perfect && el('em', { class: 'you tag-perfect' }, 'Perfect day')),
      el('span', { class: 'feed-meta' }, `${item.daily} of ${item.daily_total} daily${extras}${day} · ${ago}`),
      el('span', { class: 'feed-pts' }, `+${formatNumber(item.points)}`));
  }

  function renderFeed(state) {
    if (state.feed.length === 0) {
      fill(feedSlot);
      return;
    }
    const shown = feedExpanded ? state.feed : state.feed.slice(0, FEED_PREVIEW_LENGTH);
    const more = state.feed.length > shown.length && el('button', {
      class: 'linkbtn',
      type: 'button',
      onclick: () => {
        feedExpanded = true;
        renderFeed(store.state);
        // The button is gone; keyboard and screen-reader users continue at the first item it revealed.
        const revealed = feedSlot.querySelectorAll('.feed-item')[FEED_PREVIEW_LENGTH];
        revealed?.setAttribute('tabindex', '-1');
        revealed?.focus({ preventScroll: true });
      },
    }, `Show ${state.feed.length - shown.length} more`);
    fill(feedSlot, el('section', { class: 'feed', 'aria-label': 'Recent activity' },
      el('h2', { class: 'sec-head' }, 'Recent activity'),
      el('ul', { class: 'feed-list' }, shown.map((item) => feedItem(item, state))),
      more));
  }

  // ---------------------------------------------------------------- wiring

  search.addEventListener('input', () => renderBoard(store.state));
  jump.addEventListener('click', jumpToMe);

  function update() {
    const { state } = store;
    root.classList.toggle('is-member', store.me !== null);
    renderIdentity(state);
    renderHeroSub(state);
    ticker.update(state);
    renderStats(state);
    renderCta(state);
    renderWhy(state);
    renderPrizes(state);
    renderBoard(state);
    renderFeed(state);
  }

  return {
    el: root,
    update,
    destroy() {
      ticker.destroy();
      stopFitting();
      heroColumnSize.disconnect();
    },
  };
}
