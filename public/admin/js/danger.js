// Danger zone: recalculating totals and the two resets.

import { api } from './api.js';
import { confirmAction } from './dialog.js';
import { fill, h } from './dom.js';
import { plural } from './format.js';
import { getOverview, setOverview } from './store.js';
import { busyWhile, button, linkButton, toast } from './ui.js';

const RESET_WORD = 'RESET';

const COPY = {
  lead: 'Rarely needed. The two resets cannot be undone, so each one asks you to type a word first.',
  recompute: "Adds up every participant's points, days and streaks again from their saved check-ins. "
    + 'Nothing is deleted and nothing changes unless a total was wrong.',
  recomputeWhen: 'This already happens by itself whenever a check-in or an activity changes. '
    + 'Use it only if a number on the leaderboard looks off.',
  resetCheckins: "Deletes every check-in and sets everyone's points, streaks and tracker points back to zero. "
    + 'The participants stay, and so do their uploaded files. For wiping test entries before the real start.',
  resetParticipants: 'Deletes every participant together with their check-ins and uploaded files, and signs everyone out. '
    + 'Activities and settings stay. For starting a brand-new challenge with an empty leaderboard.',
};

let nodes;

function listOf(items) {
  return h('ul', { class: 'loss-list' }, items.filter(Boolean).map((item) => h('li', null, item)));
}

function backupLinks() {
  const link = (type, label) => linkButton(label, `/api/admin/export?type=${type}`, {
    iconName: 'download', class: 'btn-ghost btn-small', download: '',
  });
  return h('div', { class: 'backup' },
    h('p', null, 'Want a record first? Download it now:'),
    h('div', { class: 'backup-links' },
      link('leaderboard', 'Leaderboard CSV'), link('checkins', 'Activities CSV'), link('daily', 'Day-by-day CSV')));
}

/** The numbers a reset dialog quotes, taken from the overview on screen. */
function tally({ users, uploads, stats }) {
  const credited = users.filter((user) => user.bonus_points > 0);
  return {
    people: users.length,
    peopleWithCheckins: users.filter((user) => user.days > 0).length,
    activities: stats.total_activities,
    files: uploads.length,
    creditedPeople: credited.length,
    creditedPoints: credited.reduce((sum, user) => sum + user.bonus_points, 0),
  };
}

function loggedActivities(count) {
  return plural(count.activities, 'logged activity', 'logged activities');
}

async function resetCheckins() {
  const count = tally(getOverview());
  const credited = `the ${plural(count.creditedPoints, 'tracker point')} you credited by hand to `
    + `${plural(count.creditedPeople, 'person', 'people')}, and their notes`;
  const done = await confirmAction({
    eyebrow: 'Reset check-ins',
    title: 'Delete every check-in?',
    body: [
      h('p', null, h('b', null, 'This permanently deletes:')),
      listOf([
        `every check-in: ${loggedActivities(count)} from ${plural(count.peopleWithCheckins, 'person', 'people')}`,
        "everyone's points, days and streaks, which all go back to zero",
        count.creditedPoints > 0 && credited,
      ]),
      h('p', null, h('b', null, 'It keeps: '),
        `all ${plural(count.people, 'participant')} and their sign-ins, ${plural(count.files, 'uploaded file')}, your activities and your settings.`),
      backupLinks(),
    ],
    confirmLabel: 'Delete all check-ins',
    typeToConfirm: RESET_WORD,
    run: async () => setOverview(await api.post('/api/admin/reset', { scope: 'checkins', confirm: RESET_WORD })),
  });
  if (done) toast('All check-ins were deleted. Everyone is back to zero.');
}

async function resetParticipants() {
  const count = tally(getOverview());
  const done = await confirmAction({
    eyebrow: 'Reset participants',
    title: 'Delete everyone and start over?',
    body: [
      h('p', null, h('b', null, 'This permanently deletes:')),
      listOf([
        `all ${plural(count.people, 'participant')}, who would each have to join again`,
        `every check-in: ${loggedActivities(count)}`,
        plural(count.files, 'uploaded tracker file'),
        "every participant's sign-in, on every device",
      ]),
      h('p', null, h('b', null, 'It keeps: '), 'your activities, your settings and your organizer password.'),
      backupLinks(),
    ],
    confirmLabel: 'Delete all participants',
    typeToConfirm: RESET_WORD,
    run: async () => setOverview(await api.post('/api/admin/reset', { scope: 'participants', confirm: RESET_WORD })),
  });
  if (done) toast('All participants, check-ins and uploaded files were deleted.');
}

async function recompute(trigger) {
  try {
    const result = await busyWhile(trigger, () => api.post('/api/admin/recompute'));
    setOverview(result);
    toast(`Totals recalculated for ${plural(result.users.length, 'participant')}. Nothing was deleted.`);
  } catch (failure) {
    toast(failure.message, 'error');
  }
}

function zone({ title, text, action, danger = false }) {
  return h('section', { class: `zone${danger ? ' zone-danger' : ''}` },
    h('div', { class: 'zone-text' }, h('h2', { class: 'zone-title' }, title), text),
    h('div', { class: 'zone-action' }, action));
}

export function mount(root) {
  nodes = { checkinsFacts: h('p', { class: 'zone-facts' }), participantsFacts: h('p', { class: 'zone-facts' }) };
  fill(root,
    h('header', { class: 'view-head' },
      h('h1', { class: 'view-title', id: 'title-danger' }, 'Danger zone'),
      h('p', { class: 'view-lead' }, COPY.lead)),
    zone({
      title: "Recalculate everyone's totals",
      text: [h('p', null, COPY.recompute), h('p', { class: 'hint' }, COPY.recomputeWhen)],
      action: button('Recalculate totals', { class: 'btn-ghost', onClick: (event) => recompute(event.currentTarget) }),
    }),
    zone({
      danger: true,
      title: 'Reset check-ins',
      text: [h('p', null, COPY.resetCheckins), nodes.checkinsFacts],
      action: button('Reset check-ins…', { class: 'btn-danger-outline', onClick: resetCheckins }),
    }),
    zone({
      danger: true,
      title: 'Reset participants',
      text: [h('p', null, COPY.resetParticipants), nodes.participantsFacts],
      action: button('Reset participants…', { class: 'btn-danger-outline', onClick: resetParticipants }),
    }));
}

export function render(data) {
  const count = tally(data);
  nodes.checkinsFacts.textContent = `Right now: ${loggedActivities(count)} from ${plural(count.peopleWithCheckins, 'person', 'people')}.`;
  nodes.participantsFacts.textContent = `Right now: ${plural(count.people, 'participant')}, ${loggedActivities(count)} `
    + `and ${plural(count.files, 'uploaded file')}.`;
}
