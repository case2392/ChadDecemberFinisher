#!/usr/bin/env node
// Fills a LOCAL dev database with believable demo data, through the same HTTP API the
// app uses, so there is a leaderboard to look at while building the UI.
//
//   node scripts/seed-dev.mjs <baseUrl> [--users N] [--through YYYY-MM-DD] [--admin-password PASSWORD]
//   e.g. node scripts/seed-dev.mjs http://127.0.0.1:8787 --users 24 --through 2026-12-10
//
// The dev server must run with TEST_MODE=1 (the default in .dev.vars.example): the
// script travels through the challenge day by day with the X-Test-Now header. It
// refuses to talk to anything that is not this computer.

import { addDays, checkinsOpenInstant, diffDays, instantInZone, isValidDate, listDates } from '../src/lib/dates.js';

const PIN = '1234';
const DEFAULT_USERS = 24;
const MAX_USERS = 150;
const DEFAULT_DAYS = 10;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const MINUTE_MS = 60_000;

const FIRST_NAMES = [
  'Maya', 'Jordan', 'Priya', 'Marcus', 'Elena', 'Tyrone', 'Hannah', 'Diego', 'Aisha', 'Connor', 'Mei', 'Andre',
  'Sofia', 'Caleb', 'Imani', 'Lucas', 'Nora', 'Darius', 'Chloe', 'Mateo', 'Grace', 'Owen', 'Leila', 'Travis',
  'Naomi', 'Felix', 'Zara', 'Miles', 'Ruby', 'Gabe', 'Tessa', 'Omar', 'Ivy', 'Reggie', 'Paige', 'Samir',
];
const LAST_NAMES = [
  'Alvarez', 'Bennett', 'Chen', 'Dawson', 'Ellis', 'Foster', 'Garcia', 'Hughes', 'Iyer', 'Jackson', 'Kim', 'Lopez',
  'Morgan', 'Nguyen', "O'Brien", 'Patel', 'Quinn', 'Rivera', 'Scott', 'Turner', 'Usman', 'Vega', 'Walker', 'Young',
];

/**
 * How different kinds of people take part. `daily` is the share of daily activities
 * ticked on a logged day, `extras` the chance of doing each weekly or monthly one,
 * `skip` the chance of missing a day altogether. The first profiles are handed out
 * once each, so every seeded leaderboard has these characters in it.
 */
const PROFILES = [
  { key: 'all-in', daily: 1, extras: 1, skip: 0 },
  { key: 'tied-a', twin: 'tie', daily: 0.8, extras: 0.6, skip: 0 },
  { key: 'tied-b', twin: 'tie', daily: 0.8, extras: 0.6, skip: 0 },
  { key: 'late-joiner', daily: 0.9, extras: 0.7, skip: 0, joinsOnDay: 6 },
  { key: 'misses-days', daily: 0.7, extras: 0.4, skip: 0.45 },
  { key: 'paper-tracker', daily: 0, extras: 0, skip: 1, bonus: true },
  { key: 'dropped-off', daily: 0.8, extras: 0.3, skip: 0, stopsAfterDay: 3 },
  { key: 'just-joined', daily: 0, extras: 0, skip: 1 },
  { key: 'steady', daily: 0.75, extras: 0.5, skip: 0.1 },
  { key: 'casual', daily: 0.45, extras: 0.25, skip: 0.3 },
  { key: 'strong', daily: 0.9, extras: 0.8, skip: 0.05 },
];
const RECURRING_PROFILES = PROFILES.slice(-3);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArguments(argv) {
  const [baseUrl, ...rest] = argv;
  const options = { users: DEFAULT_USERS, through: null, adminPassword: process.env.ADMIN_PASSWORD ?? 'dev-admin-pass' };
  for (let index = 0; index < rest.length; index += 2) {
    const value = rest[index + 1];
    if (value === undefined) fail(`${rest[index]} needs a value.`);
    if (rest[index] === '--users') options.users = Number(value);
    else if (rest[index] === '--through') options.through = value;
    else if (rest[index] === '--admin-password') options.adminPassword = value;
    else fail(`Unknown option ${rest[index]}.`);
  }
  if (!baseUrl) fail('Usage: node scripts/seed-dev.mjs <baseUrl> [--users N] [--through YYYY-MM-DD] [--admin-password PASSWORD]');
  if (!Number.isInteger(options.users) || options.users < 1 || options.users > MAX_USERS) {
    fail(`--users must be a whole number from 1 to ${MAX_USERS}.`);
  }
  if (options.through !== null && !isValidDate(options.through)) fail('--through must be a date written as YYYY-MM-DD.');
  return { baseUrl, ...options };
}

function assertLocal(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    fail(`"${baseUrl}" is not a URL. Use something like http://127.0.0.1:8787.`);
  }
  if (!LOCAL_HOSTS.includes(url.hostname)) {
    fail(`Refusing to seed ${url.host}: this script only writes to a dev server on localhost or 127.0.0.1.`);
  }
  return url.origin;
}

/** A small repeatable random number generator, so every run seeds the same story. */
function randomSource(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One seeded participant's connection: its own cookies and its own client address. */
function createSession(origin, number) {
  const cookies = new Map();
  const ip = `10.20.${Math.floor(number / 250)}.${(number % 250) + 1}`;
  return async function request(method, path, { now, json, body, type = 'application/json' } = {}) {
    const headers = { 'X-Test-Now': new Date(now).toISOString(), 'CF-Connecting-IP': ip };
    if (method !== 'GET') headers['Content-Type'] = type;
    if (cookies.size > 0) headers.Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(`${origin}${path}`, { method, headers, body: json === undefined ? body : JSON.stringify(json) });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const isJson = (response.headers.get('Content-Type') ?? '').startsWith('application/json');
    return { status: response.status, body: isJson ? await response.json() : new Uint8Array(await response.arrayBuffer()) };
  };
}

function describeFailure(action, response) {
  const detail = response.body?.error ? `${response.body.error.code}: ${response.body.error.message}` : `HTTP ${response.status}`;
  return `${action} failed (${detail})`;
}

function buildPeople(count) {
  return Array.from({ length: count }, (_, index) => {
    const first = FIRST_NAMES[index % FIRST_NAMES.length];
    const last = LAST_NAMES[(index * 7 + Math.floor(index / FIRST_NAMES.length)) % LAST_NAMES.length];
    const profile = PROFILES[index] ?? RECURRING_PROFILES[index % RECURRING_PROFILES.length];
    const email = `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, '');
    return { number: index, name: `${first} ${last[0]}.`, fullName: `${first} ${last}`, email: `${email}@example.com`, profile };
  });
}

/**
 * Decides, before anything is sent, what one person logs on each day. Weekly activities
 * get one day in each challenge week and monthly ones a single day in the challenge.
 */
function planCheckins(profile, dates, weeks, activities, random) {
  const byTier = (tier) => activities.filter((activity) => activity.tier === tier);
  const plan = new Map(dates.map((date) => [date, []]));
  const active = (date) => {
    const day = diffDays(date, dates[0]) + 1;
    return day >= (profile.joinsOnDay ?? 1) && day <= (profile.stopsAfterDay ?? Infinity);
  };
  const loggedDates = dates.filter((date) => active(date) && random() >= profile.skip);

  for (const date of loggedDates) {
    for (const activity of byTier('daily')) if (random() < profile.daily) plan.get(date).push(activity.id);
  }
  const pickDay = (candidates) => candidates[Math.floor(random() * candidates.length)];
  for (const week of weeks) {
    const daysOfWeek = loggedDates.filter((date) => date >= week.start && date <= week.end);
    for (const activity of byTier('weekly')) {
      if (daysOfWeek.length > 0 && random() < profile.extras) plan.get(pickDay(daysOfWeek)).push(activity.id);
    }
  }
  for (const activity of byTier('monthly')) {
    if (loggedDates.length > 0 && random() < profile.extras) plan.get(pickDay(loggedDates)).push(activity.id);
  }
  return plan;
}

async function joinOrSignIn(request, person, now) {
  const joined = await request('POST', '/api/join', { now, json: { name: person.name, email: person.email, pin: PIN } });
  if (joined.status === 201) return joined.body.user;
  // Already there from an earlier run: carry on as that person.
  const signedIn = await request('POST', '/api/login', { now, json: { email: person.email, pin: PIN } });
  if (signedIn.status !== 200) throw new Error(describeFailure(`Joining as ${person.email}`, joined));
  return signedIn.body.user;
}

/** Uploads the site's own blank PDF tracker as if this person had filled it in on paper. */
async function uploadTracker(request, person, settings, now) {
  const tracker = await request('GET', '/api/tracker.pdf', { now });
  if (tracker.status !== 200) throw new Error(describeFailure('Downloading the tracker', tracker));
  const fileName = `${person.fullName} - ${settings.title} ${settings.subtitle}.pdf`;
  const uploaded = await request('PUT', `/api/uploads?name=${encodeURIComponent(fileName)}`, {
    now, body: tracker.body, type: 'application/octet-stream',
  });
  if (uploaded.status !== 200) throw new Error(describeFailure('Uploading the tracker', uploaded));
}

async function creditBonus(origin, adminPassword, userId, points, now) {
  const admin = createSession(origin, 9999);
  const signedIn = await admin('POST', '/api/admin/login', { now, json: { password: adminPassword } });
  if (signedIn.status !== 200) return false;
  const note = 'Paper tracker, counted by hand';
  const credited = await admin('PATCH', `/api/admin/users/${userId}`, { now, json: { bonus_points: points, bonus_note: note } });
  return credited.status === 200;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const origin = assertLocal(options.baseUrl);
  const visitor = createSession(origin, 9998);

  const probeInstant = Date.UTC(2001, 0, 1);
  const probe = await visitor('GET', '/api/state', { now: probeInstant })
    .catch((error) => fail(`Could not reach ${origin}: ${error.message}`));
  if (probe.status !== 200) fail(describeFailure('Reading /api/state', probe));
  if (Date.parse(probe.body.server_time) !== probeInstant) {
    fail('The dev server ignores X-Test-Now. Start it with TEST_MODE=1 (wrangler dev --var TEST_MODE:1).');
  }
  const { settings, activities, phase } = probe.body;
  const through = options.through ?? addDays(settings.start_date, Math.min(DEFAULT_DAYS, phase.total_days) - 1);
  if (through < settings.start_date || through > settings.end_date) {
    fail(`--through must be a challenge day (${settings.start_date} to ${settings.end_date}).`);
  }

  const checkinsOpenAt = checkinsOpenInstant(settings);
  const dates = listDates(settings.start_date, through);
  const weeks = phase.weeks.filter((week) => week.start <= through);
  // Each day is logged in the evening, which on the first day must also be after check-ins open.
  const evening = (date) => Math.max(instantInZone(date, '20:00', settings.timezone), checkinsOpenAt + MINUTE_MS);
  const asOf = evening(through) + 60 * MINUTE_MS;

  const random = randomSource(20261201);
  const people = buildPeople(options.users);
  const tiePlan = planCheckins(PROFILES.find((profile) => profile.twin === 'tie'), dates, weeks, activities, random);

  for (const person of people) {
    const request = createSession(origin, person.number);
    const joinDay = person.profile.joinsOnDay ?? -Math.floor(random() * 6);
    const joinedAt = Math.min(instantInZone(addDays(settings.start_date, joinDay - 1), '12:00', settings.timezone) + person.number * MINUTE_MS, asOf);
    const user = await joinOrSignIn(request, person, joinedAt);

    const plan = person.profile.twin === 'tie' ? tiePlan : planCheckins(person.profile, dates, weeks, activities, random);
    for (const [date, ids] of plan) {
      if (ids.length === 0) continue;
      const now = evening(date) + person.number * MINUTE_MS;
      const saved = await request('PUT', `/api/checkins/${date}`, { now, json: { activities: ids } });
      if (saved.status !== 200) throw new Error(describeFailure(`Logging ${date} for ${person.email}`, saved));
    }

    if (person.profile.bonus) {
      await uploadTracker(request, person, settings, asOf - 30 * MINUTE_MS);
      const points = Math.round(probe.body.scoring.daily_points_per_day * dates.length * 0.8);
      const credited = await creditBonus(origin, options.adminPassword, user.id, points, asOf - 20 * MINUTE_MS);
      if (!credited) console.warn(`Could not sign in as the organizer, so ${person.email} has an upload but no bonus points.`);
    }
  }

  const asOfIso = new Date(asOf).toISOString();
  const { leaderboard } = (await visitor('GET', '/api/state', { now: asOf })).body;
  console.log(`Seeded ${people.length} participants through ${through}.\n`);
  console.log('rank  points  days  email (sign in with this and the PIN)          what they are like');
  for (const row of leaderboard) {
    const person = people.find((entry) => entry.name === row.name);
    if (!person) continue;
    console.log(`${String(row.rank).padStart(4)}  ${String(row.points).padStart(6)}  ${String(row.days).padStart(4)}  ${person.email.padEnd(46)} ${person.profile.key}`);
  }
  console.log(`\nPIN for every seeded participant: ${PIN}`);
  console.log(`To see the challenge as it stands that evening, send this header with every request:\n  X-Test-Now: ${asOfIso}`);
  console.log("(In Playwright: browser.newContext({ extraHTTPHeaders: { 'X-Test-Now': '...' } }). Without it the server uses the real date.)");
}

await main().catch((error) => fail(error.message));
