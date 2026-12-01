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
// { id, kind: 'edit' | 'archive' | 'delete', label, points, error, errorField }.
// `errorField` is the input the error is about, 'label' or 'points', or null when it is about neither.
let open = null;
// What has been typed into each tier's "add" form. `points: null` means "not touched: suggest the usual value".
const emptyDraft = () => ({ label: '', points: null, error: '', errorField: null });
const drafts = Object.fromEntries(TIERS.map((tier) => [tier.key, emptyDraft()]));
let busy = false;

/** Points of the active activities, added up per tier. */
function tierTotals(activities) {
  const totals = { daily: 0, weekly: 0, monthly: 0 };
  for (const activity of activities) {
    if (!activity.archived) totals[activity.tier] += activity.points;
  }
  return totals;
}

/** The same sum the server does, used only to preview a change before it is saved. */
function maxScoreOf(activities, phase) {
  const totals = tierTotals(activities);
  return totals.daily * phase.total_days + totals.weekly * phase.weeks.length + totals.monthly;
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

/** The first problem with a label and a points text as `{ message, field }`, or null when both are fine. */
function firstProblem(label, pointsText, pointsOptional = false) {
  const labelMessage = labelProblem(label);
  if (labelMessage) return { message: labelMessage, field: 'label' };
  const pointsMessage = pointsOptional && pointsText === '' ? null : pointsProblem(pointsText);
  return pointsMessage ? { message: pointsMessage, field: 'points' } : null;
}

/** Which input a refusal from the server is about: null when it names neither (the limit per tier, no connection). */
function fieldOf(failure) {
  return failure.field === 'label' || failure.field === 'points' ? failure.field : null;
}

/** What ties an input to the error line of its form: described by it, and marked invalid when the error is about it. */
function errorLink(errorId, state, field) {
  return { 'aria-describedby': errorId, 'aria-invalid': state.error && state.errorField === field ? 'true' : null };
}

/** The points most activities of a tier are worth, as the suggestion for a new one. */
function usualPoints(tierActivities) {
  const counts = new Map();
  for (const { points } of tierActivities) counts.set(points, (counts.get(points) ?? 0) + 1);
  const [usual] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return usual === undefined ? '' : String(usual);
}

/**
 * Runs one change against the server and redraws from its answer, announcing `message`
 * (with the new maximum when it moved). `closeOpenRow` ends the edit or confirmation
 * that led to the change. Returns false, doing nothing, while another change is still
 * under way; a refusal from the server is thrown for the caller to show.
 */
async function change(work, { message, closeOpenRow = false } = {}) {
  if (busy) return false;
  busy = true;
  root.setAttribute('aria-busy', 'true');
  const before = getOverview().scoring.max_points;
  try {
    const result = await work();
    if (closeOpenRow) open = null;
    setOverview(result);
    const after = result.scoring.max_points;
    if (message) toast(after === before ? message : `${message} Maximum possible score is now ${formatNumber(after)}.`);
    return true;
  } finally {
    busy = false;
    root.removeAttribute('aria-busy');
  }
}

/** For one-press changes that have no form to show a refusal in. */
async function changeOrToast(work, options) {
  try {
    return await change(work, options);
  } catch (failure) {
    toast(failure.message, 'error');
    return false;
  }
}

function redraw() {
  // Nothing to draw once a lost session has sent the panel back to the gate.
  const data = getOverview();
  if (data) render(data);
}

function focusIn(activityId, selector) {
  root.querySelector(`[data-activity-id="${activityId}"] ${selector}`)?.focus();
}

function openRow(activity, kind) {
  open = { id: activity.id, kind, label: activity.label, points: String(activity.points), error: '', errorField: null };
  redraw();
  focusIn(activity.id, kind === 'edit' ? 'input' : '.btn-ghost');
}

function closeRow(activityId) {
  open = null;
  redraw();
  focusIn(activityId, '[data-tool="edit"], [data-tool="restore"]');
}

/** Shows `message` in the row being edited and puts the keyboard on the input at fault, else on the label. */
function showOpenRowError(activityId, message, field) {
  open.error = message;
  open.errorField = field;
  redraw();
  focusIn(activityId, `#act-${field ?? 'label'}-${activityId}`);
}

async function move(activity, activeInTier, step) {
  const ids = activeInTier.map((entry) => entry.id);
  const from = ids.indexOf(activity.id);
  ids.splice(from + step, 0, ...ids.splice(from, 1));
  if (await changeOrToast(() => api.put('/api/admin/activities/order', { tier: activity.tier, ids }))) {
    // Keep the keyboard on the row that moved; at an end of the list its other arrow takes over.
    const [same, other] = step < 0 ? ['up', 'down'] : ['down', 'up'];
    const row = root.querySelector(`[data-activity-id="${activity.id}"]`);
    (row.querySelector(`[data-tool="${same}"]:not(:disabled)`) ?? row.querySelector(`[data-tool="${other}"]`)).focus();
  }
}

async function saveEdit(activity) {
  const label = tidy(open.label);
  const pointsText = open.points.trim();
  const problem = firstProblem(label, pointsText);
  if (problem) {
    showOpenRowError(activity.id, problem.message, problem.field);
    return;
  }
  const changes = {};
  if (label !== activity.label) changes.label = label;
  if (Number(pointsText) !== activity.points) changes.points = Number(pointsText);
  if (Object.keys(changes).length === 0) {
    closeRow(activity.id);
    return;
  }
  try {
    const saved = await change(() => api.patch(`/api/admin/activities/${activity.id}`, changes), { message: 'Saved.', closeOpenRow: true });
    if (saved) focusIn(activity.id, '[data-tool="edit"]');
  } catch (failure) {
    showOpenRowError(activity.id, failure.message, fieldOf(failure));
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
  const errorId = `act-error-${activity.id}`;
  const error = h('p', { class: 'field-error', id: errorId, role: 'alert', hidden: !open.error }, open.error);
  // A complaint about the last attempt goes away as soon as the organizer starts fixing it.
  const clearError = () => {
    open.error = '';
    error.textContent = '';
    error.hidden = true;
    labelInput.removeAttribute('aria-invalid');
    pointsInput.removeAttribute('aria-invalid');
  };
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
    ...errorLink(errorId, open, 'label'),
    onInput: (event) => {
      open.label = event.target.value;
      clearError();
    },
  });
  const pointsInput = h('input', {
    id: `act-points-${activity.id}`, class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off',
    value: open.points,
    ...errorLink(errorId, open, 'points'),
    onInput: (event) => {
      open.points = event.target.value;
      clearError();
      showPreview();
    },
  });
  showPreview();

  return h('li', { class: 'act-row is-open', dataset: { activityId: activity.id } },
    h('form', { novalidate: true, onSubmit: (event) => { event.preventDefault(); saveEdit(activity); } },
      h('div', { class: 'act-fields' },
        h('div', { class: 'field' }, h('label', { for: labelInput.id }, 'Label'), labelInput),
        h('div', { class: 'field' }, h('label', { for: pointsInput.id }, 'Points'), pointsInput)),
      preview,
      error,
      h('div', { class: 'act-confirm-buttons' },
        h('button', { type: 'submit', class: 'btn btn-primary btn-small' }, h('span', null, 'Save')),
        button('Cancel', { class: 'btn-ghost btn-small', onClick: () => closeRow(activity.id) }))));
}

function confirmRow(activity, data) {
  const archiving = open.kind === 'archive';
  const without = data.activities.filter((entry) => entry.id !== activity.id);
  const question = archiving
    ? "Archive this activity? It disappears from everyone's check-in list and from the trackers. "
      + (activity.times_logged > 0 ? `The ${plural(activity.times_logged, 'time')} it was logged keep their points. ` : '')
      + 'You can restore it later. '
    : "Delete this activity for good? It was never logged, so nobody's score changes. ";
  const run = archiving
    ? () => changeOrToast(() => api.patch(`/api/admin/activities/${activity.id}`, { archived: true }),
      { message: `Archived “${activity.label}”.`, closeOpenRow: true })
    : () => changeOrToast(() => api.delete(`/api/admin/activities/${activity.id}`),
      { message: `Deleted “${activity.label}”.`, closeOpenRow: true });

  return h('li', { class: 'act-row is-open', dataset: { activityId: activity.id } },
    h('div', { class: 'act-main' }, h('span', { class: 'act-label' }, activity.label)),
    h('p', { class: 'act-preview' }, question, maxScoreChange(data, without)),
    h('div', { class: 'act-confirm-buttons' },
      button(archiving ? 'Archive activity' : 'Delete activity', { class: archiving ? 'btn-primary btn-small' : 'btn-danger btn-small', onClick: run }),
      button('Cancel', { class: 'btn-ghost btn-small', onClick: () => closeRow(activity.id) })));
}

function archivedRow(activity) {
  const named = (verb) => `${verb} “${activity.label}”`;
  const restore = () => changeOrToast(
    () => api.patch(`/api/admin/activities/${activity.id}`, { archived: false }), { message: `Restored “${activity.label}”.` });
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

/** Redraws with `draft` in the tier's add form and puts the keyboard in it: on the input at fault, else on the label. */
function redrawAddForm(tier, draft) {
  drafts[tier.key] = draft;
  redraw();
  root.querySelector(`#add-${tier.key}-${draft.errorField ?? 'label'}`).focus();
}

async function addActivity(tier, form) {
  const draft = drafts[tier.key];
  const label = tidy(draft.label);
  const pointsText = form.elements.points.value.trim();
  // Points left empty are fine here (see below), so only a filled-in value is checked.
  const problem = firstProblem(label, pointsText, true);
  if (problem) {
    redrawAddForm(tier, { ...draft, error: problem.message, errorField: problem.field });
    return;
  }
  const body = { tier: tier.key, label };
  // Left empty, the server gives the activity its tier's standard points.
  if (pointsText !== '') body.points = Number(pointsText);
  try {
    const added = await change(() => api.post('/api/admin/activities', body), { message: `Added “${label}” to ${tier.name}.` });
    if (added) redrawAddForm(tier, emptyDraft());
  } catch (failure) {
    redrawAddForm(tier, { ...draft, error: failure.message, errorField: fieldOf(failure) });
  }
}

function addForm(tier, activeInTier) {
  const draft = drafts[tier.key];
  const labelId = `add-${tier.key}-label`;
  const pointsId = `add-${tier.key}-points`;
  const errorId = `${labelId}-error`;
  const error = h('p', { class: 'field-error', id: errorId, role: 'alert', hidden: !draft.error }, draft.error);
  const clearError = () => {
    draft.error = '';
    error.textContent = '';
    error.hidden = true;
    for (const input of form.querySelectorAll('input')) input.removeAttribute('aria-invalid');
  };
  const form = h('form', {
    class: 'add-act', novalidate: true,
    onSubmit: (event) => { event.preventDefault(); addActivity(tier, event.currentTarget); },
  },
  h('p', { class: 'add-title' }, `Add a ${tier.name.toLowerCase()} activity`),
  h('div', { class: 'act-fields' },
    h('div', { class: 'field' },
      h('label', { for: labelId }, 'Label'),
      h('input', {
        id: labelId, name: 'label', class: 'input', type: 'text', autocomplete: 'off', value: draft.label,
        ...errorLink(errorId, draft, 'label'),
        onInput: (event) => {
          draft.label = event.target.value;
          clearError();
        },
      })),
    h('div', { class: 'field' },
      h('label', { for: pointsId }, 'Points'),
      h('input', {
        id: pointsId, name: 'points', class: 'input input-number', type: 'text', inputmode: 'numeric', autocomplete: 'off',
        value: draft.points ?? usualPoints(activeInTier),
        ...errorLink(errorId, draft, 'points'),
        onInput: (event) => {
          draft.points = event.target.value;
          clearError();
        },
      }))),
  error,
  h('button', { type: 'submit', class: 'btn btn-ghost btn-small' }, icon('plus'), h('span', null, 'Add activity')));
  return form;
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

/** The maximum with its working: each tier's share and how it comes about, adding up to the figure beside it. */
function maxScoreBlock({ scoring, phase, activities }) {
  const totals = tierTotals(activities);
  const part = (figure, tierName, working) => [h('b', null, formatNumber(figure)), ` ${tierName} (${working})`];
  return h('div', { class: 'max-score' },
    h('div', null,
      h('p', { class: 'caps' }, 'Maximum possible score'),
      h('p', { class: 'max-figure' }, h('b', { id: 'max-score' }, formatNumber(scoring.max_points)), ' points')),
    h('p', { class: 'max-sum' },
      part(scoring.max_daily, 'daily', `${pointsLabel(totals.daily)} a day × ${plural(phase.total_days, 'day')}`),
      h('span', { class: 'sep' }, ' + '),
      part(scoring.max_weekly, 'weekly', `${pointsLabel(totals.weekly)} a week × ${plural(phase.weeks.length, 'week')}`),
      h('span', { class: 'sep' }, ' + '),
      part(scoring.max_monthly, 'monthly', 'each counts once')));
}

export function mount(node) {
  root = node;
  open = null;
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
