// Reading and writing the settings table. Values are stored JSON-encoded.

import { DEFAULT_SETTINGS } from './defaults.js';

export function settingsQuery(db) {
  return db.prepare('SELECT key, value FROM settings');
}

/** Stored settings laid over the defaults, so a missing row can never break a request. */
export function parseSettings(rows) {
  const settings = { ...DEFAULT_SETTINGS };
  for (const { key, value } of rows) {
    if (Object.hasOwn(DEFAULT_SETTINGS, key)) settings[key] = JSON.parse(value);
  }
  return settings;
}

/** One statement that upserts every entry of `values`. */
export function saveSettingsStatement(db, values) {
  const rows = Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]);
  return db.prepare(
    `INSERT INTO settings (key, value)
     SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).bind(JSON.stringify(rows));
}

/** What anyone may see. The join code itself stays private; only whether one is needed is public. */
export function publicSettings(settings) {
  return {
    title: settings.title,
    subtitle: settings.subtitle,
    eyebrow: settings.eyebrow,
    tagline: settings.tagline,
    why_text: settings.why_text,
    start_date: settings.start_date,
    end_date: settings.end_date,
    kickoff_time: settings.kickoff_time,
    checkin_open_time: settings.checkin_open_time,
    timezone: settings.timezone,
    grace_days: settings.grace_days,
    registration_open: settings.registration_open,
    join_code_required: settings.join_code !== '',
    announcement: settings.announcement,
    prize_1: settings.prize_1,
    prize_2: settings.prize_2,
    prize_3: settings.prize_3,
  };
}

/** What the organizer sees: the public settings plus the join code and the participant cap. */
export function adminSettings(settings) {
  return {
    ...publicSettings(settings),
    join_code: settings.join_code,
    max_participants: settings.max_participants,
  };
}
