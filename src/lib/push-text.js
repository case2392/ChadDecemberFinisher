// What a notification says. The payload a push carries is small JSON that the service
// worker (public/sw.js) shows as it is: `{ title, body, url, tag }`. The title is the
// challenge's; the organizer's text may greet each member with {first_name}.

import { describeTime } from './dates.js';

export const FIRST_NAME = '{first_name}';

/** The first word of a display name: "Sam" for "Sam Lee". Empty when there is none. */
export function firstName(name) {
  return String(name ?? '').trim().split(/\s+/u)[0];
}

/**
 * `text` with every {first_name} replaced by the member's first name. Without a first
 * name the placeholder goes, together with the ", " that joins it to the sentence, and
 * a sentence that began with it begins with a capital letter instead.
 */
export function personalize(text, name) {
  const first = firstName(name);
  // A function, so that a name such as "$&" is inserted as it is written.
  if (first !== '') return text.replaceAll(FIRST_NAME, () => first);
  const without = text
    .replaceAll(`${FIRST_NAME}, `, '')
    .replaceAll(`, ${FIRST_NAME}`, '')
    .replaceAll(FIRST_NAME, '')
    .replace(/\s+([!?.,;:])/gu, '$1')
    .replace(/\s{2,}/gu, ' ')
    .trim();
  return text.startsWith(FIRST_NAME) ? without.charAt(0).toUpperCase() + without.slice(1) : without;
}

/** An automatic notification for one member. Reminders open the check-in; the rest the home page. */
export function automaticNotification(schedule, name, title) {
  return {
    title,
    body: personalize(schedule.message, name),
    url: schedule.audience === 'not_checked_in' ? '/#today' : '/',
    tag: `auto-${schedule.id}`,
  };
}

/** A one-time message from the organizer for one member. */
export function messageNotification(message, name, title) {
  return { title, body: personalize(message.body, name), url: '/', tag: `message-${message.id}` };
}

/**
 * The notification that confirms a device is set up. It names the earliest reminder
 * time, when there is one: `reminderTimes` are the times of the enabled automatic
 * notifications for members who have not checked in, sorted.
 */
export function testNotification(title, reminderTimes) {
  const reminder = reminderTimes.length > 0
    ? ` You'll get a reminder at ${describeTime(reminderTimes[0])} on days you haven't checked in.`
    : '';
  return { title, body: `Notifications are on.${reminder}`, url: '/', tag: 'test' };
}
