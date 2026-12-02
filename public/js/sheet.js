// What every sheet of the app does the same way. A sheet is a native <dialog> opened
// with showModal(), which gives the focus trap, Escape to close and the backdrop for
// free; this adds the two things the browser does not: a tap on the dimmed backdrop
// closes it, and the page behind it does not scroll while it is open.

/** What a wheel and a finger send when they try to scroll. */
const SCROLL_EVENTS = ['wheel', 'touchmove'];

/** True while any sheet is open, so that a sheet never opens on top of another. */
export function isAnySheetOpen() {
  return document.querySelector('dialog[open]') !== null;
}

/**
 * Wires `dialog` up as a sheet and returns `show()`, which opens it (doing nothing when
 * it is open already). `onClose` runs whenever it closes, however that happened.
 */
export function sheetBehaviour(dialog, { onClose = () => {} } = {}) {
  /**
   * Keeps the page behind the open sheet where it is: a wheel or a drag on the dimmed
   * area (which, like a tap there, lands on the dialog element itself) scrolls nothing.
   * It listens on the document, and only while the sheet is open: on the dialog alone a
   * browser scrolls for a wheel without asking, and left on for good it would make
   * every scroll of the page wait for this code.
   */
  function holdPage(event) {
    if (event.target === dialog && event.cancelable) event.preventDefault();
  }

  // A tap on the dimmed backdrop lands on the dialog element itself. It asks first, the
  // way Escape does (a cancelable "cancel" event), so a sheet that must stay open for now,
  // such as the crop screen while it saves, can say no to both in one place.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
  });
  dialog.addEventListener('close', () => {
    for (const type of SCROLL_EVENTS) document.removeEventListener(type, holdPage);
    onClose();
  });
  if (!dialog.isConnected) document.body.append(dialog);

  return function show() {
    if (dialog.open) return;
    dialog.showModal();
    for (const type of SCROLL_EVENTS) document.addEventListener(type, holdPage, { passive: false });
  };
}
