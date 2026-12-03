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
// check-in is being saved, or while another sheet is open (public/js/prompt-timing.js).
// The question about reminders comes first: in a page load in which that one opened,
// this one waits for a later visit.

import { avatar, cameraBadge } from '../avatar.js';
import { el, fill, icon } from '../dom.js';
import { createPromptTiming } from '../prompt-timing.js';
import { isAnySheetOpen, sheetBehaviour } from '../sheet.js';
import { joinedInThisVisit, store } from '../store.js';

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
  const timing = createPromptTiming();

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

  /** Shows the question to `memberId` if that is still right. Returns whether it did. */
  function showNow(memberId) {
    const member = store.me?.user;
    if (!member || member.id !== memberId || member.avatar_url || joinedInThisVisit(memberId) || wasAsked(memberId)) return false;
    if (isAnySheetOpen() || isSaving()) return false;
    rememberAsked(memberId);
    draw(member);
    show();
    dialog.focus();
    return true;
  }

  return {
    /** Asks the signed-in member, once things have settled, if they should be asked. */
    offer() {
      timing.stop();
      const member = store.me?.user;
      if (!member || member.avatar_url || joinedInThisVisit(member.id) || wasAsked(member.id)) return;
      timing.start(() => showNow(member.id));
    },
    /** Signed out, or gone elsewhere: the question is not asked, and an open one goes away. */
    withdraw() {
      timing.stop();
      dialog.close();
    },
  };
}
