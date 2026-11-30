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
npm run test:e2e     # both front ends in a real browser (about 1 minute)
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
   database and replaces the secret). Check the title, the dates, the timezone, when
   check-ins open and the kickoff time, and whether a join code is wanted.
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
  lock an account for 15 minutes; the lock in their row unlocks it at once.
- **A check-in is wrong or missing.** Participants → their row → Check-ins. Pick the
  day on the calendar (any challenge day up to today), tick what they did, and press
  "Save this day". A weekly activity counts once per challenge week and a monthly one
  once in the challenge, wherever it is logged. While the challenge runs, the Overview
  lists who has not logged today, with a "Log for them" button. Participants can fix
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
  points already earned for it; changing points re-scores every check-in that includes
  the activity. The downloadable trackers follow the list automatically.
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

To take a full backup as a SQL file:

```
npx wrangler d1 export december-finisher --remote --output=backup.sql
```

Without `--remote` the command exports the local development database instead. The file
contains everything, uploaded files included, so it can be large. To load a backup into
an empty database:

```
npx wrangler d1 execute december-finisher --remote --file=backup.sql
```

Cloudflare also keeps point-in-time history for D1; `npx wrangler d1 time-travel info
december-finisher` shows what can be restored. The three CSV exports in the panel are a
lighter record of the standings and are worth downloading before either reset in the
Danger zone.

## Limits worth knowing

- The site runs on the Workers Free plan: about 10 ms of CPU per request. Every request
  is built to stay inside that, but the largest uploads (close to 5 MB) and their
  downloads are at the edge of it.
- PINs are 4 to 8 digits. What protects them is the lockout, the rate limits and
  `PIN_PEPPER`, not their length.
- The Excel tracker has been checked in LibreOffice and against the file format, not in
  Microsoft Excel itself. Open it once in Excel before sharing it widely.
