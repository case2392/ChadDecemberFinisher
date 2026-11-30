// Uploaded trackers: the paper and Excel trackers people sent in, with the shortcut to
// credit their points.

import { api } from './api.js';
import { confirmAction } from './dialog.js';
import { fill, h, icon } from './dom.js';
import { formatBytes, formatInstant, formatNumber, plural } from './format.js';
import { openEditParticipant } from './participant-dialogs.js';
import { findUser, setOverview } from './store.js';
import { button, downloadLink, toast } from './ui.js';

let nodes;

function storageMeter({ upload_bytes: used, upload_limit_bytes: limit }) {
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return [
    h('div', { class: 'meter-text' },
      h('span', { class: 'caps' }, 'Storage used'),
      h('span', null, h('b', null, formatBytes(used)), ` of ${formatBytes(limit)}`)),
    h('div', {
      class: 'meter', role: 'progressbar', 'aria-label': 'Storage used', 'aria-valuemin': 0, 'aria-valuemax': 100,
      'aria-valuenow': Math.round(share),
    }, h('i', { style: `width: ${Math.max(share, used > 0 ? 1 : 0)}%` })),
  ];
}

function creditCell(owner) {
  if (!owner) return null;
  if (owner.bonus_points === 0) return h('span', { class: 'chip chip-warn' }, 'Not credited yet');
  return h('span', { class: 'credited', title: owner.bonus_note || null },
    h('b', { class: 'num' }, formatNumber(owner.bonus_points)), ' pts credited');
}

function uploadDownloadLink(upload) {
  return downloadLink('Download', `/api/admin/uploads/${upload.id}`, {
    class: 'btn-quiet', id: `upload-${upload.id}-download`, 'aria-label': `Download ${upload.filename}`,
  });
}

async function confirmDelete(upload, owner) {
  const kept = owner && owner.bonus_points > 0
    ? `The ${plural(owner.bonus_points, 'tracker point')} already credited to ${owner.name} stay as they are.`
    : 'No points change.';
  const deleted = await confirmAction({
    eyebrow: 'Delete uploaded file',
    title: 'Delete this file?',
    body: [
      h('p', null, h('b', { class: 'wrap-anywhere' }, upload.filename)),
      h('p', null, `Uploaded by ${upload.user_name} (${formatBytes(upload.size)}). The file is deleted for good and cannot be downloaded again. ${kept}`),
    ],
    confirmLabel: 'Delete file',
    run: async () => setOverview(await api.delete(`/api/admin/uploads/${upload.id}`)),
  });
  if (deleted) toast('File deleted.');
}

function row(upload, timeZone) {
  const owner = findUser(upload.user_id);
  return h('tr', { dataset: { uploadId: upload.id } },
    h('td', { class: 'c-person' }, h('span', { class: 'cell-clip', title: upload.user_name }, upload.user_name)),
    h('td', { class: 'c-file' },
      h('div', { class: 'file-name' }, icon('file', 'ic file-ic'), h('span', null, upload.filename))),
    h('td', { class: 'c-size num', dataset: { label: 'Size' } }, formatBytes(upload.size)),
    h('td', { class: 'c-when', dataset: { label: 'Uploaded' } }, formatInstant(upload.created_at, timeZone)),
    h('td', { class: 'c-credit', dataset: { label: 'Tracker points' } }, creditCell(owner)),
    // The ids let keyboard focus find the same control again after the table is redrawn.
    h('td', { class: 'c-actions' }, h('div', { class: 'row-actions' },
      uploadDownloadLink(upload),
      owner && button('Credit points', {
        class: 'btn-quiet', id: `upload-${upload.id}-credit`, 'aria-label': `Credit tracker points to ${owner.name}`,
        onClick: () => openEditParticipant(owner.id, { focusTrackerPoints: true }),
      }),
      button('Delete', {
        class: 'btn-quiet btn-quiet-danger', id: `upload-${upload.id}-delete`, 'aria-label': `Delete ${upload.filename}`,
        onClick: () => confirmDelete(upload, owner),
      }))));
}

export function mount(root) {
  nodes = {
    storage: h('div', { class: 'storage' }),
    body: h('tbody'),
    empty: h('div', { class: 'empty-state' },
      h('p', { class: 'empty-title' }, 'No trackers uploaded yet'),
      h('p', null, 'When someone uploads a finished PDF or Excel tracker from the Rules page, it shows up here.')),
  };
  nodes.table = h('table', { class: 'table utable' },
    h('colgroup', null, ['person', 'file', 'size', 'when', 'credit', 'actions'].map((key) => h('col', { class: `c-${key}` }))),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Participant'),
      h('th', { scope: 'col' }, 'File'),
      h('th', { scope: 'col', class: 'num' }, 'Size'),
      h('th', { scope: 'col' }, 'Uploaded'),
      h('th', { scope: 'col' }, 'Tracker points'),
      h('th', { scope: 'col' }, h('span', { class: 'visually-hidden' }, 'Actions')))),
    nodes.body);

  fill(root,
    h('header', { class: 'view-head' },
      h('h1', { class: 'view-title', id: 'title-trackers' }, 'Uploaded trackers'),
      h('p', { class: 'view-lead' },
        'Finished paper and Excel trackers that people uploaded instead of logging online.')),
    h('div', { class: 'howto' },
      h('ol', { class: 'steps' },
        h('li', null, h('span', null, h('b', null, 'Download'), ' the file and open it.')),
        h('li', null, h('span', null, h('b', null, 'Read the total'), ' at the bottom of the tracker.')),
        h('li', null, h('span', null,
          'Choose ', h('b', null, 'Credit points'), ' and type that total. It is added to whatever the person logged online.'))),
      nodes.storage),
    h('div', { class: 'table-wrap' }, nodes.table),
    nodes.empty);
}

export function render(data) {
  fill(nodes.storage, storageMeter(data.storage));
  fill(nodes.body, data.uploads.map((upload) => row(upload, data.settings.timezone)));
  nodes.table.hidden = data.uploads.length === 0;
  nodes.empty.hidden = data.uploads.length > 0;
}
