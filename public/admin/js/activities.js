// Activities: the list people tick off, by tier. Edit, add, reorder, archive, delete.

import { api } from './api.js';
import { fill, h, icon } from './dom.js';
import { characterCount, formatNumber, plural } from './format.js';
import { getOverview, setOverview } from './store.js';
import { TIERS, button, linkButton, pointsLabel, tierBadge, tierBadgeText, toast } from './ui.js';

const MAX_POINTS = 100;
const LABEL_LENGTH = { min: 2, max: 90 };

let root;
// The one row that is being edited or is asking for confirmation:
// { id, kind: 'edit' | 'archive' | 'delete', label, points }.
let open = null;
// What has been typed into each tier's "add" form. `points: null` means "not touched: suggest the usual value".
const drafts = Object.fromEntries(TIERS.map((tier) => [tier.key, { label: '', points: null, error: '' }]));
let busy = false;

function maxScoreOf(activities, phase) {
  const sum = (tierKey) => activities
    .filter((activity) => activity.tier === tierKey && !activity.archived)
    .reduce((total, activity) => total + activity.points, 0);
  return sum('daily') * phase.total_days + sum('weekly') * phase.weeks.length + sum('monthly');
}

/** "441 → 472" when a change would move the maximum, or the unchanged figure. */
function maxScoreChange(data, changedActivities) {
  const before = data.scoring.max_points;
  const after = maxScoreOf(changedActivities, data.phase);
  return after === before
    ? `Maximum possible score stays ${formatNumber(before)}.`
    : `Maximum possible score: ${formatNumber(before)} → ${formatNumber(after)}.`;
}

function labelProblem(label) {
  const length = characterCount(label);
  return length < LABEL_LENGTH.min || length > LABEL_LENGTH.max
    ? `The label must be ${LABEL_LENGTH.min} to ${LABEL_LENGTH.max} characters long.`
    : null;
}

function pointsProblem(text) {
  return /^\d+$/.test(text) && Number(text) <= MAX_POINTS ? null : `Points must be a whole number from 0 to ${MAX_POINTS}.`;
}

function tidy(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** The points most activities of a tier are worth, as the suggestion for a new one. */
function usualPoints(tierActivities) {
  const counts = new Map();
  for (const { points } of tierActivities) counts.set(points, (counts.get(points) ?? 0) + 1);
  const [usual] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return usual === undefined ? '' : String(usual);
}

/** Runs one change against the server, redraws from its answer, and reports the outcome. */
async function change(work, successMessage) {
  if (busy) return false;
  busy = true;
  root.setAttribute('aria-busy', 'true');
  const before = getOverview().scoring.max_points;
  try {
    const result = await work();
    open = null;
    busy = false;
    setOverview(result);
    if (successMessage) {
      const after = result.scoring.max_points;
      toast(after === before ? successMessage : `${successMessage} Maximum possible score is now ${formatNumber(after)}.`);
    }
    return true;
  } catch (failure) {
    busy = false;
    toast(failure.message, 'error');
    return false;
  } finally {
    root.removeAttribute('aria-busy');
  }
}

function redraw() {
  render(getOverview());
}

function focusIn(activityId, selector) {
  root.querySelector(`[data-activity-id="${activityId}"] ${selector}`)?.focus();
}

function openRow(activity, kind) {
  open = { id: activity.id, kind, label: activity.label, points: String(activity.points) };
  redraw();
  focusIn(activity.id, kind === 'edit' ? 'input' : '.btn-ghost');
}

function closeRow(activityId) {
  open = null;
  redraw();
  focusIn(activityId, '[data-tool="edit"], [data-tool="restore"]');
}

async function move(activity, activeInTier, step) {
  const ids = activeInTier.map((entry) => entry.id);
  const from = ids.indexOf(activity.id);
  ids.splice(from + step, 0, ...ids.splice(from, 1));
  if (await change(() => api.put('/api/admin/activities/order', { tier: activity.tier, ids }))) {
    // Keep the keyboard on the row that moved; at an end of the list its other arrow takes over.
    const tool = step < 0 ? 'up' : 'down';
    const moved = root.querySelector(`[data-activity-id="${activity.id}"] [data-tool="${tool}"]:not(:disabled)`);
    (moved ?? root.querySelector(`[data-activity-id="${activity.id}"] [data-tool="${step < 0 ? 'down' : 'up'}"]`))?.focus();
  }
}

async function saveEdit(activity) {
  const label = tidy(open.label);
  const pointsText = open.points.trim();
  const problem = labelProblem(label) ?? pointsProblem(pointsText);
  if (problem) {
    toast(problem, 'error');
    return;
  }
  const changes = {};
  if (label !== activity.label) changes.label = label;
  if (Number(pointsText) !== activity.points) changes.points = Number(pointsText);
  if (Object.keys(changes).length === 0) {
    closeRow(activity.id);
    return;
  }
  if (await change(() => api.patch(`/api/admin/activities/${activity.id}`, changes), 'Saved.')) {
    focusIn(activity.id, '[data-tool="edit"]');
  }
}

function toolButton(tool, label, iconName, props = {}) {
  return h('button', { type: 'button', class: 'tool', title: label, 'aria-label': label, dataset: { tool }, ...props }, icon(iconName));
}

function timesLogged(activity) {
  return activity.times_logged === 0 ? 'Never logged' : `Logged ${plural(activity.times_logged, 'time')}`;
}

function activeRow(activity, activeInTier, tier) {
  const index = activeInTier.indexOf(activity);
  const named = (verb) => `${verb} “${activity.label}”`;
  return h('li', { class: 'act-row', dataset: { activityId: activity.id } },
    h('div', { class: 'act-main' },
      h('span', { class: 'act-label' }, activity.label),
      h('span', { class: `act-pts tier-${tier.key}` }, pointsLabel(activity.points))),
    h('div', { class: 'act-foot' },
      h('span', { class: 'act-meta' }, timesLogged(activity)),
      h('div', { class: 'act-tools' },
        toolButton('up', named('Move up'), 'up', { disabled: index === 0, onClick: () => move(activity, activeInTier, -1) }),
        toolButton('down', named('Move down'), 'down', {
          disabled: index === activeInTier.length - 1, onClick: () => move(activity, activeInTier, 1),
        }),
        button('Edit', { class: 'btn-quiet', dataset: { tool: 'edit' }, 'aria-label': named('Edit'), onClick: () => openRow(activity, 'edit') }),
        button('Archive', { class: 'btn-quiet', 'aria-label': named('Archive'), onClick: () => openRow(activity, 'archive') }),
        activity.times_logged === 0 && button('Delete', {
          class: 'btn-quiet btn-quiet-danger', 'aria-label': named('Delete'), onClick: () => openRow(activity, 'delete'),
        }))));
}

function editRow(activity, data) {
  const preview = h('p', { class: 'act-preview', 'aria-live': 'polite' });
  const showPreview = () => {
    const typed = open.points.trim();
    const points = pointsProblem(typed) ? activity.points : Number(typed);
    const changed = data.activities.map((entry) => (entry.id === activity.id ? { ...entry, points } : entry));
    const rescored = points !== activity.points && activity.times_logged > 0
      ? `This re-scores the ${plural(activity.times_logged, 'time')} it was logged, straight away. `
      : '';
    preview.textContent = rescored + maxScoreChange(data, changed);
  };
  const labelInput = h('input', {
    id: `act-label-${activity.id}`, class: 'input', type: 'text', autocomplete: 'off', value: open.label,
    onInput: (event) => { open.label = event.target.value; },
  });
  const pointsInput = h('input', {
    id: `act-points-${activity.id}`, class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off',
    value: open.points,
    onInput: (event) => {
      open.points = event.target.value;
      showPreview();
    },
  });
  showPreview();

  return h('li', { class: 'act-row is-open', dataset: { activityId: activity.id } },
    h('form', { class: 'act-form', novalidate: true, onSubmit: (event) => { event.preventDefault(); saveEdit(activity); } },
      h('div', { class: 'act-fields' },
        h('div', { class: 'field' }, h('label', { for: labelInput.id }, 'Label'), labelInput),
        h('div', { class: 'field field-points' }, h('label', { for: pointsInput.id }, 'Points'), pointsInput)),
      preview,
      h('div', { class: 'act-confirm-buttons' },
        h('button', { type: 'submit', class: 'btn btn-primary btn-small' }, h('span', null, 'Save')),
        button('Cancel', { class: 'btn-ghost btn-small', onClick: () => closeRow(activity.id) }))));
}

function confirmRow(activity, data) {
  const archiving = open.kind === 'archive';
  const without = data.activities.filter((entry) => entry.id !== activity.id);
  const question = archiving
    ? 'Archive this activity? It disappears from everyone’s check-in list and from the trackers. '
      + (activity.times_logged > 0 ? `The ${plural(activity.times_logged, 'time')} it was logged keep their points. ` : '')
      + 'You can restore it later. '
    : 'Delete this activity for good? It was never logged, so nobody’s score changes. ';
  const run = archiving
    ? () => change(() => api.patch(`/api/admin/activities/${activity.id}`, { archived: true }), `Archived “${activity.label}”.`)
    : () => change(() => api.delete(`/api/admin/activities/${activity.id}`), `Deleted “${activity.label}”.`);

  return h('li', { class: 'act-row is-open', dataset: { activityId: activity.id } },
    h('div', { class: 'act-main' }, h('span', { class: 'act-label' }, activity.label)),
    h('p', { class: 'act-preview' }, question, maxScoreChange(data, without)),
    h('div', { class: 'act-confirm-buttons' },
      button(archiving ? 'Archive activity' : 'Delete activity', { class: archiving ? 'btn-primary btn-small' : 'btn-danger btn-small', onClick: run }),
      button('Cancel', { class: 'btn-ghost btn-small', onClick: () => closeRow(activity.id) })));
}

function archivedRow(activity) {
  const named = (verb) => `${verb} “${activity.label}”`;
  const restore = () => change(
    () => api.patch(`/api/admin/activities/${activity.id}`, { archived: false }), `Restored “${activity.label}”.`);
  return h('li', { class: 'act-row is-archived', dataset: { activityId: activity.id } },
    h('div', { class: 'act-main' },
      h('span', { class: 'act-label' }, activity.label),
      h('span', { class: 'act-pts' }, pointsLabel(activity.points))),
    h('div', { class: 'act-foot' },
      h('span', { class: 'act-meta' }, activity.times_logged === 0 ? 'Never logged' : `${timesLogged(activity)} · those still count`),
      h('div', { class: 'act-tools' },
        button('Restore', { class: 'btn-quiet', dataset: { tool: 'restore' }, 'aria-label': named('Restore'), onClick: restore }),
        activity.times_logged === 0 && button('Delete', {
          class: 'btn-quiet btn-quiet-danger', 'aria-label': named('Delete'), onClick: () => openRow(activity, 'delete'),
        }))));
}

async function addActivity(tier, form) {
  const draft = drafts[tier.key];
  const label = tidy(draft.label);
  const pointsText = (draft.points ?? form.elements.points.value).trim();
  draft.error = labelProblem(label) ?? (pointsText === '' ? null : pointsProblem(pointsText)) ?? '';
  if (draft.error) {
    redraw();
    root.querySelector(`#add-${tier.key}-label`).focus();
    return;
  }
  const body = { tier: tier.key, label };
  if (pointsText !== '') body.points = Number(pointsText);
  if (await change(() => api.post('/api/admin/activities', body), `Added “${label}” to ${tier.name}.`)) {
    drafts[tier.key] = { label: '', points: null, error: '' };
    redraw();
    root.querySelector(`#add-${tier.key}-label`).focus();
  }
}

function addForm(tier, activeInTier) {
  const draft = drafts[tier.key];
  const labelId = `add-${tier.key}-label`;
  const pointsId = `add-${tier.key}-points`;
  return h('form', {
    class: 'add-act', novalidate: true,
    onSubmit: (event) => { event.preventDefault(); addActivity(tier, event.currentTarget); },
  },
  h('p', { class: 'add-title' }, `Add a ${tier.name.toLowerCase()} activity`),
  h('div', { class: 'act-fields' },
    h('div', { class: 'field' },
      h('label', { for: labelId }, 'Label'),
      h('input', {
        id: labelId, name: 'label', class: 'input', type: 'text', autocomplete: 'off', value: draft.label,
        'aria-describedby': `${labelId}-error`,
        onInput: (event) => { draft.label = event.target.value; },
      })),
    h('div', { class: 'field field-points' },
      h('label', { for: pointsId }, 'Points'),
      h('input', {
        id: pointsId, name: 'points', class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off',
        value: draft.points ?? usualPoints(activeInTier),
        onInput: (event) => { draft.points = event.target.value; },
      }))),
  h('p', { class: 'field-error', id: `${labelId}-error`, role: 'alert', hidden: !draft.error }, draft.error),
  h('button', { type: 'submit', class: 'btn btn-ghost btn-small' }, icon('plus'), h('span', null, 'Add activity')));
}

function tierSummary(tier, activeInTier) {
  const total = activeInTier.reduce((sum, activity) => sum + activity.points, 0);
  const each = { daily: 'a day', weekly: 'a week', monthly: 'in all' }[tier.key];
  return `${activeInTier.length} active · ${pointsLabel(total)} ${each}`;
}

function tierColumn(tier, data) {
  const inTier = data.activities.filter((activity) => activity.tier === tier.key);
  const activeInTier = inTier.filter((activity) => !activity.archived);
  const archived = inTier.filter((activity) => activity.archived);
  const rowFor = (activity) => {
    if (open?.id !== activity.id) return activity.archived ? archivedRow(activity) : activeRow(activity, activeInTier, tier);
    return open.kind === 'edit' ? editRow(activity, data) : confirmRow(activity, data);
  };

  return h('section', { class: `tier-col tier-${tier.key}`, 'aria-labelledby': `tier-title-${tier.key}` },
    h('div', { class: 'tier-head' },
      tierBadge(tier.key, activeInTier.length > 0 ? tierBadgeText(tier, activeInTier) : tier.name[0]),
      h('h2', { id: `tier-title-${tier.key}` }, tier.name),
      h('span', { class: 'tier-rule' }, tier.rule)),
    h('p', { class: 'tier-summary' }, tierSummary(tier, activeInTier)),
    activeInTier.length > 0
      ? h('ul', { class: 'act-list' }, activeInTier.map(rowFor))
      : h('p', { class: 'empty' }, `No ${tier.name.toLowerCase()} activities. Add one below.`),
    archived.length > 0 && [
      h('h3', { class: 'archived-title' }, `Archived (${archived.length})`),
      h('ul', { class: 'act-list' }, archived.map(rowFor)),
    ],
    addForm(tier, activeInTier));
}

function maxScoreBlock({ scoring, phase, activities }) {
  const sum = (tierKey) => activities
    .filter((activity) => activity.tier === tierKey && !activity.archived)
    .reduce((total, activity) => total + activity.points, 0);
  return h('div', { class: 'max-score' },
    h('div', null,
      h('p', { class: 'caps' }, 'Maximum possible score'),
      h('p', { class: 'max-figure' }, h('b', { id: 'max-score' }, formatNumber(scoring.max_points)), ' points')),
    h('p', { class: 'max-sum' },
      `${pointsLabel(sum('daily'))} a day × ${plural(phase.total_days, 'day')}`,
      h('span', { class: 'sep' }, ' + '),
      `${pointsLabel(sum('weekly'))} a week × ${plural(phase.weeks.length, 'week')}`,
      h('span', { class: 'sep' }, ' + '),
      `${pointsLabel(sum('monthly'))} once`));
}

export function mount(node) {
  root = node;
}

export function render(data) {
  fill(root,
    h('header', { class: 'view-head' },
      h('h1', { class: 'view-title', id: 'title-activities' }, 'Activities'),
      h('p', { class: 'view-lead' }, 'What people can tick off each day. Changes show up on the public site straight away.')),
    maxScoreBlock(data),
    h('ul', { class: 'facts' },
      h('li', null, h('b', null, 'Changing points'), ' re-scores every check-in that includes the activity, so the leaderboard can move.'),
      h('li', null, h('b', null, 'Archiving'), ' hides an activity from the check-in list. Points already earned for it stay, and the maximum score drops.'),
      h('li', null, h('b', null, 'Deleting'), ' is only possible while nobody has logged the activity. After that, archive it instead.'),
      h('li', { class: 'facts-trackers' },
        h('span', null, 'The downloadable ', h('b', null, 'PDF and Excel trackers'), ' follow this list automatically.'),
        h('span', { class: 'facts-links' },
          linkButton('Preview PDF', '/api/tracker.pdf', { iconName: 'download', class: 'btn-quiet', download: '' }),
          linkButton('Preview Excel', '/api/tracker.xlsx', { iconName: 'download', class: 'btn-quiet', download: '' })))),
    h('div', { class: 'tier-cols' }, TIERS.map((tier) => tierColumn(tier, data))));
}
