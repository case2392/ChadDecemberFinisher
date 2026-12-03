// The reminders sheet, and the one-time question that opens it by itself.
//
// One sheet shows whichever of these the device needs:
// - "Turn on reminders?" where notifications can be turned on right here;
// - the steps for adding the site to the Home Screen of an iPhone or iPad, the only
//   place iOS delivers them;
// - "Open this page in Safari" inside another app's browser, which cannot do that;
// - how to allow notifications again once they have been blocked.
// Account settings opens the same sheet for "How to turn on" and "How to allow".
//
// The one-time question is asked once per member on a device (localStorage
// `df:push-prompt:<member id>`, written the moment it shows), when push is on at the
// server and this device is not on yet. It comes before the photo question: at most one
// of them opens by itself in a page load (public/js/prompt-timing.js). Unlike the photo
// question it may open in the page load of a sign-in, since that is how someone arrives
// in the app they have just added to their Home Screen, but not in the one in which they
// joined. It never opens over another sheet or while a check-in is being saved.

import { el, fill, icon } from '../dom.js';
import { clockTime } from '../format.js';
import { createFormAlert, withBusyButton } from '../forms.js';
import { createPromptTiming, mayAskInThisLoad } from '../prompt-timing.js';
import { appleDevice, settingsPlatform } from '../push-device.js';
import { deviceNow, isPromptable, refreshStatus, turnOn } from '../reminders.js';
import { isAnySheetOpen, sheetBehaviour } from '../sheet.js';
import { joinedInThisVisit, store } from '../store.js';
import { toast } from '../toast.js';

const askedKey = (memberId) => `df:push-prompt:${memberId}`;
/** Members asked in this page load, for when the device will not store it. */
const askedNow = new Map();

/**
 * Whether `memberId` has been asked on this device. The steps for the Home Screen and
 * the question in the Home Screen app are separate questions: on a device where the two
 * share their storage, having seen the steps does not stop the app from asking.
 */
function wasAsked(memberId, state) {
  let shown = askedNow.get(memberId) ?? null;
  try {
    shown ??= localStorage.getItem(askedKey(memberId));
  } catch {
    // Storage switched off: there is no way to remember the answer, so do not ask at all.
    return true;
  }
  return shown !== null && (shown === 'ready') === (state === 'ready');
}

function rememberAsked(memberId, state) {
  askedNow.set(memberId, state);
  try {
    localStorage.setItem(askedKey(memberId), state);
  } catch {
    // Remembered for this page load only.
  }
}

/** "Get a reminder at 7:00 PM on days you haven't checked in yet." or, with no reminder, the general line. */
export function reminderSentence(push, { on = false } = {}) {
  const earliest = push.reminder_times[0];
  if (!earliest) return on ? 'This device gets notifications from the challenge.' : 'Get notifications from the challenge.';
  const when = `a reminder at ${clockTime(earliest)} on days you haven't checked in yet.`;
  return on ? `This device gets ${when}` : `Get ${when}`;
}

/** The device's name for headings: "iPhone" or "iPad". */
function deviceName() {
  return appleDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0) ?? 'iPhone';
}

function stepList(steps) {
  return el('ol', { class: 'steps' }, steps.map((step, index) =>
    el('li', {}, el('span', { class: 'step-no', 'aria-hidden': 'true' }, String(index + 1)), el('span', { class: 'step-text' }, step))));
}

function art(kind) {
  if (kind === 'app') return el('img', { class: 'prompt-art app-art', src: '/icons/apple-touch-icon.png', alt: '', width: 48, height: 48 });
  return el('span', { class: `prompt-art bell-art is-${kind}`, 'aria-hidden': 'true' }, icon({ safari: 'compass', blocked: 'bell-off' }[kind] ?? 'bell'));
}

/** "This browser is set not to show notifications from this site." (or "This iPhone …"). */
export function blockedSentence() {
  const apple = appleDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  return apple ? `This ${apple} is set not to show notifications from this app.` : 'This browser is set not to show notifications from this site.';
}

/** How to allow notifications again, for this kind of device. */
function allowSteps() {
  const back = 'Come back here and turn reminders on.';
  switch (settingsPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0)) {
    case 'ios':
      return ['Open Settings > Notifications > Finisher.', 'Turn on “Allow Notifications”.', back];
    case 'android':
      return [
        ['Tap the icon to the left of the address, then “Permissions”.',
          el('small', {}, 'In the app on your Home Screen: touch and hold its icon, then tap “App info”.')],
        'Allow “Notifications”.',
        back,
      ];
    default:
      return ['Click the icon to the left of the address.', 'Allow notifications for this site.', `Reload the page. ${back}`];
  }
}

/** `isSaving()` is true while a check-in is being saved or failing to save. */
export function createRemindersSheet({ isSaving }) {
  const body = el('div', { class: 'sheet-body' });
  // The sheet itself takes focus, not its first button: it may open without being asked
  // for, and a key pressed just then must not answer it. Tab goes on to the buttons.
  const dialog = el('dialog', {
    class: 'sheet reminders-sheet', tabindex: '-1', 'aria-labelledby': 'reminders-title', 'aria-describedby': 'reminders-text',
  }, body);
  const show = sheetBehaviour(dialog);
  const timing = createPromptTiming();
  /** True while "Turn on reminders" is working; the sheet then stays open until it is done. */
  let busy = false;

  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });

  /** Opens the sheet (or redraws it in place), reading from the top. */
  function open() {
    show();
    dialog.focus();
    // Opening puts focus on the first button for a moment, which scrolls a long sheet down.
    dialog.scrollTop = 0;
  }

  function head(kind, title, text) {
    return el('div', { class: 'prompt-head' },
      art(kind),
      el('div', {},
        el('h2', { class: 'prompt-title', id: 'reminders-title' }, title),
        el('p', { class: 'prompt-text', id: 'reminders-text' }, text)));
  }

  function gotIt() {
    return el('div', { class: 'prompt-actions' },
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => dialog.close() }, el('span', {}, 'Got it'), icon('check')));
  }

  // ---------------------------------------------------------------- the variants

  function drawAsk() {
    const alert = createFormAlert();
    const label = el('span', {}, 'Turn on reminders');
    const turnOnButton = el('button', { class: 'btn btn-primary', type: 'button' }, label, icon('arrow'));
    turnOnButton.addEventListener('click', () => {
      alert.clear();
      const memberId = store.me?.user.id;
      const { push } = store.state;
      if (!memberId || !push?.enabled) {
        dialog.close();
        return;
      }
      withBusyButton(turnOnButton, async () => {
        busy = true;
        label.textContent = 'Turning on…';
        try {
          // turnOn asks for the permission before anything is awaited, inside this tap.
          const { outcome, testError } = await turnOn({ memberId, publicKey: push.public_key });
          if (outcome === 'denied') {
            drawDenied();
            open();
          } else if (outcome === 'dismissed') {
            alert.show("Notifications weren't turned on. Tap “Turn on reminders” to try again.", 'info');
          } else {
            dialog.close();
            toast('Reminders are on.');
            if (testError) toast(testError.message, { error: true });
          }
        } catch (error) {
          alert.show(error.message);
        } finally {
          busy = false;
          label.textContent = 'Turn on reminders';
        }
      });
    });
    fill(body,
      head('bell', 'Turn on reminders?', reminderSentence(store.state.push)),
      alert.root,
      el('div', { class: 'prompt-actions' },
        turnOnButton,
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => dialog.close() }, 'Not now')));
  }

  function drawSteps() {
    const name = deviceName();
    fill(body,
      head('app', `Get reminders on your ${name}`, `On an ${name} they come to the app on your Home Screen. Set it up once:`),
      stepList([
        ['Tap the Share button ', icon('share', 'ic ic-inline'), '.', el('small', {}, "Don't see it? Tap ••• first.")],
        'Choose “Add to Home Screen”, then “Add”.',
        'Open December Finisher from your Home Screen and sign in with your email and PIN.',
        'Tap “Turn on reminders”.',
      ]),
      gotIt());
  }

  function drawInApp() {
    const address = location.host;
    const copied = el('span', { class: 'sr-only', 'aria-live': 'polite' });
    const copyButton = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' }, 'Copy link');
    copyButton.addEventListener('click', async () => {
      const done = await copyText(`${location.origin}/`);
      copyButton.textContent = done ? 'Copied' : 'Copy link';
      copied.textContent = done ? 'Link copied.' : "Couldn't copy. Type the address into Safari instead.";
    });
    fill(body,
      head('safari', 'Open this page in Safari',
        "Reminders need this page added to your Home Screen from Safari, and the browser inside this app can't do that."),
      el('div', { class: 'link-box' }, el('span', { class: 'link-text' }, address), copyButton),
      el('p', { class: 'hint link-hint' }, 'Copy the link, open Safari and paste it into the address bar.'),
      copied,
      gotIt());
  }

  function drawDenied() {
    fill(body,
      head('blocked', 'Notifications are blocked', `${blockedSentence()} To get reminders, allow them:`),
      stepList(allowSteps()),
      gotIt());
  }

  // ---------------------------------------------------------------- the one-time question

  const PROMPTS = { ready: drawAsk, 'ios-home-screen': drawSteps, 'ios-in-app': drawInApp };

  /** Shows the question to `memberId` if that is still right. Returns whether it did. */
  function showNow(memberId, state) {
    const member = store.me?.user;
    if (!member || member.id !== memberId || !store.state.push?.enabled || wasAsked(memberId, state)) return false;
    if (deviceNow() !== state || isAnySheetOpen() || isSaving()) return false;
    rememberAsked(memberId, state);
    PROMPTS[state]();
    open();
    return true;
  }

  return {
    /**
     * Asks the signed-in member, once things have settled, if they should be asked.
     * Resolves to true when the question is waiting to open, false when it will not be asked.
     */
    async offer() {
      timing.stop();
      const member = store.me?.user;
      if (!member || !store.state.push?.enabled || joinedInThisVisit(member.id) || !mayAskInThisLoad()) return false;
      const state = deviceNow();
      if (!isPromptable(state) || wasAsked(member.id, state)) return false;
      if (state === 'ready' && await refreshStatus()) return false;
      if (store.me?.user.id !== member.id) return false;
      timing.start(() => showNow(member.id, state));
      return true;
    },
    /** Signed out, or gone elsewhere: the question is not asked, and an open sheet goes away. */
    withdraw() {
      timing.stop();
      if (!busy) dialog.close();
    },
    /** "How to turn on" in Account settings: the steps this device needs. */
    showHowTo(state) {
      if (state === 'ios-in-app') drawInApp();
      else drawSteps();
      open();
    },
    /** "How to allow" in Account settings, and the answer to a refused permission. */
    showDenied() {
      drawDenied();
      open();
    },
  };
}

/** Copies `text`; resolves to whether that worked. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
