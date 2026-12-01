# December Finisher — build spec

A month-long self-improvement challenge run by a team leader for his team. Instead of
waiting for New Year's resolutions, everyone starts December 1 and finishes the year
strong. Participants tick off activities each day, earn points, and watch a live
leaderboard. One organizer runs it through an admin panel. It replaces a shared Excel sheet.

This document is the contract between the backend, the participant app and the admin
panel. If you must deviate, say so explicitly in your final report.

**Scope comes from the organizer and is fixed.** The participant app has:

1. a hero (title, a running **time-elapsed ticker** counting up from the kickoff — the
   organizer explicitly does not want a countdown — day progress, three live stats,
   buttons to Join / Check in, Leaderboard and Rules), the team's logo in a band under
   the hero and scrolling in a strip at the bottom of the page, and a "Why we do this"
   section;
2. join / sign in, which becomes "Me" once signed in;
3. the daily check-in;
4. the live leaderboard;
5. a Rules view: how it works, how to take part, and a "Track on your own" box with a
   downloadable PDF tracker, a downloadable Excel tracker and a way to upload a finished one.

Explicitly out of scope — do not build, mention or leave placeholders for any of these:
prizes or a prize pool, charities / "who we're playing for", sponsors or sponsorship,
Instagram or any social-media handle, channel or follow requirement.

## 1. Stack and layout

- **Cloudflare Worker** (plain JavaScript ES modules, no framework, no bundler config) +
  **D1** (SQLite). One deployable unit. The frontend is hand-written HTML/CSS/vanilla JS
  modules in `public/`.
- **The Worker serves `public/` itself.** `scripts/build-static.mjs` packs every file
  under `public/` into `src/generated/static-files.js` (git-ignored), and `src/static.js`
  serves them with content types, ETag/304 revalidation and the headers declared in
  `public/_headers` (Cloudflare's `_headers` syntax; later matching rules win). wrangler
  runs the pack step automatically before `dev` and `deploy` and whenever `public/`
  changes. Workers Static Assets is deliberately not used: its upload step cannot be
  authenticated from the environment this project is deployed from. Consequences:
  files named `_something` or `.something` are never served; only the file types listed
  in the pack script are packed; `/dir` redirects to `/dir/`; unknown paths get
  `public/404.html` with status 404; keep `public/` small (2 MB cap).
- `wrangler.jsonc` already exists: the pack step, D1 binding `DB`, production database
  id. Node 22, wrangler 4 are installed (`npx wrangler`).
- No runtime npm dependencies. Dev dependency: wrangler only.
- **It runs on the Workers Free plan: about 10 ms of CPU per request and at most 50 D1
  calls per request.** Waiting on D1 is not CPU, but hashing, big loops and large
  conversions are. Keep every request cheap.
- Always run wrangler with `WRANGLER_SEND_METRICS=false`. For curl against the local dev
  server use `--noproxy '*'` (the sandbox has an HTTPS proxy configured).

```
src/                 Worker (backend owns)
  index.js           fetch entry + router
  ...                focused modules (schema, auth, dates, scoring, admin, csv, pdf, xlsx, uploads)
public/
  tokens.css         shared design tokens + @font-face (READ-ONLY, already written)
  fonts/             Barlow Condensed woff2 (already there)
  index.html         participant app            (participant UI owns)
  app.js, js/*.js    participant app modules
  styles.css
  manifest.webmanifest, favicon.svg, icons/*
  _headers           security headers for static files (participant UI owns; applied by src/static.js)
  admin/index.html   admin panel                (admin UI owns)
  admin/admin.js, admin/admin.css
tests/unit/*.test.js node:test, pure logic and checks on the site's own files
tests/api/*.test.js  node:test against a running `wrangler dev`
tests/e2e/*.test.mjs node:test driving Chromium through the Playwright library
scripts/run-api-tests.mjs   starts wrangler dev on a free port with a fresh
                            --persist-to temp dir, runs tests/api, tears down
scripts/run-e2e.mjs         the same for tests/e2e, plus a second server without an
                            organizer password; expects a globally installed Playwright
scripts/lib/dev-server.mjs  what the two runners share
scripts/seed-dev.mjs        fills a local dev database with demo participants
scripts/build-static.mjs    packs public/ into the Worker bundle (run by wrangler)
```

`public/_headers` sets one Content-Security-Policy for every page. Everything is
`'self'` except the two origins of Cloudflare Web Analytics, whose beacon Cloudflare's
edge adds to every page on the production domain: `script-src 'self'
https://static.cloudflareinsights.com` and `connect-src 'self'
https://cloudflareinsights.com`. Nothing else foreign is allowed, and nothing in
`public/` loads anything from another host.

## 2. Rules of the challenge (source of truth for scoring)

- A challenge has a `start_date` and `end_date` (inclusive calendar dates, default
  `2026-12-01` … `2026-12-31`) in one **challenge timezone** (default `America/Chicago`).
  "Today" always means today's date in the challenge timezone, computed **on the server**.
  The client never derives dates from the device clock.
- The challenge **kicks off** at `kickoff_time` (local wall-clock time, default `15:00`)
  on `start_date` in the challenge timezone. That instant is the **kickoff**.
- Phase: `before` (now < kickoff), `live` (now ≥ kickoff and today ≤ end), `after`
  (today > end). The phase drives the elapsed ticker and nothing else.
- **Check-ins open** at `checkin_open_time` (local wall-clock time, default `08:00`) on
  `start_date` — deliberately earlier than the kickoff, so people can start logging on
  the morning of day 1 while the official kickoff, and the ticker, come later that day.
  Whether something can be logged depends on this instant, never on the phase.
  `start_date` is day 1 and a full scoring day; every other day runs midnight to midnight.
- **Challenge weeks** are 7-day blocks counted from `start_date`: days 1–7 are week 0,
  8–14 week 1, … (Dec 1–7, 8–14, 15–21, 22–28, 29–31). The last week may be short.
- Activities belong to one of three tiers, each activity has its own `points`
  (defaults: daily 1, weekly 3, monthly 5):
  - `daily` — can be logged once on every day.
  - `weekly` — counts at most **once per challenge week** per participant.
  - `monthly` — counts at most **once per challenge** per participant.
- A **check-in** is the set of activity ids a participant logged for one date.
  Points for a check-in = sum of its activities' points.
- A participant's **score** = sum of their check-ins' points **+ `bonus_points`**
  (an organizer-entered number, normally 0, used to credit a finished paper or Excel
  tracker that was uploaded instead of being logged online).
- **Editable window**: a participant may create/edit check-ins for date `d` when `d` is a
  challenge day, `d ≤ today` and `d ≥ today − grace_days` (default `grace_days = 1`, so
  today and yesterday). This also lets the last day(s) be logged right after the
  challenge ends. Outside the window → rejected. Nothing can be logged before check-ins
  open (`not_started`), by participants or admins. Admins can edit any challenge
  day ≤ today once check-ins have opened.
- Weekly/monthly uniqueness is enforced on the server. When a save contains a weekly
  activity already logged on a *different* date in the same challenge week (or a monthly
  one already logged on any other date), that id is dropped from the save and reported
  in `ignored` — the rest of the save still succeeds.
- **Days logged** = number of dates with a non-empty check-in.
- **Streak** (current) = length of the run of consecutive logged days ending on
  `anchor`, where `anchor = min(today, end_date)`; if `anchor` itself is not logged the
  run may end on `anchor − 1` instead (so a streak isn't "broken" until a full day is
  missed). Otherwise 0. **Best streak** = longest run ever.
- **Leaderboard order**: score desc, then days logged desc, then name asc
  (case-insensitive). **Rank** is competition ranking over (score, days): equal
  (score, days) share a rank; next rank skips (1, 2, 2, 4).
- **Max possible score** = (sum of active daily points × number of challenge days)
  + (sum of active weekly points × number of challenge weeks) + (sum of active monthly points).
  With the defaults: 11×31 + 18×5 + 10 = **441**.

## 3. Data model (D1)

The Worker creates the schema itself on first use (idempotent `CREATE TABLE IF NOT
EXISTS`, guarded by an isolate-level flag so it costs nothing after warm-up) and seeds
default settings + default activities once, in the same transaction. A `schema_version`
row in `settings` marks a database as seeded, so two first requests that arrive together
seed it exactly once and activities the organizer deleted never come back. A later
change to `src/defaults.js` therefore does not reach a database that has already been
touched: change it in the admin panel instead. No manual migration step.

```
settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)            -- JSON-encoded values
activities(id INTEGER PK AUTOINCREMENT, tier TEXT CHECK(tier IN('daily','weekly','monthly')),
           label TEXT, points INTEGER, sort INTEGER, archived INTEGER DEFAULT 0, created_at TEXT)
users(id INTEGER PK AUTOINCREMENT, name TEXT, name_key TEXT UNIQUE,
      email TEXT NOT NULL, email_key TEXT UNIQUE,
      goal TEXT DEFAULT '', pin_hash TEXT, pin_salt TEXT,
      failed_logins INTEGER DEFAULT 0, locked_until TEXT NULL,
      bonus_points INTEGER DEFAULT 0, bonus_note TEXT DEFAULT '',
      -- denormalized aggregates, recomputed from the user's check-ins on every write:
      points INTEGER DEFAULT 0   /* check-in points only; score = points + bonus_points */,
      days INTEGER DEFAULT 0, total_acts INTEGER DEFAULT 0,
      last_date TEXT NULL, run_len INTEGER DEFAULT 0, best_streak INTEGER DEFAULT 0,
      created_at TEXT, last_active_at TEXT NULL)
checkins(user_id INTEGER, date TEXT, acts TEXT /* JSON array of activity ids, ascending */,
         points INTEGER, daily_count INTEGER, extra_count INTEGER, updated_at TEXT,
         PRIMARY KEY(user_id, date))  + index on updated_at
sessions(token_hash TEXT PRIMARY KEY, kind TEXT CHECK(kind IN('user','admin')),
         user_id INTEGER NULL, created_at TEXT, expires_at TEXT)
rate_limits(bucket TEXT, key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(bucket,key))
uploads(id INTEGER PK AUTOINCREMENT, user_id INTEGER, filename TEXT, size INTEGER, created_at TEXT)
upload_chunks(upload_id INTEGER, seq INTEGER, data BLOB, PRIMARY KEY(upload_id, seq))
```

- `users.run_len` = length of the consecutive-day run ending at `last_date` (the latest
  logged date). Current streak at read time = `run_len` if `last_date ≥ anchor − 1` else 0.
  This keeps the leaderboard a cheap read of `users` only (D1 free tier bills rows read).
- An empty save deletes the check-in row.
- When an admin changes activity points, archives/deletes an activity, or presses
  "Recompute", recompute every check-in's `points/daily_count/extra_count` and every
  user's aggregates. Use set-based SQL (`json_each`) and `DB.batch()`; stay well under
  50 D1 calls per request. Only check-ins whose figures change are written (D1 bills
  rows written).
- Archived activities are hidden from the check-in list and can't be newly logged, but
  entries already logged keep counting, also when that day is saved again: the app
  resends the whole day on every tap, so a save keeps an archived id that is already
  on the date. Once it has been taken off the day it cannot be put back. An activity
  that was ever logged cannot be hard deleted (409 → archive instead); tier is
  immutable after creation.
- The tables also carry `NOT NULL` constraints and indexes on `sessions(user_id)` and
  `uploads(user_id)`.
- Uploaded files live in D1 because R2 is not enabled on the account: 256 KB chunks in
  `upload_chunks`, written with batches of at most 4 chunk inserts, read back a few
  chunks at a time and streamed. D1 passes a bound BLOB, and hands one back, as a JSON
  array with one number per byte, which costs far too much CPU. So the bytes cross the
  binding as hex text: `unhex(?)` on write and `hex(data)` on read, converted in the
  Worker with the runtime's native `Uint8Array` hex methods. The column still holds a
  real BLOB.
- A row in `uploads` has `size = 0` while its chunks are being written and gets its real
  size in the same transaction as the last chunks. Rows with size 0 are never listed,
  counted or downloadable, and are cleared out after 10 minutes. Both caps (per person
  and in total) are checked when the row is reserved and again when it is finished.

### Settings keys and defaults

A key that is missing from the `settings` table reads as its default, so adding a
setting never needs a migration (the production database was seeded before
`checkin_open_time` existed).

| key | default | notes |
|---|---|---|
| `title` | `"December Finisher"` | 1–60 characters |
| `subtitle` | `"2026"` | shown next to the title; ≤ 40 characters |
| `eyebrow` | `"The Transformation Team"` | small line above the title; hidden when empty; ≤ 60 characters |
| `tagline` | `"Join anytime. Finish strong."` | shown after the date range; ≤ 140 characters |
| `why_text` | see below | "Why we do this"; plain text, blank line = new paragraph; hidden when empty; ≤ 2000 characters |
| `start_date` / `end_date` | `"2026-12-01"` / `"2026-12-31"` | end ≥ start, ≤ 62 days |
| `kickoff_time` | `"15:00"` | `HH:MM`, 24-hour, local time on `start_date`; the elapsed ticker counts from here |
| `checkin_open_time` | `"08:00"` | `HH:MM`, 24-hour, local time on `start_date`; check-ins are accepted from here. May be before or after the kickoff |
| `timezone` | `"America/Chicago"` | must be a valid IANA zone |
| `grace_days` | `1` | integer 0–7 |
| `registration_open` | `true` | |
| `join_code` | `""` | when non-empty, required to join (case-insensitive, trimmed); ≤ 40 characters |
| `announcement` | `""` | banner on the public page when non-empty; ≤ 280 characters |
| `max_participants` | `500` | integer 1–2000 |
| `admin_password_hash` | `null` | private; when set it replaces env `ADMIN_PASSWORD` |

Default `why_text` (the organizer's own words — keep them exactly, three paragraphs):

> As a Team, our confidence is not based on what we tell ourselves, but rather on the stack of undeniable proof that we are who we say we are. We outwork our self doubt! As Brent Harris always says "Fortis Pergo - Finish Strong". This challenge embodies something that would make him proud. The holidays and the end of the year always give you 100 excuses not to be better. This challenge is about pushing through them.
>
> It's a solo mission, joined together by a community of Winners, Overcomers and flat out Good People: The Transformation Team.
>
> Be better, and pass it on.

### Default activities (the organizer's list, seeded in this order)

Daily, 1 pt each:
1. Drink 100 oz of water
2. Do something that makes you nervous
3. Say a positive affirmation about yourself
4. Hold the door open for someone
5. Meditate for 10 mins (sit in silence and listen, pray, or think)
6. Listen to 2 audios
7. Read for 15 mins
8. Share your story (Prospect or Customer)
9. Don't hit snooze
10. Tell someone you love them, and why
11. Do 50 pushups or 50 air squats

Weekly, 3 pts each:
1. Check in via FaceTime with a family member or old friend
2. Write a journal entry with your thoughts from the day
3. Offer to help someone
4. Go on a run (any distance, but one that pushes you!)
5. Watch the sunrise, or sunset
6. Post in QC an encouragement to a Crossline

Monthly, 5 pts each:
1. Make 10 goals for 2027 for you and your family
2. Send your Upline an assessment of your 2026 (good, bad, what can change etc.)

"QC", "Crossline", "Upline", "Prospect" and "Customer" are the team's own terms; keep
them exactly as written.

The organizer is still adjusting this list and the copy. Nothing in code or tests may
hard-code the default counts (11 / 6 / 2), the maximum score (441) or a label's text:
keep the defaults in one data module and have everything else — tests included — read
them from that module or from `/api/state`.

## 4. HTTP API

All API routes live under `/api/`. JSON in, JSON out, `Cache-Control: no-store`.

- Success: HTTP 2xx, `{ "ok": true, ... }`.
- Failure: HTTP 4xx/5xx, `{ "ok": false, "error": { "code": "snake_case", "message": "Human readable sentence." } }`.
  `message` is shown to users verbatim, so write it for a person. `error.field` is added
  when the problem belongs to one input (`"email"`, `"pin"`, `"current_pin"`, `"name"`,
  …), so a form can put the message beside it. Sign-in never names a field: a wrong PIN
  and an unknown email must look the same.
- Only a successful join answers 201; every other success is 200.
- Codes used: `bad_request` 400, `unauthenticated` 401, `forbidden` 403, `not_found` 404,
  `conflict` 409, `rate_limited` 429, `not_started` 403, `closed` 403 (date outside the
  editable window), `registration_closed` 403, `bad_join_code` 403, `name_taken` 409,
  `email_taken` 409, `invalid_credentials` 401, `locked` 429, `too_large` 413,
  `admin_not_configured` 503, `server_error` 500.
- Mutating requests (POST/PUT/PATCH/DELETE) must have `Content-Type: application/json`
  (else 415 `bad_request`) and, when an `Origin` header is present, its host must equal
  the request host (else 403 `forbidden`). The single exception to the content type is
  the file upload route, which takes `application/octet-stream`. No CORS headers are ever sent.
- JSON bodies over 16 KB → 413 `too_large`. A body field the route does not know → 400
  naming it (so a typo never passes silently; in particular `goal` is not accepted on
  join). Unknown `/api/*` route → 404 JSON. A known path with the wrong method → 405
  `bad_request` with an `Allow` header. Unhandled exception → 500 JSON with a generic
  message (log the real error with `console.error`).

### Sessions

- Cookie `df_session` (participants) and `df_admin` (admin): opaque 32-byte random token,
  base64url. Only the SHA-256 of the token is stored. Attributes: `HttpOnly; Path=/;
  SameSite=Lax; Max-Age=…` plus `Secure` when the request URL is https.
  Participant sessions last 90 days, admin sessions 12 hours.
- Participants sign in with **email + PIN**. PINs: 4–8 digits.
- PIN and admin-password hashing: PBKDF2-SHA256, **10,000 iterations**, 16-byte random
  salt, 32-byte output, via WebCrypto; the input is `PIN_PEPPER + ":" + secret` where
  `PIN_PEPPER` is an env secret (empty string when unset, e.g. in local dev). Compare in
  constant time. (100,000 iterations was measured at ~17 ms of CPU in workerd, over the
  free plan's budget; for a 4–8 digit PIN the protection comes from the pepper and the
  lockout, not the iteration count.)
- Login throttling: 5 consecutive wrong PINs for an account → `locked_until = now + 15 min`
  (429 `locked`, message says how many minutes remain). Successful login resets the counter.
  Every attempt is counted before its PIN is checked, by one statement that is refused
  while the account is locked, so attempts sent at the same moment cannot get past the
  limit; a correct PIN never leaves a lock behind. The current PIN asked for by
  `PATCH /api/me` is counted the same way.
  Unknown email and wrong PIN return the *same* `invalid_credentials` response; for an
  unknown email the PIN is hashed anyway, so the answer takes about as long. (Whether
  an address has joined can still be found out by someone who already knows it: only a
  registered one ever answers `locked`, and joining with it answers `email_taken`. The
  address itself is never shown.)
- A request whose session cookie no longer maps to a live session is answered 401
  together with a `Set-Cookie` that drops the stale cookie.
- IP rate limits (fixed window, `CF-Connecting-IP`, fall back to `"local"`): join 200/hour,
  login 300/15 min, admin login 10/15 min, uploads 60/hour (`src/lib/limits.js`). → 429
  `rate_limited`. The join and sign-in limits are deliberately far above what a team
  needs: everyone may share one address (event Wi-Fi, or a mobile carrier's shared
  addresses) and will join within the same hour of the link going out. They stop a
  script, not people; PIN guessing is stopped per account by the lockout.
- Names: trimmed, inner whitespace collapsed, 2–30 chars, no control characters.
  `name_key` = lowercased name; uniqueness is on `name_key`.
- Email: required, trimmed, ≤ 120 chars, must look like an email. `email_key` =
  lowercased; unique. It is **never** returned by any non-admin endpoint for anyone but
  its owner. Goal: optional, ≤ 140 chars.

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
    "title": "December Finisher", "subtitle": "2026", "eyebrow": "The Transformation Team",
    "tagline": "…", "why_text": "…", "start_date": "2026-12-01", "end_date": "2026-12-31",
    "kickoff_time": "15:00", "checkin_open_time": "08:00", "timezone": "America/Chicago",
    "grace_days": 1,
    "registration_open": true,
    "join_code_required": false, "announcement": ""
  },
  "phase": {
    "status": "live",                 // before | live | after
    "today": "2026-12-03",            // in challenge tz
    "day_number": 3,                  // 1-based by calendar date; 0 before start_date; total_days after end
    "total_days": 31,
    "week_index": 0,                  // of today, clamped to [0, weeks.length-1]
    "weeks": [ { "index": 0, "start": "2026-12-01", "end": "2026-12-07" } /* … */ ],
    "starts_at": "2026-12-01T21:00:00.000Z",   // the kickoff: UTC instant of kickoff_time on start_date
    "ends_at": "2027-01-01T06:00:00.000Z",     // UTC instant of local midnight after end_date
    "checkins_open_at": "2026-12-01T14:00:00.000Z",  // UTC instant of checkin_open_time on start_date
    "checkins_open": true,            // now ≥ checkins_open_at
    "editable_dates": ["2026-12-02", "2026-12-03"],  // ascending; [] before check-ins open / after window
    "timezone_label": "Central Time"  // generic long name of the zone; falls back to the IANA id
                                      // when the runtime only has an offset for it ("UTC", "Etc/…")
  },
  "activities": [ { "id": 1, "tier": "daily", "label": "…", "points": 1, "sort": 1 } ],  // active only, by tier then sort
  "scoring": { "max_points": 441, "daily_count": 11, "weekly_count": 6, "monthly_count": 2,
               "daily_points_per_day": 11,
               // the three parts of max_points, so the UI can show the working:
               "max_daily": 341,     // sum of daily points × challenge days
               "max_weekly": 90,     // sum of weekly points × challenge weeks
               "max_monthly": 10 },  // sum of monthly points
  "stats": { "participants": 12, "checkins_today": 7, "total_activities": 431 },
  "leaderboard": [
    { "rank": 1, "id": 4, "name": "Sam", "goal": "", "points": 120, "bonus_points": 0,
      "days": 3, "streak": 3, "best_streak": 3, "logged_today": true,
      "joined_at": "2026-11-30T18:00:00.000Z" }
  ],
  "feed": [   // newest first, max 20, merged from recent check-ins and recent joins
    // "daily" counts the logged daily activities that are on the list now, so it never
    // exceeds "daily_total"; one archived since still scores in "points".
    { "type": "checkin", "user_id": 4, "name": "Sam", "date": "2026-12-03", "daily": 10,
      "daily_total": 11, "extras": 2, "points": 18, "perfect": false, "at": "…" },
    { "type": "join", "user_id": 9, "name": "Alex", "at": "…" }
  ],
  // The server's own limits for uploaded trackers, so the app can explain a refusal
  // before sending anything:
  "upload_limits": { "max_bytes": 5242880, "max_files": 5, "extensions": ["pdf", "xlsx", "…"] },
  // Whether each session cookie came with this request. It says nothing about whether
  // the session is still valid; it lets a page skip asking "who am I?" (GET /api/me,
  // GET /api/admin/overview) when the answer could only be a 401.
  "session_hint": { "participant": false, "organizer": false }
}
```

Everywhere in the API, a user's `points` means their **score** (check-in points +
`bonus_points`); `bonus_points` is also given separately so the UI can say where it came from.

`starts_at`/`ends_at` must be correct for any IANA zone including DST transitions
(compute the UTC instant of a local wall-clock time properly; unit-test it, including a
kickoff time that falls in a spring-forward gap, which resolves to the first valid
instant after the gap).

`GET /api/users/:id` — public profile for the leaderboard drill-down:
`{ ok, user: { id, name, goal, points, bonus_points, days, streak, best_streak, rank, joined_at },
   days: { "2026-12-01": { "points": 22, "daily": 10, "extras": 2 } } }`. 404 if unknown.

`GET /api/tracker.pdf` and `GET /api/tracker.xlsx` — a blank tracker for people who
prefer paper or a spreadsheet, generated on request from the live settings and active
activities so it never goes stale. No auth. `Content-Disposition: attachment` with file
names `December-Finisher-2026-Tracker.pdf` / `.xlsx` (title and subtitle, non-alphanumerics → `-`).
Both are written by small dependency-free generators in `src/` (pure modules, unit-tested).

- **PDF**: US Letter landscape, standard Helvetica / Helvetica-Bold (WinAnsi; curly
  quotes and dashes are mapped, accented letters WinAnsi lacks keep their base letter,
  anything else outside WinAnsi prints as "?"). Title, date range, a "Name ______" line,
  one line of instructions with the point values. **Daily** grid: one row per daily
  activity (label on the left, wrapped or shortened to fit), one small checkbox column
  per challenge day with the weekday initial and day-of-month above it, heavier rules
  between challenge weeks, and a write-in "Done" column. A challenge longer than 35 days
  gets two day grids, each with its month above. **Weekly** grid: one row per weekly
  activity, one box per challenge week headed "Wk 1 · Dec 1–7" (on two lines when the
  columns are too narrow for one). **Monthly**: one "Done" box per activity. A **SCORE**
  box with one line per tier ("Daily ____ boxes × 1 pt = ____"; a tier with mixed point
  values prints each row's points instead) and "TOTAL ____ of 441", and a footer line
  telling the person to upload a photo or scan of the tracker at `<host>/#rules` and to
  name the file "Your Name - December Finisher 2026". It must paginate cleanly when the
  organizer has many activities (e.g. 20 daily + 10 weekly + 10 monthly) and when labels
  are 90 chars. It should look like a form someone designed, printed in black and white.
  The only metadata is the title, so the same list always gives the same bytes.
- **XLSX**: one sheet "Tracker" with the same structure, all three blocks sharing one
  set of day columns. Name cell and a running "Total points N of max" beside it; daily
  block with a column per challenge day where any non-empty cell counts; weekly block
  with one merged cell per challenge week, spanning that week's day columns; monthly
  block with one merged "Mark x" cell per activity; per-row "Done" (`COUNTA`) and
  "Points" (`Done × pts`) formulas, tier subtotals, total and maximum. Bold headers,
  header fills in the site's tier colours (cobalt, pine, amber), sensible column widths,
  frozen label column and header rows, landscape fit-to-width print setup,
  `fullCalcOnLoad`. It must open with no repair prompt in Excel and work in Google
  Sheets, Numbers and LibreOffice.
- Both: runs of whitespace in a label or title are collapsed to one space. In the file
  name, accented letters keep their base letter before other characters become "-"; a
  title without any letter or digit gives "Tracker.pdf" / "Tracker.xlsx".

### Participant

`POST /api/join` `{ name, email, pin, join_code? }` → 201, sets `df_session`, returns the
same body as `GET /api/me`. Errors: `registration_closed`, `bad_join_code`, `name_taken`,
`email_taken` ("That email is already registered. Choose "I've joined" to sign in."),
`bad_request` (with a specific message), `conflict` when `max_participants` is reached.
When both the name and the email are taken the answer is `email_taken`: someone signing
up a second time needs to hear "sign in instead". Joining is allowed in any phase.

`POST /api/login` `{ email, pin }` → sets `df_session`, returns the `GET /api/me` body.

`POST /api/logout` → clears the cookie and deletes the session. Always `{ ok: true }`.

`GET /api/me` → 401 `unauthenticated` when there is no valid session, else:

```jsonc
{
  "ok": true,
  "user": { "id": 4, "name": "Sam", "email": "sam@example.com", "goal": "", "joined_at": "…",
            "points": 120, "bonus_points": 0, "bonus_note": "", "days": 3, "streak": 3,
            "best_streak": 3, "rank": 1 },
  "checkins": {
    "2026-12-01": { "activities": [1, 2, 3, 13, 18], "points": 11, "daily": 3, "extras": 2,
                    "updated_at": "…" }
  },
  "uploads": [ { "id": 7, "filename": "Sam - December Finisher 2026.pdf", "size": 183220,
                 "created_at": "…" } ]   // newest first
}
```

`PATCH /api/me` `{ name?, email?, goal?, current_pin?, new_pin? }` → the `GET /api/me`
body. Changing the PIN requires the correct `current_pin` (401 `invalid_credentials`
with `field: "current_pin"` otherwise) and signs out the participant's other devices.
Renaming and changing email must respect uniqueness (`name_taken`; `email_taken` with a
sentence of its own, "That email belongs to another account. Use a different one.",
because someone who is signed in cannot be told to sign in instead).

`PUT /api/checkins/:date` `{ activities: [ids] }` → replaces the participant's check-in
for that date. Returns the `GET /api/me` body plus
`"saved": { "date": "…", "activities": [...], "points": n,
            "ignored": [ { "id": 23, "reason": "weekly_done" | "monthly_done" | "unknown" | "archived", "on": "2026-12-02" } ] }`.
Duplicated ids are de-duplicated. Errors: `unauthenticated`, `bad_request` (bad date or
body), `not_started` (before check-ins open; the message says when they open), `closed`
(date outside the editable window).
`ignored[].on` is present for the `*_done` reasons. `archived` is reported for an
archived activity that is not already part of that date's check-in; one that is stays.

`PUT /api/uploads?name=<url-encoded file name>` — body is the raw file,
`Content-Type: application/octet-stream`. Participant session required. Limits: 1 byte to
5 MB (413 `too_large`; reject on `Content-Length` before reading and enforce again while
reading); extension must be one of pdf, xlsx, xls, csv, numbers, jpg, jpeg, png, heic,
webp (case-insensitive); at most 5 files per participant (409 `conflict`: delete one
first); at most 300 MB stored in total (409 `conflict`: ask the organizer). The stored
file name is sanitized: only the last path segment is kept, control and invisible
characters go, and a name over 120 characters is shortened, keeping its extension.
An empty file is 400 `bad_request` (`field: "file"`). The uploads rate limit is counted
before the body is read, so oversized attempts count too.
Returns the `GET /api/me` body. Allowed in every phase.

`DELETE /api/uploads/:id` → the participant's own upload only (404 otherwise) → `GET /api/me` body.

### Admin

Admin auth is separate from participant accounts.

`POST /api/admin/login` `{ password }` → sets `df_admin`. The password is checked against
`settings.admin_password_hash` when set, otherwise against env `ADMIN_PASSWORD`
(constant-time). Neither configured → 503 `admin_not_configured`.
`POST /api/admin/logout`. Every other `/api/admin/*` path, known or not → 401 without a
valid admin session. A successful sign-in also sweeps out expired sessions and
rate-limit counters older than a day.

`GET /api/admin/overview` →
`{ ok, settings: {all keys except admin_password_hash, plus "join_code"},
   admin_password_source: "database" | "environment",
   phase, scoring, stats,
   activities: [ { id, tier, label, points, sort, archived, times_logged } ],  // includes archived
   users: [ { id, name, email, goal, points, bonus_points, bonus_note, days, streak,
              best_streak, rank, last_date, joined_at, last_active_at, locked: bool,
              upload_count } ],  // leaderboard order
   uploads: [ { id, user_id, user_name, filename, size, created_at } ],  // newest first
   storage: { upload_bytes, upload_limit_bytes } }`

`PUT /api/admin/settings` `{ any subset of the editable keys }` → validates and saves;
returns the overview body. The overview's `settings` object can be sent back as it is
(`join_code_required` is accepted and ignored). Changing dates/timezone triggers a
recompute of streaks.

`POST /api/admin/activities` `{ tier, label, points? }` → appended at the end of its tier.
`PATCH /api/admin/activities/:id` `{ label?, points?, archived? }`.
`DELETE /api/admin/activities/:id` → 409 `conflict` if it was ever logged.
`PUT /api/admin/activities/order` `{ tier, ids: [every active id of that tier in the new order] }`
(archived ones may be left out and then follow the rest).
All four return the overview body. Label 2–90 chars; points integer 0–100; at most 100
activities per tier.

`PATCH /api/admin/users/:id` `{ name?, email?, goal?, new_pin?, unlock?: true,
bonus_points? (integer 0–100000), bonus_note? (≤ 140 chars) }` → overview. A new PIN
also unlocks the account and signs the participant out everywhere.
`DELETE /api/admin/users/:id` → removes the user, their sessions, check-ins and uploads → overview.
`GET /api/admin/users/:id/checkins` → `{ ok, user: {…admin fields}, checkins: {same shape as /api/me}, uploads }`.
`PUT /api/admin/users/:id/checkins/:date` `{ activities }` → same semantics as the
participant route (archived activities already on the day stay, and the organizer can
take one off), but any challenge day ≤ today is allowed. Returns
`{ ok, user, checkins, saved }`.

`GET /api/admin/uploads/:id` → the file: `Content-Type: application/octet-stream`,
`Content-Disposition: attachment` with the stored file name (RFC 5987 `filename*`),
`X-Content-Type-Options: nosniff`, `Content-Length`. Byte-exact.
`DELETE /api/admin/uploads/:id` → overview.

`GET /api/admin/export?type=leaderboard|checkins|daily` → `text/csv; charset=utf-8` with a
UTF-8 BOM (Excel) and `Content-Disposition: attachment; filename="december-finisher-<type>-<today>.csv"`.
- `leaderboard`: rank, name, email, score, checkin_points, bonus_points, bonus_note, days_logged, current_streak, best_streak, uploads, joined_at, last_active_at
- `checkins` (long format, one row per logged activity): name, date, week, tier, activity, points
- `daily` (matrix): name, then one column per challenge date holding that day's points, then bonus, then total
Proper CSV quoting; cells beginning with `=`, `+`, `-`, `@` are prefixed with `'` (formula-injection guard).

`POST /api/admin/recompute` → overview.
`POST /api/admin/reset` `{ scope: "checkins" | "participants", confirm: "RESET" }` →
"checkins" deletes all check-ins and zeroes aggregates, bonus points and their notes (uploads stay);
"participants" also deletes all users, participant sessions and uploads. Returns the overview body.
`PUT /api/admin/password` `{ new_password }` (≥ 10 chars) → stores a hash in
`settings.admin_password_hash` and invalidates other admin sessions (the one that made
the change stays signed in).

## 5. Participant app (`/`)

Audience: team members on their phones, opening it once or twice a day. The daily loop
must be fast: open → tap what you did → done. Mobile-first; also good on desktop.

- **No build step, no frameworks.** ES modules. Every piece of user-supplied text (names,
  goals, announcement, activity labels, why_text, file names) is rendered with
  `textContent` or escaped — never interpolated into `innerHTML` unescaped.
- A strict CSP is served (`script-src 'self'`): no inline `<script>`, no inline event
  handlers. Inline `style` attributes are allowed.
- All dates/phase come from the server (`phase.*`). The device clock is used only to
  measure time passing since a response arrived: "now" = `server_time` + time since
  that response. The elapsed ticker shows `now − starts_at`.
- At start-up the app asks for the participant (`GET /api/me`) only when somebody may
  be signed in: a hint in `localStorage` remembers "signed in" / "signed out" on the
  device, and without one `session_hint.participant` from `/api/state` decides. A
  visitor who never signed in therefore causes no 401.
- `index.html` lists every module `app.js` goes on to import as `modulepreload`; a unit
  test keeps that list equal to the import graph.
- **Elapsed ticker** (in the hero): four tiles — DAYS, HRS, MIN, SEC — under the label
  "TIME ELAPSED", updating every second. There is no countdown anywhere in the product.
  - `before`: the ticker is not shown; instead one static line, "Kicks off Tue, Dec 1 at
    3:00 PM Central Time" (format `starts_at` in `settings.timezone`, then
    `timezone_label`), and once `checkins_open` a second short line, "Check-ins are
    open." When the kickoff or the check-in opening passes while the page is open,
    refetch state and update without a reload.
  - `live`: the ticker runs, with "Day N of 31" and a thin progress bar beneath it.
    A chip beside the label reads "Live" ("Sign-ups open" before the kickoff while
    registration is open, "Final" after the end).
  - `after`: the ticker is frozen at `ends_at − starts_at` under the label
    "CHALLENGE COMPLETE".
- Fetches use `credentials: "same-origin"`; mutations send `Content-Type: application/json`.
- Four views (hash routes, bottom tab bar on phones, top nav on desktop):
  1. **Today** (`#today`, default when signed in) — header with the date and a progress
     ring of daily activities done; a date switcher when more than one date is editable
     ("Today" / "Yesterday"); three groups: Daily (always open), This week, This month,
     each heading stating its rule in a few words ("Daily · 1 pt each", "This week ·
     3 pts each, once per week", "This month · 5 pts each, once in December"). When
     the activities of a tier are worth different amounts the heading gives the range
     and every row shows its own points, which are then part of its accessible name.
     A short standing note: this challenge is for everyone — adapt any activity to your
     ability. Each activity is a large tap target (≥ 48 px) with clear on/off state. A
     weekly or monthly item already logged on another date shows as done with
     "Done Tue Dec 2" and is not tappable on this date. **Saves automatically**
     (debounced ~600 ms, optimistic UI, last-write-wins, never drops a tap made while a
     save is in flight) with a visible "Saving… / Saved ✓ / Couldn't save — retry"
     indicator; "Mark all daily" and "Clear" shortcuts ("Clear" un-ticks the daily
     activities of the selected day only and offers Undo). A full house of daily activities
     gets a brief celebration (respect `prefers-reduced-motion`). Points earned on that
     date are shown live. Entries reported in `saved.ignored` are un-ticked and
     explained in a toast.
     The day switcher and the save indicator stay in view while the list scrolls. On a
     phone, beside the switcher, the failure indicator is shortened to "Retry" (its
     accessible name stays "Couldn't save — retry"), and a notice with the full sentence
     and a Retry button stays up until the save gets through. On a phone narrower than
     412 px the idle "Nothing logged yet" is left out beside a two-day switcher, so the
     switcher is never cut off. A failed save keeps the
     taps, is retried automatically (after 2, 5, 15, then every 30 s, and when the
     connection returns), and closing the tab meanwhile asks first. A save has failed,
     rather than been refused, when no answer arrives, on any 5xx, on 408 or 429, and
     when the answer is not the API's own JSON (an error or challenge page from the
     network in front of the Worker). With more than two
     days open (`grace_days` > 1) the switcher takes a row of its own and scrolls
     sideways when it has to. If midnight passes while the view is open, someone who
     tapped in the last two minutes stays on the day they were logging and is told so;
     otherwise the view moves to the new day.
     States: before check-ins open → one static line, "Check-ins open Tue, Dec 1 at
     8:00 AM Central Time" (from `checkins_open_at`), and a preview of the activity list
     (not tappable); from then on the check-in works normally, including the hours
     between the opening and the kickoff; after the end, while a day is still open, a
     notice says until when it can be logged ("until the end of today", or the date
     when `grace_days` leaves it open longer); after the window closes → final results
     message.
  2. **Leaderboard** (`#board`, default when signed out) — the hero: eyebrow, title +
     subtitle, the date range derived from the settings ("December 1–31") followed by the
     tagline, the elapsed ticker (see above), three stats (participants, check-ins
     today, activities logged), and buttons Join / Check in, Leaderboard, Rules.
     The hero is shown to signed-in people too; its main button reads "Join / Check
     in" signed out and "Check in" signed in, and once check-ins have closed "Sign in" /
     "My results".
     For signed-out visitors, "Why we do this" (`why_text`) sits directly under the hero.
     Then the ranked list (rank, name, points, days logged, streak flame, a bar relative
     to the leader, "logged today" dot). Once three people have points, the top three
     stand on a podium and the list carries on from the fourth, so everybody appears
     once; medal and block height follow the rank, so people who share a rank stand
     level; a search hides the podium and filters everyone. Until anybody has points
     there is nothing to rank (the API gives everyone on zero rank 1), so the list is a
     plain roster of who has joined. The signed-in user's row is highlighted and
     reachable with a "Jump to me" control; search and "Jump to me" appear from 8
     participants. Tapping anyone opens a profile sheet with that person's month heatmap
     (from `/api/users/:id`; mention bonus points when non-zero as "includes N pts from
     an uploaded tracker"; another person's unlogged days are shown plain, not marked as
     missed; going back, or to another view, closes the sheet, and while it is open
     the page behind it does not scroll). Recent activity feed:
     the 8 newest items, with "Show N more". Refreshes every 60 s while the tab is
     visible and on tab focus, and at once when the person joins or changes their name.
     Figures from 10,000 are shown compactly ("12.4K") in the stat tiles and podium.
  3. **Me** (`#me`), titled "My December" (the month name comes from `start_date`) —
     this is the screen a person lands on **immediately after joining**, so it must
     read as a welcome. In order:
     - an identity bar: initial avatar, display name, the person's own email, and a
       "Sign out" button;
     - four stat tiles: POINTS, RANK (`#1`), DAYS, STREAK (with a flame), and best
       streak as a secondary detail;
     - the month calendar: S M T W T F S header, one cell per challenge day showing the
       day of the month, laid out on real weekdays; intensity by daily count once
       logged, missed days since joining marked, today outlined, future days muted;
       tapping a day shows what was logged and jumps to editing if it is in the
       editable window;
     - one status line under the calendar: with nothing logged yet, "You're in! Your
       calendar fills in as you check in each day."; once logging, either an on-track
       message (no missed days since the first check-in) or "N missed days since you
       started — jump back in, every day you log counts."; after the end, a
       finished-strong message;
     - a primary button to the check-in ("Check in for today"), or before check-ins
       open the static "Check-ins open Tue, Dec 1 at 8:00 AM Central Time" line;
     - account settings, collapsed by default: edit name / email / optional goal / PIN.
     On later visits a signed-in person still lands on Today by default.
  4. **Rules** (`#rules`) — in this order:
     - **Why we do this** — `why_text`.
     - **How it works** — generated from live settings and scoring, never hard-coded:
       when it runs ("Runs December 1 through December 31. Check-ins open December 1
       at 8:00 AM Central Time; kickoff is at 3:00 PM."; when both happen at the same
       instant, "Check-ins open at the kickoff, December 1 at 3:00 PM Central Time.");
       join anytime, even mid-month; adapt any activity to your ability; check in each
       day (`timezone_label`) and you can still fill in the previous `grace_days` day(s);
       "11 daily activities — 1 point each, every day"; "6 weekly activities — 3 points
       each, once per week (Dec 1–7, 8–14, 15–21, 22–28, 29–31)"; "2 once-this-month
       activities — 5 points each, once in December"; the maximum possible score **with
       its working shown beneath it**, from `scoring` and `phase` and never hard-coded:
       "Daily 11 × 1 pt × 31 days = 341 · Weekly 6 × 3 pts × 5 weeks = 90 · Monthly
       2 × 5 pts = 10" (when a tier's activities have different point values, show that
       tier as "Daily 14 pts a day × 31 days = 434" instead, and the monthly tier as
       "Monthly 3 activities = 17"; omit an empty tier). The dots separate parts that
       share a line; on a narrow screen each part gets a line of its own. When
       activities in a tier have different point values, say "N points each" only if
       they are all equal, otherwise list the range. In a challenge that spans more
       than one month the monthly tier is called "one-time" ("One time" as a heading,
       "once in the challenge").
     - **How to take part** — points decide the standings; to be counted, log your
       activities online here (preferred), or upload a finished PDF or Excel tracker
       below. Starting late is fine.
     - **Track on your own: PDF or Excel** — "Prefer paper? Download a tracker, fill it
       in, and upload it when you finish." Two download buttons (`/api/tracker.pdf`,
       `/api/tracker.xlsx`). "Name your file: *Your Name* - December Finisher 2026" (the
       signed-in participant's name and the live title/subtitle). An upload control
       (file picker, also drag-and-drop on desktop; accepts the allowed types; shows
       progress, success and the server's error message) and the list of the
       participant's uploaded files with size, date and a delete button (which asks
       once, inline: Delete / Keep). A file of the wrong type, an empty one or one over
       the size limit is refused with an explanation before anything is sent, using
       `upload_limits` from `/api/state`. The file goes out as the raw request body
       through `XMLHttpRequest`, which is what can report progress. Someone who has
       left the Rules view when an upload ends is told the outcome in a toast. Signed-out
       visitors see "Join or sign in to upload" instead of the control.
- **The team's logo** (`public/brand/invictus.svg`, a single-colour vector) appears in
  exactly two places, both on the Leaderboard (home) view, the way the organizer's
  reference site places a logo — but with **no caption of any kind** (it is not a
  sponsor; never write "sponsor", "presented by" or similar):
  1. **Logo band** — directly under the hero (after the buttons), before "Why we do
     this" / the leaderboard: a full-width band in the scoreboard ink fill
     (`background: var(--text)`) with the logo centred in paper colour, about 96 px tall
     on a phone and up to 128 px on desktop, with generous padding above and below.
     On a phone the band runs edge to edge; from 600 px, where the column no longer
     reaches the edges of the screen, it is a rounded block the width of the column. On
     a desktop screen the marquee runs under both columns.
  2. **Logo marquee** — the very last thing on the view, after the feed: a strip of the
     logo repeated in a row (ink on paper, about 48 px tall, generously spaced, a
     hairline rule above), drifting slowly and continuously from right to left in a
     seamless loop, with both edges fading out. It pauses on hover and on keyboard
     focus within it, does not move at all under `prefers-reduced-motion: reduce` (show a
     static centred row instead), never causes horizontal page scrolling, and is clear
     of the fixed tab bar.
  Render the logo with a CSS mask (`mask` / `-webkit-mask` with the SVG as the image and
  `background: currentColor`) so the one file can be tinted from the tokens in both
  places. The band's logo has the accessible name "Invictus"; the marquee is decorative
  (`aria-hidden="true"`). The logo does not appear in the admin panel.
- **Join / sign in** — shown in place of Today and Me when signed out, and as a call to
  action on the leaderboard. Two tabs: "I'm new" and "I've joined". Me opens on "I've
  joined"; Today opens on "I'm new", except in a browser that has been signed in
  before (a member whose session ended), where it opens on "I've joined" too. The
  address `#join` always opens on "I'm new"; the empty leaderboard's "Join the
  challenge" button leads there. A page left open while the kickoff or the check-in
  opening passes keeps the keyboard in the field being typed in.
  The fields for a new PIN carry `passwordrules` (digits only, 4–8), so a password
  manager does not suggest a password the PIN field cannot hold.
  Join: display name ("shown on the leaderboard"), email ("never shown publicly — only
  the organizer sees it"), PIN (numeric keypad, 4–8 digits, with confirm; "you'll use
  your email and this PIN to sign in on another device"), join code when
  `join_code_required`. Nothing else. A successful join goes straight to "My December"
  (`#me`). Sign in: email + PIN (a successful sign-in goes to Today). Server error messages are
  shown inline next to the form. Forgot PIN → "ask the organizer to reset it".
- `announcement` renders as a dismissible banner (dismissal remembered per text).
- The hero sets the title in big stacked lines sized to fill the column. A subtitle of
  exactly four characters (a year) is stacked beside the last line; any other subtitle
  goes on a line of its own.
- Empty, loading and error states for everything (first visitor sees an inviting empty
  leaderboard, offline shows a retry).
- Installable feel: `manifest.webmanifest`, theme-color, apple-touch-icon, SVG favicon,
  PNG icons 192/512 (render them from an SVG with Playwright — Chromium is pre-installed,
  `require('playwright')` works from any directory; do not install it).
- Accessibility: semantic landmarks, real `<button>`s, `aria-pressed` on activity toggles,
  visible focus rings, AA contrast, `aria-live` for save status and toasts. A redraw
  never leaves keyboard focus on nothing: it stays on the day that was switched to or
  picked, moves to the Close button of a profile once it has loaded and back to that
  person's row when it closes, and survives the background refresh.

### Visual direction — "Daylight" (chosen by the organizer; this is binding)

The organizer was shown mockups and picked one. **It is the design, not a suggestion:**
the participant app must look like it.

- `docs/design/screens/*.png` — the approved renders (390 × 844 at 2×): home, home
  scrolled to "Why we do this", join, My December, Today (top and lower), leaderboard,
  Rules (top and the tracker box). Open every one of them before writing any CSS.
- `docs/design/mock.html` + `docs/design/mock.css` — the static source of those renders
  (`mock.html?s=home|join|me|today|board|rules`). Port its structure, class ideas, type
  scale, spacing and component styling into the real app; do not link to `docs/` from
  `public/`, and replace its hard-coded demo content with live data.
- `public/tokens.css` — its palette and type as tokens. Use the tokens; do not
  re-declare colours.

The language, so that everything the mockup does not show is designed to match:

- **Paper and ink.** Warm paper surfaces (`--ink-950` page, `--ink-800` cards/inputs),
  near-black ink for type. One accent, **cobalt** (`--ember`), for every action and
  every bit of progress and for the daily tier; **pine** (`--frost`) for weekly;
  **amber** (`--gold`, and `--gold-ink` for small text) for monthly. Red is used for
  errors and destructive actions only.
- **Scoreboard blocks.** Solid ink fills (`background: var(--text)`) with paper-coloured
  numerals for the ticker tiles, the selected segment of a switcher, the active tab pill
  and the first-place block. The seconds tile of the ticker is cobalt.
- **Type.** `--font-display` (Barlow Condensed 700–800, uppercase, tight leading) for
  headlines, numerals, buttons and small letter-spaced labels; the system font for
  everything people read in sentences. Tabular figures wherever numbers change.
- **Structure.** Sections are separated by heavy ink rules and hairlines, not by
  floating cards and shadows. Activity rows are full-bleed with a hairline between
  them; a ticked row gets its tier's solid wash, a filled checkbox in the tier colour
  and its points ("+1") at the right; a locked weekly/monthly row is sunken
  (`--ink-700`) with a lock and "Done Tue, Dec 1".
- **Tier markers.** A small numbered square in the tier colour (1 / 3 / 5 — the points)
  in front of each group heading and in the Rules list.

Everything the mockup does not show — the before-kickoff and after-the-end states,
validation and error states, toasts, the profile sheet, the date switcher on other
days, the announcement banner, empty and loading states, the desktop layout — must be
designed in this same language so that nobody could tell which screens were mocked.
On desktop, keep the phone design's proportions in a centred column (two columns where
it genuinely helps, e.g. hero beside leaderboard); do not stretch rows across a wide screen.

Where the mockup and the functional requirements in this document disagree, the
functional requirements win.

## 6. Admin panel (`/admin/`)

Desktop-first but usable on a phone. Same tokens and the same "Daylight" language as the
participant app (see `docs/design/`), plainer and denser: paper surfaces, ink rules,
cobalt for actions, display font for headings and numbers.
`<meta name="robots" content="noindex">`.

- Password gate → `POST /api/admin/login`. It names the challenge (title from
  `/api/state`). On `admin_not_configured` it shows the server's message and the steps
  to add the `ADMIN_PASSWORD` secret. A browser without an organizer cookie
  (`session_hint.organizer`) is shown the gate at once, without asking for the overview.
- **Overview**: phase, participants, check-ins today, total activities, the top score
  against the maximum, CSV export buttons (three types), link to the public site, and a
  "Needs your attention" block (people with an uploaded tracker and no tracker points
  yet; people locked out). The list beside them follows the challenge: who has joined
  until check-ins open, who hasn't logged today while they run (with "Log for them"),
  the final standings once it is over.
- **Participants**: searchable, sortable table (rank, name, points, days, streak, last
  logged date, joined, email, uploads, locked). The "Locked" column is empty except for
  locked-out people, who get a lock that is also the unlock button. Row actions: edit
  (name / email / goal, and **"Points from an uploaded tracker"** = `bonus_points` with
  a note), reset PIN (admin types a PIN or generates a random four-digit one that is
  never a single repeated digit or a straight run, and is shown it once), unlock,
  remove (confirm), and **edit check-ins**: pick any challenge day ≤ today from a month
  grid, toggle activities for that person and press "Save this day" (uses the admin
  check-in route; shows `ignored`). A weekly or monthly activity that already counts
  on another date is shown locked with "Already counted on <date>" and a way to go to
  that day; switching day or closing with unsaved changes asks first. What today is
  comes from the overview, which is asked for afresh as the editor opens when it is
  more than 30 seconds old (the page may have been open since yesterday). Before
  saving, the editor checks that the day still holds what it was showing:
  a day the participant has logged meanwhile is not saved over, the editor says so
  and shows the day as it now is. Closing the edit dialog with Escape or its close
  button asks first too when something was typed.
  Below 1100 px the table becomes a list of cards with a "Sort by" menu.
- **Uploaded trackers**: every uploaded file with participant, file name, size and date;
  download, delete, and a shortcut to that participant's "Points from an uploaded
  tracker" field so the organizer can open the file, read the total and credit it.
  Shows storage used against the limit.
- **Activities**: three columns/sections by tier; inline edit of label and points; add;
  archive/unarchive; delete (offered only while never logged; a line at the top says
  that logged ones can only be archived); move up/down (persisted with the order
  route); shows times logged and the maximum score with each tier's share. While an
  edit is typed, a preview says what the maximum would become.
  Notes that the downloadable PDF/Excel trackers follow this list automatically.
- **Settings**: every editable key with validation and help text (timezone as a searchable
  input backed by `Intl.supportedValuesOf('timeZone')`), in one form with one Save that
  sends only what changed; change admin password. The limits of section 3 are checked
  in the browser before sending, and again by the server. Changing a date or the
  timezone once anything has been logged asks for confirmation first, saying what moves.
  After a save the form shows every value as the server stored it. When fresh data
  arrives, a field the organizer has edited keeps his text and every other field
  follows the server, so a setting saved from another tab or device is never sent back
  as it was. Signing out with unsaved settings asks first; settings typed when the
  session runs out are put back into the form after the next sign-in.
- **Danger zone**: recompute, reset check-ins, reset participants (type RESET to confirm,
  in any letter case; each dialog offers the CSV exports as a record first).
- Every mutation shows success/failure feedback; server `error.message` is surfaced.
  A 401 from any call returns to the password gate, with open dialogs closed and no
  participant data left in the page behind it.
- Exports and uploaded files are downloaded through links that check the session first,
  so an expired session returns to the gate instead of saving the server's error
  message as the file.
- The overview is refetched quietly when the tab becomes visible, a section is opened or
  the check-in editor is opened, and the data is more than 30 seconds old; a Refresh
  button does it on demand.
- After a dialog closes or a row is redrawn, keyboard focus returns to the control that
  was used (or to the top of the section when its row is gone). After signing in it is
  at the top of the open section. "Skip to content" moves focus there without leaving
  the section. An error at the gate, in the settings or in an activity's form is tied
  to the field it is about (`aria-invalid="true"`, `aria-describedby`), and focus goes
  to that field.
- The page title names the open section ("Settings · Organizer · December Finisher
  2026"); behind the gate it is the plain "Organizer panel".

## 7. Quality bar

- Unit tests (node:test) for pure logic: date math and timezone handling (including a
  DST-observing zone and a zone ahead of UTC), week indexing with a short last week,
  kickoff instant and phase on the start date (one minute before and at the kickoff),
  check-in opening (one minute before and at it; opening before and after the kickoff),
  editable window, streak/best streak, ranking with ties and bonus points,
  scoring/max score, CSV quoting, the PDF writer (structure: header, xref offsets that
  actually point at their objects, page count grows with content, text escaping) and the
  XLSX writer (valid ZIP with correct CRC-32s and sizes, required parts present,
  well-formed XML, formulas reference the right ranges).
- API tests against real `wrangler dev` (use `--var TEST_MODE:1 --var ADMIN_PASSWORD:…`,
  a fresh `--persist-to` directory and `X-Test-Now`) covering: join/login/logout, PIN
  lockout, name and email uniqueness, join code, check-in happy path, weekly/monthly
  uniqueness and `ignored`, editable window (today, yesterday, two days ago, future,
  one minute before check-ins open vs at the opening, between the opening and the
  kickoff, after end + grace), leaderboard order/ranks/streaks across days, bonus
  points in score and rank, privacy (no email or PIN material in public payloads),
  CSRF/content-type guards, tracker downloads, uploads (type and size limits, per-user
  and total caps, a 5 MB random file round-trips byte-exact through admin download,
  ownership on delete, removal with the user), every admin route, recompute after a
  points change, exports, resets.
- Unit tests over the site's own files: everything in `public/` has a type the pack
  script knows and resolves every local address it points at, nothing is loaded from
  another host, the `modulepreload` list equals the import graph, the Content-Security-
  Policy allows the two Cloudflare Web Analytics origins and nothing else foreign, and
  no source file contains an invisible character written literally.
- End-to-end tests (`npm run test:e2e`): node:test driving Chromium through a globally
  installed Playwright against real `wrangler dev` servers, with the test clock. They
  cover the first day (before check-ins open, between the opening and the kickoff, after
  the kickoff, and a page left open across each moment), the daily check-in (autosave,
  a burst of taps, a failed save and its recovery, the next day, the grace window), the
  leaderboard, accounts, the Rules view with the maximum score's working and the
  trackers, the organizer panel, the end of the challenge, the team's logo, and a
  deployment without an organizer password. Every page a test opens must stay free of
  console errors, failed requests, policy violations and requests to other hosts,
  apart from error answers the test provokes on purpose and declares.
- `npm test` (unit and API) and `npm run test:e2e` must pass from a clean checkout.
- Code is readable, commented where the *why* isn't obvious, and free of dead code.
