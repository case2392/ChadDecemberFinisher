// What a notification says. The payload a push carries is small JSON that the service
// worker (public/sw.js) shows as it is: `{ title, body, url, tag }`. The title is the
// challenge's; the organizer's text may greet each member with {first_name} and show
// the top three on the leaderboard with {top_3}.

import { describeTime } from './dates.js';
import { rankUsers } from './scoring.js';

export const FIRST_NAME = '{first_name}';
export const TOP_3 = '{top_3}';

/** What {top_3} says while nobody has a point. */
export const NOBODY_SCORED = 'Nobody has scored yet.';

/** The medal of each of the first three ranks: gold, silver, bronze (U+1F947 to U+1F949). */
const MEDALS = ['🥇', '🥈', '🥉'];

/** Where a notification with the standings in it opens: the leaderboard. */
const BOARD_URL = '/#board';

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

const pointsText = (points) => `${points} ${points === 1 ? 'point' : 'points'}`;

/**
 * What {top_3} becomes: the top three on the leaderboard, a line each, "🥇 Jo Ray 42
 * points". `users` are rows with at least `id`, `name`, `points` and `days`; they are
 * put in the leaderboard's own order and given its ranks (rankUsers), and only members
 * with a point or more are listed. The medal is the member's rank, so a tie for first
 * shows two gold medals and then bronze, as the leaderboard does. When more members
 * share the third one's rank, a last line says how many: "+2 more tied with 29 points".
 * Names are as stored, and the lines are joined with "\n", with nothing after the last.
 */
export function topThreeText(users) {
  const scorers = rankUsers(users).filter((user) => user.points > 0);
  if (scorers.length === 0) return NOBODY_SCORED;
  // Those with no points come last, so the first three scorers always rank 1 to 3.
  const listed = scorers.slice(0, MEDALS.length);
  const lines = listed.map((user) => `${MEDALS[user.rank - 1]} ${user.name} ${pointsText(user.points)}`);
  const last = listed.at(-1);
  const moreTied = scorers.slice(listed.length).filter((user) => user.rank === last.rank).length;
  if (moreTied > 0) lines.push(`+${moreTied} more tied with ${pointsText(last.points)}`);
  return lines.join('\n');
}

/** A character that occurs in none of `texts`, from the Private Use Area: never a space or a punctuation mark. */
function unusedCharacter(...texts) {
  let code = 0xe000;
  while (texts.some((text) => text.includes(String.fromCodePoint(code)))) code += 1;
  return String.fromCodePoint(code);
}

/**
 * The organizer's `template` as one member reads it: {first_name} filled in exactly as
 * personalize() does, and each {top_3} replaced by `standings` (topThreeText), which
 * the caller passes whenever the template holds {top_3} (otherwise null or undefined).
 *
 * The standings always stand on lines of their own: the whitespace directly before
 * {top_3}, when there is text before it, becomes one "\n", and so does the whitespace
 * directly after it, when text follows; at the very start or end nothing is added.
 * One pass: what is put in for one placeholder (a name, the standings) is never read as
 * a placeholder itself, so a name such as "{top_3}" or "$&" stays as it is written.
 */
export function fillMessage(template, name, standings) {
  if (!template.includes(TOP_3)) return personalize(template, name);
  // {first_name} is filled in over the whole text, so that the sentence it is in reads
  // as it does without {top_3}, while a character the text and the name lack holds the
  // place of each {top_3}.
  const mark = unusedCharacter(template, String(name ?? ''));
  const texts = personalize(template.replaceAll(TOP_3, mark), name).split(mark);
  const last = texts.length - 1;
  const parts = texts.flatMap((text, index) => {
    const own = index === 0 ? text.trimEnd() : index === last ? text.trimStart() : text.trim();
    return index === 0 ? [own] : [String(standings ?? ''), own];
  });
  return parts.filter((part) => part !== '').join('\n');
}

/** Where a notification opens: the leaderboard when its text shows the standings, `otherwise` if not. */
function urlFor(template, otherwise) {
  return template.includes(TOP_3) ? BOARD_URL : otherwise;
}

/**
 * An automatic notification for one member. Reminders open the check-in; the rest the
 * home page; any with {top_3} in it the leaderboard. `standings` as for fillMessage.
 */
export function automaticNotification(schedule, name, title, standings) {
  return {
    title,
    body: fillMessage(schedule.message, name, standings),
    url: urlFor(schedule.message, schedule.audience === 'not_checked_in' ? '/#today' : '/'),
    tag: `auto-${schedule.id}`,
  };
}

/** A one-time message from the organizer for one member. `standings` as for fillMessage. */
export function messageNotification(message, name, title, standings) {
  return {
    title,
    body: fillMessage(message.body, name, standings),
    url: urlFor(message.body, '/'),
    tag: `message-${message.id}`,
  };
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
