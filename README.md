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
JSON API under `/api/` and serves the site's own pages. The two front ends are
hand-written HTML, CSS and JavaScript modules with no build tooling: the participant
app in `public/` and the organizer panel in `public/admin/`. Check-ins, accounts,
settings and the activity list live in D1. Everything time-dependent ("today", the
kickoff, when check-ins open) is decided on the server in the challenge's timezone.

People take part on the website only: they sign in and tick what they did. A score is
the sum of those check-ins and nothing else.

Members can also turn on push notifications. Once a minute a cron trigger (in
`wrangler.jsonc`) runs the same Worker, which sends whatever is due: the organizer's
automatic notifications (the evening check-in reminder to begin with) and one-time
messages. The pushes are encrypted and signed by the Worker itself (`src/push.js`,
`src/lib/webpush.js`, on the runtime's WebCrypto, no library), and the browser's service
worker (`public/sw.js`) shows them. Without the two VAPID secrets (below) all of it is
switched off: nothing about notifications appears on members' pages, and the organizer
panel's Notifications tab says they are off.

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
src/            the Worker: routes, auth, scoring, dates, push notifications
src/defaults.js the settings, activity list and first automatic notification a brand-new database starts with
public/         participant app (index.html, app.js, js/, styles.css) and shared tokens.css
public/admin/   organizer panel
public/_headers security headers for every page, cache lifetime for the fonts
scripts/        the pack step, the two test runners, a demo-data seeder
tests/unit/     pure logic, and checks on the site's own files
tests/api/      the HTTP API against a real local server
tests/e2e/      browser tests of both front ends
tests/support/  a stand-in push service the API and browser tests send notifications to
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

**Notifications locally.** `.dev.vars.example` has the tests' throw-away VAPID keys
(`scripts/lib/test-vapid.mjs`), so push is on in local development. A real browser's
subscription points at Google's, Mozilla's or Apple's push service, which a local server
can reach only if this computer can. In test mode the server also accepts
subscriptions at `http://127.0.0.1:<port>`, which is what the tests do with their
stand-in push service, and `POST /api/test/tick` runs the cron's work at the test
clock's time (`wrangler dev --test-scheduled` also offers `/__scheduled`, which runs it
at the real time).

## Tests

```
npm test             # unit tests, then the API tests
npm run test:unit    # pure logic and checks on the files in public/ (about a second)
npm run test:api     # the HTTP API against real local servers (about 20 seconds)
npm run test:e2e     # both front ends in a real browser (about 1.5 minutes)
```

The API and end-to-end runners start their own throwaway `wrangler dev` on a free port
with an empty database in a temp directory, and remove both again however the run ends.
They never touch `.wrangler/` or anything on Cloudflare. Extra arguments are passed to
`node --test`, for example `npm run test:api -- --test-name-pattern="lockout"`.

The API runner starts a second server as well, on a database that already has the
shape of the live one before the Worker first touches it (see "Where the data lives"
below), and `tests/api/legacy-database.test.js` repeats the main flows there. Watch
that file before deploying any change to a query or to the schema: the live database
is not the one a fresh checkout creates. A third server runs on a database that was
seeded before the newest settings (the prizes) existed, and
`tests/api/seeded-earlier-database.test.js` checks that their defaults appear there. A
fourth runs on a copy of the live database as it stands when the profile photos are
deployed (members, check-ins, the organizer's changes, schema version 1), and
`tests/api/version-one-database.test.js` checks that the upgrade to version 2 changes
nothing anybody sees except that photos now work. A fifth does the same for the push
notifications (schema version 2 to 3, `tests/api/version-two-database.test.js`), and a
sixth has no VAPID keys, to show that the site works with push switched off
(`tests/api/push-off.test.js`).

Notifications are never sent to a real push service by the tests. They go to a small
stand-in on 127.0.0.1 (`tests/support/push-service.mjs`, used by the API and the browser
tests alike) that checks each push's VAPID signature and decrypts it with the test
device's key, so the tests read the text a member would see. The test servers get the
throw-away key pair in `scripts/lib/test-vapid.mjs`, which is never used in production.

The end-to-end tests drive Chromium through the Playwright library. It is deliberately
not a dependency of this project; install it once on the machine that runs them:

```
npm install -g playwright && npx playwright install chromium
```

Nothing in the tests repeats the default activity list, the default counts, the
maximum score or the prizes: they read `src/defaults.js` or `/api/state`. Changing the defaults needs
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

Two more switch push notifications on; without them the site works as before, with no
notifications and nothing about them on members' pages (the organizer panel's
Notifications tab says "Notifications are off"):

- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: the key pair the Worker signs every push
  with. Make a pair once with this one line (Node 22), which prints both:
  ```
  node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{const j=await crypto.subtle.exportKey('jwk',k.privateKey);const p=Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url');console.log('VAPID_PUBLIC_KEY='+p+'\nVAPID_PRIVATE_KEY='+j.d)})"
  ```
  then give each value to wrangler when it asks:
  ```
  npx wrangler secret put VAPID_PUBLIC_KEY
  npx wrangler secret put VAPID_PRIVATE_KEY
  ```
  Keep a copy of both somewhere safe. **Do not change them casually.** Every device that
  has notifications on is tied to the public key it subscribed with: with a new pair the
  push services refuse the Worker's pushes to all of them, the server forgets each
  device after five refusals, and every member has to turn reminders off and on again
  on each of their devices. If a pair is ever lost or leaked, make a new one, set both,
  and tell the team to do that. Never use the test pair from `scripts/lib/test-vapid.mjs`.
- `VAPID_SUBJECT` (optional): how a push service can reach whoever runs the site. It
  defaults to `https://decemberfinisher.com`; set it only on another domain (an https
  address, or a `mailto:` address if you are happy for the push services to see it).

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
   change it afterwards. For notifications, also set `VAPID_PUBLIC_KEY` and
   `VAPID_PRIVATE_KEY` (and `VAPID_SUBJECT` for your own domain), made as described
   above.
4. `npx wrangler deploy`.

There is no migration step: the first request creates the tables and fills in the
default settings and activities from `src/defaults.js`.

**The defaults are applied once.** After a database has been touched, editing
`src/defaults.js` and deploying again does not change its settings or activities. Make
the change in the organizer panel instead (Settings, Activities). Settings added to the
code later read as their default until the organizer saves them, so they need no
migration either.

**Deploying the profile photos** (schema version 2) needs no step of its own either.
The first request after the deploy adds the `avatars` table, plus a row for each
setting that had none yet (the prizes, on the live database), holding the default the
site was already showing. Nothing else is touched: no activity the organizer deleted
comes back, and every value the organizer saved stays, an emptied prize included.
Rolling back to the version before is safe too: it ignores the new table.

**Deploying the push notifications** (schema version 3) needs no database step either.
The first request after the deploy adds four tables (`push_subscriptions`,
`push_schedules`, `push_schedule_sends`, `push_messages`) and the one default automatic
notification, the 7:00 PM reminder, under a marker (`push_schedules_seeded` in
`settings`) so that it is created only that once: if you delete it, no later deploy or
restart brings it back. Nothing else is touched. The deploy also turns on the
once-a-minute cron trigger; until the two VAPID secrets are set, each run returns at
once without reading anything. Setting the secrets needs no deploy of its own. Rolling
back is safe: the version before ignores the new tables (the next deploy of this one
does not recreate the reminder). The cron trigger is not part of a version, though:
neither `wrangler rollback` nor a deploy of the older code (whose `wrangler.jsonc` has
no `triggers`) removes it, and the older code has no handler for it, so every minute's
run would end in an error. After rolling back, delete the trigger in the Worker's
settings in the Cloudflare dashboard (Trigger Events), or deploy the older code once
with `"triggers": { "crons": [] }` in its `wrangler.jsonc`.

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
4. Join as a participant on the public site, check in once check-ins are open, then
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
  it. Unwanted accounts are removed one at a time under Participants.
- **A check-in is wrong or missing.** Participants → their row → Check-ins. Pick the
  day on the calendar (any challenge day up to today), tick what they did, and press
  "Save this day". A weekly activity counts once per challenge week and a monthly one
  once in the challenge, wherever it is logged. While the challenge runs, the Overview
  lists who has not logged today, with a "Log for them" button. If the person logs that
  day themselves while you have it open, your save is held back ("Not saved") and the
  day is shown as they logged it; tick your change again and save. Participants can fix
  today and yesterday themselves (Settings → "Days people can go back").
- **Exports.** Overview → "Download the numbers": the leaderboard, every logged
  activity, and a day-by-day grid, as CSV files that open in Excel.
- **Telling everyone something.** Settings → Announcement puts a banner on the public
  site; empty it to take the banner down.
- **Changing or hiding the prizes.** Settings → Prizes has one line each for 1st, 2nd
  and 3rd place (up to 80 characters). They show above the leaderboard on the home page
  and under Rules as soon as you save. Empty a place to hide it; empty all three and
  the Prizes section disappears from both pages.
- **Stopping sign-ups, or requiring a code.** Settings → "New people can join" and
  "Join code".
- **Profile photos.** Members add, change and remove their own photo (My December →
  tap their circle, or Account settings → Profile photo); you do nothing. A photo shows
  on the leaderboard in place of the member's initial, so anyone who can see the
  leaderboard can see it; the address is public like the leaderboard. To take one down,
  Participants → their row → Edit → "Remove photo". The member can add another. Removing
  a member removes their photo, and "Reset participants" removes all photos; "Reset
  check-ins" leaves them. The app crops every photo to a small square before sending
  it, and the server refuses any photo that still carries camera details (Exif, XMP or
  IPTC, where a phone records where a picture was taken), so location data is never
  stored. One network address can upload 100 photos an hour, enough for a whole team
  on one Wi-Fi network to add theirs at once.
- **Notifications.** The Notifications tab holds all of it; it says "Notifications are
  off" until the VAPID secrets are set (see Deploying). At the top: how many members
  have notifications on, and on how many devices (someone with a phone and a laptop
  counts twice).
  - *How members turn them on.* The app asks once, on each device, and Account settings
    has a "Reminders" row. On Android and on a computer one tap does it. **On an iPhone
    or iPad it only works once the site is on the Home Screen**: in Safari, Share → "Add
    to Home Screen" → "Add", then open December Finisher from the Home Screen, sign in
    there once with email and PIN (the Home Screen app does not share Safari's
    sign-in), and tap "Turn on reminders". It needs iOS 16.4 or later; in a Safari tab,
    or inside Instagram, Facebook, Gmail and the like, it cannot work, and the app tells
    people what to do instead. Nobody gets anything they did not turn on, and turning
    them off (Account settings, or signing out on that device) stops them at once.
  - *Automatic notifications.* Each is sent every day of the challenge at its time, in
    the challenge's timezone, either to "Members who haven't checked in yet" (those with
    nothing logged that day) or to "Everyone with notifications on". It starts with one:
    7:00 PM, "{first_name}, you haven't checked in today. Tap to log your activities."
    `{first_name}` becomes each member's first name. Add, edit, switch off and on, or
    delete them, up to 10, at times from 5:00 AM to 11:00 PM in 15-minute steps, with
    up to 160 characters of text. Nothing is sent before check-ins open on the first
    day or after the last day. Each device gets each one at most once a day, so
    changing the text or the time does not send it again to anyone who has had it
    today; a device that turned notifications on after today's time gets it from
    tomorrow. "Sent today" counts the devices it reached. If the site is slow it may
    arrive a little late, but never more than two hours after its time.
  - *Sending a message now.* "Send a one-time notification": type it (160 characters,
    `{first_name}` works here too), check the preview, "Send now", confirm. It goes to
    every device that has notifications on at that moment, whether or not the member has
    checked in; someone who turns notifications on later does not get it. The first 25
    go out at once and the rest at 25 a minute, so 38 members with a phone each have it
    within about two minutes. The recent messages below show how far each has got (sent,
    failed, still sending). Up to 20 messages a day.
  - *The noon leaderboard.* To send everyone the top three at noon every day: "Add an
    automatic notification", time 12:00 PM, "Everyone with notifications on", and as the
    whole message `{top_3}` (tap "Add top 3" under the message box instead of typing the
    braces), then "Add notification". At noon each phone shows the challenge's title
    and, under it, the top three as the leaderboard has them at that moment:

    ```
    December Finisher
    🥇 Destiny Shelman 31 points
    🥈 Jonas Gipson 30 points
    🥉 Madison Spangler 29 points
    ```

    Tapping it opens the leaderboard. The medals follow the leaderboard's ranks: two
    people tied for first both get 🥇 and the next one 🥉, and when more people share
    third place than fit, a last line says how many ("+2 more tied with 29 points").
    Before anyone has a point it says "Nobody has scored yet." `{top_3}` works in one-time
    messages too, and with words around it ("Noon standings: {top_3} Keep going!"): the
    standings always get lines of their own. A message can hold it once. The preview
    shows the standings as they are now; what is sent is worked out when it goes out.
  - *A member says they get nothing.* Their row's edit dialog says "Notifications: on (N
    devices)" or "off". If off, they turn it on again (on an iPhone, from the Home
    Screen app). If on, they can press "Send a test notification" under Account
    settings → Reminders; if that arrives, the phone itself is fine. A device whose push
    service says it no longer exists, or that refuses five pushes in a row, is forgotten
    and has to be turned on again. Phones in Focus or Do Not Disturb mode hold
    notifications back; nothing on the site can change that.
  - Removing a member removes their devices. "Reset participants" removes every device
    and every one-time message and keeps the automatic notifications; "Reset check-ins"
    leaves all of it.
- **Changing the activities mid-month.** Archiving hides an activity and keeps the
  points already earned for it, also for people who go on ticking other things on the
  same day. Nobody can newly log it, and a participant can no longer take it off a day
  themselves; you can, under Participants → Check-ins. Changing points re-scores every
  check-in that includes the activity.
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
settings, activities, participants (with PIN hashes, never PINs), check-ins,
sessions, profile photos (`avatars`, at most 100 KB each, stored as text), and the push
notifications: each device's push address and keys (`push_subscriptions`, never shown
anywhere, not even in the panel or the exports), the automatic notifications, a record
of which device has had which automatic notification on the last two days, and the
one-time messages.

The live database was created by an earlier version of the site and keeps what that
version made and nothing uses any more: two tables, `uploads` and `upload_chunks`, and
two columns of `users`, `bonus_points` and `bonus_note`. They are never read or
written and are left alone on purpose, because nothing here migrates a database; they
also appear in a full copy (below). A brand-new database does not get them. There is
no need to drop them by hand, and the middle of a challenge is the wrong time to try.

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
check-in hours. The file contains everything. The three CSV exports in the panel are a
lighter record of the standings and are worth downloading before either reset in the
Danger zone.

**The copy cannot be loaded into the live database**, which already has the tables
("table settings already exists"). To rebuild the site from a copy:

1. Create a new, empty database, and put its name and the id that is printed into
   `wrangler.jsonc` (`database_name`, `database_id`):
   ```
   npx wrangler d1 create december-finisher-restored
   ```
2. Load the copy into it, then deploy so the site uses it:
   ```
   npx wrangler d1 execute december-finisher-restored --remote --file=backup.sql
   npx wrangler deploy
   ```

The loading in step 2 has been tried against a local database only. Go through all of
it once with a scratch database before you have to rely on it.

## Limits worth knowing

The site runs on the Workers Free plan. That plan has a limit for each request and
allowances for each day. The Workers Paid plan (about US$5 a month) raises the limit
for a request far beyond anything here and replaces the daily allowances with monthly
ones this site cannot reach, without any change to the code. If the team is larger than
about 200 people, switch before the launch.

**For each request: about 10 ms of CPU.** Ordinary requests stay well inside it. In
local measurements one thing does not: the "every logged activity" export once more
than about 5,000 activities have been logged, which is around day 3 for 200 people,
day 11 for 50, day 23 for 24. The leaderboard and day-by-day exports stay small all
month.

Cloudflare is known to tolerate some overshoot, and whether it refuses that export has
not been tried on the live site. A refusal would be Cloudflare's own "Error 1102"
answer in place of the file.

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
- *Notifications.* The cron runs 1,440 times a day; how Cloudflare counts those runs
  against the daily requests depends on the plan, but even all of them are under 2% of
  the allowance. A minute with nothing to send reads a couple of dozen rows (the
  settings it needs and the automatic notifications): about 30,000 a day, under 1% of
  the allowance. A push costs a few rows written, and a run sends at most 25, so a whole
  team's evening reminder is far inside the limits. A run that sends `{top_3}` also
  reads one row per member, once, whatever it sends.
- *Profile photos.* Every page that lists people reads one more row for each member who
  has (or once had) a photo, never the photo itself. A photo is fetched once per device
  and then kept by the browser until it changes, so photos add little to the requests.
  Stored, they take up to about 140 KB each: a few MB for a team, far inside D1's
  storage.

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
