# December Finisher — build spec

A month-long self-improvement challenge for a group of friends. Instead of waiting for
New Year's resolutions, everyone starts December 1 and finishes the year strong.
Participants tick off activities each day, earn points, and watch a live leaderboard.
One organizer runs it through an admin panel. It replaces a shared Excel sheet.

This document is the contract between the backend, the participant app and the admin
panel. If you must deviate, say so explicitly in your final report.

**Scope is deliberately lean.** The participant app has exactly three things: join / sign
in (which becomes "Me" once signed in), the daily check-in, and the live leaderboard.
Explicitly out of scope — do not build, mention or leave placeholders for any of these:
prize pools or prizes, charities / "who we're playing for", sponsors or sponsorship,
social-media channels or follow requirements, a rules / eligibility page, downloadable
PDF or spreadsheet trackers.

## 1. Stack and layout

- **Cloudflare Worker** (plain JavaScript ES modules, no framework, no bundler config) +
  **D1** (SQLite) + **Workers Static Assets**. One deployable unit. No build step:
  the frontend is hand-written HTML/CSS/vanilla JS modules served from `public/`.
- `wrangler.jsonc` already exists: assets from `./public`, Worker runs first only for
  `/api/*`, D1 binding `DB`. Node 22, wrangler 4 are installed (`npx wrangler`).
- No runtime npm dependencies. Dev dependency: wrangler only.
- Always run wrangler with `WRANGLER_SEND_METRICS=false`. For curl against the local dev
  server use `--noproxy '*'` (the sandbox has an HTTPS proxy configured).

```
src/                 Worker (backend agent owns)
  index.js           fetch entry + router
  ...                modules as you see fit (db/schema, auth, dates, scoring, admin, csv)
public/
  tokens.css         shared design tokens + @font-face (READ-ONLY, already written)
  fonts/             Barlow Condensed woff2 (already there)
  index.html         participant app            (participant-UI agent owns)
  app.js, js/*.js    participant app modules
  styles.css
  manifest.webmanifest, favicon.svg, icons/*
  _headers           security headers for static files (participant-UI agent owns)
  admin/index.html   admin panel                (admin-UI agent owns)
  admin/admin.js, admin/admin.css
tests/unit/*.test.js node:test, pure logic     (backend agent owns)
tests/api/*.test.js  node:test against a running `wrangler dev`
tests/e2e/           Playwright (added later)
scripts/run-api-tests.mjs   starts wrangler dev on a free port with a fresh
                            --persist-to temp dir, runs tests/api, tears down
```

## 2. Rules of the challenge (source of truth for scoring)

- A challenge has a `start_date` and `end_date` (inclusive calendar dates, default
  `2026-12-01` … `2026-12-31`) in one **challenge timezone** (default `America/Chicago`).
  "Today" always means today's date in the challenge timezone, computed **on the server**.
  The client never derives dates from the device clock.
- Phase: `before` (today < start), `live` (start ≤ today ≤ end), `after` (today > end).
- **Challenge weeks** are 7-day blocks counted from `start_date`: days 1–7 are week 0,
  8–14 week 1, … (Dec 1–7, 8–14, 15–21, 22–28, 29–31). The last week may be short.
- Activities belong to one of three tiers, each activity has its own `points`
  (defaults: daily 1, weekly 3, monthly 5):
  - `daily` — can be logged once on every day.
  - `weekly` — counts at most **once per challenge week** per participant.
  - `monthly` — counts at most **once per challenge** per participant.
- A **check-in** is the set of activity ids a participant logged for one date.
  Points for a check-in = sum of its activities' points. A participant's score = sum of
  their check-ins' points.
- **Editable window**: a participant may create/edit check-ins for date `d` when `d` is a
  challenge day, `d ≤ today` and `d ≥ today − grace_days` (default `grace_days = 1`, so
  today and yesterday). This also lets the last day(s) be logged right after the
  challenge ends. Outside the window → rejected. Admins can edit any challenge day ≤ today.
- Weekly/monthly uniqueness is enforced on the server. When a save contains a weekly
  activity already logged on a *different* date in the same challenge week (or a monthly
  one already logged on any other date), that id is dropped from the save and reported
  in `ignored` — the rest of the save still succeeds.
- **Days logged** = number of dates with a non-empty check-in.
- **Streak** (current) = length of the run of consecutive logged days ending on
  `anchor`, where `anchor = min(today, end_date)`; if `anchor` itself is not logged the
  run may end on `anchor − 1` instead (so a streak isn't "broken" until a full day is
  missed). Otherwise 0. **Best streak** = longest run ever.
- **Leaderboard order**: points desc, then days logged desc, then name asc
  (case-insensitive). **Rank** is competition ranking over (points, days): equal
  (points, days) share a rank; next rank skips (1, 2, 2, 4).
- **Max possible score** = (sum of active daily points × number of challenge days)
  + (sum of active weekly points × number of challenge weeks) + (sum of active monthly points).
  With the defaults: 20×31 + 30×5 + 50 = **820**.

## 3. Data model (D1)

The Worker creates the schema itself on first use (idempotent `CREATE TABLE IF NOT
EXISTS`, guarded by an isolate-level flag so it costs nothing after warm-up) and seeds
default settings + default activities when the tables are empty. No manual migration step.

```
settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)            -- JSON-encoded values
activities(id INTEGER PK AUTOINCREMENT, tier TEXT CHECK(tier IN('daily','weekly','monthly')),
           label TEXT, points INTEGER, sort INTEGER, archived INTEGER DEFAULT 0, created_at TEXT)
users(id INTEGER PK AUTOINCREMENT, name TEXT, name_key TEXT UNIQUE, email TEXT NULL,
      goal TEXT DEFAULT '', pin_hash TEXT, pin_salt TEXT,
      failed_logins INTEGER DEFAULT 0, locked_until TEXT NULL,
      -- denormalized aggregates, recomputed from the user's check-ins on every write:
      points INTEGER DEFAULT 0, days INTEGER DEFAULT 0, total_acts INTEGER DEFAULT 0,
      last_date TEXT NULL, run_len INTEGER DEFAULT 0, best_streak INTEGER DEFAULT 0,
      created_at TEXT, last_active_at TEXT NULL)
checkins(user_id INTEGER, date TEXT, acts TEXT /* JSON array of activity ids, ascending */,
         points INTEGER, daily_count INTEGER, extra_count INTEGER, updated_at TEXT,
         PRIMARY KEY(user_id, date))  + index on updated_at
sessions(token_hash TEXT PRIMARY KEY, kind TEXT CHECK(kind IN('user','admin')),
         user_id INTEGER NULL, created_at TEXT, expires_at TEXT)
rate_limits(bucket TEXT, key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(bucket,key))
```

- `users.run_len` = length of the consecutive-day run ending at `last_date` (the latest
  logged date). Current streak at read time = `run_len` if `last_date ≥ anchor − 1` else 0.
  This keeps the leaderboard a cheap read of `users` only (D1 free tier bills rows read).
- An empty save deletes the check-in row.
- When an admin changes activity points, archives/deletes an activity, or presses
  "Recompute", recompute every check-in's `points/daily_count/extra_count` and every
  user's aggregates. Use set-based SQL (`json_each`) and `DB.batch()`; stay well under
  50 D1 calls per request (free-plan limit).
- Archived activities are hidden from the check-in list and can't be newly logged, but
  entries already logged keep counting. An activity that was ever logged cannot be hard
  deleted (409 → archive instead); tier is immutable after creation.

### Settings keys and defaults

| key | default | notes |
|---|---|---|
| `title` | `"December Finisher"` | |
| `subtitle` | `"2026"` | shown next to the title |
| `host_name` | `""` | optional, e.g. "Chad" → "Hosted by Chad" |
| `tagline` | `"Don't wait for January. Finish the year strong."` | |
| `why_text` | `""` | optional short intro; plain text, blank line = new paragraph; hidden when empty |
| `start_date` / `end_date` | `"2026-12-01"` / `"2026-12-31"` | end ≥ start, ≤ 62 days |
| `timezone` | `"America/Chicago"` | must be a valid IANA zone |
| `grace_days` | `1` | integer 0–7 |
| `registration_open` | `true` | |
| `join_code` | `""` | when non-empty, required to join (case-insensitive, trimmed) |
| `announcement` | `""` | banner on the public page when non-empty |
| `max_participants` | `500` | |
| `admin_password_hash` | `null` | private; when set it replaces env `ADMIN_PASSWORD` |

### Default activities (seeded in this order)

Daily, 1 pt each:
1. Move for 30 minutes (run, lift, walk, anything)
2. Hit your water goal
3. Up at the first alarm, no snooze
4. Make your bed
5. Eat one meal with no junk in it
6. No fast food or soda today
7. Stretch or do mobility work for 10 minutes
8. Read 10 pages
9. Five quiet minutes: pray, meditate or breathe
10. Write down three things you're grateful for
11. Plan tomorrow: write your top three priorities
12. Get outside for 10 minutes
13. 100 reps of something (push-ups, squats, sit-ups)
14. End your shower cold
15. No phone for the first 30 minutes of the day
16. In bed on time for 7+ hours of sleep
17. Encourage someone by text, call or in person
18. Do one thing you've been putting off
19. Tidy one space for 10 minutes
20. Learn something for 15 minutes (podcast, course, practice)

Weekly, 3 pts each:
1. A long effort: 60+ minutes of training
2. Try a workout you've never done
3. Call or meet up with someone you haven't talked to lately
4. Cook a meal from scratch
5. A screen-free evening
6. Do something generous without taking credit
7. Review what you spent this week
8. Take a progress photo or log your numbers
9. Spend an hour on a hobby or creative project
10. Prep for the week ahead (meals, calendar, gear)

Monthly, 5 pts each:
1. Set a personal record or finish a hard physical challenge
2. Finish a book
3. Give to a cause: money, time or goods
4. Write your goals for next year
5. Build a budget for next year
6. Declutter and donate a bag of stuff
7. Write a thank-you note to someone who shaped you
8. Do something that scares you
9. Take a full day off social media
10. Book a check-up you've been putting off (doctor, dentist, eyes)

## 4. HTTP API

All API routes live under `/api/`. JSON in, JSON out, `Cache-Control: no-store`.

- Success: HTTP 2xx, `{ "ok": true, ... }`.
- Failure: HTTP 4xx/5xx, `{ "ok": false, "error": { "code": "snake_case", "message": "Human readable sentence." } }`.
  `message` is shown to users verbatim, so write it for a person.
- Codes used: `bad_request` 400, `unauthenticated` 401, `forbidden` 403, `not_found` 404,
  `conflict` 409, `rate_limited` 429, `not_started` 403, `closed` 403 (date outside the
  editable window), `registration_closed` 403, `bad_join_code` 403, `name_taken` 409,
  `invalid_credentials` 401, `locked` 429, `admin_not_configured` 503, `server_error` 500.
- Mutating requests (POST/PUT/PATCH/DELETE) must have `Content-Type: application/json`
  (else 415 `bad_request`) and, when an `Origin` header is present, its host must equal
  the request host (else 403 `forbidden`). No CORS headers are ever sent.
- Bodies over 16 KB → 413. Unknown `/api/*` route → 404 JSON. Unhandled exception →
  500 JSON with a generic message (log the real error with `console.error`).

### Sessions

- Cookie `df_session` (participants) and `df_admin` (admin): opaque 32-byte random token,
  base64url. Only the SHA-256 of the token is stored. Attributes: `HttpOnly; Path=/;
  SameSite=Lax; Max-Age=…` plus `Secure` when the request URL is https.
  Participant sessions last 90 days, admin sessions 12 hours.
- PINs: 4–8 digits. Stored as PBKDF2-SHA256 (100,000 iterations, 16-byte random salt,
  32-byte output) via WebCrypto. Compare in constant time.
- Login throttling: 5 consecutive wrong PINs for an account → `locked_until = now + 15 min`
  (429 `locked`, message says how many minutes remain). Successful login resets the counter.
  Unknown name and wrong PIN return the *same* `invalid_credentials` response.
- IP rate limits (fixed window, `CF-Connecting-IP`, fall back to `"local"`): join 10/hour,
  login 30/15 min, admin login 10/15 min. → 429 `rate_limited`.
- Names: trimmed, inner whitespace collapsed, 2–30 chars, no control characters.
  `name_key` = lowercased name; uniqueness is on `name_key`. Goal ≤ 140 chars. Email is
  optional, ≤ 120 chars, must look like an email when present; it is **never** returned
  by any non-admin endpoint for anyone but its owner.

### Test clock

When env `TEST_MODE` is `"1"` (local dev / tests only; never set in production), a request
header `X-Test-Now: <ISO 8601 instant>` overrides "now" for that request. Everything
time-dependent must read the clock through one helper so this works everywhere.
When `TEST_MODE` is not `"1"` the header is ignored.

### Public

`GET /api/state` — everything the public page needs.

```jsonc
{
  "ok": true,
  "server_time": "2026-12-03T15:04:05.000Z",
  "settings": {
    "title": "December Finisher", "subtitle": "2026", "host_name": "", "tagline": "…",
    "why_text": "…", "start_date": "2026-12-01", "end_date": "2026-12-31",
    "timezone": "America/Chicago", "grace_days": 1, "registration_open": true,
    "join_code_required": false, "announcement": ""
  },
  "phase": {
    "status": "live",                 // before | live | after
    "today": "2026-12-03",            // in challenge tz
    "day_number": 3,                  // 1-based; 0 before start; total_days after end
    "total_days": 31,
    "week_index": 0,                  // of today, clamped to [0, weeks.length-1]
    "weeks": [ { "index": 0, "start": "2026-12-01", "end": "2026-12-07" } /* … */ ],
    "starts_at": "2026-12-01T06:00:00.000Z",   // UTC instant of local midnight on start_date
    "ends_at": "2027-01-01T06:00:00.000Z",     // UTC instant of local midnight after end_date
    "editable_dates": ["2026-12-02", "2026-12-03"]   // ascending; [] before start / after window
  },
  "activities": [ { "id": 1, "tier": "daily", "label": "…", "points": 1, "sort": 1 } ],  // active only, by tier then sort
  "scoring": { "max_points": 820, "daily_count": 20, "weekly_count": 10, "monthly_count": 10,
               "daily_points_per_day": 20 },
  "stats": { "participants": 12, "checkins_today": 7, "total_activities": 431 },
  "leaderboard": [
    { "rank": 1, "id": 4, "name": "Sam", "goal": "Run a sub-25 5k", "points": 120,
      "days": 3, "streak": 3, "best_streak": 3, "logged_today": true,
      "joined_at": "2026-11-30T18:00:00.000Z" }
  ],
  "feed": [   // newest first, max 20, merged from recent check-ins and recent joins
    { "type": "checkin", "user_id": 4, "name": "Sam", "date": "2026-12-03", "daily": 18,
      "daily_total": 20, "extras": 2, "points": 26, "perfect": false, "at": "…" },
    { "type": "join", "user_id": 9, "name": "Alex", "at": "…" }
  ]
}
```

`starts_at`/`ends_at` must be correct for any IANA zone including DST transitions
(compute the UTC instant of a local midnight properly; unit-test it).

`GET /api/users/:id` — public profile for the leaderboard drill-down:
`{ ok, user: { id, name, goal, points, days, streak, best_streak, rank, joined_at },
   days: { "2026-12-01": { "points": 22, "daily": 18, "extras": 2 } } }`. 404 if unknown.

### Participant

`POST /api/join` `{ name, pin, email?, goal?, join_code? }` → 201, sets `df_session`,
returns the same body as `GET /api/me`. Errors: `registration_closed`, `bad_join_code`,
`name_taken`, `bad_request` (with a specific message), `conflict` when
`max_participants` is reached. Joining is allowed in any phase.

`POST /api/login` `{ name, pin }` → sets `df_session`, returns the `GET /api/me` body.

`POST /api/logout` → clears the cookie and deletes the session. Always `{ ok: true }`.

`GET /api/me` → 401 `unauthenticated` when there is no valid session, else:

```jsonc
{
  "ok": true,
  "user": { "id": 4, "name": "Sam", "email": null, "goal": "…", "joined_at": "…",
            "points": 120, "days": 3, "streak": 3, "best_streak": 3, "rank": 1 },
  "checkins": {
    "2026-12-01": { "activities": [1, 2, 3, 21, 31], "points": 11, "daily": 3, "extras": 2,
                    "updated_at": "…" }
  }
}
```

`PATCH /api/me` `{ goal?, email?, name?, current_pin?, new_pin? }` → the `GET /api/me`
body. Changing the PIN requires the correct `current_pin` (401 `invalid_credentials`
otherwise). `email: ""` clears it. Renaming must respect uniqueness.

`PUT /api/checkins/:date` `{ activities: [ids] }` → replaces the participant's check-in
for that date. Returns the `GET /api/me` body plus
`"saved": { "date": "…", "activities": [...], "points": n,
            "ignored": [ { "id": 23, "reason": "weekly_done" | "monthly_done" | "unknown" | "archived", "on": "2026-12-02" } ] }`.
Duplicated ids are de-duplicated. Errors: `unauthenticated`, `bad_request` (bad date or
body), `not_started` (before `start_date`), `closed` (date outside the editable window).
`ignored[].on` is present for the `*_done` reasons.

### Admin

Admin auth is separate from participant accounts.

`POST /api/admin/login` `{ password }` → sets `df_admin`. The password is checked against
`settings.admin_password_hash` when set, otherwise against env `ADMIN_PASSWORD`
(constant-time). Neither configured → 503 `admin_not_configured`.
`POST /api/admin/logout`. Every other `/api/admin/*` route → 401 without a valid admin session.

`GET /api/admin/overview` →
`{ ok, settings: {all keys except admin_password_hash, plus "join_code"},
   admin_password_source: "database" | "environment",
   phase, scoring, stats,
   activities: [ { id, tier, label, points, sort, archived, times_logged } ],  // includes archived
   users: [ { id, name, email, goal, points, days, streak, best_streak, rank, last_date,
              joined_at, last_active_at, locked: bool } ] }`  // leaderboard order

`PUT /api/admin/settings` `{ any subset of the editable keys }` → validates and saves;
returns the overview body. Changing dates/timezone triggers a recompute of streaks.

`POST /api/admin/activities` `{ tier, label, points? }` → appended at the end of its tier.
`PATCH /api/admin/activities/:id` `{ label?, points?, archived? }`.
`DELETE /api/admin/activities/:id` → 409 `conflict` if it was ever logged.
`PUT /api/admin/activities/order` `{ tier, ids: [all ids of that tier in the new order] }`.
All four return the overview body. Label 2–90 chars; points integer 0–100.

`PATCH /api/admin/users/:id` `{ name?, email?, goal?, new_pin?, unlock?: true }` → overview.
`DELETE /api/admin/users/:id` → removes the user, their sessions and check-ins → overview.
`GET /api/admin/users/:id/checkins` → `{ ok, user: {…admin fields}, checkins: {same shape as /api/me} }`.
`PUT /api/admin/users/:id/checkins/:date` `{ activities }` → same semantics as the
participant route but any challenge day ≤ today is allowed, and archived activities
that are already present may stay. Returns `{ ok, user, checkins, saved }`.

`GET /api/admin/export?type=leaderboard|checkins|daily` → `text/csv; charset=utf-8` with a
UTF-8 BOM (Excel) and `Content-Disposition: attachment; filename="december-finisher-<type>-<today>.csv"`.
- `leaderboard`: rank, name, email, goal, points, days_logged, current_streak, best_streak, joined_at, last_active_at
- `checkins` (long format, one row per logged activity): name, date, week, tier, activity, points
- `daily` (matrix): name, then one column per challenge date holding that day's points, then total
Proper CSV quoting; cells beginning with `=`, `+`, `-`, `@` are prefixed with `'` (formula-injection guard).

`POST /api/admin/recompute` → overview.
`POST /api/admin/reset` `{ scope: "checkins" | "participants", confirm: "RESET" }` →
"checkins" deletes all check-ins and zeroes aggregates; "participants" also deletes all
users and participant sessions. Returns the overview body.
`PUT /api/admin/password` `{ new_password }` (≥ 10 chars) → stores a PBKDF2 hash in
`settings.admin_password_hash` and invalidates other admin sessions.

## 5. Participant app (`/`)

Audience: friends on their phones, opening it once or twice a day. The daily loop must be
fast: open → tap what you did → done. Mobile-first; also good on desktop.

- **No build step, no frameworks.** ES modules. Every piece of user-supplied text (names,
  goals, announcement, activity labels, why_text) is rendered with `textContent` or
  escaped — never interpolated into `innerHTML` unescaped.
- A strict CSP is served (`script-src 'self'`): no inline `<script>`, no inline event
  handlers. Inline `style` attributes are allowed.
- All dates/phase come from the server (`phase.*`). The countdown ticks from
  `starts_at − (server_time + elapsed since response)`.
- Fetches use `credentials: "same-origin"`; mutations send `Content-Type: application/json`.
- Three views (hash routes, bottom tab bar on phones, top nav on desktop):
  1. **Today** (`#today`, default when signed in) — header with the date and a progress
     ring of daily activities done; a date switcher when more than one date is editable
     ("Today" / "Yesterday"); three groups: Daily (always open), This week, This month.
     Each activity is a large tap target (≥ 48 px) with clear on/off state. A weekly or
     monthly item already logged on another date shows as done with "Done Tue Dec 2" and
     is not tappable on this date. **Saves automatically** (debounced ~600 ms, optimistic
     UI, last-write-wins, never drops a tap made while a save is in flight) with a visible
     "Saving… / Saved ✓ / Couldn't save — retry" indicator; "Mark all daily" and "Clear"
     shortcuts. A full house of daily activities gets a brief celebration (respect
     `prefers-reduced-motion`). Points earned on that date are shown live. Entries
     reported in `saved.ignored` are un-ticked and explained in a toast.
     States: before start → "Starts in …" countdown and a preview of the activity list
     (not tappable); after the window closes → final results message.
  2. **Leaderboard** (`#board`, default when signed out) — hero with title, tagline,
     countdown or "Day N of 31" progress bar, three stats; podium for the top three;
     full ranked list (rank, name, goal, points, days logged, streak flame, a bar relative
     to the leader, "logged today" dot); the signed-in user's row is highlighted and
     reachable with a "Jump to me" control; search filter; tapping a row opens a profile
     sheet with that person's month heatmap (from `/api/users/:id`). Recent activity feed.
     Refreshes every 60 s while the tab is visible and on tab focus.
  3. **Me** (`#me`) — points, rank, days logged, current and best streak; month calendar
     heatmap (intensity by daily count, missed days since joining marked, today outlined;
     tapping a day shows what was logged and jumps to editing if it is in the editable
     window); edit goal / email / PIN; sign out.
  There is no rules page. The only scoring explanation is inline: each check-in group
  heading states its rule in a few words ("Daily · 1 pt each", "This week · 3 pts each,
  once per week", "This month · 5 pts each, once in December"), derived from the live
  activities. If `why_text` is non-empty, show it as a short intro under the hero on the
  leaderboard view; otherwise render nothing for it.
- **Join / sign in** — shown in place of Today and Me when signed out, and as a call to
  action on the leaderboard. Join: name, PIN (numeric keypad, 4–8 digits, with confirm),
  optional goal ("What are you finishing strong for?"), optional email ("only the organizer
  sees it"), join code when `join_code_required`. Sign in: name (with suggestions from the
  leaderboard) + PIN. Server error messages are shown inline next to the form.
  Forgot PIN → "ask the organizer to reset it".
- `announcement` renders as a dismissible banner (dismissal remembered per text).
- Empty, loading and error states for everything (first visitor sees an inviting empty
  leaderboard, offline shows a retry).
- Installable feel: `manifest.webmanifest`, theme-color, apple-touch-icon, SVG favicon,
  PNG icons 192/512 (render them from an SVG with Playwright — Chromium is pre-installed,
  `require('playwright')` works from any directory; do not install it).
- Accessibility: semantic landmarks, real `<button>`s, `aria-pressed` on activity toggles,
  visible focus rings, AA contrast, `aria-live` for save status and toasts.

### Visual direction

Use `public/tokens.css`. Theme "night run": deep ink surfaces, **ember** orange for effort,
progress and streaks, **frost** blue for weekly, **gold** for monthly. Big condensed
numerals (`--font-display`, weights 600–800, uppercase labels with letter-spacing) for
scores, ranks and the countdown; system font for body text. It should feel like a
scoreboard for a training group — confident, athletic, uncluttered — and look
intentionally designed rather than templated. Original work only: do not imitate any
existing site's layout, colours or copy.

## 6. Admin panel (`/admin/`)

Desktop-first but usable on a phone. Same tokens, plainer and denser than the public app.
`<meta name="robots" content="noindex">`.

- Password gate → `POST /api/admin/login`. Explains what to do on `admin_not_configured`.
- **Overview**: phase, participants, check-ins today, total activities, who hasn't logged
  today, CSV export buttons (three types), link to the public site.
- **Participants**: searchable, sortable table (rank, name, points, days, streak, last
  logged date, joined, email, goal, locked). Row actions: edit (name/email/goal), reset
  PIN (admin types or generates a new PIN and is shown it once), unlock, remove (confirm),
  and **edit check-ins**: pick any challenge day ≤ today from a month grid and toggle
  activities for that person (uses the admin check-in route; shows `ignored`).
- **Activities**: three columns/sections by tier; inline edit of label and points; add;
  archive/unarchive; delete (only when never logged, else explain); move up/down
  (persisted with the order route); shows times logged and the resulting max score.
- **Settings**: every editable key with validation and help text (timezone as a searchable
  input backed by `Intl.supportedValuesOf('timeZone')`), change admin password.
- **Danger zone**: recompute, reset check-ins, reset participants (type RESET to confirm).
- Every mutation shows success/failure feedback; server `error.message` is surfaced.
  A 401 from any call returns to the password gate.

## 7. Quality bar

- Unit tests (node:test) for pure logic: date math and timezone handling (including a
  DST-observing zone and a zone ahead of UTC), week indexing with a short last week,
  editable window, streak/best streak, ranking with ties, scoring/max score, CSV quoting.
- API tests against real `wrangler dev` (use `--var TEST_MODE:1 --var ADMIN_PASSWORD:…`,
  a fresh `--persist-to` directory and `X-Test-Now`) covering: join/login/logout, PIN
  lockout, name uniqueness, join code, check-in happy path, weekly/monthly uniqueness and
  `ignored`, editable window (today, yesterday, two days ago, future, before start, after
  end + grace), leaderboard order/ranks/streaks across days, privacy (no email or PIN
  material in public payloads), CSRF/content-type guards, every admin route, recompute
  after a points change, exports, resets.
- `npm test` must pass from a clean checkout.
- Code is readable, commented where the *why* isn't obvious, and free of dead code.
