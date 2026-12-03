// Validation and tidying of everything people type. Each failure is a ValidationError
// naming the field and explaining the problem in words that can be shown to the user.

import { canonicalTimeZone, diffDays, isValidDate, isValidTime } from './dates.js';
import { TOP_3 } from './push-text.js';
import { TIERS } from './scoring.js';

const MAX_CHALLENGE_DAYS = 62;
const MIN_ADMIN_PASSWORD_LENGTH = 10;
const MAX_ADMIN_PASSWORD_LENGTH = 200;
const MAX_IDS_PER_LIST = 500;
const CONTROL_CHARACTER = /\p{Cc}/u;
// Zero-width and text-direction marks: invisible, so they could make two names look identical.
const INVISIBLE_MARKS = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

function characterCount(text) {
  return [...text].length;
}

/** Unicode-normalised text without invisible marks, so look-alike spellings compare equal. */
function normaliseText(text) {
  return text.normalize('NFC').replace(INVISIBLE_MARKS, '');
}

function requireText(field, label, value) {
  if (typeof value !== 'string') throw new ValidationError(field, `${label} must be text.`);
  return normaliseText(value);
}

function rejectControlCharacters(field, label, text) {
  if (CONTROL_CHARACTER.test(text)) {
    throw new ValidationError(field, `${label} contains characters that can't be used.`);
  }
}

function singleLine(field, label, value) {
  const text = requireText(field, label, value).replace(/\s+/gu, ' ').trim();
  rejectControlCharacters(field, label, text);
  return text;
}

function paragraphs(field, label, value) {
  const text = requireText(field, label, value)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  rejectControlCharacters(field, label, text.replaceAll('\n', ''));
  return text;
}

function requireMaxLength(field, label, text, max) {
  if (characterCount(text) > max) {
    throw new ValidationError(field, `${label} can be at most ${max} characters long.`);
  }
}

function wholeNumber(field, label, value, min, max) {
  const number = typeof value === 'string' && /^\d{1,9}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ValidationError(field, `${label} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

/** Rejects any field the route does not understand, so a typo never passes silently. */
export function requireKnownFields(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new ValidationError(key, `"${key}" is not a field this request accepts. Allowed: ${allowed.join(', ')}.`);
    }
  }
}

export function cleanName(value, field = 'name') {
  if (value === undefined || value === null) throw new ValidationError(field, 'Enter a name.');
  const name = singleLine(field, 'Name', value);
  const length = characterCount(name);
  if (length < 2 || length > 30) throw new ValidationError(field, 'Name must be 2 to 30 characters long.');
  return name;
}

/** The form of a name used for uniqueness: "Sam Lee" and "sam lee" are the same person. */
export function nameKey(name) {
  return name.toLowerCase();
}

/** `label` names the PIN inside a sentence: "PIN" or "new PIN". */
export function cleanPin(value, field = 'pin', label = 'PIN') {
  if (value === undefined || value === null || value === '') throw new ValidationError(field, `Enter a ${label}.`);
  // A PIN sent as a JSON number would silently lose leading zeros ("0042" → 42).
  if (typeof value !== 'string') {
    throw new ValidationError(field, `The ${label} must be sent as text, for example "0421".`);
  }
  if (!/^\d{4,8}$/.test(value)) throw new ValidationError(field, `The ${label} must be 4 to 8 digits.`);
  return value;
}

export function cleanGoal(value, field = 'goal') {
  if (value === undefined || value === null) return '';
  const goal = singleLine(field, 'Goal', value);
  requireMaxLength(field, 'Goal', goal, 140);
  return goal;
}

/** Every participant has an email: it is what they sign in with. */
export function cleanEmail(value, field = 'email') {
  if (value === undefined || value === null) throw new ValidationError(field, 'Enter your email address.');
  const email = singleLine(field, 'Email', value);
  if (email === '') throw new ValidationError(field, 'Enter your email address.');
  requireMaxLength(field, 'Email', email, 120);
  if (!EMAIL_SHAPE.test(email)) {
    throw new ValidationError(field, "That email address doesn't look right. Check it and try again.");
  }
  return email;
}

/** The form of an email used for sign-in and uniqueness: capital letters make no difference. */
export function emailKey(email) {
  return email.toLowerCase();
}

export function cleanJoinCode(value, field = 'join_code') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ValidationError(field, 'Join code must be text.');
  return value.trim();
}

/** Join codes are compared without regard to case or surrounding spaces. */
export function joinCodesMatch(given, expected) {
  return given.trim().toLowerCase() === expected.trim().toLowerCase();
}

export function cleanTier(value, field = 'tier') {
  if (!TIERS.includes(value)) {
    throw new ValidationError(field, 'Tier must be one of: daily, weekly, monthly.');
  }
  return value;
}

export function cleanActivityLabel(value, field = 'label') {
  if (value === undefined || value === null) throw new ValidationError(field, 'Enter a label for the activity.');
  const label = singleLine(field, 'Label', value);
  const length = characterCount(label);
  if (length < 2 || length > 90) throw new ValidationError(field, 'Label must be 2 to 90 characters long.');
  return label;
}

export function cleanActivityPoints(value, field = 'points') {
  return wholeNumber(field, 'Points', value, 0, 100);
}

/** A list of activity ids in the order given. Ids sent as digit strings are accepted. */
export function parseIdList(value, field) {
  if (!Array.isArray(value)) {
    throw new ValidationError(field, `"${field}" must be a list of activity ids, for example [1, 2, 3].`);
  }
  if (value.length > MAX_IDS_PER_LIST) throw new ValidationError(field, `"${field}" has too many entries.`);
  return value.map((entry) => {
    const id = typeof entry === 'string' && /^\d{1,9}$/.test(entry) ? Number(entry) : entry;
    if (!Number.isInteger(id) || id < 1) {
      throw new ValidationError(field, `Every entry in "${field}" must be an activity id (a whole number).`);
    }
    return id;
  });
}

export function cleanBoolean(value, field, label) {
  if (typeof value !== 'boolean') throw new ValidationError(field, `${label} must be true or false.`);
  return value;
}

/** Who an automatic notification goes to. */
export const PUSH_AUDIENCES = ['not_checked_in', 'everyone'];
const EARLIEST_REMINDER = '05:00';
const LATEST_REMINDER = '23:00';
const REMINDER_STEP_MINUTES = 15;
const MAX_PUSH_MESSAGE_LENGTH = 160;

/** The time of an automatic notification: HH:MM from 05:00 to 23:00, in steps of 15 minutes. */
export function cleanReminderTime(value, field = 'time') {
  const fits = isValidTime(value) && value >= EARLIEST_REMINDER && value <= LATEST_REMINDER
    && Number(value.slice(3)) % REMINDER_STEP_MINUTES === 0;
  if (!fits) {
    throw new ValidationError(field, 'Choose a time from 05:00 to 23:00 in steps of 15 minutes, written as HH:MM, for example 19:00.');
  }
  return value;
}

/**
 * The text of a notification: one line, 1 to 160 characters, and {top_3} at most once
 * (the standings it brings are long, and a push can carry only so much).
 */
export function cleanPushMessage(value, field = 'message') {
  if (value === undefined || value === null) throw new ValidationError(field, 'Write the message.');
  const message = singleLine(field, 'The message', value);
  if (message === '') throw new ValidationError(field, 'Write the message.');
  requireMaxLength(field, 'The message', message, MAX_PUSH_MESSAGE_LENGTH);
  if (message.split(TOP_3).length > 2) throw new ValidationError(field, `Use ${TOP_3} only once in a message.`);
  return message;
}

export function cleanAudience(value, field = 'audience') {
  if (!PUSH_AUDIENCES.includes(value)) {
    throw new ValidationError(field, 'Choose who gets it: "not_checked_in" (members who have not checked in yet) or "everyone".');
  }
  return value;
}

export function cleanAdminPassword(value, field = 'new_password') {
  if (typeof value !== 'string' || value.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new ValidationError(field, `The new password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long.`);
  }
  if (value.length > MAX_ADMIN_PASSWORD_LENGTH) {
    throw new ValidationError(field, `The new password can be at most ${MAX_ADMIN_PASSWORD_LENGTH} characters long.`);
  }
  return value;
}

const TEXT_SETTINGS = {
  title: { label: 'Title', min: 1, max: 60 },
  subtitle: { label: 'Subtitle', max: 40 },
  eyebrow: { label: 'The line above the title', max: 60 },
  tagline: { label: 'Tagline', max: 140 },
  why_text: { label: '"Why we do this"', max: 2000, multiline: true },
  join_code: { label: 'Join code', max: 40 },
  announcement: { label: 'Announcement', max: 280 },
  prize_1: { label: 'The 1st place prize', max: 80 },
  prize_2: { label: 'The 2nd place prize', max: 80 },
  prize_3: { label: 'The 3rd place prize', max: 80 },
};

function cleanTextSetting(key, value) {
  const { label, min = 0, max, multiline } = TEXT_SETTINGS[key];
  const text = multiline ? paragraphs(key, label, value) : singleLine(key, label, value);
  if (characterCount(text) < min) throw new ValidationError(key, `${label} can't be empty.`);
  requireMaxLength(key, label, text, max);
  return text;
}

function cleanDateSetting(key, label, value) {
  if (!isValidDate(value)) {
    throw new ValidationError(key, `${label} must be a real date written as YYYY-MM-DD, for example 2026-12-01.`);
  }
  return value;
}

function cleanTimeSetting(key, label, value) {
  if (!isValidTime(value)) {
    throw new ValidationError(key, `${label} must be a 24-hour time written as HH:MM, for example 15:00.`);
  }
  return value;
}

function cleanTimeZoneSetting(value) {
  const zone = canonicalTimeZone(value);
  if (!zone) {
    throw new ValidationError('timezone', 'Timezone must be a place-based zone name such as America/Chicago or Europe/London.');
  }
  return zone;
}

function cleanSetting(key, value) {
  // Own keys only: `in` would also find `toString`, `constructor` and the like.
  if (Object.hasOwn(TEXT_SETTINGS, key)) return cleanTextSetting(key, value);
  switch (key) {
    case 'start_date': return cleanDateSetting(key, 'Start date', value);
    case 'end_date': return cleanDateSetting(key, 'End date', value);
    case 'kickoff_time': return cleanTimeSetting(key, 'Kickoff time', value);
    case 'checkin_open_time': return cleanTimeSetting(key, 'The time check-ins open', value);
    case 'timezone': return cleanTimeZoneSetting(value);
    case 'grace_days': return wholeNumber(key, 'Grace days', value, 0, 7);
    case 'max_participants': return wholeNumber(key, 'Maximum participants', value, 1, 2000);
    case 'registration_open': return cleanBoolean(value, key, 'Registration open');
    default: throw new ValidationError(key, `"${key}" is not a setting that can be changed.`);
  }
}

/**
 * Validates a partial settings update against the settings currently in force and
 * returns only the cleaned keys that were sent.
 */
export function cleanSettingsPatch(patch, current) {
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    // Derived from join_code. Accepted and dropped so the admin panel can send back
    // the settings object exactly as it received it.
    if (key === 'join_code_required') continue;
    clean[key] = cleanSetting(key, value);
  }
  const startDate = clean.start_date ?? current.start_date;
  const endDate = clean.end_date ?? current.end_date;
  if (endDate < startDate) {
    throw new ValidationError('end_date', 'The end date must be on or after the start date.');
  }
  if (diffDays(endDate, startDate) + 1 > MAX_CHALLENGE_DAYS) {
    throw new ValidationError('end_date', `The challenge can run for at most ${MAX_CHALLENGE_DAYS} days.`);
  }
  return clean;
}
