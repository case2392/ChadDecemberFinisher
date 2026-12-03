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
4. the live leaderboard, with the prizes for the top three in front of it;
5. a Rules view with two sections, why we do this and how it works (with the maximum
   score and its working), and a third for the prizes while any prize is set.

**Taking part happens on the website and nowhere else:** people sign in and tick their
activities, and a score is made of those check-ins only.

Explicitly out of scope — do not build, mention or leave placeholders for any of these:
a prize pool or any prize other than the three the organizer names in the settings,
charities / "who we're playing for", sponsors or sponsorship,
Instagram or any social-media handle, channel or follow requirement, and any other way
of taking part or scoring than checking in on the website (nothing to print, download,
fill in or send in, and no points entered by hand).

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
  id, and the cron trigger. Node 22, wrangler 4 are installed (`npx wrangler`).
- No runtime npm dependencies. Dev dependency: wrangler only.
- **It runs on the Workers Free plan: about 10 ms of CPU per request and at most 50 D1
  calls per request.** Waiting on D1 is not CPU, but hashing, big loops and large
  conversions are. Keep every request cheap.
- **A cron trigger runs the Worker every minute** (`"triggers": { "crons": ["* * * * *"] }`
  in `wrangler.jsonc`, the `scheduled` handler in `src/index.js`) to send push
  notifications (section 4, "Push notifications"). The same limits apply to each run, and
  at most 50 fetches: a run sends at most 25 pushes, an idle minute costs one D1
  statement, and without the VAPID secrets a run returns before it reads anything.
- Always run wrangler with `WRANGLER_SEND_METRICS=false`. For curl against the local dev
  server use `--noproxy '*'` (the sandbox has an HTTPS proxy configured).

```
src/                 Worker (backend owns)
  index.js           fetch entry + router
  ...                focused modules (schema, auth, dates, scoring, admin, csv, push)
  push.js            sending a push, and the cron run that sends what is due
public/
  tokens.css         shared design tokens + @font-face (READ-ONLY, already written)
  fonts/             Barlow Condensed woff2 (already there)
  index.html         participant app            (participant UI owns)
  app.js, js/*.js    participant app modules
  styles.css
  manifest.webmanifest, favicon.svg, icons/*
  _headers           security headers for static files (participant UI owns; applied by src/static.js)
  sw.js              the service worker that shows push notifications (participant UI owns)
  admin/index.html   admin panel                (admin UI owns)
  admin/admin.js, admin/admin.css
tests/unit/*.test.js node:test, pure logic and checks on the site's own files
tests/api/*.test.js  node:test against a running `wrangler dev`
tests/e2e/*.test.mjs node:test driving Chromium through the Playwright library
tests/fixtures/avatars/     small JPEGs for the profile-photo tests (README there says how they were made)
tests/support/push-service.mjs  a stand-in push service on 127.0.0.1 for the API and browser
                            tests: checks the VAPID token and decrypts every push
scripts/run-api-tests.mjs   starts wrangler dev on a free port with a fresh
                            --persist-to temp dir, and more on databases shaped like
                            the live one (section 3, section 7); runs tests/api, tears down
scripts/run-e2e.mjs         starts wrangler dev the same way for tests/e2e (with the test
                            VAPID keys), and a second one without an organizer password
                            or VAPID keys; expects a globally installed Playwright
scripts/lib/dev-server.mjs  what the two runners share
scripts/lib/test-vapid.mjs  the throw-away VAPID key pair of the tests and local
                            development (test-only; never the production keys)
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
- **Check-ins open** at `checkin_open_time` (local wall-clock time, default `15:00`, the
  same moment as the kickoff — the organizer first asked for 08:00 and then moved it) on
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
- A participant's **score** = sum of their check-ins' points. Nothing else adds to it.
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
  With the defaults: 10×31 + 18×5 + 10 = **410**.

## 3. Data model (D1)

The Worker creates the schema itself on first use (idempotent `CREATE TABLE IF NOT
EXISTS`, guarded by an isolate-level flag so it costs nothing after warm-up) and seeds
default settings + default activities once, in the same transaction. A `schema_version`
row in `settings` marks a database as seeded, so two first requests that arrive together
seed it exactly once and activities the organizer deleted never come back. A later
change to `src/defaults.js` therefore does not reach a database that has already been
touched: change it in the admin panel instead. No manual migration step.

The version is `SCHEMA_VERSION` in `src/schema.js`, now **3** (version 2 added
`avatars`, version 3 the four push tables). On a database marked with an older version the same batch runs once more,
and there it only adds: the tables that version lacked, and a row for each setting
that has none yet, holding the default it already read as (`INSERT OR IGNORE`: a
setting that has a row keeps its value, an empty one included). The activities are
not seeded again, because the marker is there. Two requests racing on a cold start
both run it harmlessly; afterwards each new isolate asks for the marker once, as
before. (An isolate still running the previous version during a deploy would set the
marker back to its own version; the next new isolate then runs the batch again, which
finds nothing to add.)

The default automatic notification (section 4, "Push notifications": 19:00, for members
who have not checked in, "{first_name}, you haven't checked in today. Tap to log your
activities.") is seeded by the same batch under a marker of its own, the setting row
`push_schedules_seeded`, written in the same transaction: it is created the first time
a version-3 batch runs, on a new database and on the live one alike, and never again,
so one the organizer deleted does not come back on a later cold start or upgrade.
`parseSettings` ignores the row, as it does `schema_version`.

```
settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)            -- JSON-encoded values
activities(id INTEGER PK AUTOINCREMENT, tier TEXT CHECK(tier IN('daily','weekly','monthly')),
           label TEXT, points INTEGER, sort INTEGER, archived INTEGER DEFAULT 0, created_at TEXT)
users(id INTEGER PK AUTOINCREMENT, name TEXT, name_key TEXT UNIQUE,
      email TEXT NOT NULL, email_key TEXT UNIQUE,
      goal TEXT DEFAULT '', pin_hash TEXT, pin_salt TEXT,
      failed_logins INTEGER DEFAULT 0, locked_until TEXT NULL,
      -- denormalized aggregates, recomputed from the user's check-ins on every write:
      points INTEGER DEFAULT 0   /* the score: the sum of the check-ins' points */,
      days INTEGER DEFAULT 0, total_acts INTEGER DEFAULT 0,
      last_date TEXT NULL, run_len INTEGER DEFAULT 0, best_streak INTEGER DEFAULT 0,
      created_at TEXT, last_active_at TEXT NULL)
checkins(user_id INTEGER, date TEXT, acts TEXT /* JSON array of activity ids, ascending */,
         points INTEGER, daily_count INTEGER, extra_count INTEGER, updated_at TEXT,
         PRIMARY KEY(user_id, date))  + index on updated_at
sessions(token_hash TEXT PRIMARY KEY, kind TEXT CHECK(kind IN('user','admin')),
         user_id INTEGER NULL, created_at TEXT, expires_at TEXT)
rate_limits(bucket TEXT, key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(bucket,key))
avatars(user_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, bytes INTEGER NOT NULL,
        data TEXT NOT NULL /* base64 of the JPEG */, updated_at TEXT NOT NULL)   -- since version 2
-- since version 3: push notifications
push_subscriptions(id INTEGER PK AUTOINCREMENT, user_id INTEGER NOT NULL,
        endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL /* base64url */,
        created_at TEXT NOT NULL, message_id INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0, last_success_at TEXT)   + index on user_id
push_schedules(id INTEGER PK AUTOINCREMENT, time TEXT NOT NULL /* "HH:MM", challenge tz */,
        message TEXT NOT NULL, audience TEXT NOT NULL CHECK(audience IN('not_checked_in','everyone')),
        enabled INTEGER NOT NULL DEFAULT 1, done_on TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)
push_schedule_sends(date TEXT NOT NULL, schedule_id INTEGER NOT NULL, subscription_id INTEGER NOT NULL,
        claim TEXT NOT NULL, result TEXT /* 'sent' | 'failed' | 'gone' */,
        PRIMARY KEY(date, schedule_id, subscription_id))
push_messages(id INTEGER PK AUTOINCREMENT, body TEXT NOT NULL, created_at TEXT NOT NULL,
        last_subscription_id INTEGER NOT NULL, total INTEGER NOT NULL,
        sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, finished_at TEXT)
        + partial index on id WHERE finished_at IS NULL (the cron's one look a minute reads one row)
```

- `push_subscriptions` is one row per device with notifications on: the address its
  browser's push service handed out (`endpoint`) and the device's keys. **None of the
  three ever leaves the server**: no payload, export or log line carries them (only
  counts do), and only the routes and the cron run that send a push read them.
  `message_id` is the newest one-time message the device has been sent (or skipped,
  because it came later), `failures` the sends in a row its push service did not
  accept, `last_success_at` the last one it did. A member keeps at most 10 devices.
- `push_schedules` are the organizer's automatic notifications, at most 10. `done_on`
  is the last date on which every device a notification was due for has had it, so
  the cron stops looking; changing its time, audience or switch clears it.
- `push_schedule_sends` records, before a push is sent, that a device is getting an
  automatic notification on a date (`claim` names the run). The primary key is what
  makes each reach each device at most once a day, whatever runs overlap. Rows older
  than yesterday are removed by the cron run; the overview counts today's.
- `push_messages` are the organizer's one-time messages. A message goes to the devices
  whose id is at most `last_subscription_id` (the newest when it was written), so never
  to one that turned notifications on afterwards; `total` is how many there were then;
  `finished_at` is set once none is left to send it to.
- Removing a member deletes their devices and their rows in `push_schedule_sends`.
  "Reset participants" deletes every device, every send record and every one-time
  message, and keeps the automatic notifications (they are the organizer's
  configuration, like the activities). "Reset check-ins" leaves all of it.

- `avatars` holds one profile photo per participant. The JPEG is stored as base64
  text because binding a BLOB to D1 costs CPU in proportion to its size. `version`
  counts the photos the participant has had (the first is 1) and is part of the
  photo's address (section 4), so a new photo always gets an address no browser has
  cached. Removing a photo (the participant's own route or the organizer's) sets
  `bytes = 0` and `data = ''` but keeps the row, so the next photo continues the count:
  starting again at 1 would hand out an address that browsers may still hold the
  removed photo for. Removing the participant, or "reset participants", deletes the
  rows outright (participant ids are never reused). "Reset check-ins" leaves them.
- Nothing reads `data` except the route that sends the photo. Every payload learns
  who has a photo from one query per request, `SELECT user_id, version FROM avatars
  WHERE bytes > 0 …`, never one per participant. `version` and `bytes` come before
  `data` in the row, so that query never touches the pages holding the photo.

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
- The tables also carry `NOT NULL` constraints and an index on `sessions(user_id)`.
- **The live database is older than this schema, and nothing migrates it.** An earlier
  version created it, and it keeps what that version made and this one no longer uses:
  the columns `users.bonus_points` and `users.bonus_note` and the tables `uploads` and
  `upload_chunks`. Nothing reads or writes them, and nothing alters or drops them. The
  Worker has to behave the same on that database and on a brand-new one, so:
  - no `ALTER` or `DROP` statement anywhere, and no SQL that names those columns or tables;
  - every `INSERT` names its columns, and every `SELECT` names the columns it reads
    (never `*` from a table);
  - what the API returns is built field by field (most of it in `src/lib/views.js`),
    never by passing a database row through;
  - the schema must not ask for a column or index of an existing table that the live
    database lacks (`CREATE TABLE IF NOT EXISTS` would not add it there). Something new
    can only be a table of its own, added to `SCHEMA_STATEMENTS` together with raising
    `SCHEMA_VERSION`, which makes the batch run once more on the live database (see
    above); `avatars` was added that way, and the four push tables (with two indexes of
    their own, on the new tables only). The unit tests run those upgrades on copies of the
    live database's shape and contents, at version 1 and at version 2, and check that
    they add and change nothing else.

### Settings keys and defaults

A key that is missing from the `settings` table reads as its default, so adding a
setting never needs a migration (the production database was seeded before
`checkin_open_time` and the three prizes existed; the upgrade to schema version 2 wrote
rows for the ones it still lacked, holding those same defaults).

| key | default | notes |
|---|---|---|
| `title` | `"December Finisher"` | 1–60 characters |
| `subtitle` | `"2026"` | shown next to the title; ≤ 40 characters |
| `eyebrow` | `"The Transformation Team"` | small line above the title; hidden when empty; ≤ 60 characters |
| `tagline` | `"Join anytime. Finish strong."` | shown after the date range; ≤ 140 characters |
| `why_text` | see below | "Why we do this"; plain text, blank line = new paragraph; hidden when empty; ≤ 2000 characters |
| `start_date` / `end_date` | `"2026-12-01"` / `"2026-12-31"` | end ≥ start, ≤ 62 days |
| `kickoff_time` | `"15:00"` | `HH:MM`, 24-hour, local time on `start_date`; the elapsed ticker counts from here |
| `checkin_open_time` | `"15:00"` | `HH:MM`, 24-hour, local time on `start_date`; check-ins are accepted from here. May be before or after the kickoff |
| `timezone` | `"America/Chicago"` | must be a valid IANA zone |
| `grace_days` | `1` | integer 0–7 |
| `registration_open` | `true` | |
| `join_code` | `""` | when non-empty, required to join (case-insensitive, trimmed); ≤ 40 characters |
| `announcement` | `""` | banner on the public page when non-empty; ≤ 280 characters |
| `prize_1` | `"Custom Branded December Finisher Hoodie"` | what 1st place on the final leaderboard wins; one line, ≤ 80 characters; the place is not shown when empty |
| `prize_2` | `"$50 off Breakthrough Ticket"` | 2nd place; same rules |
| `prize_3` | `"$50 off Breakthrough Ticket"` | 3rd place; same rules |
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
1. Do something that makes you nervous
2. Say a positive affirmation about yourself
3. Hold the door open for someone
4. Meditate for 10 mins (sit in silence and listen, pray, or think)
5. Listen to 2 audios
6. Read for 15 mins
7. Share your story (Prospect or Customer)
8. Don't hit snooze
9. Tell someone you love them, and why
10. Do 50 pushups or 50 air squats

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
hard-code the default counts (10 / 6 / 2), the maximum score (410) or a label's text:
keep the defaults in one data module and have everything else — tests included — read
them from that module or from `/api/state`.

## 4. HTTP API

All API routes live under `/api/`. JSON in, JSON out, `Cache-Control: no-store`. The
one exception is the profile photo itself (`GET /api/avatars/:id`, below), a JPEG.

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
  `admin_not_configured` 503, `push_not_configured` 503 (the VAPID secrets are not set),
  `push_gone` 410 and `push_failed` 502 (the test notification, below), `server_error` 500.
- Mutating requests (POST/PUT/PATCH/DELETE) must have `Content-Type: application/json`
  (else 415 `bad_request`) and, when an `Origin` header is present, its host must equal
  the request host (else 403 `forbidden`). There is no exception: a request with any
  other content type is refused before its route is looked at. No CORS headers are ever sent.
- JSON bodies over 16 KB → 413 `too_large`; the one route with a limit of its own is
  `PUT /api/me/avatar`, 200 KB, room for a 100 KB photo as base64. A body field the route does not know → 400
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
  login 300/15 min, admin login 10/15 min, photo uploads 100/hour (bucket `avatar`;
  counted once a photo has been accepted, so a refused one costs nothing; removing a
  photo is not limited), turning notifications on 60/hour (bucket `push`), test
  notifications 10/hour (`push_test`), the organizer's one-time messages 20/day
  (`admin_push`); each of the last three counted only once the request has passed its
  checks (`src/lib/limits.js`). → 429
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

Also only in test mode, `POST /api/test/tick` `{ limit? }` does what the cron trigger does
(section 4, "Push notifications") at the test clock's time and answers with what it
sent: `{ ok, configured: true, attempted, sent, failed, removed, automatic, messages }`
(pushes tried, accepted, not accepted, devices removed, and how many of them were
automatic notifications and one-time messages). `limit`, a whole number from 1 to 25,
lowers the most pushes the run may send, so a test can cross the limit with a few
devices. Without the VAPID secrets: `{ ok, configured: false }` and zeros. It needs no
session; outside test mode it is an unknown route (404). The real `scheduled()` entry
is reached through wrangler's `--test-scheduled` route, `GET /__scheduled?cron=*+*+*+*+*`,
which runs at the real time, not the test clock's.

### Public

`GET /api/state` — everything the public page needs.

```jsonc
{
  "ok": true,
  "server_time": "2026-12-03T15:04:05.000Z",
  "settings": {
    "title": "December Finisher", "subtitle": "2026", "eyebrow": "The Transformation Team",
    "tagline": "…", "why_text": "…", "start_date": "2026-12-01", "end_date": "2026-12-31",
    "kickoff_time": "15:00", "checkin_open_time": "15:00", "timezone": "America/Chicago",
    "grace_days": 1,
    "registration_open": true,
    "join_code_required": false, "announcement": "",
    "prize_1": "Custom Branded December Finisher Hoodie",
    "prize_2": "$50 off Breakthrough Ticket", "prize_3": "$50 off Breakthrough Ticket"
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
    "checkins_open_at": "2026-12-01T21:00:00.000Z",  // UTC instant of checkin_open_time on start_date
    "checkins_open": true,            // now ≥ checkins_open_at
    "editable_dates": ["2026-12-02", "2026-12-03"],  // ascending; [] before check-ins open / after window
    "timezone_label": "Central Time"  // generic long name of the zone; falls back to the IANA id
                                      // when the runtime only has an offset for it ("UTC", "Etc/…")
  },
  "activities": [ { "id": 1, "tier": "daily", "label": "…", "points": 1, "sort": 1 } ],  // active only, by tier then sort
  "scoring": { "max_points": 410, "daily_count": 10, "weekly_count": 6, "monthly_count": 2,
               "daily_points_per_day": 10,
               // the three parts of max_points, so the UI can show the working:
               "max_daily": 310,     // sum of daily points × challenge days
               "max_weekly": 90,     // sum of weekly points × challenge weeks
               "max_monthly": 10 },  // sum of monthly points
  "stats": { "participants": 12, "checkins_today": 7, "total_activities": 431 },
  "leaderboard": [
    { "rank": 1, "id": 4, "name": "Sam", "avatar_url": "/api/avatars/4?v=2", "goal": "", "points": 120,
      "days": 3, "streak": 3, "best_streak": 3, "logged_today": true, "joined_at": "2026-11-30T18:00:00.000Z" },
    { "rank": 2, "id": 9, "name": "Alex", "avatar_url": null, /* … */ }
  ],
  "feed": [   // newest first, max 20, merged from recent check-ins and recent joins
    // "daily" counts the logged daily activities that are on the list now, so it never
    // exceeds "daily_total"; one archived since still scores in "points".
    { "type": "checkin", "user_id": 4, "name": "Sam", "date": "2026-12-03", "daily": 10,
      "daily_total": 11, "extras": 2, "points": 18, "perfect": false, "at": "…" },
    { "type": "join", "user_id": 9, "name": "Alex", "at": "…" }
  ],
  // Whether each session cookie came with this request. It says nothing about whether
  // the session is still valid; it lets a page skip asking "who am I?" (GET /api/me,
  // GET /api/admin/overview) when the answer could only be a 401.
  "session_hint": { "participant": false, "organizer": false },
  // Whether this site sends push notifications (both VAPID secrets set and a valid
  // pair), the key a browser subscribes with (base64url, 65 bytes), and the times of the
  // enabled automatic notifications for members who have not checked in, "HH:MM" in the
  // challenge timezone, earliest first, without repeats. Off: false, null, [].
  // The organizer's texts are not here.
  "push": { "enabled": true, "public_key": "BGjE…", "reminder_times": ["19:00"] }
}
```

Everywhere in the API, a user's `points` is their **score**: the sum of the points of
their check-ins.

Every user object that the apps draw as a circle carries **`avatar_url`**: the address
of the participant's profile photo, `"/api/avatars/<id>?v=<version>"`, or `null` when
they have none. That is the leaderboard rows of `/api/state`, `user` of
`/api/users/:id`, `user` of the `/api/me` body (and of every route that returns it),
`users[]` of the organizer's overview and `user` of the organizer's check-ins of one
participant. The feed does not carry it. It is an address relative to the site; the
photo itself is never part of a payload.

`starts_at`/`ends_at` must be correct for any IANA zone including DST transitions
(compute the UTC instant of a local wall-clock time properly; unit-test it, including a
kickoff time that falls in a spring-forward gap, which resolves to the first valid
instant after the gap).

`GET /api/users/:id` — public profile for the leaderboard drill-down:
`{ ok, user: { id, name, avatar_url, goal, points, days, streak, best_streak, rank, joined_at },
   days: { "2026-12-01": { "points": 22, "daily": 10, "extras": 2 } } }`. 404 if unknown.

`GET /api/avatars/:id` (and `HEAD`) — a participant's profile photo, public like the
leaderboard it is shown on. 200 with the JPEG bytes and exactly these headers:
`Content-Type: image/jpeg`, `Content-Length`, `ETag: "avatar-<id>-v<version>"`,
`X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
`Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: public,
max-age=31536000, immutable` when the query's `v` is the current version, otherwise
(no `v`, or an older one) `Cache-Control: no-cache` with the current photo. A matching
`If-None-Match` is answered 304. `HEAD` gives the same headers without a body. A
participant without a photo, or one who does not exist → 404 JSON `not_found`.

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
  "user": { "id": 4, "name": "Sam", "avatar_url": "/api/avatars/4?v=2", "email": "sam@example.com",
            "goal": "", "joined_at": "…", "points": 120, "days": 3, "streak": 3, "best_streak": 3, "rank": 1 },
  "checkins": {
    "2026-12-01": { "activities": [1, 2, 3, 13, 18], "points": 11, "daily": 3, "extras": 2,
                    "updated_at": "…" }
  }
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

`PUT /api/me/avatar` `{ image }` → the signed-in participant's new profile photo; returns
the `GET /api/me` body, whose `user.avatar_url` now names it. `image` is base64 of the
file (a `data:…;base64,` prefix is tolerated and stripped). JSON like every other
mutation, with a body limit of 200 KB (413 `too_large` above it). The server decodes it
and walks its JPEG segments (`src/lib/jpeg.js`) whatever the app sent, and refuses
with 400 `bad_request`, `field: "image"` and a sentence a person understands anything
that is not all of: at most 100 KB (102,400 bytes) once decoded; a baseline or
progressive JPEG (starts `FF D8 FF`, has a start-of-frame segment before its image data,
well-formed segments, ends with `FF D9` and nothing after it); square, 64 to 512 pixels
a side by its frame header; and free of metadata: no APP1 segment (Exif, XMP: where a
phone writes the GPS position) and no APP13 (IPTC, which can name the place). The app's
crop screen always produces such a file; the messages for metadata and for the wrong
size send the person there. The first photo is version 1, each later one the next
number, also after a removal. Counted against the `avatar` rate limit. Errors:
`unauthenticated`, `bad_request`, `too_large`, `rate_limited`.

`DELETE /api/me/avatar` → removes the signed-in participant's photo (doing it twice, or
without a photo, is fine) and returns the `GET /api/me` body.

There is no route that names another participant's photo for writing: both act on the
participant behind the session.

`PUT /api/me/push` `{ endpoint, keys: { p256dh, auth }, expirationTime? }` (what the
browser's `PushSubscription.toJSON()` gives; `expirationTime` is accepted and ignored) →
`{ ok: true }`. Turns notifications on for this device of the signed-in participant.
The server checks, whatever the app sent: `endpoint` passes the allowlist ("Push
notifications", below; else 400 `field: "endpoint"`, "This browser's notification
service isn't supported here. Try Safari, Chrome, Edge or Firefox."); `keys.p256dh` is
base64url of 65 bytes starting `0x04` and a point on P-256, `keys.auth` base64url of 16
bytes (else 400 with `field` `keys`, `keys.p256dh` or `keys.auth`, "Your browser's
notification details didn't come through properly. Please try turning reminders on
again."). Stored once per endpoint: sent again (also with new keys) it updates the same
device, and an endpoint stored for another participant moves to this one (whoever
signs in on a phone gets its notifications). A participant has at most 10 devices; an
eleventh replaces the one that has had notifications on longest. Counted against the
`push` rate limit once it is acceptable. Errors: `unauthenticated`,
`push_not_configured`, `bad_request`, `rate_limited`.

`DELETE /api/me/push` `{ endpoint }` → `{ ok: true }`. Turns notifications off for that
device if it is this participant's; otherwise (not there, or someone else's) it
changes nothing and answers the same. Works when push is not configured, so a device
can always be switched off. Errors: `unauthenticated`, `bad_request` (no endpoint).

`POST /api/me/push/test` `{ endpoint }` → `{ ok: true, sent: true }` once the device's
push service has accepted the test notification (it says notifications are on and, when
there is a reminder, when it comes: "Notifications are on. You'll get a reminder at
7:00 PM on days you haven't checked in."). Errors: `unauthenticated`,
`push_not_configured`; 404 `not_found` when this participant has no such device ("This
device doesn't have notifications on. Turn them on again."; not counted); then counted
against `push_test`; 410 `push_gone` when the push service says the device no longer
exists, which also forgets it ("This device stopped accepting notifications. Turn
reminders off and on again."); 502 `push_failed` for any other answer or none ("The
notification service didn't take the test notification. Please try again in a moment.").

The endpoint and the keys never appear in any answer, export or log line, also not to
the organizer: only counts do.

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
   users: [ { id, name, avatar_url, email, goal, points, days, streak, best_streak, rank, last_date,
              joined_at, last_active_at, locked: bool,
              push_devices } ],  // leaderboard order; devices with notifications on, 0 for none
   push: {
     configured: bool,          // both VAPID secrets set; false → the panel says push is off
     members, devices,          // participants with notifications on somewhere, and their devices
     schedules: [ { id, time: "HH:MM", message, audience: "not_checked_in" | "everyone",
                    enabled: bool, sent_today } ],   // by time, then id; sent_today = devices
                                                     // that accepted it today (challenge tz)
     messages: [ { id, body, created_at, total, sent, failed, pending } ],  // the 5 newest, newest first
     top_3: "🥇 Destiny Shelman 31 points\n🥈 Jonas Gipson 30 points\n🥉 Madison Spangler 29 points"
                                // what {top_3} would say right now ("Push notifications"
                                // below), worked out from the users the overview loads anyway
   } }`

`push.top_3` is always a string, "Nobody has scored yet." included, whether or not push
is configured; the panel's preview fills `{top_3}` with it. It is the only place the
standings appear outside a notification: `/api/state` has nothing about `{top_3}`.

In `messages[]`, `total` is the devices that had notifications on when it was written,
`sent` those whose push service accepted it, `failed` those that did not (or no longer
existed), and `pending` those still waiting for it: 0 once it is finished. A device
removed in the meantime makes `sent + failed + pending` less than `total`; "still
sending" is `pending > 0`.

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

`PATCH /api/admin/users/:id` `{ name?, email?, goal?, new_pin?, unlock?: true }` →
overview. Any other field is refused (400 naming it), like everywhere else. A new PIN
also unlocks the account and signs the participant out everywhere.
`DELETE /api/admin/users/:id` → removes the user, their sessions, check-ins, profile photo
and devices with notifications on (with their delivery records) → overview.
`DELETE /api/admin/users/:id/avatar` → takes the participant's profile photo down
(moderation; they can add another, which gets the next version) → overview. Without a
photo it changes nothing; an unknown participant → 404.
`GET /api/admin/users/:id/checkins` → `{ ok, user: {…admin fields, avatar_url and push_devices included}, checkins: {same shape as /api/me} }`.
`PUT /api/admin/users/:id/checkins/:date` `{ activities }` → same semantics as the
participant route (archived activities already on the day stay, and the organizer can
take one off), but any challenge day ≤ today is allowed. Returns
`{ ok, user, checkins, saved }`.

`GET /api/admin/export?type=leaderboard|checkins|daily` → `text/csv; charset=utf-8` with a
UTF-8 BOM (Excel) and `Content-Disposition: attachment; filename="december-finisher-<type>-<today>.csv"`.
- `leaderboard`: rank, name, email, score, days_logged, current_streak, best_streak, joined_at, last_active_at
- `checkins` (long format, one row per logged activity): name, date, week, tier, activity, points
- `daily` (matrix): name, then one column per challenge date holding that day's points, then total
Proper CSV quoting; cells beginning with `=`, `+`, `-`, `@` are prefixed with `'` (formula-injection guard).

`POST /api/admin/recompute` → overview.
`POST /api/admin/reset` `{ scope: "checkins" | "participants", confirm: "RESET" }` →
"checkins" deletes all check-ins and zeroes the aggregates (profile photos and
notifications stay); "participants" also deletes all users, participant sessions,
profile photos, devices, delivery records and one-time messages, and keeps the
automatic notifications. Returns the overview body.
`PUT /api/admin/password` `{ new_password }` (≥ 10 chars) → stores a hash in
`settings.admin_password_hash` and invalidates other admin sessions (the one that made
the change stays signed in).

The organizer's notifications (each returns the overview body; errors name the field):
- `POST /api/admin/push/schedules` `{ time, message, audience, enabled? }` → a new
  automatic notification (`enabled` defaults to true). `time` "HH:MM" from 05:00 to
  23:00 in steps of 15 minutes, in the challenge timezone ("Choose a time from 05:00
  to 23:00 in steps of 15 minutes, written as HH:MM, for example 19:00."); `message`
  trimmed, inner whitespace (newlines included) collapsed to single spaces, 1–160
  characters, no control characters, `{top_3}` at most once ("Use {top_3} only once in a
  message.": the standings it brings are long, and a push carries at most 3993 bytes);
  `audience` `"not_checked_in"` or `"everyone"`;
  `enabled` a boolean. At most 10: the eleventh → 409 `conflict` ("You can have at most
  10 automatic notifications. Delete one you no longer need first."). Works whether or
  not push is configured.
- `PATCH /api/admin/push/schedules/:id` `{ time?, message?, audience?, enabled? }` →
  changes it; an empty body → 400 ("Nothing to change. …"); unknown id → 404 ("We
  couldn't find that notification."). A device that has had it today does not get it
  again, whatever changes; with a new time, audience or switched back on, it is due
  again today for the devices that have not.
- `DELETE /api/admin/push/schedules/:id` → it is not sent again; 404 when unknown.
- `POST /api/admin/push/messages` `{ message }` (cleaned like a schedule's message) →
  a one-time notification to every device that has notifications on now. 503
  `push_not_configured` without the secrets; 409 `conflict` when nobody has
  notifications on ("Nobody has notifications on yet, so there is no one to send this
  to.", not counted); then counted against `admin_push`. The answer comes at once; the
  first 25 pushes go out straight after it (`ctx.waitUntil`), the cron sends the rest
  a run at a time.

### Push notifications

Members can turn notifications on (section 5); the organizer manages what is sent
(section 6). Two kinds go out: **automatic notifications**, each sent every check-in day
at its own time with its own text, to everyone with notifications on or only to members
who have not checked in yet that day (it starts with one, the evening reminder), and
**one-time messages** the organizer types and sends right away. On iPhone and iPad, Web
Push works only for a site added to the Home Screen and opened from there (iOS/iPadOS
16.4 and later), never in a Safari tab.

- **Keys.** Worker secrets `VAPID_PUBLIC_KEY` (base64url, the 65-byte uncompressed P-256
  point) and `VAPID_PRIVATE_KEY` (base64url, the 32-byte private scalar), and the
  optional `VAPID_SUBJECT` (default `https://decemberfinisher.com`; a `mailto:` or another
  https address is accepted, nobody's email goes there by default). A missing key, or two
  that do not make a pair, means push is **off**: `/api/state` says so, subscribing and
  one-time messages answer 503 `push_not_configured`, the cron returns before it reads
  anything, and nothing logs an error. Changing the keys invalidates every subscription
  (README). The tests use one throw-away pair, `scripts/lib/test-vapid.mjs`.
- **Endpoint allowlist** (`src/lib/push-subscription.js`), checked when a subscription is
  stored and again before every send, because the endpoint is an address the Worker
  fetches and a member chooses it: `https:` only, the default port, no user name or
  password in it, and a host equal to or a subdomain of `fcm.googleapis.com`,
  `push.services.mozilla.com`, `push.apple.com` or `notify.windows.com`. IP addresses and
  every other host are refused. Only with `TEST_MODE=1`, also `http://127.0.0.1:<port>`
  (the stand-in push service of the tests). A stored endpoint that no longer passes is
  treated as gone.
- **Sending** (`src/lib/webpush.js`, `src/push.js`): RFC 8291 encryption (`aes128gcm`, RFC
  8188: an ephemeral P-256 key and a 16-byte salt per push, one record, padding
  delimiter `0x02`) and an RFC 8292 VAPID token (ES256; `aud` the endpoint's origin, `exp`
  12 hours ahead, `sub`), made once an hour per push service per isolate. Headers:
  `Authorization: vapid t=<jwt>, k=<public key>`, `Content-Encoding: aes128gcm`,
  `Content-Type: application/octet-stream`, `TTL` (automatic 4 hours, one-time 24 hours,
  test 1 hour), `Urgency: high`, and for automatic ones `Topic: auto-<id>`, so a newer one
  replaces one not yet delivered. No redirects are followed; a push that takes over 10
  seconds counts as failed.
- **Payload** (encrypted; what `public/sw.js` shows as it is): `{ title, body, url, tag }`,
  `title` the challenge's `title` setting.
  - Automatic: `body` the organizer's text, `url` `"/#today"` for `not_checked_in` and
    `"/"` for `everyone`, `tag` `"auto-<id>"`.
  - One-time: `url` `"/"`, `tag` `"message-<id>"`.
  - Either kind whose text holds `{top_3}` opens the leaderboard instead: `url`
    `"/#board"`.
  - Test: `body` "Notifications are on." followed, when there is an enabled
    `not_checked_in` automatic notification, by " You'll get a reminder at 7:00 PM on days
    you haven't checked in." (the earliest one's time, written like the rest of the app),
    `url` `"/"`, `tag` `"test"`.
  - `{first_name}` in the organizer's text (automatic and one-time) becomes the member's
    first name, the first word of their display name. Without one, the placeholder goes
    with the `", "` that joins it to the sentence, and a sentence that began with it
    starts with a capital letter.
  - `{top_3}` in the organizer's text (automatic and one-time) becomes the top three on
    the leaderboard as it stands when the push is sent (`topThreeText` in
    `src/lib/push-text.js`), a line each, for example:

        🥇 Destiny Shelman 31 points
        🥈 Jonas Gipson 30 points
        🥉 Madison Spangler 29 points

    - Order and ranks are the leaderboard's own (`rankUsers`: points, then days logged,
      then name, then id; members level on points **and** days share a rank, and the next
      rank skips). Only members with at least one point are listed; with none the text is
      "Nobody has scored yet."
    - The first three such members (fewer if there are fewer), each "`<medal> <name>
      <points>`" with single spaces: the medal is the member's **rank**, 1 🥇 (U+1F947),
      2 🥈 (U+1F948), 3 🥉 (U+1F949), so a tie for first reads 🥇 🥇 🥉 and a tie for
      second 🥇 🥈 🥈, as on the leaderboard; points as "1 point" or "`<n>` points"; the
      display name exactly as stored.
    - When more members share the rank of the third one listed, one more line:
      "+2 more tied with 29 points" (how many more, and that score).
    - Lines are joined with `\n`, with nothing after the last.
    - In the notification the standings always stand on lines of their own: the
      whitespace directly before `{top_3}`, when there is text before it, becomes one
      `\n`, and so does the whitespace directly after it, when text follows; at the very
      start or end nothing is added. "Noon standings: {top_3} Keep going!" reads
      "Noon standings:\n🥇 …\n🥈 …\n🥉 …\nKeep going!"; "{top_3}" alone is just the lines.
      `public/sw.js` shows the body as it is, so the line breaks reach the phone.
    - Both placeholders are filled in one pass: what is put in for one (a name, the
      standings) is never read as a placeholder, so a member called "{top_3}" or "$&"
      appears as written. `{first_name}` keeps every rule above, also next to `{top_3}`.
    - The 160-character limit is on the text as typed; the filled body is longer. The
      largest possible push (a 60-character title, `{top_3}` and as many `{first_name}`
      as fit in 160 characters, 30-character names, every character 4 bytes in UTF-8,
      nine-digit scores and a tie line) is about 2,250 bytes of the 3,993 a push can
      carry (unit-tested). That is with `{top_3}` once, which is why a message may hold
      it only once: six could overflow a push.
- **Answers.** 2xx: accepted (the device's failure count goes back to 0). 404 or 410: the
  device no longer exists and is deleted at once. Anything else, or no answer: a failure;
  a device is deleted after 5 failures in a row. Nothing is retried in the same run; a
  claimed push is never sent again (below).
- **The cron** (`scheduled()` in `src/index.js`, every minute; `runPushTick` in
  `src/push.js`). An idle run costs one D1 statement (the settings it needs, the enabled
  automatic notifications, each with a flag saying whether its text holds `{top_3}`, and
  the oldest unfinished one-time message). Only when a due automatic notification or
  the one-time message being sent holds `{top_3}` does the run read the standings:
  one statement more (everyone's public columns, as `/api/state` reads them), in the
  same batch as its claims, worked out once and used for every push of that run (should
  the organizer give a due notification `{top_3}` in the moment between the run's two
  reads, it reads the standings right after); any other run reads nothing more than it
  did before `{top_3}` existed (the same statements, the flag apart). At most 25 pushes per
  run, automatic ones first, then a one-time message, shared between them. The devices
  are **claimed before anything is sent**, in one statement per kind, never one per
  member: for automatic notifications a row in `push_schedule_sends` per notification,
  device and date (`INSERT OR IGNORE … RETURNING`), for a one-time message the device's
  `message_id` (`UPDATE … RETURNING`); runs that overlap therefore never send the same
  push twice. The sends run in parallel; the answers are written in one batch. A run that
  tried anything logs one line, counts only: "Push run: 3 pushes (2 automatic, 1
  one-time): 3 accepted, 0 not accepted, 0 devices removed."
- **When an automatic notification is due** (`src/lib/push-schedule.js`): only when it is
  enabled and only on a check-in day, in the challenge timezone (that day's time is at or
  after check-ins open, and the date is not after `end_date`); from its time until two
  hours later, and never past the end of that day, so a late run never sends a morning
  message at night. It goes to every device that had notifications on before that time
  today (one turned on later waits until tomorrow) and has not had it today; for
  `not_checked_in`, only if its member has nothing logged for today. Each device gets
  each automatic notification at most once a day: changing the text or the time does not
  send it again to a device that has had it. When every device it was due for has had
  it, `done_on` stops later runs from looking.
- **One-time messages** are sent oldest first, one at a time: the first 25 straight after
  the organizer writes it, the rest by the cron, 25 a minute less what automatic
  notifications took. Each goes to the devices that had notifications on when it was
  written and never to one turned on afterwards; a device that misses it is not sent it
  again.

## 5. Participant app (`/`)

Audience: team members on their phones, opening it once or twice a day. The daily loop
must be fast: open → tap what you did → done. Mobile-first; also good on desktop.

- **No build step, no frameworks.** ES modules. Every piece of user-supplied text (names,
  goals, announcement, activity labels, why_text, the prizes) is rendered with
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
     3:00 PM Central Time" (from `checkins_open_at`), and a preview of the activity list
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
     Then **Prizes**, immediately in front of the leaderboard, for signed-out and
     signed-in people alike (on a desktop screen it heads the leaderboard column): the
     heading "Prizes", the caption "Top 3 on the final leaderboard win", and one compact
     row per place that has a prize: a place marker ("1st", "2nd", "3rd") in the
     podium's gold / silver / bronze and the prize text (`prize_1`–`prize_3`) beside
     it. The text is the organizer's and is only ever set as text, never as markup; a
     long one wraps inside its row. A place whose prize is empty is left out, and when
     all three are empty the section does not exist at all: no heading, no gap.
     Then the ranked list (rank, name, points, days logged, streak flame, a bar relative
     to the leader, "logged today" dot). Once three people have points, the top three
     stand on a podium and the list carries on from the fourth, so everybody appears
     once; medal and block height follow the rank, so people who share a rank stand
     level; a search hides the podium and filters everyone. Until anybody has points
     there is nothing to rank (the API gives everyone on zero rank 1), so the list is a
     plain roster of who has joined. The signed-in user's row is highlighted and
     reachable with a "Jump to me" control; search and "Jump to me" appear from 8
     participants. Tapping anyone opens a profile sheet with that person's month heatmap
     (from `/api/users/:id`; another person's unlogged days are shown plain, not marked
     as missed; going back, or to another view, closes the sheet, and while it is open
     the page behind it does not scroll). Recent activity feed:
     the 8 newest items, with "Show N more". Refreshes every 60 s while the tab is
     visible and on tab focus, and at once when the person joins or changes their name.
     Figures from 10,000 are shown compactly ("12.4K") in the stat tiles and podium.
  3. **Me** (`#me`), titled "My December" (the month name comes from `start_date`) —
     this is the screen a person lands on **immediately after joining**, so it must
     read as a welcome. In order:
     - an identity bar: the person's avatar (their profile photo, or their initial
       without one; it is also the button to add or change the photo, see "Profile
       photos" below), display name, the person's own email, and a "Sign out" button;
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
       open the static "Check-ins open Tue, Dec 1 at 3:00 PM Central Time" line;
     - account settings, collapsed by default: edit name / email / optional goal / PIN,
       and a "Profile photo" row with Add / Change and Remove.
     On later visits a signed-in person still lands on Today by default.
  4. **Rules** (`#rules`) — two sections, plus a third while any prize is set, in this
     order (with no prize set the view has exactly the first two and ends with the
     maximum score):
     - **Why we do this** — `why_text`.
     - **How it works** — generated from live settings and scoring, never hard-coded:
       when it runs (with the defaults, where both happen at the same instant, "Runs
       December 1 through December 31. Check-ins open at the kickoff, December 1 at
       3:00 PM Central Time."; when the organizer opens check-ins at a different time,
       "… Check-ins open December 1 at 8:00 AM Central Time; kickoff is at 3:00 PM.");
       join anytime, even mid-month; adapt any activity to your ability; check in each
       day (`timezone_label`) and you can still fill in the previous `grace_days` day(s);
       "10 daily activities — 1 point each, every day"; "6 weekly activities — 3 points
       each, once per week (Dec 1–7, 8–14, 15–21, 22–28, 29–31)"; "2 once-this-month
       activities — 5 points each, once in December"; the maximum possible score **with
       its working shown beneath it**, from `scoring` and `phase` and never hard-coded:
       "Daily 10 × 1 pt × 31 days = 310 · Weekly 6 × 3 pts × 5 weeks = 90 · Monthly
       2 × 5 pts = 10" (when a tier's activities have different point values, show that
       tier as "Daily 14 pts a day × 31 days = 434" instead, and the monthly tier as
       "Monthly 3 activities = 17"; omit an empty tier). The dots separate parts that
       share a line; on a narrow screen each part gets a line of its own. When
       activities in a tier have different point values, say "N points each" only if
       they are all equal, otherwise list the range. In a challenge that spans more
       than one month the monthly tier is called "one-time" ("One time" as a heading,
       "once in the challenge").
     - **Prizes** — the same caption and rows as on the Leaderboard view, drawn by the
       same code (`public/js/prizes.js`), under the same rules for empty places.
- **Profile photos.** A member can add a photo that replaces their initial.
  - One avatar component draws a member's circle everywhere one is drawn: the "My
    December" identity bar, the leaderboard podium, every row of the leaderboard list
    (the roster shown before anyone has points and the ranked rows after), and the
    profile sheet. It shows the photo (`avatar_url`) when set and otherwise the initial;
    if the image fails to load it falls back to the initial. Same size, shape, ring and
    badge as the initial circles. In a ranked row the circle (34 px, a little larger than
    the roster's 28 px so a face can be made out) sits between the rank and the name, in a
    46 px column; row photos load lazily. The feed has no circles.
  - Adding and changing: on My December the identity bar's circle is a button with a
    small camera badge, accessible name "Add a profile photo" / "Change your profile
    photo"; Account settings has the "Profile photo" row (Add / Change, Remove).
  - The crop screen (hand-written, no library): a file input that accepts images (on a
    phone it offers the camera or the library); then a square stage showing the photo
    under a circular mask, so the person sees exactly what the circle will show; drag
    to position (pointer events, touch and mouse), pinch to zoom on touch, a zoom
    slider, and the keyboard (arrow keys move, + and − zoom); the photo can never be
    dragged so far that the circle shows an empty area. Buttons "Use photo", "Choose
    another photo", "Cancel". "Use photo" draws the crop onto a 256 × 256 canvas and
    encodes it as JPEG at quality about 0.86, lowering the quality until the file is at
    most 100 KB (102,400 bytes). Any APP1 or APP13 segment in the encoded file is
    removed before it is sent (Chromium writes none; the encoders of the browsers that
    could not be tried here might), and it is uploaded as base64 in the JSON body of
    `PUT /api/me/avatar`.
  - Decoding uses `createImageBitmap(file, { imageOrientation: 'from-image' })` where
    available, falling back gracefully, so a sideways phone photo comes out upright;
    a very large photo is scaled down before it is drawn, so a 12-megapixel image does
    not exhaust a phone's memory. The CSP stays `img-src 'self' data:`: no `blob:`
    URL is put in an `<img>` (the photo is drawn to a canvas instead).
  - States, in plain words: a file that is not a readable image; a photo too small to
    fill the circle (under 64 px); uploading (the button busy, no second submit); the
    server's refusal shown verbatim; offline. After a successful upload the new photo
    shows at once everywhere on the page (identity bar, leaderboard), without a reload.
  - A one-time prompt: when a signed-in member without a photo opens the app (on a
    return visit or after signing in, but not in the page load in which they have just
    joined, and never while a check-in save is in progress), once the first render
    has settled, a small sheet: heading "Add a profile photo?", one line "It shows on
    the leaderboard in place of your initial.", buttons "Add a photo" (opens the
    picker) and "Not now". Either choice, or dismissing the sheet, is remembered for
    that member on that device (`localStorage`, keyed by member id: `df:photo-prompt:<id>`),
    so it never appears on its own again; the entry points on My December remain. It is
    recorded the moment it is shown, so a reload while it is open does not bring it
    back. It waits until the fonts have loaded and about a second more, and it is not
    shown in that page load once the person has tapped or typed meanwhile (they came to
    do something; it is asked on a later visit), nor while any sheet is open or a
    check-in is being saved or failing to save. It behaves like the app's other sheets
    (focus moves into the sheet itself, so a stray key press cannot answer it; Escape
    and a tap on the backdrop close it, focus returns, the page behind does not scroll).
  - Account settings' "Profile photo" row reads "Add photo" or "Change photo", and
    "Remove photo" while there is one (it removes at once, with a toast). A tap on the
    backdrop, like Escape, does not close the crop screen while it is saving.
- **Push notifications** (the server side is section 4, "Push notifications"). Nothing
  about notifications is shown while `/api/state`'s `push.enabled` is false.
  - `public/sw.js` at the site root, registered from the app on every load with scope
    `/` and `updateViaCache: "none"`, served with `Cache-Control: no-cache` (through
    `public/_headers`). Its `push` handler **always** shows a notification for every push
    (iOS revokes the permission of a site that receives pushes without showing one):
    the payload's title, body, `tag` and `data.url`, icon `/icons/icon-192.png`, and a
    monochrome badge for Android. `notificationclick` focuses an open window of the site
    and navigates it to `data.url`, or opens one there. `pushsubscriptionchange`
    resubscribes and sends `PUT /api/me/push`, as far as it can. **No `fetch` handler and
    no caching**: the site keeps loading fresh from the network.
  - The manifest (`name`, `short_name` "Finisher", `start_url`, `display: standalone`,
    icons) and the apple-touch-icon make "Add to Home Screen" produce an app. Run from the
    Home Screen, the top of the page clears the iPhone status bar and notch
    (`env(safe-area-inset-top)`); the tab bar already clears the bottom.
  - A small pure module decides what this device can do (unit-tested with user-agent
    strings and flags): **ready** (service worker, `PushManager` and `Notification`
    available; on iOS/iPadOS only when running standalone from the Home Screen);
    **ios-home-screen** (iPhone or iPad, Safari or another iOS browser that can add to the
    Home Screen, iOS 16.4 or later, not standalone; an iPad that reports a Mac user agent
    is recognised by its touch points); **ios-in-app** (the web views of Instagram,
    Facebook, Messenger, Gmail, LinkedIn and the like, which cannot add to the Home
    Screen); **ios-too-old** (before 16.4); **denied** (the permission was refused);
    **unsupported** (anything else).
  - **A one-time prompt**, once per member per device (`localStorage`, keyed by member
    id, recorded when it is shown), after the first render settles, to a signed-in member
    when push is enabled and this device is not subscribed and is ready, ios-home-screen
    or ios-in-app. At most one prompt per page load: this one comes before the photo
    prompt, which then waits for a later visit. It behaves like the photo prompt (focus
    moves in, Escape closes, focus returns, no scrolling behind, never on top of another
    sheet or during a check-in save), except that it **may** appear in the page load of a
    sign-in (that is what happens when someone opens the new Home Screen app and signs
    in), though not in the one in which they first joined.
    - ready: heading "Turn on reminders?", text "Get a reminder at 7:00 PM on days you
      haven't checked in yet." (the earliest of `push.reminder_times`; with none, "Get
      notifications from the challenge."), buttons "Turn on reminders" and "Not now".
    - ios-home-screen: heading "Get reminders on your iPhone" ("iPad" on an iPad), and
      numbered steps with Safari's share icon drawn inline: 1 Tap the Share button
      [icon]. 2 Choose "Add to Home Screen", then "Add". 3 Open December Finisher from
      your Home Screen and sign in with your email and PIN. 4 Tap "Turn on reminders".
      Button "Got it".
    - ios-in-app: heading "Open this page in Safari", one line saying that reminders
      need the page added to the Home Screen from Safari, the address
      decemberfinisher.com shown plainly with a "Copy link" button, and "Got it".
  - **Turning on**, only from a tap, with `Notification.requestPermission()` called
    synchronously in the handler (iOS requires it): permission →
    `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: push.public_key })`
    → `PUT /api/me/push` → `POST /api/me/push/test` → toast "Reminders are on." Refused →
    plain instructions to allow notifications in the phone's settings (iPhone: Settings >
    Notifications > Finisher; Android: the site's notification setting). Every failure is
    explained in plain words, the server's sentence shown as it is; never a dead button.
  - Account settings has a **"Reminders"** row: this device's state and one action (Turn
    on / Turn off / How to turn on, which shows the same steps / Blocked, which shows how
    to allow), and "Send a test notification" while on.
  - Signing out on a subscribed device first sends `DELETE /api/me/push` for its endpoint
    and unsubscribes locally, then signs out.
  - Signed in, with the permission granted and a subscription present, the app sends it
    again with `PUT /api/me/push` at most once a day, so the server follows a browser that
    replaced it (the `push` limit is 60 an hour per network address).
  - Run from the Home Screen while signed out, the home view shows one quiet line near its
    way to sign in: "Sign in to finish setting up reminders."
  - Member text with `textContent` only, no inline scripts or handler attributes; the CSP
    stays as it is (a service worker falls under `'self'`). New modules join the
    `modulepreload` list.
- **The team's logo** (`public/brand/invictus.svg`, a single-colour vector) appears in
  exactly two places, both on the Leaderboard (home) view, the way the organizer's
  reference site places a logo — but with **no caption of any kind** (it is not a
  sponsor; never write "sponsor", "presented by" or similar):
  1. **Logo band** — directly under the hero (after the buttons), before "Why we do
     this" / the prizes / the leaderboard: a full-width band in the scoreboard ink fill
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
  Rules. Open every one of them before writing any CSS. Two of them are older than the
  Rules view as it is now and are kept only as a record of the look: the lower half of
  `06-rules.png` shows a third section, and `06b-rules-trackers.png` the box it led to.
  Both were removed, from the product and from the mock. "How it works" ends with the
  maximum score, and nothing below it in those two images is part of the product or
  may be built. (The Prizes section, which follows it when a prize is set, was added
  later and is in none of the renders; it is built from the same language: a heavy rule
  and display heading, hairline rows, and the podium's medal colours.)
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
  "Needs your attention" block (people locked out). The list beside them follows the
  challenge: who has joined
  until check-ins open, who hasn't logged today while they run (with "Log for them"),
  the final standings once it is over.
- **Participants**: searchable, sortable table (rank, name, points, days, streak, last
  logged date, joined, email, locked). The "Locked" column is empty except for
  locked-out people, who get a lock that is also the unlock button. Row actions: edit
  (name / email / goal), reset PIN (admin types a PIN or generates a random four-digit one that is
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
  Beside each name, in the table and on the cards, a small circle with the member's
  profile photo, or their initial without one. The edit dialog of a member who has a
  photo shows it, with a "Remove photo" button that asks first ("Remove <name>'s
  profile photo? They can add another.") and uses `DELETE /api/admin/users/:id/avatar`.
- **Activities**: three columns/sections by tier; inline edit of label and points; add;
  archive/unarchive; delete (offered only while never logged; a line at the top says
  that logged ones can only be archived); move up/down (persisted with the order
  route); shows times logged and the maximum score with each tier's share. While an
  edit is typed, a preview says what the maximum would become.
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
  The form has a **Prizes** group: three text inputs labelled "1st place", "2nd place"
  and "3rd place" (`prize_1`–`prize_3`, `maxlength` 80), saved with the rest of the
  form, with the help text "Shown on the home page and the Rules page. Leave a place
  empty to hide it; leave all three empty to hide the section."
- **Notifications** (a tab after Settings; everything about push in one place, from the
  overview's `push`):
  - Status: "N members have notifications on (M devices)". When `push.configured` is
    false, a short note that notifications are off, and nothing else.
  - **Automatic notifications**: the list, by time. Each shows the time, who gets it
    ("Members who haven't checked in yet" / "Everyone with notifications on"), the
    message, an on/off switch, "Sent today: N", Edit and Delete. Delete asks first with
    the panel's confirm ("Delete the 7:00 PM notification? It stops being sent.").
    "Add an automatic notification" opens the same form as Edit: time (a select in
    15-minute steps from 5:00 AM to 11:00 PM), who gets it (two radio choices), message
    (a textarea with a 160-character limit and a live count), a live preview drawn like
    a phone notification (app name, title, body), and the hint "Tip: {first_name} is
    replaced with each member's first name, and {top_3} with the top three on the
    leaderboard, with medals, when it's sent."
    Under the list: "Sent every day of the challenge at the time shown (Central time)."
    (the timezone's name from the settings). An empty list has a friendly empty state
    with the Add button; at 10 the limit is explained.
  - **Send a one-time notification**: a textarea (160-character limit, live count), the
    same preview and hint, "Send now" → the panel's confirm "Send this to N members
    now?" → the result. Below it the recent one-time messages with their state (sent /
    failed / still sending, from `sent`, `failed` and `pending`) and the panel's refresh.
  - Both message forms have two small buttons under the message box, styled like the
    panel's other quiet buttons (44 px tap targets on touch screens, reachable and usable
    by keyboard, with labels that say what they add): "Add first name" puts in
    `{first_name}` and "Add top 3" puts in `{top_3}`, at the caret, over any selection,
    with the keyboard left in the box and the caret after what was added; the count, the
    preview and the kept draft follow as they do for typing.
  - The preview fills the message exactly as the server does (the same one-pass and
    line-break rules): `{first_name}` with an example member's first name, `{top_3}` with
    `push.top_3`, the standings as they are now, shown with their line breaks; long names
    wrap cleanly at 320, 390 and 1280 px. The count is the text as typed. With `{top_3}`
    in the message one quiet line under the preview says "The standings are filled in
    when it's sent."
  - Wherever a message is shown as written (the list, the delete confirmation, the
    recent messages), `{first_name}` and `{top_3}` are marked as placeholders.
  - The edit-participant dialog has one line: "Notifications: on (2 devices)" or
    "Notifications: off" (from `push_devices`).
- **Danger zone**: recompute, reset check-ins, reset participants (type RESET to confirm,
  in any letter case; each dialog offers the CSV exports as a record first).
- Every mutation shows success/failure feedback; server `error.message` is surfaced.
  A 401 from any call returns to the password gate, with open dialogs closed and no
  participant data left in the page behind it.
- Exports are downloaded through links that check the session first, so an expired
  session returns to the gate instead of saving the server's error message as the file.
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
  editable window, streak/best streak, ranking with ties, scoring/max score, CSV
  quoting, the three prize settings (trimmed, inner whitespace collapsed, at most 80
  characters, empty allowed, control characters refused, part of the public settings),
  the JPEG inspector (signature, segment walk, frame size, APP1 found anywhere, end
  marker, every way of being cut short, something after the end) and the base64
  handling, the rules for a profile photo (every refusal, exactly 100 KB still
  accepted), and the schema against the one the live database was created with (it asks
  nothing new of a table that database has, and runs on it adding only new tables).
  The upgrade to version 2 is run on a copy of the live database as it stands (members,
  check-ins, a deleted, a renamed and an added activity, an emptied prize, settings
  without rows): every row there stays as it was, the deleted activity does not come
  back, only the photos table and the missing setting rows are added, two cold
  requests racing do the same as one, and a second cold start asks one question and
  writes nothing. The route handlers are run on an in-memory stand-in for D1 to show
  that a payload asks for photo versions in one statement however many members there
  are, and that nothing but the photo route reads a photo.
  The upgrade to version 3 is run on a copy of the live database at version 2 the same
  way: it adds the four push tables and the default automatic notification exactly
  once, nothing else changes, racing cold starts are harmless, a second cold start
  asks one question, and a deleted default does not come back when the batch runs again.
  Push: base64url; RFC 8291 encryption reproducing the example of its Appendix A byte
  for byte (the ephemeral key and salt injected); the VAPID token (claims, and a
  signature that verifies with the public key); the endpoint allowlist (every refusal:
  http, other hosts, look-alikes such as `fcm.googleapis.com.evil.example`, user names,
  ports, IP addresses); when an automatic notification is due (time zones, the two-hour
  window, the end of the day, check-in days only); the text (`{first_name}`, including a
  name that is empty, one word or odd); `{top_3}` (nobody scored, one, two and three
  scorers, the same points with different days, ties for first and for second, a tie
  for third spilling over and six tied for first with their "+N more tied" lines, "1
  point", members without points never listed, odd names in one pass, the line breaks
  before, after, at the start and at the end, `{first_name}` beside it with and without a
  first name, `/#board`, at most once per message, and the largest possible push
  encrypted and read back); and the cron run on the stand-in for D1: an idle
  minute costs one statement, the statements of a run are the same for 30 members as for
  60, the 25-push limit carries over to the next runs, overlapping runs never send twice,
  gone and failing devices are removed, and the log line holds counts only. With
  `{top_3}`: a noon notification for everyone sends exactly the standings the database
  holds at noon, a check-in saved just before included, as does a one-time message; the
  standings are read in the claims' batch, once per run; a notification given `{top_3}`
  between a run's two reads still gets them; an idle run is one statement whatever the
  texts say, and a run without `{top_3}` issues the same statements, one for one, as the
  evening reminder's.
- API tests against real `wrangler dev` (use `--var TEST_MODE:1 --var ADMIN_PASSWORD:…`,
  a fresh `--persist-to` directory and `X-Test-Now`) covering: join/login/logout, PIN
  lockout, name and email uniqueness, join code, check-in happy path, weekly/monthly
  uniqueness and `ignored`, editable window (today, yesterday, two days ago, future,
  one minute before check-ins open vs at the opening, between the opening and the
  kickoff, after end + grace), leaderboard order/ranks/streaks across days, privacy
  (no email or PIN material in public payloads), CSRF/content-type guards, every admin
  route, recompute after a points change, exports, resets. A second server runs on a
  database shaped like the live one (section 3), with rows in what is no longer used,
  and the main flows are repeated there: none of it may show or count. A third runs on
  a database that was seeded before the prize settings existed, so it has no rows for
  them: the defaults appear all the same, for everyone and for the organizer. On the
  main server a prize is saved and `/api/state` reflects it, a prize that is too long
  is refused with a message naming the field, and empty prizes are accepted. A fourth
  runs on the live database as it stands when schema version 2 is deployed: the first
  requests race, everything reads as before with `avatar_url: null`, a session from
  before still works, members sign in with their old PINs and check in, a photo can be
  added, and the organizer sees it all. Profile photos: upload, `avatar_url` with its
  version on every shape, the bytes served back unchanged with exactly the headers of
  section 4, HEAD, 304, a replacement and the old address answering `no-cache`,
  removal and the version continuing after it, every refusal with its message and
  field, 401 / 415 / 413 / 429, that no route touches another member's photo, the
  organizer's removal, removal with the member and both resets, and that no payload
  carries the photo. A fifth server runs on the live database as it stands when schema
  version 3 is deployed (version 2, with photos, sessions and the organizer's changes):
  everything reads as before apart from the new fields, there is exactly one automatic
  notification, and the evening reminder reaches only the member who has not checked
  in. A sixth has no VAPID keys: `push.enabled` is false and nothing about push works or
  breaks. Push notifications run against a stand-in push service on 127.0.0.1
  (`tests/support/push-service.mjs`, shared with the browser tests), which checks every
  VAPID token (signature, `aud`, `exp`, `sub`), decrypts every push with the test
  device's private key (its own RFC 8291 code, not the app's) so the tests read the
  actual notification, and can answer 201, 404, 410, 429 or 500: turning on and off,
  ownership, every refusal (the SSRF attempts among them), the device limit and the rate
  limits, the test notification and its 404/410/502; automatic notifications end to end
  (two at different times and audiences, the window, once per device per day also with
  overlapping runs, check-in days only, switched off, edited, deleted, `{first_name}`, a
  device turned on after the time; a noon `{top_3}` notification for everyone, read back
  from every device with the standings of that moment, ties and a check-in a minute
  before included; `push.top_3` of the overview; nothing about it in `/api/state`);
  one-time messages (also with `{top_3}`) over several runs with more
  devices than one run sends and none twice, not to a device turned on later; 404/410
  and 5-failure removal; removal of a member and both resets; that no payload or export
  carries an endpoint or a key (the JSON is walked); and the real `scheduled()` entry
  through `/__scheduled`.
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
  leaderboard, accounts, the Rules view with the maximum score's working, the prizes
  (the default three in order with their place markers on the home view and under
  Rules; markup and an 80-character prize shown as plain text with no sideways scroll
  at 320 px; one place emptied; all three emptied, leaving no heading on either view and
  Rules with exactly its two sections; the organizer editing the three fields and the
  public page following), the
  organizer panel, the end of the challenge, the team's logo, profile photos (adding
  one through the crop screen with the fixtures in `tests/fixtures/avatars/`, the photo
  showing everywhere on the page at once, the fall-back to the initial, the one-time
  prompt, the organizer taking one down), push notifications (against the stand-in push
  service, never a real one), and a
  deployment without an organizer password. No test hard-codes the prize wording: the
  defaults are read from `src/defaults.js` or `/api/state`. Every page a test opens must stay free of
  console errors, failed requests, policy violations and requests to other hosts,
  apart from error answers the test provokes on purpose and declares.
- `npm test` (unit and API) and `npm run test:e2e` must pass from a clean checkout.
- Code is readable, commented where the *why* isn't obvious, and free of dead code.
