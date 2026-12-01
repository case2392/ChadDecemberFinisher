// Rules: why the challenge exists, how it works (written from the live settings and
// activity list, so it stays true when the organizer edits them), how to take part,
// and the box for people who would rather track on paper or in a spreadsheet.

import { el, fill, icon } from '../dom.js';
import {
  challengeDayLabel, dateOfInstant, formatBytes, formatNumber, kickoffParts, longDate, openingParts, plural, shortDate,
  weekRanges,
} from '../format.js';
import { deleteUpload, store, uploadTracker } from '../store.js';
import {
  TIER_KEYS, badgeText, groupByTier, hasMixedPoints, monthScope, monthlyTierNames, pointsEach,
} from '../tiers.js';
import { toast } from '../toast.js';
import { whySection } from '../why.js';

const extensionOf = (fileName) => (fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '');
/** The allowed types that are photos: one that is too big needs different advice than a document. */
const PHOTO_TYPES = ['jpg', 'jpeg', 'png', 'heic', 'webp'];

function allowedTypesSentence(extensions) {
  const names = extensions.map((extension) => extension.toUpperCase());
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/**
 * Why this file cannot be uploaded, in words, or null when it can be sent. `limits` is
 * the server's own `upload_limits`, so a refusal is explained before anything is sent.
 */
function reasonToRefuse(file, limits) {
  const extension = extensionOf(file.name);
  if (!limits.extensions.includes(extension)) {
    const kind = extension ? `a .${extension} file` : 'a file without a type';
    return `“${file.name}” is ${kind}, which can't be uploaded. Use a ${allowedTypesSentence(limits.extensions)} file.`;
  }
  if (file.size === 0) return `“${file.name}” is empty. Check the file and try again.`;
  if (file.size > limits.max_bytes) {
    const limit = formatBytes(limits.max_bytes);
    const size = formatBytes(file.size);
    // A file a few bytes too big rounds to the limit itself, and "is 5 MB. The limit is 5 MB" explains nothing.
    const stated = size === limit ? `just over ${limit}` : size;
    const advice = PHOTO_TYPES.includes(extension)
      ? 'choose a smaller photo, or upload a screenshot of it instead'
      : 'export it smaller, or upload a photo of it instead';
    return `“${file.name}” is ${stated}. The limit is ${limit}: ${advice}.`;
  }
  return null;
}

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

function howToTakePart() {
  return el('section', { class: 'rules-sec' },
    el('h2', { class: 'sec-head' }, 'How to take part'),
    el('p', {}, 'Points decide the standings. To be counted, log your activities online here (preferred), '
      + 'or upload a finished PDF or Excel tracker below. Starting late is fine.'));
}

export function createRulesView() {
  const dayChip = el('span', { class: 'daychip' });
  const whySlot = el('div', {});
  const howSlot = el('div', {});
  const fileNameLine = el('p', { class: 'track-name' });
  const uploadSlot = el('div', {});
  const feedback = el('div', { class: 'upload-state', 'aria-live': 'polite' });
  const filesSlot = el('div', {});
  const picker = el('input', { type: 'file', hidden: true, tabindex: '-1' });
  const typesLine = el('p', { class: 'drop-types' });
  const drop = el('button', { class: 'drop', type: 'button' }, icon('upload'), el('span', {}, 'Upload your finished tracker'));

  const track = el('section', { class: 'track', 'aria-labelledby': 'track-title' },
    el('h2', { class: 'track-title', id: 'track-title' }, 'Track on your own: PDF or Excel'),
    el('p', {}, 'Prefer paper? Download a tracker, fill it in, and upload it when you finish.'),
    el('div', { class: 'track-btns' },
      el('a', { class: 'btn btn-ghost', href: '/api/tracker.pdf', download: true }, icon('download'), 'PDF tracker'),
      el('a', { class: 'btn btn-ghost', href: '/api/tracker.xlsx', download: true }, icon('download'), 'Excel tracker')),
    fileNameLine, uploadSlot, feedback, filesSlot);

  const root = el('div', { class: 'view view-rules' },
    el('header', { class: 'page-head' }, el('h1', { class: 'page-title' }, 'Rules'), dayChip),
    whySlot, howSlot, howToTakePart(), track);

  let whyKey = null;
  let uploading = false;
  let deleting = false;
  let confirmingDelete = null;
  let wasSignedIn = null;

  // ---------------------------------------------------------------- upload

  function showFeedback(kind, message) {
    fill(feedback, el('p', { class: `notice notice-${kind}`, role: kind === 'error' ? 'alert' : null },
      icon(kind === 'ok' ? 'check' : 'alert'), el('span', {}, message)));
  }

  function showProgress(file) {
    const bar = el('i');
    const percent = el('span', {}, '0%');
    fill(feedback,
      el('div', { class: 'upload-file' }, el('b', {}, file.name), el('span', {}, formatBytes(file.size), ' · ', percent)),
      el('div', {
        class: 'progress', role: 'progressbar', 'aria-label': `Uploading ${file.name}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0,
      }, bar));
    return (fraction) => {
      const whole = Math.round(fraction * 100);
      bar.style.width = `${whole}%`;
      percent.textContent = whole === 100 ? 'Finishing…' : `${whole}%`;
      bar.parentElement.setAttribute('aria-valuenow', whole);
    };
  }

  function setUploading(busy) {
    uploading = busy;
    drop.disabled = busy;
    drop.setAttribute('aria-busy', String(busy));
    fill(drop,
      busy ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : icon('upload'),
      el('span', {}, busy ? 'Uploading…' : 'Upload your finished tracker'));
  }

  /**
   * How an upload ended. A big file takes a while, and whoever went to another tab
   * meanwhile is no longer looking at this view: they are told in a toast instead.
   */
  function report(kind, message) {
    if (root.isConnected) showFeedback(kind, message);
    else toast(message, { error: kind === 'error' });
  }

  async function send(file) {
    if (uploading) return;
    const refusal = reasonToRefuse(file, store.state.upload_limits);
    if (refusal) {
      showFeedback('error', refusal);
      return;
    }
    const onProgress = showProgress(file);
    setUploading(true);
    try {
      const body = await uploadTracker(file, onProgress);
      report('ok', `Uploaded “${body.uploads[0]?.filename ?? file.name}”. The organizer can see it now.`);
    } catch (error) {
      report('error', error.message);
    } finally {
      setUploading(false);
    }
  }

  picker.addEventListener('change', () => {
    const [file] = picker.files;
    picker.value = '';
    if (file) send(file);
  });
  drop.addEventListener('click', () => picker.click());
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add('is-over');
    });
  }
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('is-over');
    const [file] = event.dataTransfer.files;
    if (file) send(file);
  });

  // ---------------------------------------------------------------- uploaded files

  /** Puts focus on a file's delete button, or on the upload button when that file is gone. */
  function focusFile(uploadId) {
    const row = filesSlot.querySelector(`[data-upload-id="${uploadId}"]`);
    (row?.querySelector('.iconbtn') ?? drop).focus({ preventScroll: true });
  }

  async function remove(upload) {
    // "Delete" stays on screen until the answer arrives; a second tap must not ask for the same file again.
    if (deleting) return;
    deleting = true;
    confirmingDelete = null;
    try {
      await deleteUpload(upload.id);
      fill(feedback);
      toast(`Deleted “${upload.filename}”.`);
    } catch (error) {
      renderFiles(store.me, store.state);
      showFeedback('error', error.message);
    } finally {
      deleting = false;
    }
    // The pressed button went with the redrawn row; focus is not left on nothing.
    if (root.isConnected && document.activeElement === document.body) focusFile(upload.id);
  }

  function askToDelete(uploadId) {
    const asked = confirmingDelete;
    confirmingDelete = uploadId;
    renderFiles(store.me, store.state);
    if (uploadId === null) focusFile(asked);
    else filesSlot.querySelector('.file-confirm button')?.focus();
  }

  function fileRow(upload, timeZone) {
    const uploaded = shortDate(dateOfInstant(upload.created_at, timeZone));
    const actions = confirmingDelete === upload.id
      ? el('span', { class: 'file-confirm' },
        el('button', { class: 'btn btn-danger', type: 'button', onclick: () => remove(upload) }, 'Delete'),
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => askToDelete(null) }, 'Keep'))
      : el('button', { class: 'iconbtn', type: 'button', 'aria-label': `Delete ${upload.filename}`, onclick: () => askToDelete(upload.id) }, icon('trash'));
    return el('li', { dataset: { uploadId: upload.id } },
      icon('file', 'ic file-ic'),
      el('span', { class: 'file-text' },
        el('b', {}, upload.filename),
        el('span', {}, formatBytes(upload.size), ' ', el('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), ' ', uploaded)),
      actions);
  }

  function renderFiles(me, state) {
    const uploads = me?.uploads ?? [];
    fill(filesSlot, uploads.length > 0 && el('ul', { class: 'files', 'aria-label': 'Your uploaded files' },
      uploads.map((upload) => fileRow(upload, state.settings.timezone))));
  }

  // ---------------------------------------------------------------- the rest of the page

  function renderUploadArea(me, { upload_limits: limits }) {
    picker.accept = limits.extensions.map((extension) => `.${extension}`).join(',');
    typesLine.textContent = `PDF, Excel, CSV, Numbers or a photo, up to ${formatBytes(limits.max_bytes)}.`;
    const signedIn = me !== null;
    if (signedIn === wasSignedIn) return;
    wasSignedIn = signedIn;
    fill(feedback);
    if (signedIn) {
      fill(uploadSlot, picker, drop, typesLine);
    } else {
      fill(uploadSlot, el('div', { class: 'track-signin' },
        el('a', { class: 'btn btn-ghost', href: '#today' }, 'Join or sign in to upload')));
    }
  }

  function renderFileName(me, { settings }) {
    const challenge = [settings.title, settings.subtitle].filter(Boolean).join(' ');
    const owner = me ? me.user.name : el('i', {}, 'Your Name');
    fill(fileNameLine, 'Name your file: ', el('b', {}, owner, ` - ${challenge}`));
  }

  function update() {
    const { state, me } = store;
    dayChip.textContent = challengeDayLabel(state);
    if (state.settings.why_text !== whyKey) {
      whyKey = state.settings.why_text;
      fill(whySlot, whySection(whyKey));
    }
    fill(howSlot, howItWorks(state));
    renderFileName(me, state);
    renderUploadArea(me, state);
    renderFiles(me, state);
  }

  return { el: root, update, destroy() {} };
}
