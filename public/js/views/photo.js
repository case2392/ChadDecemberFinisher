// The crop screen: adding or changing your profile photo. The person picks a picture
// (on a phone the picker offers the camera or the photo library), frames it in the
// circle, and "Use photo" saves exactly what the circle showed.
//
// The picture is moved with a finger or the mouse (pointer events, so touch and mouse
// are one code path), zoomed with two fingers, the wheel, the slider or the + and − keys,
// and moved with the arrow keys. It is drawn on a canvas: the site's security policy
// does not let an <img> show a picture from the device (a blob: address).

import { ApiError } from '../api.js';
import { frameRect, maxZoom, moveFrame, startFrame } from '../crop.js';
import { el, fill, icon } from '../dom.js';
import { createFormAlert, withBusyButton } from '../forms.js';
import { PhotoError, encodePhoto, readPhoto, releaseCanvas, toBase64 } from '../photo-file.js';
import { sheetBehaviour } from '../sheet.js';
import { savePhoto } from '../store.js';
import { toast } from '../toast.js';

/** How far one arrow key moves the picture, in pixels on screen; with Shift, further. */
const KEY_STEP = 8;
const KEY_STEP_LARGE = 32;
/** One press of +, − or the zoom buttons, and one notch of a mouse wheel. */
const ZOOM_STEP = 1.15;
const WHEEL_ZOOM_PER_PIXEL = 0.002;
const OFFLINE = "You're offline. Connect to the internet, then choose “Use photo” again.";
const UNEXPECTED = 'Something went wrong with that photo. Try again, or choose another photo.';

export function createPhotoSheet() {
  const heading = el('h2', { class: 'photo-title', id: 'photo-title' }, 'Profile photo');
  const lead = el('p', { class: 'photo-lead', id: 'photo-lead' });
  const status = el('div', { class: 'photo-status' });

  const canvas = el('canvas', { class: 'crop-canvas' });
  const stage = el('div', {
    class: 'crop-stage',
    tabindex: '0',
    role: 'application',
    'aria-roledescription': 'photo frame',
    'aria-label': 'Your photo in the circle',
    'aria-describedby': 'photo-keys',
  }, canvas, el('span', { class: 'crop-ring', 'aria-hidden': 'true' }));
  const keysNote = el('p', { class: 'sr-only', id: 'photo-keys' }, 'Use the arrow keys to move the photo, and the plus and minus keys to zoom.');
  const zoom = el('input', { type: 'range', class: 'crop-zoom', min: '1', max: '1', step: 'any', value: '1', 'aria-label': 'Zoom' });
  const zoomOut = el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Zoom out' }, icon('minus'));
  const zoomIn = el('button', { class: 'iconbtn', type: 'button', 'aria-label': 'Zoom in' }, icon('plus'));
  const framing = el('div', { class: 'crop', hidden: true },
    stage, keysNote, el('div', { class: 'crop-zoom-row' }, zoomOut, zoom, zoomIn));

  const alert = createFormAlert();
  const useLabel = el('span', {}, 'Use photo');
  const use = el('button', { class: 'btn btn-primary', type: 'button' }, useLabel, icon('check'));
  const another = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' }, 'Choose another photo');
  const cancel = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' }, 'Cancel');
  const actions = el('div', { class: 'photo-actions' }, use, el('div', { class: 'photo-actions-row' }, another, cancel));

  const dialog = el('dialog', { class: 'sheet photo-sheet', 'aria-labelledby': 'photo-title', 'aria-describedby': 'photo-lead' },
    el('div', { class: 'sheet-body' }, heading, lead, status, framing, alert.root, actions));

  /** The picture being framed (a canvas), its frame, and whether it is being saved. */
  let picture = null;
  let frame = null;
  let busy = false;
  /** Counts the pictures chosen, so a slow read of an older one is dropped. */
  let readings = 0;
  let fileInput = null;
  let drawRequest = 0;
  /** Where each finger or the mouse is on the stage while it presses: pointer id → { x, y }. */
  const pointers = new Map();

  const show = sheetBehaviour(dialog, { onClose: reset });

  /** A message under the stage. The stage gives up some height for it, so the message and the buttons stay in view. */
  function showAlert(message) {
    alert.show(message);
    dialog.classList.add('has-alert');
    alert.root.scrollIntoView({ block: 'nearest' });
  }

  function clearAlert() {
    alert.clear();
    dialog.classList.remove('has-alert');
  }

  // ---------------------------------------------------------------- choosing a picture

  /**
   * Opens the device's picker. It must run inside the tap or key press that asked for
   * it, or the browser does not show the picker. Without `capture` a phone offers both
   * the camera and the photo library. The input exists only while it is in use, and
   * inside the open sheet when there is one, because outside it the page is inert.
   */
  function choose() {
    fileInput?.remove();
    const input = el('input', { type: 'file', accept: 'image/*', class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.remove();
      if (file) start(file);
    });
    // Closing the picker without a choice (where the browser says so) leaves things as they were.
    input.addEventListener('cancel', () => input.remove());
    fileInput = input;
    (dialog.open ? dialog : document.body).append(input);
    input.click();
  }

  async function start(file) {
    const reading = ++readings;
    clearAlert();
    showReading();
    show();
    try {
      const read = await readPhoto(file);
      if (reading !== readings || !dialog.open) {
        releaseCanvas(read);
        return;
      }
      setPicture(read);
    } catch (error) {
      if (reading !== readings || !dialog.open) return;
      showProblem(error instanceof PhotoError ? error.message : UNEXPECTED);
    }
  }

  // ---------------------------------------------------------------- what the sheet shows

  function showReading() {
    dropPicture();
    lead.textContent = '';
    fill(status, el('p', { class: 'sheet-loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Opening your photo…'));
    framing.hidden = true;
    use.hidden = true;
    another.hidden = true;
  }

  function showProblem(message) {
    lead.textContent = '';
    fill(status, el('p', { class: 'notice notice-error', role: 'alert' }, icon('alert'), el('span', {}, message)));
    framing.hidden = true;
    use.hidden = true;
    another.hidden = false;
    if (dialog.contains(document.activeElement) || document.activeElement === document.body) another.focus();
  }

  function setPicture(read) {
    picture = read;
    frame = startFrame(read.width, read.height);
    zoom.max = String(maxZoom(read.width, read.height));
    lead.textContent = matchMedia('(pointer: coarse)').matches
      ? 'Drag the photo to place it in the circle. Pinch or use the slider to zoom.'
      : 'Drag the photo to place it in the circle. Use the slider or the mouse wheel to zoom.';
    fill(status);
    framing.hidden = false;
    use.hidden = false;
    another.hidden = false;
    enableZoomButtons();
    render();
    stage.focus({ preventScroll: true });
  }

  /** The zoom buttons, except for a photo too small to be zoomed at all. */
  function enableZoomButtons() {
    const canZoom = Number(zoom.max) > 1;
    zoomIn.disabled = !canZoom;
    zoomOut.disabled = !canZoom;
  }

  function dropPicture() {
    if (picture) releaseCanvas(picture);
    picture = null;
    frame = null;
    pointers.clear();
  }

  /** Back to nothing when the sheet closes: the picture's memory is given back at once. */
  function reset() {
    readings += 1;
    dropPicture();
    releaseCanvas(canvas);
    fileInput?.remove();
    clearAlert();
    cancelAnimationFrame(drawRequest);
  }

  // ---------------------------------------------------------------- drawing

  function draw() {
    drawRequest = 0;
    if (!picture || framing.hidden) return;
    const size = Math.round(stage.clientWidth * Math.min(window.devicePixelRatio || 1, 3));
    if (size === 0) return;
    if (canvas.width !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    const { x, y, side } = frameRect(frame);
    context.drawImage(picture, x, y, side, side, 0, 0, size, size);
  }

  /** Shows the frame: the canvas on the next animation frame, the slider at once. */
  function render() {
    const range = Number(zoom.max) - 1;
    zoom.value = String(frame.zoom);
    zoom.style.setProperty('--fill', `${range > 0 ? ((frame.zoom - 1) / range) * 100 : 0}%`);
    zoom.setAttribute('aria-valuetext', `${Math.round(frame.zoom * 100)}%`);
    if (!drawRequest) drawRequest = requestAnimationFrame(draw);
  }

  new ResizeObserver(() => {
    if (picture) render();
  }).observe(stage);

  // ---------------------------------------------------------------- moving and zooming

  function stageSize() {
    return stage.getBoundingClientRect().width;
  }

  function stagePoint(event) {
    const box = stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function centre() {
    const size = stageSize();
    return { x: size / 2, y: size / 2 };
  }

  function move(change) {
    if (!frame || busy) return;
    frame = moveFrame(frame, { stage: stageSize(), ...change });
    render();
  }

  function zoomTo(value, at = centre()) {
    move({ from: at, to: at, zoom: value });
  }

  stage.addEventListener('pointerdown', (event) => {
    if (!frame || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, stagePoint(event));
  });

  stage.addEventListener('pointermove', (event) => {
    const before = pointers.get(event.pointerId);
    if (!before) return;
    const now = stagePoint(event);
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    pointers.set(event.pointerId, now);
    if (!other) {
      move({ from: before, to: now });
      return;
    }
    // Two fingers: the photo follows their midpoint and scales with their distance.
    const distanceBefore = Math.hypot(before.x - other.x, before.y - other.y);
    const distanceNow = Math.hypot(now.x - other.x, now.y - other.y);
    if (distanceBefore < 1) return;
    move({
      from: { x: (before.x + other.x) / 2, y: (before.y + other.y) / 2 },
      to: { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 },
      zoom: frame.zoom * (distanceNow / distanceBefore),
    });
  });

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    stage.addEventListener(type, (event) => pointers.delete(event.pointerId));
  }

  // Older iPhones zoom the whole page on a pinch despite touch-action; their own gesture events say so first.
  stage.addEventListener('gesturestart', (event) => event.preventDefault());

  stage.addEventListener('wheel', (event) => {
    if (!frame) return;
    event.preventDefault();
    zoomTo(frame.zoom * Math.exp(-event.deltaY * WHEEL_ZOOM_PER_PIXEL), stagePoint(event));
  }, { passive: false });

  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  stage.addEventListener('keydown', (event) => {
    if (!frame || event.altKey || event.ctrlKey || event.metaKey) return;
    const arrow = ARROWS[event.key];
    if (arrow) {
      const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
      const from = centre();
      move({ from, to: { x: from.x + arrow[0] * step, y: from.y + arrow[1] * step } });
    } else if (event.key === '+' || event.key === '=') {
      zoomTo(frame.zoom * ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      zoomTo(frame.zoom / ZOOM_STEP);
    } else {
      return;
    }
    event.preventDefault();
  });

  zoom.addEventListener('input', () => zoomTo(Number(zoom.value)));
  zoomIn.addEventListener('click', () => zoomTo(frame.zoom * ZOOM_STEP));
  zoomOut.addEventListener('click', () => zoomTo(frame.zoom / ZOOM_STEP));

  // ---------------------------------------------------------------- saving

  function setBusy(on) {
    busy = on;
    for (const control of [another, cancel, zoom, zoomIn, zoomOut]) control.disabled = on;
    stage.classList.toggle('is-busy', on);
    useLabel.textContent = on ? 'Saving…' : 'Use photo';
    use.lastElementChild.replaceWith(on ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : icon('check'));
    if (!on) enableZoomButtons();
  }

  function background() {
    return getComputedStyle(document.documentElement).getPropertyValue('--ink-800').trim() || '#ffffff';
  }

  async function usePhoto() {
    if (!picture || busy) return;
    clearAlert();
    if (navigator.onLine === false) {
      showAlert(OFFLINE);
      return;
    }
    await withBusyButton(use, async () => {
      setBusy(true);
      try {
        const bytes = await encodePhoto(picture, frameRect(frame), background());
        await savePhoto(toBase64(bytes));
        setBusy(false);
        dialog.close();
        toast('Your photo is saved.');
      } catch (error) {
        setBusy(false);
        // Signed out meanwhile: the app is showing the sign-in form behind the sheet.
        if (error.status === 401) {
          dialog.close();
          toast(error.message, { error: true });
          return;
        }
        // The server's own sentence, as it is (it is written to be shown to people).
        showAlert(error instanceof ApiError || error instanceof PhotoError ? error.message : UNEXPECTED);
      }
    });
  }

  use.addEventListener('click', usePhoto);
  another.addEventListener('click', choose);
  cancel.addEventListener('click', () => dialog.close());
  // Escape, or a tap on the dimmed backdrop (see sheet.js), does nothing while the photo
  // is being saved: the answer is on its way, and a refusal has to be seen.
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });

  return {
    /** Opens the picker; once a picture is chosen, the crop screen. Call it from a tap or key press. */
    choose,
    close: () => dialog.close(),
  };
}
