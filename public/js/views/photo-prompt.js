// The one-time question "Add a profile photo?", for a member who has no photo yet.
//
// It is asked when a member comes back to the app or signs in, never in the page load
// in which they joined (My December is their welcome then), and at most once per member
// on a device: the moment it shows is remembered, so whatever they answer, or if they
// close it, it does not come back by itself. The photo button on My December stays.
//
// It must never get in the way of a check-in. It waits until the first render has
// settled, and it does not show at all in this page load once the person has touched or
// typed anything meanwhile (they came to do something; the next visit will do), while a
// check-in is being saved, or while another sheet is open.

import { avatar, cameraBadge } from '../avatar.js';
import { el, fill, icon } from '../dom.js';
import { isAnySheetOpen, sheetBehaviour } from '../sheet.js';
import { joinedInThisVisit, store } from '../store.js';

const SETTLE_MS = 900;
const askedKey = (memberId) => `df:photo-prompt:${memberId}`;
/** Members asked in this page load, for when the device will not store it. */
const askedNow = new Set();

function wasAsked(memberId) {
  if (askedNow.has(memberId)) return true;
  try {
    return localStorage.getItem(askedKey(memberId)) !== null;
  } catch {
    // Storage switched off: there is no way to remember the answer, so do not ask at all.
    return true;
  }
}

function rememberAsked(memberId) {
  askedNow.add(memberId);
  try {
    localStorage.setItem(askedKey(memberId), 'asked');
  } catch {
    // Remembered for this page load only.
  }
}

/**
 * `choosePhoto()` opens the picker (it has to run inside the tap on "Add a photo");
 * `isSaving()` is true while a check-in is being saved.
 */
export function createPhotoPrompt({ choosePhoto, isSaving }) {
  const body = el('div', { class: 'sheet-body' });
  // The sheet itself takes focus, not its first button: it opens without being asked for,
  // and a key pressed just then must not answer it. Tab goes on to the buttons.
  const dialog = el('dialog', {
    class: 'sheet prompt-sheet', tabindex: '-1', 'aria-labelledby': 'prompt-title', 'aria-describedby': 'prompt-text',
  }, body);
  const show = sheetBehaviour(dialog);
  /** The member a prompt is waiting to be shown to, with what stops the wait. */
  let waiting = null;

  function draw(member) {
    fill(body,
      el('div', { class: 'prompt-head' },
        el('span', { class: 'prompt-art' }, avatar(member, { className: 'avatar is-you', 'aria-hidden': 'true' }), cameraBadge()),
        el('div', {},
          el('h2', { class: 'prompt-title', id: 'prompt-title' }, 'Add a profile photo?'),
          el('p', { class: 'prompt-text', id: 'prompt-text' }, 'It shows on the leaderboard in place of your initial.'))),
      el('div', { class: 'prompt-actions' },
        el('button', {
          class: 'btn btn-primary',
          type: 'button',
          onclick: () => {
            dialog.close();
            choosePhoto();
          },
        }, el('span', {}, 'Add a photo'), icon('arrow')),
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => dialog.close() }, 'Not now')));
  }

  function stopWaiting() {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    window.removeEventListener('pointerdown', stopWaiting, true);
    window.removeEventListener('keydown', stopWaiting, true);
    document.removeEventListener('visibilitychange', waiting.onVisible);
    waiting = null;
  }

  function showNow() {
    const memberId = waiting.memberId;
    stopWaiting();
    const member = store.me?.user;
    if (!member || member.id !== memberId || member.avatar_url || joinedInThisVisit(memberId) || wasAsked(memberId)) return;
    if (isAnySheetOpen() || isSaving()) return;
    rememberAsked(memberId);
    draw(member);
    show();
    dialog.focus();
  }

  /** Waits for the page to settle, and for it to be in view, before asking. */
  function settle() {
    clearTimeout(waiting.timer);
    if (document.hidden) return;
    waiting.timer = setTimeout(showNow, SETTLE_MS);
  }

  return {
    /** Asks the signed-in member, once things have settled, if they should be asked. */
    offer() {
      stopWaiting();
      const member = store.me?.user;
      if (!member || member.avatar_url || joinedInThisVisit(member.id) || wasAsked(member.id)) return;
      waiting = { memberId: member.id, timer: 0, onVisible: () => settle() };
      window.addEventListener('pointerdown', stopWaiting, true);
      window.addEventListener('keydown', stopWaiting, true);
      document.addEventListener('visibilitychange', waiting.onVisible);
      const offered = waiting;
      document.fonts.ready.then(() => {
        if (waiting === offered) settle();
      });
    },
    /** Signed out, or gone elsewhere: the question is not asked, and an open one goes away. */
    withdraw() {
      stopWaiting();
      dialog.close();
    },
  };
}
