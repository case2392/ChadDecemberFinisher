// The "Reminders" row of Account settings: whether this device gets notifications, and
// the one thing to do about it here: Turn on, Turn off, How to turn on (the steps for
// an iPhone or iPad), or How to allow (when they are blocked); and, while they are on,
// "Send a test notification". Nothing of it shows while push is off at the server.

import { el } from '../dom.js';
import { createFormAlert, withBusyButton } from '../forms.js';
import { appleDevice } from '../push-device.js';
import { deviceNow, sendTest, status, turnOff, turnOn } from '../reminders.js';
import { store } from '../store.js';
import { toast } from '../toast.js';
import { blockedSentence, reminderSentence } from './reminders-sheet.js';

/** What the row says and offers for a device in `state`, on (`subscribed`) or not. */
function describe(state, push, subscribed) {
  const device = appleDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0) ?? 'iPhone';
  switch (state) {
    case 'ready':
      return subscribed
        ? { label: 'On', tone: 'on', action: 'off', hint: reminderSentence(push, { on: true }) }
        : { label: 'Off', tone: 'off', action: 'on', hint: reminderSentence(push) };
    case 'ios-home-screen':
      return { label: 'Off', tone: 'off', action: 'how', hint: `On an ${device}, reminders come to the app on your Home Screen.` };
    case 'ios-in-app':
      return { label: 'Off', tone: 'off', action: 'how', hint: "Reminders can't be turned on in this app's browser. Open the page in Safari." };
    case 'denied':
      return { label: 'Blocked', tone: 'blocked', action: 'allow', hint: blockedSentence() };
    case 'ios-too-old':
      return { label: 'Not available', tone: 'off', action: null, hint: `Reminders need iOS 16.4 or later. Update your ${device} in Settings > General > Software Update.` };
    default:
      return { label: 'Not available', tone: 'off', action: null, hint: "This browser can't show notifications from websites. Try Safari, Chrome, Edge or Firefox." };
  }
}

const ACTION_LABELS = { on: 'Turn on', off: 'Turn off', how: 'How to turn on', allow: 'How to allow' };

/** `sheet` is the reminders sheet (public/js/views/reminders-sheet.js). */
export function createRemindersRow({ sheet }) {
  const stateText = el('span', {});
  const stateTag = el('span', { class: 'setting-state' }, el('i', { class: 'dot', 'aria-hidden': 'true' }), stateText);
  const action = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' });
  const test = el('button', { class: 'btn btn-ghost btn-compact', type: 'button' }, 'Send a test notification');
  const alert = createFormAlert();
  const hint = el('p', { class: 'hint' });
  const root = el('div', { class: 'setting-row reminders-row', role: 'group', 'aria-labelledby': 'account-reminders-label' },
    el('div', { class: 'setting-head' },
      el('span', { class: 'setting-label', id: 'account-reminders-label' }, 'Reminders', ' ', el('span', { class: 'sr-only' }, 'on this device:')),
      stateTag),
    el('div', { class: 'setting-actions' }, action, test),
    alert.root,
    hint);
  /** What the action button does now: 'on', 'off', 'how', 'allow' or null. */
  let current = null;
  let state = null;

  function render() {
    const push = store.state.push;
    root.hidden = !push?.enabled;
    if (root.hidden) return;
    state = deviceNow();
    const checking = state === 'ready' && !status.known;
    const view = describe(state, push, status.subscribed);
    stateText.textContent = checking ? 'Checking…' : view.label;
    stateTag.dataset.tone = checking ? 'off' : view.tone;
    hint.textContent = view.hint;
    current = checking ? null : view.action;
    // A button keeps its place (and keyboard focus) while it works; only its words change.
    if (action.getAttribute('aria-busy') !== 'true') {
      action.hidden = current === null;
      if (current) action.textContent = ACTION_LABELS[current];
    }
    test.hidden = !(state === 'ready' && status.subscribed);
  }

  async function switchOn() {
    const memberId = store.me?.user.id;
    const { push } = store.state;
    // turnOn asks for the permission before anything is awaited, inside this tap.
    const { outcome, testError } = await turnOn({ memberId, publicKey: push.public_key });
    if (outcome === 'denied') {
      render();
      sheet.showDenied();
    } else if (outcome === 'dismissed') {
      alert.show("Notifications weren't turned on. Tap “Turn on” to try again.", 'info');
    } else {
      toast('Reminders are on.');
      if (testError) alert.show(testError.message);
    }
  }

  action.addEventListener('click', () => {
    alert.clear();
    if (current === 'how') {
      sheet.showHowTo(state);
      return;
    }
    if (current === 'allow') {
      sheet.showDenied();
      return;
    }
    const doing = current;
    withBusyButton(action, async () => {
      try {
        if (doing === 'on') {
          await switchOn();
        } else {
          await turnOff();
          toast('Reminders are off on this device.');
        }
      } catch (error) {
        alert.show(error.message);
      }
    }).then(render);
  });

  test.addEventListener('click', () => {
    alert.clear();
    withBusyButton(test, async () => {
      try {
        await sendTest();
        toast('Test notification sent. It should arrive in a moment.');
      } catch (error) {
        alert.show(error.message);
      }
    }).then(render);
  });

  return { root, render };
}
