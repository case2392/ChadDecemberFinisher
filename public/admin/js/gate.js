// The password gate in front of the panel.

import { api } from './api.js';
import { busyWhile } from './ui.js';

const byId = (id) => document.getElementById(id);

function showError(message) {
  const error = byId('gate-error');
  error.textContent = message ?? '';
  error.hidden = !message;
  // The value has to be the word "true": an empty attribute means "not invalid".
  const password = byId('gate-password');
  if (message) password.setAttribute('aria-invalid', 'true');
  else password.removeAttribute('aria-invalid');
}

/** The server has no password to check against: explain how to set one up instead of a bare error. */
function showSetupHelp(message) {
  byId('gate-setup-message').textContent = message;
  byId('gate-setup').hidden = false;
  byId('gate-lead').hidden = true;
}

/**
 * Names the challenge on the gate. `settings` is passed when the caller has just read
 * the public state; otherwise it is fetched. Purely cosmetic, so a failure is ignored.
 */
async function showChallengeName(settings) {
  try {
    const { title, subtitle } = settings ?? (await api.get('/api/state')).settings;
    byId('gate-title').textContent = title;
    byId('gate-subtitle').textContent = subtitle;
  } catch {
    // The generic heading already in the page stays.
  }
}

/** Wires the form once. `onSignedIn` loads the panel and may throw an error to show here. */
export function initGate(onSignedIn) {
  const password = byId('gate-password');
  byId('gate-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showError(null);
    byId('gate-info').hidden = true;
    if (password.value === '') {
      showError('Enter the organizer password.');
      password.focus();
      return;
    }
    await busyWhile(byId('gate-submit'), async () => {
      try {
        await api.login(password.value);
        password.value = '';
        byId('gate-setup').hidden = true;
        byId('gate-lead').hidden = false;
        await onSignedIn();
      } catch (error) {
        if (error.code === 'admin_not_configured') showSetupHelp(error.message);
        else showError(error.message);
        password.select();
      }
    });
  });
}

/**
 * Shows the gate, optionally with a line saying why the organizer is seeing it again and
 * with the public settings when they are already at hand.
 */
export async function showGate(info, settings) {
  await showChallengeName(settings);
  showError(null);
  const infoLine = byId('gate-info');
  infoLine.textContent = info ?? '';
  infoLine.hidden = !info;
  byId('boot').hidden = true;
  byId('gate').hidden = false;
  byId('gate-password').focus();
}

export function hideGate() {
  byId('gate').hidden = true;
}
