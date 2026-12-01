# December Finisher

A month-long self-improvement challenge for one team. Everyone starts on December 1,
ticks off a list of activities each day, earns points, and follows a live leaderboard.
One organizer runs it from an admin panel. It replaces a shared Excel sheet.

- Public site: <https://decemberfinisher.com> (leaderboard, join, daily check-in, rules)
- Organizer panel: <https://decemberfinisher.com/admin/> (not linked from the public site)

The full contract for behaviour, the API and the design is `docs/SPEC.md`. This file is
for whoever runs and maintains the site.

## How it is put together

One Cloudflare Worker and one D1 (SQLite) database, nothing else. The Worker
(`src/`, plain JavaScript modules, no framework, no runtime dependencies) answers the
JSON API under `/api/`, generates the blank PDF and Excel trackers, and serves the
site's own pages. The two front ends are hand-written HTML, CSS and JavaScript modules
with no build tooling: the participant app in `public/` and the organizer panel in
`public/admin/`. Check-ins, accounts, settings, the activity list and even the uploaded
tracker files live in D1. Everything time-dependent ("today", the kickoff, when
check-ins open) is decided on the server in the challenge's timezone.

The pages are not uploaded as Workers Static Assets. Before every `wrangler dev` and
`wrangler deploy`, wrangler runs `scripts/build-static.mjs`, which packs everything
under `public/` into one generated module (`src/generated/static-files.js`, not in
git), and `src/static.js` serves the files from there with the headers declared in
`public/_headers`. The reason: the asset upload step of a deploy authenticates in a way
that does not work from the environment this project is deployed from, while a single
script upload does. The price is small: only the file types listed in
`src/lib/static-rules.js` are packed, files whose names start with `_` or `.` are never
served, and `public/` has to stay under 2 MB.

```
src/            the Worker: routes, auth, scoring, dates, trackers, uploads
src/defaults.js the settings and activity list a brand-new database starts with
public/         participant app (index.html, app.js, js/, styles.css) and shared tokens.css
public/admin/   organizer panel
public/_headers security headers for every page, cache lifetime for the fonts
scripts/        the pack step, the two test runners, a demo-data seeder
tests/unit/     pure logic, and checks on the site's own files
tests/api/      the HTTP API against a real local server
tests/e2e/      browser tests of both front ends
docs/SPEC.md    the specification; docs/design/ the approved design
```

## Running it locally

You need Node 22 or newer.

```
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

`npm run dev` starts `wrangler dev`; the site is then at <http://localhost:8787> and the
organizer panel at <http://localhost:8787/admin/>. The organizer password is the
`ADMIN_PASSWORD` in `.dev.vars`. The local database is created and filled with the
default settings and activities by the first request; it lives under `.wrangler/`, and
deleting that directory gives you a fresh one.

To have something to look at, fill the local database with demo participants while the
dev server is running:

```
node scripts/seed-dev.mjs http://localhost:8787 --users 24 --through 2026-12-10
```

It only talks to a server on this computer, signs everyone up with PIN 1234, and
prints their emails.

**The test clock.** The server always works from the real date, so outside the
challenge dates there is not much to see. With `TEST_MODE=1` (set in `.dev.vars`, never
in production) any request may carry a header `X-Test-Now: 2026-12-10T18:00:00Z`, and
the server treats that instant as "now" for that request. The seed script prints the
instant that matches its data. A browser needs an extension that adds a request header
to use it; the automated tests set it themselves.

## Tests

```
npm test             # unit tests, then the API tests
npm run test:unit    # pure logic and checks on the files in public/ (about 2 seconds)
npm run test:api     # the HTTP API against a real local server (about 30 seconds)
npm run test:e2e     # both front ends in a real browser (about 1.5 minutes)
```

The API and end-to-end runners start their own throwaway `wrangler dev` on a free port
with an empty database in a temp directory, and remove both again however the run ends.
They never touch `.wrangler/` or anything on Cloudflare. Extra arguments are passed to
`node --test`, for example `npm run test:api -- --test-name-pattern="lockout"`.

The end-to-end tests drive Chromium through the Playwright library. It is deliberately
not a dependency of this project; install it once on the machine that runs them:

```
npm install -g playwright && npx playwright install chromium
```

Nothing in the tests repeats the default activity list, the default counts or the
maximum score: they read `src/defaults.js` or `/api/state`. Changing the defaults needs
no test changes.

## Deploying

The site is deployed. To deploy a change:

```
npx wrangler deploy
```

That runs the pack step and uploads one script. wrangler needs to be signed in to the
Cloudflare account, either with `npx wrangler login` or with a `CLOUDFLARE_API_TOKEN`
that may edit Workers Scripts and D1 and has access to the `decemberfinisher.com` zone.
The database id and the custom domain are already in `wrangler.jsonc`. Requests to
`www.decemberfinisher.com` are redirected to the bare domain by the Worker itself, and
the `workers.dev` address stays on as a fallback.

Two secrets are set on the deployed Worker and are not in this repository:

- `ADMIN_PASSWORD`: the organizer password, until one is saved from the panel.
- `PIN_PEPPER`: a random string mixed into every PIN hash. **Never change it.** A
  different value makes every participant's PIN, and an organizer password saved from
  the panel, stop working.

`TEST_MODE` must never be set on the deployed Worker.

The Worker does not redirect plain `http://` requests itself, and a session cookie is
marked `Secure` only when the request arrived over HTTPS. Make sure **SSL/TLS → Edge
Certificates → Always Use HTTPS** is switched on for the zone in the Cloudflare
dashboard, so that nobody signs in over plain HTTP. (It is a setting of the zone and
cannot be seen from this repository.)

Cloudflare adds its Web Analytics beacon to every page on the production domain. The
Content-Security-Policy in `public/_headers` allows exactly the two origins it needs
(`static.cloudflareinsights.com` for the script, `cloudflareinsights.com` for its
reports) and nothing else from outside.

### A brand-new deployment

For a copy of this site on another account or domain:

1. `npx wrangler d1 create december-finisher`, and put the id it prints into
   `wrangler.jsonc` as `database_id`.
2. In `wrangler.jsonc`, replace the two `routes` with your own domain (or remove them
   to use the `workers.dev` address only).
3. Set the two secrets, before anyone joins:
   ```
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put PIN_PEPPER
   ```
   Use a long random string for `PIN_PEPPER`, keep a copy somewhere safe, and never
   change it afterwards.
4. `npx wrangler deploy`.

There is no migration step: the first request creates the tables and fills in the
default settings and activities from `src/defaults.js`.

**The defaults are applied once.** After a database has been touched, editing
`src/defaults.js` and deploying again does not change its settings or activities. Make
the change in the organizer panel instead (Settings, Activities). Settings added to the
code later read as their default until the organizer saves them, so they need no
migration either.

### First-run checklist in the organizer panel

1. Sign in at `/admin/` with `ADMIN_PASSWORD`. If the gate says the password has not
   been set up, the secret is missing: set it and deploy again.
2. **Settings**: change the organizer password (it is then stored, hashed, in the
   database and replaces the secret: from then on `ADMIN_PASSWORD` no longer signs in;
   "The organizer password is lost" below is the way back). Check the title, the dates,
   the timezone, when check-ins open and the kickoff time, and whether a join code is
   wanted. Without a join code anybody who has the address can sign up.
3. **Activities**: check the list, the order and the points. The maximum score with its
   working is at the top.
4. On the Activities page, download the PDF and Excel trackers once and look at them.
5. Join as a participant on the public site, check in once check-ins are open, then
   remove the test data with **Danger zone → Reset participants**.

## Running it during the month

Everything below is in the organizer panel.

- **Someone forgot their PIN, or is locked out.** Participants → their row → Reset PIN.
  Choose a random PIN or type one; it is shown once, with a ready-made message to send
  them. The old PIN stops working and they are signed out everywhere. Five wrong PINs
  lock an account for 15 minutes; the lock in their row unlocks it at once. A lock that
  keeps coming back means somebody keeps guessing that person's PIN: wrong PINs lock
  the account whoever types them, and a new PIN does not stop the guessing. A lock only
  stops new sign-ins: the person stays signed in on the devices they already use.
- **The organizer password is lost.** Once a password has been saved from the panel,
  the `ADMIN_PASSWORD` secret is ignored, so setting the secret again changes nothing.
  Remove the saved password instead, with exactly this command:
  ```
  npx wrangler d1 execute december-finisher --remote --command "DELETE FROM settings WHERE key = 'admin_password_hash'"
  ```
  The `ADMIN_PASSWORD` secret signs in again at once, without a deploy (if nobody
  knows that one either, `npx wrangler secret put ADMIN_PASSWORD` sets a new one).
  Then save a new password under Settings. Organizer sessions that are already signed
  in stay signed in. Keep the `WHERE` part exactly as it is: without it the command
  wipes every setting. (Tried against a local database only.)
- **The panel answers "Too many attempts" to the right password.** After ten organizer
  sign-in attempts from one network address within 15 minutes, right or wrong, every
  further one from that address is refused until those 15 minutes are over; the message
  says how long that is. Wait, or sign in over mobile data. A session that is already
  signed in is not affected and lasts 12 hours, so sign in before a launch event rather
  than during it.
- **Sign-ups are refused as full, or strangers are signing up.** Settings → "Most
  participants allowed" (up to 2000) lets people in again at once. A join code
  (Settings → "Join code", sent out with the link) keeps out everyone who was not given
  it. Unwanted accounts are removed one at a time under Participants; their uploaded
  files go with them.
- **A check-in is wrong or missing.** Participants → their row → Check-ins. Pick the
  day on the calendar (any challenge day up to today), tick what they did, and press
  "Save this day". A weekly activity counts once per challenge week and a monthly one
  once in the challenge, wherever it is logged. While the challenge runs, the Overview
  lists who has not logged today, with a "Log for them" button. If the person logs that
  day themselves while you have it open, your save is held back ("Not saved") and the
  day is shown as they logged it; tick your change again and save. Participants can fix
  today and yesterday themselves (Settings → "Days people can go back").
- **Someone tracked on paper or in Excel.** Their file appears under Uploaded trackers.
  Download it, read the total, choose "Credit points" and type that total, with a note
  if you like. It is added to whatever they logged online and shows on the leaderboard
  as "includes N pts from an uploaded tracker".
- **Exports.** Overview → "Download the numbers": the leaderboard, every logged
  activity, and a day-by-day grid, as CSV files that open in Excel.
- **Telling everyone something.** Settings → Announcement puts a banner on the public
  site; empty it to take the banner down.
- **Stopping sign-ups, or requiring a code.** Settings → "New people can join" and
  "Join code".
- **Changing the activities mid-month.** Archiving hides an activity and keeps the
  points already earned for it, also for people who go on ticking other things on the
  same day. Nobody can newly log it, and a participant can no longer take it off a day
  themselves; you can, under Participants → Check-ins. Changing points re-scores every
  check-in that includes the activity. The downloadable trackers follow the list
  automatically.
- **Leave the first day and the timezone alone once people have logged.** Weeks are
  counted from the first day. Moving it by anything other than a multiple of 7 days
  puts days into different weeks, and a weekly activity that then sits twice in one
  week keeps counting twice until one of those days is saved again; "Recalculate
  totals" does not undo that. If the first day has to move, move it by whole weeks, or
  go through the weekly activities of the people affected afterwards. Moving the
  timezone ahead and back again can leave a check-in dated tomorrow, which nobody can
  edit until that day has come.
- **A number looks off.** Danger zone → "Recalculate totals" adds everything up again
  from the saved check-ins. Nothing is deleted.

Check-ins open at the "Check-ins open at" time on the first day and the elapsed timer
on the public page starts at the "Kickoff time"; they are separate settings. After the
last day, the last day can still be logged for the number of grace days; then check-ins
close for participants, while the organizer can still correct any day.

## Where the data lives, and backing it up

All data is in the D1 database `december-finisher` (its id is in `wrangler.jsonc`):
settings, activities, participants (with PIN hashes, never PINs), check-ins, sessions
and the uploaded tracker files, which are stored in the database in 256 KB pieces.
Uploads are limited to 5 MB per file, five files per person and 300 MB in total.

The space for uploads is shared: one network address may send 60 files an hour, which is
enough to fill it. If people are told "The space for uploaded files is full", delete
junk files under Uploaded trackers, or remove the accounts that hold them.

Change settings through the panel only. A value typed straight into the `settings`
table is not checked, and a wrong one (a misspelt timezone, say) makes every page fail
until it is corrected the same way.

### Undoing a mistake

A reset pressed by accident, or anything else that has to be taken back, is undone by
sending the whole database back in time. Cloudflare keeps point-in-time history for D1
("Time Travel"):

```
npx wrangler d1 time-travel info december-finisher
npx wrangler d1 time-travel restore december-finisher --timestamp=2026-12-14T19:55:00Z
```

The timestamp is a moment just before the mistake, in UTC (Central time plus six hours
in December). Everything goes back to that moment, so whatever people logged after it
is lost as well: act quickly. History is kept for a limited time that depends on the
Cloudflare plan (30 days at most), so do not leave it for later either. The restore has
not been rehearsed against the live database from this project.

### A full copy

```
npx wrangler d1 export december-finisher --remote --output=backup.sql
```

Without `--remote` the command exports the local development database instead.
wrangler asks for confirmation first, because the database cannot answer queries while
the export runs: the site is down for that long, so take copies outside the evening
check-in hours. The file contains everything, uploaded files included, so it can be
large. The three CSV exports in the panel are a lighter record of the standings and are
worth downloading before either reset in the Danger zone.

**The copy cannot simply be loaded back.** Once anyone has uploaded a tracker, each
256 KB piece of a file is one SQL statement of about 520 KB, D1 refuses statements over
100 KB ("statement too long"), and then nothing at all is loaded. Nor can it be loaded
into the live database, which already has the tables ("table settings already exists").
To rebuild the site from a copy:

1. Download the uploaded trackers that matter from the panel while it still works; the
   files themselves are not restored. Then take them out of the copy:
   ```
   grep -v -e '^INSERT INTO "upload_chunks"' -e '^INSERT INTO "uploads"' backup.sql > backup-without-files.sql
   ```
2. Create a new, empty database, and put its name and the id that is printed into
   `wrangler.jsonc` (`database_name`, `database_id`):
   ```
   npx wrangler d1 create december-finisher-restored
   ```
3. Load the copy into it, then deploy so the site uses it:
   ```
   npx wrangler d1 execute december-finisher-restored --remote --file=backup-without-files.sql
   npx wrangler deploy
   ```

Step 1 and the loading in step 3 have been tried against a local database only. Go
through all of it once with a scratch database before you have to rely on it.

## Limits worth knowing

The site runs on the Workers Free plan. That plan has a limit for each request and
allowances for each day. The Workers Paid plan (about US$5 a month) raises the limit
for a request far beyond anything here and replaces the daily allowances with monthly
ones this site cannot reach, without any change to the code. If the team is larger than
about 200 people, switch before the launch.

**For each request: about 10 ms of CPU.** Ordinary requests stay well inside it. In
local measurements two things do not:

- An uploaded file of more than about 2 MB, which is an ordinary phone photo of a paper
  tracker, and downloading it again: roughly 7 to 8 ms at 2 MB, 12 ms at 3 MB and 19 ms
  at 5 MB, before the database's own share.
- The "every logged activity" export once more than about 5,000 activities have been
  logged: around day 3 for 200 people, day 11 for 50, day 23 for 24. The leaderboard and
  day-by-day exports stay small all month.

Cloudflare is known to tolerate some overshoot, and whether it refuses these requests
has not been tried on the live site. To find out, upload a real 4–5 MB photo once and
download it from the panel. A refusal would be Cloudflare's own "Error 1102" answer in
place of the saved upload or the file.

**For each day, for the whole account:** 100,000 requests to the Worker, 5 million
database rows read and 100,000 rows written. They start again at 00:00 UTC, which is
6:00 PM Central. What uses them:

- *Requests.* Opening the site costs about 30: every file is checked for a newer
  version on each visit, and an unchanged file still counts. An open page adds one or
  two a minute and every tick two. That is roughly 3,000 page opens a day for everyone
  together: plenty for 100 to 200 people, not for 500.
- *Rows read.* Every leaderboard load reads one row per participant and every saved
  tick several, so the cost grows with the square of the team's size. By an estimate
  made before the launch, about 290 people ticking one activity at a time use up the
  allowance on the first day, about 210 by the end of the month. "Mark all daily" costs
  about a ninth of what eleven single ticks do. The organizer's overview reads one row
  per check-in plus one per participant and activity: about 10,000 for 200 people at
  the end of the month.
- *Rows written.* About five for each saved tick. "Recalculate totals" and a change of
  points rewrite the check-ins whose score changes, and one row per participant.

Running out has not been seen on this site. By the plan's terms, Cloudflare answers
every request with an error page of its own once the requests are used up, and every
action answers "Something went wrong on our side" once a database allowance is, until
6:00 PM Central. A check-in that meets Cloudflare's error page keeps the person's ticks
on their screen under "Couldn't save" and keeps trying, as for any failed save; they
are saved once the site answers again, provided the page stays open. The Cloudflare
dashboard shows what has been used (the Worker's metrics, and the D1 database's).
Nothing in the Worker limits how often the public leaderboard or a check-in save may be
called, so a script could use up a day on purpose; a rate-limiting rule for `/api/` in
the dashboard stops the crude kind (keep it generous: a room on one Wi-Fi shares an
address).

Also:

- PINs are 4 to 8 digits. What protects them is the lockout, the rate limits and
  `PIN_PEPPER`, not their length.
- The boxes for a new PIN tell a password manager that a PIN is 4 to 8 digits, so that
  an iPhone does not offer one of its "strong passwords", which the box cannot hold.
  This could only be tried in Chrome. Join once on a real iPhone before sharing the
  link: if Safari still fills in a suggestion, the PIN box will show fewer than four
  digits and the form will ask for a PIN again; type one by hand.
- The Excel tracker has been checked in LibreOffice and against the file format, not in
  Microsoft Excel itself. Open it once in Excel before sharing it widely.
