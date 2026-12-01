// Join / sign in: shown in place of Today and Me while signed out. Two tabs, "I'm new"
// and "I've joined". A join lands on "My December"; a sign-in lands on Today.

import { el, fill, icon } from '../dom.js';
import {
  EMAIL_INPUT, createField, createFormAlert, digitsOnly, isValidPin, looksLikeEmail, pinInput, showServerError, withBusyButton,
} from '../forms.js';
import { monthName, openingSentence } from '../format.js';
import { join, signIn, store } from '../store.js';

const TABS = [
  { key: 'join', label: "I'm new" },
  { key: 'signin', label: "I've joined" },
];

function focusFirstInvalid(form) {
  form.querySelector('[aria-invalid="true"]')?.focus();
}

export function createAuthView({ mode, landAfterSignIn }) {
  const eyebrowSlot = el('div', {});
  const title = el('h1', { class: 'join-title' });
  const tabList = el('div', { class: 'seg seg-wide', role: 'tablist', 'aria-label': 'Join or sign in' });
  const panel = el('div', { role: 'tabpanel', id: 'auth-panel' });
  const root = el('div', { class: 'view view-auth' },
    el('header', { class: 'join-head' }, eyebrowSlot, title), tabList, panel);

  const joinForm = buildJoinForm();
  const signInForm = buildSignInForm();
  let activeTab = mode;
  let headKey = '';

  const tabButtons = TABS.map(({ key, label }) => el('button', {
    type: 'button', role: 'tab', id: `auth-tab-${key}`, 'aria-controls': 'auth-panel', onclick: () => showTab(key),
  }, label));
  tabList.append(...tabButtons);
  tabList.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = activeTab === 'join' ? 'signin' : 'join';
    showTab(next);
    tabButtons[TABS.findIndex((tab) => tab.key === next)].focus();
  });

  function showTab(key) {
    // Whatever email was typed follows the person to the other tab.
    const typedEmail = (activeTab === 'join' ? joinForm : signInForm).email.value;
    activeTab = key;
    const target = key === 'join' ? joinForm : signInForm;
    if (typedEmail && !target.email.value) target.email.value = typedEmail;
    TABS.forEach((tab, index) => {
      const selected = tab.key === key;
      tabButtons[index].classList.toggle('is-on', selected);
      tabButtons[index].setAttribute('aria-selected', String(selected));
      tabButtons[index].tabIndex = selected ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', `auth-tab-${key}`);
    renderPanel();
  }

  /** Shows a form in the panel. One that is already there stays put, so its focused field keeps the keyboard. */
  function mount(form) {
    if (form.parentNode !== panel) fill(panel, form);
  }

  function renderPanel() {
    const { settings } = store.state;
    if (activeTab === 'signin') {
      mount(signInForm.form);
    } else if (settings.registration_open) {
      joinForm.codeField.root.hidden = !settings.join_code_required;
      joinForm.note.textContent = joinNote(store.state);
      mount(joinForm.form);
    } else {
      fill(panel, el('div', { class: 'auth-closed' },
        el('p', { class: 'notice' }, icon('lock'),
          el('span', {}, el('b', {}, 'Sign-ups are closed for this challenge.'), ' Already joined? Choose “I’ve joined” to sign in.'))));
    }
  }

  function joinNote({ phase, settings }) {
    if (!phase.checkins_open) return `Check-ins open ${openingSentence(store.state)}.`;
    if (phase.status === 'after') return 'The challenge has ended, but you can still create an account.';
    return `Join anytime, even mid-${monthName(settings.start_date)}. Every day you log counts.`;
  }

  // ---------------------------------------------------------------- join

  function buildJoinForm() {
    const name = createField({
      id: 'join-name', label: 'Display name', hint: 'Shown on the leaderboard.',
      input: { type: 'text', autocomplete: 'name', autocapitalize: 'words', maxlength: 30, required: true },
    });
    const email = createField({
      id: 'join-email', label: 'Email', hint: 'Never shown publicly — only the organizer sees it.', input: EMAIL_INPUT,
    });
    const pin = createField({ id: 'join-pin', label: 'PIN', note: '(4–8 digits)', input: pinInput('new-password') });
    const confirm = createField({ id: 'join-pin-confirm', label: 'Confirm PIN', input: pinInput('new-password') });
    const codeField = createField({
      id: 'join-code', label: 'Join code', hint: 'The organizer shared this with the team.',
      input: { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: 40 },
    });
    [pin, confirm].forEach(digitsOnly);
    const alert = createFormAlert();
    const submit = el('button', { class: 'btn btn-primary', type: 'submit' }, el('span', {}, 'Join the challenge'), icon('arrow'));
    const note = el('p', { class: 'join-note' });
    const form = el('form', { class: 'form', novalidate: true },
      name.root, email.root,
      el('div', { class: 'field-row' }, pin.root, confirm.root),
      el('p', { class: 'hint hint-row' }, "You'll use your email and this PIN to sign in on another device."),
      codeField.root, alert.root, submit, note);

    function isValid() {
      const nameLength = [...name.value.trim()].length;
      const needsCode = store.state.settings.join_code_required;
      if (nameLength === 0) name.setError('Enter the name you want on the leaderboard.');
      else if (nameLength < 2 || nameLength > 30) name.setError('Use 2 to 30 characters for your name.');
      if (email.value.trim() === '') email.setError('Enter your email address.');
      else if (!looksLikeEmail(email.value)) email.setError("That doesn't look like an email address.");
      if (!isValidPin(pin.value)) pin.setError('Choose a PIN of 4 to 8 digits.');
      else if (confirm.value !== pin.value) confirm.setError("The two PINs don't match.");
      if (needsCode && codeField.value.trim() === '') codeField.setError('Enter the join code from the organizer.');
      return form.querySelector('[aria-invalid="true"]') === null;
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      alert.clear();
      if (!isValid()) {
        focusFirstInvalid(form);
        return;
      }
      const fields = { name: name.value.trim(), email: email.value.trim(), pin: pin.value };
      if (store.state.settings.join_code_required) fields.join_code = codeField.value.trim();
      withBusyButton(submit, async () => {
        landAfterSignIn('me');
        try {
          // No toast: "My December" is the welcome, and a toast would lie on top of its main button.
          await join(fields);
        } catch (error) {
          landAfterSignIn(null);
          showServerError(error, { name, email, pin, join_code: codeField }, alert);
        }
      });
    });

    return { form, email, codeField, note };
  }

  // ---------------------------------------------------------------- sign in

  function buildSignInForm() {
    const email = createField({ id: 'signin-email', label: 'Email', input: EMAIL_INPUT });
    const pin = createField({ id: 'signin-pin', label: 'PIN', input: pinInput('current-password') });
    digitsOnly(pin);
    const alert = createFormAlert();
    const submit = el('button', { class: 'btn btn-primary', type: 'submit' }, el('span', {}, 'Sign in'), icon('arrow'));
    const form = el('form', { class: 'form', novalidate: true },
      email.root, pin.root, alert.root, submit,
      el('p', { class: 'join-note' }, 'Forgot your PIN? Ask the organizer to reset it.'));

    function isValid() {
      if (email.value.trim() === '') email.setError('Enter the email you joined with.');
      else if (!looksLikeEmail(email.value)) email.setError("That doesn't look like an email address.");
      if (!isValidPin(pin.value)) pin.setError('Your PIN is 4 to 8 digits.');
      return form.querySelector('[aria-invalid="true"]') === null;
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      alert.clear();
      if (!isValid()) {
        focusFirstInvalid(form);
        return;
      }
      withBusyButton(submit, async () => {
        landAfterSignIn('today');
        try {
          await signIn({ email: email.value.trim(), pin: pin.value });
        } catch (error) {
          landAfterSignIn(null);
          showServerError(error, { email, pin }, alert);
          if (error.code === 'invalid_credentials') {
            pin.value = '';
            pin.control.focus();
          }
        }
      });
    });

    return { form, email };
  }

  // ---------------------------------------------------------------- lifecycle

  function renderHead({ settings }) {
    const key = JSON.stringify([settings.eyebrow, settings.title, settings.subtitle]);
    if (key === headKey) return;
    headKey = key;
    fill(eyebrowSlot, settings.eyebrow && el('p', { class: 'eyebrow' }, el('i'), settings.eyebrow));
    fill(title, settings.title, settings.subtitle && [' ', el('span', {}, settings.subtitle)]);
  }

  let shownFor = '';

  function update() {
    const { settings } = store.state;
    renderHead(store.state);
    // Rebuild the panel only when something it depends on changed, so typing is never interrupted.
    const { phase } = store.state;
    const key = JSON.stringify([settings.registration_open, settings.join_code_required, phase.status, phase.checkins_open]);
    if (key === shownFor) return;
    const firstRender = shownFor === '';
    shownFor = key;
    if (firstRender) showTab(settings.registration_open ? activeTab : 'signin');
    else renderPanel();
  }

  return {
    el: root,
    update,
    /** Today and Me both show this view while signed out; each opens on its own tab. */
    onRoute(route) {
      if (shownFor !== '' && store.state.settings.registration_open) showTab(route.mode);
    },
    destroy() {},
  };
}
