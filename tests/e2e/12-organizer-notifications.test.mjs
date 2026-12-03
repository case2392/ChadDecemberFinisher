// The organizer's Notifications section: how many members have notifications on, the
// automatic notifications (add, edit, switch off and on, delete, the limit of ten, what
// went out today) and one-time messages, checked on screen, in the API, in what the
// public state tells the apps, and in what actually reaches members' devices. The
// devices are made on the stand-in push service (tests/support/push-service.mjs), which
// checks every push's VAPID token and decrypts it, so these tests read the very words a
// phone would show.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { MockPushService } from '../support/push-service.mjs';
import {
  Client, DESKTOP, PHONE, at, expectOk, fetchState, hasNoSidewaysScroll, idsByTier, joinByApi, launchBrowser, logByApi,
  openSite, resetChallenge, signInAsOrganizer,
} from './helpers.mjs';

const TODAY = '2026-12-10';
const NOW = at(TODAY, '20:00');
const MORNING = at(TODAY, '08:00');
const SMALL_PHONE = { width: 320, height: 568 };
const DEFAULT_MESSAGE = "{first_name}, you haven't checked in today. Tap to log your activities.";
const LIMIT_MESSAGE = 'You can have at most 10 automatic notifications. Delete one you no longer need first.';

let browser;
let api;
let push;
let title;
const people = {};
const devices = {};

const flat = (text) => text.replace(/\s+/g, ' ').trim();
const overview = async () => expectOk(await api.get('/api/admin/overview', { now: NOW }));
const reminderTimes = async () => (await fetchState(NOW)).push.reminder_times;
const scheduleAt = async (time) => (await overview()).push.schedules.filter((schedule) => schedule.time === time);
/** The first name the panel puts in place of {first_name} in its previews: the top member's. */
const exampleName = async () => (await overview()).users[0].name.split(' ')[0];

/** Runs the cron's work at `instant` on the test clock and returns its counts. */
async function tick(instant) {
  return expectOk(await new Client({ now: instant }).post('/api/test/tick', {}));
}

/** Turns notifications on for `person` on a new device of the stand-in push service. */
async function subscribe(person) {
  const device = push.newDevice();
  expectOk(await person.client.put('/api/me/push', device.subscription, { now: MORNING }));
  return device;
}

/** Waits until no one-time message is still going out, as the server sees it. */
async function messagesFinished() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const { messages } = (await overview()).push;
    if (messages.every((message) => message.pending === 0)) return messages;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('A one-time message was still sending after 10 seconds.');
}

// The evening of December 10. Ada has two devices with notifications on and has not
// checked in today; Ben has one and has; Cleo never turned notifications on.
before(async () => {
  api = await resetChallenge();
  const state = await fetchState(NOW);
  title = state.settings.title;
  const ids = idsByTier(state.activities);
  people.Ada = await joinByApi({ name: 'Ada Member', now: at('2026-12-03') });
  people.Ben = await joinByApi({ name: 'Ben Member', now: at('2026-12-03', '13:00') });
  people.Cleo = await joinByApi({ name: 'Cleo Member', now: at('2026-12-04') });
  await logByApi(people.Ada, '2026-12-09', ids.daily.slice(0, 4), at('2026-12-09'));
  await logByApi(people.Ben, TODAY, ids.daily.slice(0, 3), at(TODAY));
  push = await MockPushService.start();
  devices.ada = [await subscribe(people.Ada), await subscribe(people.Ada)];
  devices.ben = await subscribe(people.Ben);
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await push?.stop();
});

describe('the Notifications section', () => {
  let panel;
  let page;
  const view = () => page.locator('#view-notifications');
  const dialog = () => page.locator('dialog.dlg[open]').last();
  const toast = (text) => page.locator('#toasts .toast', { hasText: text });
  const noDialogLeft = () => page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);
  const rowAt = (time) => view().locator('.sched-row', { has: page.locator('.sched-time', { hasText: new RegExp(`^${time}$`) }) });
  const statusText = async () => flat(await view().locator('#push-status .push-figure').textContent());
  const focusedId = () => page.evaluate(() => document.activeElement?.id ?? null);
  /** Loads the section afresh, as after closing and opening the tab. */
  const reload = async () => {
    await panel.goto('/admin/#notifications');
    await view().locator('#push-status, #push-off').first().waitFor();
  };
  const fieldError = () => dialog().locator('[data-field="message"] .field-error');

  before(async () => {
    panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
    ({ page } = panel);
    await signInAsOrganizer(panel);
  });
  after(() => panel?.context.close());

  test('it is the tab after Settings, has its own address and names itself in the title', async () => {
    const tabs = await page.locator('#tabs .tab').evaluateAll((nodes) => nodes.map((tab) => tab.dataset.view));
    assert.equal(tabs.indexOf('notifications'), tabs.indexOf('settings') + 1);
    await page.locator('#tabs .tab[data-view="notifications"]').click();
    await view().locator('#push-status').waitFor();
    assert.equal(new URL(page.url()).hash, '#notifications');
    assert.equal(await page.locator('#tabs .tab[aria-current="page"]').getAttribute('data-view'), 'notifications');
    assert.equal(await view().locator('h1').textContent(), 'Notifications');
    assert.match(await page.title(), /^Notifications · Organizer · /);

    // The address itself opens it, through a reload too.
    await reload();
    assert.equal(await view().isVisible(), true);
    assert.deepEqual(await page.locator('#main > section.view:not([hidden])').evaluateAll((nodes) => nodes.map((node) => node.id)), ['view-notifications']);
    panel.watch.assertClean();
  });

  test('says how many members and devices have notifications on, as the API counts them', async () => {
    await reload();
    const { push: counts } = await overview();
    assert.deepEqual([counts.members, counts.devices], [2, 3]);
    assert.equal(await statusText(), '2 members have notifications on (3 devices)');
    assert.match(flat(await view().locator('#push-send .block-lead').textContent()), /the 2 members with notifications on \(3 devices\)/);
    panel.watch.assertClean();
  });

  test('lists the default 7:00 PM reminder, switched on, for members who have not checked in', async () => {
    await reload();
    const rows = view().locator('.sched-row');
    assert.equal(await rows.count(), 1);
    const row = rowAt('7:00 PM');
    assert.equal(await row.locator('.sched-audience').textContent(), "Members who haven't checked in yet");
    assert.equal(flat(await row.locator('.sched-message').textContent()), DEFAULT_MESSAGE);
    assert.equal(await row.locator('.sched-message .token').textContent(), '{first_name}', 'the placeholder is marked as one');
    assert.equal(await row.locator('.sched-meta').textContent(), 'Sent today: 0');
    const toggle = row.getByRole('switch', { name: 'Send the 7:00 PM notification' });
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await row.getByRole('button', { name: 'Edit the 7:00 PM notification' }).isVisible(), true);
    assert.equal(await row.getByRole('button', { name: 'Delete the 7:00 PM notification' }).isVisible(), true);
    assert.equal(await view().locator('#push-schedules .block-count').textContent(), '1 of 10');
    assert.equal(flat(await view().locator('.sched-when').textContent()), 'Sent every day of the challenge at the time shown (Central time).');
    panel.watch.assertClean();
  });

  test('adds an automatic notification: every field, the live count and preview, and the checks', async () => {
    await reload();
    const name = await exampleName();
    await view().getByRole('button', { name: 'Add an automatic notification' }).click();
    await dialog().waitFor();
    assert.equal(await dialog().locator('.dlg-title').textContent(), 'Add a notification');

    // Time: every quarter of an hour from 5:00 AM to 11:00 PM.
    const options = await dialog().locator('#schedule-time option').evaluateAll((nodes) => nodes.map((node) => [node.value, node.textContent]));
    assert.equal(options.length, 73);
    assert.deepEqual(options[0], ['05:00', '5:00 AM']);
    assert.deepEqual(options[1], ['05:15', '5:15 AM']);
    assert.deepEqual(options.at(-1), ['23:00', '11:00 PM']);
    assert.equal(options.some(([value]) => value === '12:00'), true);
    assert.equal(await focusedId(), 'schedule-time', 'the keyboard starts on the first field');

    // Who gets it: two choices.
    const choices = await dialog().locator('input[name="schedule-audience"]').evaluateAll((nodes) => nodes.map((node) => node.value));
    assert.deepEqual(choices, ['not_checked_in', 'everyone']);
    assert.match(flat(await dialog().locator('fieldset').innerText()), /Members who haven't checked in yet.*Everyone with notifications on/);
    assert.match(flat(await dialog().locator('[data-field="message"]').innerText()), /Tip: \{first_name\} is replaced with each member's first name\./);

    // An empty message is refused in the page, with nothing sent.
    let posted = 0;
    const countPosts = (request) => { if (request.method() === 'POST' && request.url().endsWith('/api/admin/push/schedules')) posted += 1; };
    page.on('request', countPosts);
    await dialog().getByRole('button', { name: 'Add notification' }).click();
    await fieldError().waitFor();
    assert.equal(await fieldError().textContent(), 'Write the message.');
    assert.equal(await page.locator('#schedule-message').getAttribute('aria-invalid'), 'true');
    assert.equal(await focusedId(), 'schedule-message');

    // The count follows the typing, and over 160 the message is refused.
    const counter = dialog().locator('[data-field="message"] .counter');
    await page.locator('#schedule-message').fill('x'.repeat(161));
    assert.equal(await counter.textContent(), '161 / 160');
    assert.equal(await counter.evaluate((node) => node.classList.contains('is-over')), true);
    await dialog().getByRole('button', { name: 'Add notification' }).click();
    await dialog().locator('[data-field="message"] .field-error', { hasText: '160' }).waitFor();
    assert.equal(await fieldError().textContent(), 'The message can be at most 160 characters long.');
    page.off('request', countPosts);
    assert.equal(posted, 0, 'neither was sent to the server');

    // Spaces and line breaks count as the server stores them; the preview shows an example name.
    await page.locator('#schedule-time').selectOption('08:15');
    await dialog().locator('input[value="everyone"]').check();
    await page.locator('#schedule-message').fill('  Good morning,   {first_name}!\nDrink some water  first.  ');
    const tidied = 'Good morning, {first_name}! Drink some water first.';
    assert.equal(await counter.textContent(), `${[...tidied].length} / 160`);
    const preview = dialog().locator('.notif-preview');
    assert.equal(await preview.locator('.phone-body').textContent(), `Good morning, ${name}! Drink some water first.`);
    assert.equal(await preview.locator('.phone-title').textContent(), title);
    assert.deepEqual(await preview.locator('.phone-app span').allTextContents(), ['Finisher', 'now']);
    assert.deepEqual(await preview.locator('.preview-caption span').allTextContents(), ['Preview', `as ${name} sees it`]);

    const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/admin/push/schedules'));
    await dialog().getByRole('button', { name: 'Add notification' }).click();
    await toast('Added the 8:15 AM notification.').waitFor();
    await noDialogLeft();
    assert.deepEqual((await sent).postDataJSON(), { time: '08:15', audience: 'everyone', message: tidied, enabled: true });
    const [added] = await scheduleAt('08:15');
    assert.deepEqual([added.message, added.audience, added.enabled, added.sent_today], [tidied, 'everyone', true, 0]);

    // Listed by time, before the evening reminder, and still there after a reload.
    await reload();
    assert.deepEqual(await view().locator('.sched-time').allTextContents(), ['8:15 AM', '7:00 PM']);
    assert.equal(await rowAt('8:15 AM').locator('.sched-audience').textContent(), 'Everyone with notifications on');
    assert.equal(await view().locator('#push-schedules .block-count').textContent(), '2 of 10');
    // Only reminders for members who have not checked in are announced to the apps.
    assert.deepEqual(await reminderTimes(), ['19:00']);

    // A second one, for members who have not checked in, at midday: 160 characters an emoji counts as one of.
    const long = `${'Go '.repeat(52)}🎉🎉🎉🎉`;
    await view().getByRole('button', { name: 'Add an automatic notification' }).click();
    await dialog().waitFor();
    assert.equal(await page.locator('#schedule-time').inputValue(), '12:00', 'a new one starts at noon');
    assert.equal(await dialog().locator('input[value="not_checked_in"]').isChecked(), true, 'for members who have not checked in');
    await page.locator('#schedule-time').selectOption('12:30');
    await page.locator('#schedule-message').fill(long);
    assert.equal(await counter.textContent(), '160 / 160');
    await dialog().getByRole('button', { name: 'Add notification' }).click();
    await toast('Added the 12:30 PM notification.').waitFor();
    assert.equal((await scheduleAt('12:30'))[0].message, long);
    assert.deepEqual(await reminderTimes(), ['12:30', '19:00']);
    panel.watch.assertClean();
  });

  test('edits one: time, who gets it and the message; nothing to save says so; leaving with changes asks first', async () => {
    await reload();
    const [before] = await scheduleAt('12:30');
    const row = rowAt('12:30 PM');

    // Opened and saved as it is.
    await row.getByRole('button', { name: 'Edit the 12:30 PM notification' }).click();
    await dialog().waitFor();
    assert.equal(await dialog().locator('.dlg-title').textContent(), '12:30 PM');
    assert.equal(await page.locator('#schedule-time').inputValue(), '12:30');
    assert.equal(await page.locator('#schedule-message').inputValue(), before.message);
    await dialog().getByRole('button', { name: 'Save changes' }).click();
    await toast('Nothing was changed.').waitFor();
    await noDialogLeft();
    assert.equal(await focusedId(), `schedule-edit-${before.id}`, 'the keyboard is back on Edit');

    // Changed, then Escape: it asks, "Keep editing" keeps the dialog and the text.
    await row.getByRole('button', { name: 'Edit the 12:30 PM notification' }).click();
    await dialog().waitFor();
    await page.locator('#schedule-time').selectOption('13:45');
    await dialog().locator('input[value="everyone"]').check();
    await page.locator('#schedule-message').fill('Lunch done, {first_name}? Log it before you forget.');
    assert.equal(await dialog().locator('.phone-body').textContent(), `Lunch done, ${await exampleName()}? Log it before you forget.`);
    await page.keyboard.press('Escape');
    await dialog().getByRole('heading', { name: 'Discard your changes?' }).waitFor();
    await dialog().getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(await page.locator('dialog[open]').count(), 1);
    assert.equal(await page.locator('#schedule-message').inputValue(), 'Lunch done, {first_name}? Log it before you forget.');

    const sent = page.waitForRequest((request) => request.method() === 'PATCH' && request.url().endsWith(`/api/admin/push/schedules/${before.id}`));
    await dialog().getByRole('button', { name: 'Save changes' }).click();
    await toast('Saved the 1:45 PM notification.').waitFor();
    await noDialogLeft();
    assert.deepEqual((await sent).postDataJSON(), {
      time: '13:45', audience: 'everyone', message: 'Lunch done, {first_name}? Log it before you forget.',
    }, 'only what changed is sent');
    const [after] = await scheduleAt('13:45');
    assert.deepEqual([after.id, after.audience, after.enabled], [before.id, 'everyone', true]);
    assert.deepEqual(await reminderTimes(), ['19:00'], 'no longer a reminder for those who have not checked in');

    await reload();
    assert.deepEqual(await view().locator('.sched-time').allTextContents(), ['8:15 AM', '1:45 PM', '7:00 PM']);
    assert.equal(await rowAt('1:45 PM').locator('.sched-audience').textContent(), 'Everyone with notifications on');

    // Changes thrown away on purpose leave it as it was.
    await rowAt('1:45 PM').getByRole('button', { name: 'Edit the 1:45 PM notification' }).click();
    await dialog().waitFor();
    await page.locator('#schedule-message').fill('Something else');
    await dialog().getByRole('button', { name: 'Close' }).click();
    await dialog().getByRole('button', { name: 'Discard changes' }).click();
    await noDialogLeft();
    assert.equal((await scheduleAt('13:45'))[0].message, 'Lunch done, {first_name}? Log it before you forget.');
    panel.watch.assertClean();
  });

  test('switches one off and on from its row, and the apps stop and start announcing the reminder', async () => {
    await reload();
    const [evening] = await scheduleAt('19:00');
    const toggle = () => rowAt('7:00 PM').getByRole('switch', { name: 'Send the 7:00 PM notification' });

    await toggle().click();
    await toast('The 7:00 PM notification is off.').waitFor();
    assert.equal((await scheduleAt('19:00'))[0].enabled, false);
    assert.deepEqual(await reminderTimes(), [], 'no reminder for those who have not checked in is left');
    assert.equal(await toggle().isChecked(), false);
    assert.equal(await rowAt('7:00 PM').evaluate((node) => node.classList.contains('is-off')), true);
    assert.equal(await rowAt('7:00 PM').locator('.sched-state').textContent(), 'Off');
    assert.equal(await focusedId(), `schedule-switch-${evening.id}`, 'the keyboard stays on the switch');

    await reload();
    assert.equal(await toggle().isChecked(), false, 'still off after a reload');

    await toggle().click();
    await toast('The 7:00 PM notification is on.').waitFor();
    assert.equal((await scheduleAt('19:00'))[0].enabled, true);
    assert.deepEqual(await reminderTimes(), ['19:00']);
    await reload();
    assert.equal(await toggle().isChecked(), true);
    assert.equal(await rowAt('7:00 PM').locator('.sched-state').textContent(), 'On');
    panel.watch.assertClean();
  });

  test('deletes one only after asking, and Cancel keeps it', async () => {
    await reload();
    const [lunch] = await scheduleAt('13:45');
    const remove = () => rowAt('1:45 PM').getByRole('button', { name: 'Delete the 1:45 PM notification' });

    await remove().click();
    await dialog().waitFor();
    assert.equal(await dialog().locator('.dlg-title').textContent(), 'Delete the 1:45 PM notification?');
    assert.equal(flat(await dialog().locator('.dlg-body > p').first().textContent()), 'It stops being sent.');
    assert.equal(flat(await dialog().locator('.quote').textContent()), lunch.message);
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await noDialogLeft();
    assert.equal((await scheduleAt('13:45')).length, 1, 'still there');
    assert.equal(await rowAt('1:45 PM').count(), 1);

    await remove().click();
    await dialog().getByRole('button', { name: 'Delete notification' }).click();
    await toast('Deleted the 1:45 PM notification.').waitFor();
    await noDialogLeft();
    assert.deepEqual((await scheduleAt('13:45')), []);
    assert.equal(await rowAt('1:45 PM').count(), 0);
    await reload();
    assert.deepEqual(await view().locator('.sched-time').allTextContents(), ['8:15 AM', '7:00 PM']);
    panel.watch.assertClean();
  });

  test('a notification deleted in another tab: its switch says so and goes back', async () => {
    expectOk(await api.post('/api/admin/push/schedules', { time: '21:15', audience: 'everyone', message: 'Gone soon' }));
    await reload();
    const [gone] = await scheduleAt('21:15');
    expectOk(await api.delete(`/api/admin/push/schedules/${gone.id}`));
    panel.watch.expectFailure({ status: 404, method: 'PATCH', path: `/api/admin/push/schedules/${gone.id}` });
    const toggle = rowAt('9:15 PM').getByRole('switch', { name: 'Send the 9:15 PM notification' });
    await toggle.click();
    await page.locator('#toasts .toast-error', { hasText: "We couldn't find that notification." }).waitFor();
    assert.equal(await toggle.isChecked(), true, 'the switch shows what is true again');
    await reload();
    assert.equal(await rowAt('9:15 PM').count(), 0);
    panel.watch.assertClean();
  });

  test('explains the limit of ten, and shows the refusal if the tenth is added elsewhere meanwhile', async () => {
    await reload();
    const extra = ['06:00', '06:15', '06:30', '06:45', '07:00', '07:15', '07:30'];
    for (const time of extra) {
      expectOk(await api.post('/api/admin/push/schedules', { time, audience: 'everyone', message: `Morning ${time}`, enabled: false }));
    }
    // Nine now. The organizer opens the form; meanwhile a tenth is added from another tab.
    await page.locator('#refresh').click();
    await toast('Everything is up to date.').waitFor();
    assert.equal(await view().locator('#push-schedules .block-count').textContent(), '9 of 10');
    await view().getByRole('button', { name: 'Add an automatic notification' }).click();
    await dialog().waitFor();
    await page.locator('#schedule-message').fill('One too many');
    expectOk(await api.post('/api/admin/push/schedules', { time: '22:00', audience: 'everyone', message: 'Tenth', enabled: false }));
    panel.watch.expectFailure({ status: 409, method: 'POST', path: '/api/admin/push/schedules' });
    await dialog().getByRole('button', { name: 'Add notification' }).click();
    const error = dialog().locator('.form-error');
    await error.waitFor();
    assert.equal(flat(await error.textContent()), LIMIT_MESSAGE);
    // Cancel is a decision of its own: it closes without asking.
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await noDialogLeft();

    await reload();
    assert.equal(await view().locator('.sched-row').count(), 10);
    assert.equal(await view().locator('#push-schedules .block-count').textContent(), '10 of 10');
    assert.equal(await page.locator('#schedule-add').isDisabled(), true);
    assert.equal(
      flat(await page.locator('#schedule-limit').textContent()),
      'You have 10 automatic notifications, the most there can be. Delete one you no longer need to add another.',
    );

    // Back to the two this file works with.
    for (const schedule of (await overview()).push.schedules) {
      if (schedule.message.startsWith('Morning') || schedule.message === 'Tenth') {
        expectOk(await api.delete(`/api/admin/push/schedules/${schedule.id}`));
      }
    }
    await reload();
    assert.equal(await page.locator('#schedule-add').isDisabled(), false);
    assert.equal(await page.locator('#schedule-limit').count(), 0);
    panel.watch.assertClean();
  });

  test('"Sent today" counts the devices the evening reminder reached, and they read the right words', async () => {
    push.reset();
    const [evening] = await scheduleAt('19:00');
    const counts = await tick(at(TODAY, '19:05'));
    assert.deepEqual([counts.attempted, counts.sent, counts.automatic], [2, 2, 2], 'Ada has not checked in, on two devices');
    assert.deepEqual(push.problems(), []);
    for (const device of devices.ada) {
      assert.deepEqual(push.notifications(device), [{
        title, body: "Ada, you haven't checked in today. Tap to log your activities.", url: '/#today', tag: `auto-${evening.id}`,
      }]);
    }
    assert.deepEqual(push.notifications(devices.ben), [], 'Ben has checked in');

    await reload();
    assert.equal(await rowAt('7:00 PM').locator('.sched-meta').textContent(), 'Sent today: 2');
    assert.equal(await rowAt('8:15 AM').locator('.sched-meta').textContent(), 'Sent today: 0');
    panel.watch.assertClean();
  });

  test('sends a one-time message: the checks, the count, Cancel, then the exact words on every device', async () => {
    push.reset();
    await reload();
    const name = await exampleName();
    const box = page.locator('#push-message');
    const form = view().locator('#push-send-form');
    const counter = form.locator('[data-field="message"] .counter');
    const error = form.locator('[data-field="message"] .field-error');
    assert.equal(await counter.textContent(), '0 / 160');
    assert.equal(await form.locator('.phone-body').textContent(), 'Your message shows here.');
    assert.match(flat(await form.innerText()), /Tip: \{first_name\} is replaced with each member's first name\./);
    let posted = 0;
    const countPosts = (request) => { if (request.method() === 'POST' && request.url().endsWith('/api/admin/push/messages')) posted += 1; };
    page.on('request', countPosts);

    // Nothing written: refused in the page.
    await page.getByRole('button', { name: 'Send now' }).click();
    await error.waitFor();
    assert.equal(await error.textContent(), 'Write the message.');
    assert.equal(await box.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('dialog[open]').count(), 0);

    // Too long: the count goes over and it is refused too.
    await box.fill('y'.repeat(165));
    assert.equal(await counter.textContent(), '165 / 160');
    await page.getByRole('button', { name: 'Send now' }).click();
    await form.locator('[data-field="message"] .field-error', { hasText: '160' }).waitFor();
    assert.equal(await error.textContent(), 'The message can be at most 160 characters long.');
    assert.equal(await page.locator('dialog[open]').count(), 0);

    // The preview follows the typing, with an example name.
    const text = 'Pizza at 6 tonight, {first_name}! Bring your December stories.';
    await box.fill(text);
    assert.equal(await counter.textContent(), `${text.length} / 160`);
    assert.equal(await form.locator('.phone-body').textContent(), `Pizza at 6 tonight, ${name}! Bring your December stories.`);

    // The confirmation names how many members; Cancel sends nothing and keeps the text.
    await page.getByRole('button', { name: 'Send now' }).click();
    await dialog().waitFor();
    assert.equal(await dialog().locator('.dlg-title').textContent(), 'Send this to 2 members now?');
    assert.equal(await dialog().locator('.phone-body').textContent(), `Pizza at 6 tonight, ${name}! Bring your December stories.`);
    assert.match(flat(await dialog().locator('.dlg-body').textContent()), /It goes to their 3 devices straight away/);
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await noDialogLeft();
    assert.equal(posted, 0, 'nothing was sent to the server');
    assert.deepEqual((await overview()).push.messages, []);
    assert.equal(await box.inputValue(), text);
    assert.equal(await focusedId(), 'push-send-button', 'the keyboard is back on Send now');

    // Sent.
    await page.getByRole('button', { name: 'Send now' }).click();
    await dialog().getByRole('button', { name: 'Send now' }).click();
    await toast('Sending to 2 members now.').waitFor();
    await noDialogLeft();
    page.off('request', countPosts);
    assert.equal(posted, 1);
    assert.equal(await box.inputValue(), '', 'the box is empty again');
    assert.equal(await counter.textContent(), '0 / 160');

    await push.waitFor(3);
    assert.deepEqual(push.problems(), []);
    const [message] = await messagesFinished();
    assert.deepEqual([message.body, message.total, message.sent, message.failed], [text, 3, 3, 0]);
    for (const device of devices.ada) {
      assert.deepEqual(push.notifications(device), [{
        title, body: 'Pizza at 6 tonight, Ada! Bring your December stories.', url: '/', tag: `message-${message.id}`,
      }]);
    }
    assert.deepEqual(push.notifications(devices.ben), [{
      title, body: 'Pizza at 6 tonight, Ben! Bring your December stories.', url: '/', tag: `message-${message.id}`,
    }]);

    // Its state, after the section's own Refresh.
    await view().getByRole('button', { name: 'Refresh the recent messages' }).click();
    await toast('Everything is up to date.').waitFor();
    const row = view().locator(`.msg-row[data-message-id="${message.id}"]`);
    assert.equal(flat(await row.locator('.msg-body').textContent()), text);
    assert.equal(await row.getAttribute('data-state'), 'sent');
    assert.equal(flat(await row.locator('.msg-state').textContent()), 'Sent');
    assert.equal(flat(await row.locator('.msg-detail').textContent()), 'to 3 devices');
    assert.equal(flat(await row.locator('.msg-when').textContent()), 'Dec 10, 8:00 PM');
    panel.watch.assertClean();
  });

  test('a second message goes out too; a device that is gone counts as failed and is dropped', async () => {
    push.reset();
    push.respondWith(410, devices.ben);
    await reload();
    await page.locator('#push-message').fill('Last week starts Monday. Finish strong!');
    await page.getByRole('button', { name: 'Send now' }).click();
    await dialog().getByRole('button', { name: 'Send now' }).click();
    await toast('Sending to 2 members now.').waitFor();
    await push.waitFor(3);
    const [second, first] = await messagesFinished();
    assert.deepEqual([second.body, second.total, second.sent, second.failed], ['Last week starts Monday. Finish strong!', 3, 2, 1]);
    for (const device of devices.ada) {
      assert.deepEqual(push.notifications(device).map((notification) => notification.body), ['Last week starts Monday. Finish strong!']);
    }

    await reload();
    // Newest first.
    assert.deepEqual(
      await view().locator('.msg-row').evaluateAll((rows) => rows.map((row) => Number(row.dataset.messageId))),
      [second.id, first.id],
    );
    const row = view().locator(`.msg-row[data-message-id="${second.id}"]`);
    assert.equal(flat(await row.locator('.msg-state').textContent()), 'Sent');
    assert.equal(flat(await row.locator('.msg-detail').textContent()), 'to 2 devices · 1 failed');
    // Ben's phone said it no longer exists, so it no longer counts.
    assert.equal(await statusText(), '1 member has notifications on (2 devices)');
    assert.equal((await overview()).users.find((user) => user.id === people.Ben.id).push_devices, 0);
    panel.watch.assertClean();
  });

  test('shows a message still going out as "Still sending", with how far it got', async () => {
    // Real sends finish in a moment here, so the overview this page receives is changed on its way in.
    await page.route('**/api/admin/overview', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.push.messages[0] = { ...body.push.messages[0], total: 40, sent: 25, failed: 0, pending: 15 };
      await route.fulfill({ response, json: body });
    });
    try {
      await reload();
      const row = view().locator('.msg-row').first();
      assert.equal(await row.getAttribute('data-state'), 'sending');
      assert.equal(flat(await row.locator('.msg-state').textContent()), 'Still sending');
      assert.equal(flat(await row.locator('.msg-detail').textContent()), '25 of 40 devices so far');
    } finally {
      await page.unroute('**/api/admin/overview');
    }
    panel.watch.assertClean();
  });

  test('the edit-participant dialog says whether the member gets notifications', async () => {
    await panel.goto('/admin/#participants');
    const open = async (person) => {
      await page.locator(`#view-participants tr[data-user-id="${person.id}"]`).getByRole('button', { name: `Edit details for ${person.name}` }).click();
      await dialog().waitFor();
      const line = flat(await dialog().locator('.push-line').textContent());
      await page.keyboard.press('Escape');
      await noDialogLeft();
      return line;
    };
    assert.equal(await open(people.Ada), 'Notifications: on (2 devices)');
    assert.equal(await open(people.Ben), 'Notifications: off');
    assert.equal(await open(people.Cleo), 'Notifications: off');

    const cleoDevice = await subscribe(people.Cleo);
    await page.locator('#refresh').click();
    await toast('Everything is up to date.').waitFor();
    assert.equal(await open(people.Cleo), 'Notifications: on (1 device)');
    expectOk(await people.Cleo.client.request('DELETE', '/api/me/push', { json: { endpoint: cleoDevice.endpoint } }));
    panel.watch.assertClean();
  });

  test('with nobody to send to, Send now says so and sends nothing', async () => {
    for (const device of devices.ada) {
      expectOk(await people.Ada.client.request('DELETE', '/api/me/push', { json: { endpoint: device.endpoint }, now: NOW }));
    }
    await reload();
    assert.equal(await statusText(), 'Nobody has notifications on yet');
    assert.match(flat(await view().locator('#push-send .block-lead').textContent()), /^Nobody has notifications on yet\./);
    let posted = 0;
    const countPosts = (request) => { if (request.method() === 'POST' && request.url().endsWith('/api/admin/push/messages')) posted += 1; };
    page.on('request', countPosts);
    await page.locator('#push-message').fill('Anyone there?');
    await page.getByRole('button', { name: 'Send now' }).click();
    const note = view().locator('.send-note');
    await note.locator('.notice').waitFor();
    assert.equal(flat(await note.textContent()), 'Nobody has notifications on yet, so there is no one to send this to.');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    page.off('request', countPosts);
    assert.equal(posted, 0);
    // The automatic notifications can still be looked after.
    assert.equal(await page.locator('#schedule-add').isDisabled(), false);
    panel.watch.assertClean();
  });
});

describe('on a phone', () => {
  for (const [label, viewport] of [['390 pixels wide', PHONE], ['320 pixels wide', SMALL_PHONE]]) {
    test(`fits a screen ${label}: rows, the add form and the confirmations`, async () => {
      const panel = await openSite(browser, { now: NOW, viewport });
      const { page } = panel;
      await signInAsOrganizer(panel);
      await page.locator('#tabs .tab[data-view="notifications"]').click();
      const view = page.locator('#view-notifications');
      await view.locator('.sched-row').first().waitFor();
      assert.equal(await hasNoSidewaysScroll(page), true);
      const tab = await page.locator('#tabs .tab[aria-current="page"]').boundingBox();
      assert.equal(tab.x >= 0 && tab.x + tab.width <= viewport.width, true, 'the open tab is in sight');

      // Each row: the time and its switch side by side, the words beneath them.
      const row = view.locator('.sched-row').first();
      const [time, toggle, words] = await Promise.all(['.sched-time', '.switch', '.sched-message'].map((selector) => row.locator(selector).boundingBox()));
      assert.equal(Math.abs((time.y + time.height / 2) - (toggle.y + toggle.height / 2)) < 12, true, 'time and switch on one line');
      assert.equal(words.y >= time.y + time.height, true, 'the message beneath them');
      assert.equal(toggle.x + toggle.width <= viewport.width - 8, true);

      // The add form fills the screen; the delete confirmation stays a box; nothing scrolls sideways.
      await view.getByRole('button', { name: 'Add an automatic notification' }).click();
      const dialog = page.locator('dialog.dlg[open]');
      await dialog.waitFor();
      const box = await dialog.boundingBox();
      assert.deepEqual([Math.round(box.width), Math.round(box.height)], [viewport.width, viewport.height]);
      await page.locator('#schedule-message').fill('Hello {first_name}');
      assert.equal(await hasNoSidewaysScroll(page), true);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);

      await row.getByRole('button', { name: /^Delete the / }).click();
      await dialog.waitFor();
      assert.equal((await dialog.boundingBox()).width < viewport.width, true, 'a confirmation stays a box');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0);

      // The one-time form's button takes the full width.
      const send = await page.locator('#push-send-button').boundingBox();
      const form = await page.locator('#push-send-form').boundingBox();
      assert.equal(Math.round(send.width), Math.round(form.width));
      assert.equal(await hasNoSidewaysScroll(page), true);
      panel.watch.assertClean();
      await panel.context.close();
    });
  }
});

describe('a site whose notification keys are not set up', () => {
  // The browser tests' second server has neither keys nor an organizer password, so the
  // panel cannot be opened there. Here the real overview reaches the page with
  // `push.configured` false, which is all the panel goes by.
  test('shows a short note that notifications are off, and nothing else', async () => {
    const panel = await openSite(browser, { now: NOW, viewport: DESKTOP });
    const { page } = panel;
    await page.route('**/api/admin/overview', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, push: { ...body.push, configured: false } } });
    });
    await signInAsOrganizer(panel);
    await page.locator('#tabs .tab[data-view="notifications"]').click();
    const view = page.locator('#view-notifications');
    await view.locator('#push-off').waitFor();
    assert.equal(flat(await view.locator('#push-off h2').textContent()), 'Notifications are off');
    assert.match(flat(await view.locator('#push-off').textContent()), /members can't turn notifications on and nothing is sent/);
    assert.deepEqual(await view.locator('h1').allTextContents(), ['Notifications']);
    for (const selector of ['#push-status', '#push-schedules', '#push-send', 'form', 'input', 'textarea', 'select', 'button']) {
      assert.equal(await view.locator(selector).count(), 0, `no ${selector}`);
    }
    // Nor does a member's edit dialog speak of notifications.
    await page.locator('#tabs .tab[data-view="participants"]').click();
    await page.getByRole('button', { name: `Edit details for ${people.Ada.name}` }).click();
    await page.locator('dialog.dlg[open]').waitFor();
    assert.equal(await page.locator('dialog.dlg[open] .push-line').count(), 0);
    assert.doesNotMatch(await page.locator('dialog.dlg[open]').innerText(), /notification/i);
    assert.equal(await hasNoSidewaysScroll(page), true);
    panel.watch.assertClean();
    await panel.context.close();
  });
});
