# Security Route Audit: Reports, Admin, Internal, Streaming, Displays And Home Games (2026-12-10)

Branch `wip/security-cmd-e-reports-admin-homegames-2026-12-10`, lane CMD-E, based
on lane CMD-D's branch (70db5e2). Source and tests only: no migration, no
environment variable, nothing applied to production, no deploy. The production
database was not read at all in this lane.

Every fix has a handler test that runs the real route over the in-memory
database with the real `auth.js`. Each test was also run against a copy of the
route as it stood before this lane (`CMDE_PRE=<copy of the tree>`), and the
restricted cases failed there. Nothing was run against a real database, a
browser, a kiosk, Twilio or production.

## What Was Read, Plainly

The assignment was to read every line of a small scope. That was not achieved
for all of it. The table at the end says, per file, which of three things
happened:

| How it was read | Meaning | Files |
|---|---|---|
| line | Every statement read. Blank lines, comment lines, lone closing brackets, log lines, the service-client factory and the bodies of 500 responses were filtered out of what was shown. | 27 |
| part | The handlers or line ranges named in the row were read as above; the rest was only scanned. | 22 |
| scan | A search of the file for guards, request inputs, table names, writes, filter strings and outbound fetches. Lines that match none of those were not seen. | 49 |

For the 11 report files, the 4 export files and the 4 analytics files, one
more thing was done by script: every query in the file was listed with the
eight lines after it and checked for a room or id filter. None was missing
one. The aggregation code in those files (the arithmetic that turns rows into
a report) was not read.

Three of the seven defects below sat on lines a guard search does not show
(the rollup's staff lookup, the admin settings merge, the home game list
mapping). The `scan` rows should be treated as unread for that kind of defect.

## Fixed

### 1. Home Game Address And Gate Notes Went To Members The Host Had Not Let In (High)

`GET /api/home-games/events`, `GET /api/home-games/events/[id]`.

**Cause.** The event page route set `address` to null until the host's rule
(`address_visible_to`: everyone, a yes RSVP, or a confirmed RSVP) was met, but
left `location_notes` and `notes_for_attendees` on the row for every group
member. The list route selected every column of every game in the member's
groups and applied no rule, so the street address itself was in the list for a
member who had not replied or had not been confirmed.

**Fix.** One rule in `src/lib/commander/homeGameLocation.js`
(`homeGameForViewer`), used by both routes: the address follows the host's
rule exactly as the event page applied it; the two notes fields follow the
same rule. Group owners and admins keep reading the two notes fields, because
they can already write them through the edit route; they do not get the
address unless the host's rule gives it to them, which is how the event page
already treated them. The list no longer builds its rows by deleting keys from
the database row.

**Callers traced.** No screen in this repository calls these routes. The World
Hub home game pages do; that repository was not opened in this lane.

**What players will notice.** A member who has not met the host's rule no
longer sees the address in the games list, and no longer sees location notes
or notes for attendees on the event page until they do. Hosts, confirmed
guests and yes RSVPs (where the host chose that rule) see what they saw.

**Test.** `cmde-home-game-location.test.js` (10; 5 failed before).

### 2. The Admin Settings Route Let A Manager Rewrite Or Erase The Room's Cage State (High)

`PATCH /api/admin/venues/[id]/settings`.

**Cause.** The route merged the request's `desk_customization.tc_config` and
`desk_customization.tax_payer` over the stored ones. `tc_config` is where the
room keeps its vault state, chip fills, drop reconciliations, player markers,
the kiosk exit PIN and the dual custody thresholds, each written by its own
route with its own checks. One manager request could replace any of it. A
`desk_customization` sent as a string, an array or null was saved as sent,
which erased all of it. `PUT /api/settings` has never taken those two keys
from the request.

**Fix.** The stored `tc_config` and `tax_payer` are kept; the request's copies
are dropped. A `desk_customization` that is not an object is refused (400).

**Callers traced.** `pages/commander/admin/index.js` is the only caller and
sends seven scalar fields, none of them `desk_customization`.

**Test.** `cmde-admin-settings-tc-config.test.js` (9; 5 failed before).

### 3. Any Staff Session Could Run A Table Stream (Medium)

`GET /api/streaming`, `PATCH /api/streaming/[tableId]/config`,
`POST /api/streaming/[tableId]/start`, `POST /api/streaming/[tableId]/stop`.

**Cause.** All four stopped at `guardStaff`. A dealer, brush, cashier or
security session could turn on hole-card display for a table's stream (with
the 15 minute delay the route enforces), start it and stop it.

**Fix.** All four answer owner, manager, admin, dual rate and floor
(`SUPERVISOR_ROLES`), the roles the Streaming screen is open to in the route
access map.

**Callers traced.** `pages/commander/streaming.js` only.

**Test.** `cmde-streaming-system-info-roles.test.js` (25 with fix 4; 18 failed
before).

### 4. The System Log Went To Any Staff Session (Medium)

`GET /api/system-info`.

**Cause.** `guardStaff` only, and the response carries the last 20 rows of
`commander_system_log` with every column: billing events, the weekly owner
email line with its revenue figure, settings changes.

**Fix.** Owner, manager and admin only. System Info is not in any other role's
route list.

**Callers traced.** `pages/commander/system-info.js` only. The readiness and
usage cards on that page call other routes, which were already manager only.

**Test.** Same file as fix 3.

### 5. The Multi-Room Rollup Included Rooms Where The Manager Only Deals (Medium)

`GET /api/analytics/multi-venue-rollup`.

**Cause.** The rooms in the rollup were every room where the signed-in
account had an active staff row of any role. A manager of one room who deals
or brushes at another was sent the other room's payout totals, large-cash flag
count and W-2G flag count.

**Fix.** Only staff rows with role owner, manager or admin add a room, the
rule `resolveAdminScope` already uses. Claimed rooms are unchanged.

**Test.** `cmde-multi-venue-rollup-scope.test.js` (2; 1 failed before).

### 6. A Text Message Skipped The Waitlist's Exclusion And Cap Checks (Medium)

`POST /api/webhooks/twilio/inbound`, the `JOIN <game>` command.

**Cause.** A text put the sender straight onto the waitlist. A self-excluded,
banned or suspended member joined by texting, and Max Waitlist Size did not
apply. This is the same gap CMD-B closed for squads.

**Fix.** Before the insert the route runs the two functions
`waitlist/public-join` runs: `checkPlayerSelfExclusion` (the member is found
in the game's room by the last ten digits of the sending number, since stored
numbers are rarely in the carrier's format) and `waitlistCapacity`. The reply
to an excluded player says only to see the front desk. If the member lookup
fails the join is refused with the same kind of reply rather than allowed.

**Callers traced.** Twilio only. The signature check is unchanged.

**Test.** `cmde-sms-join-checks.test.js` (7; 4 failed before).

### 7. Logo Upload And Delete Could Remove Another Room's Logo File (Medium)

`POST` and `DELETE /api/settings/logo`.

**Cause.** The previous file was removed by cutting whatever followed
`/club-logos/` out of the saved `club_logo_url`. That URL is a settings field a
manager can set to any text (the admin settings route accepts it unchecked),
so pointing it at `<other venue id>/logo-....png` made the next upload or
delete here remove the other room's file. Paths are public: they are in every
room's logo URL.

**Fix.** `ownLogoStoragePath` returns a path only when it is inside this
room's own folder and has the exact shape this route writes
(`<venue id>/logo-<digits>.<ext>`). Anything else is left alone.

**Callers traced.** `pages/commander/settings.js` (two calls).

**Test.** `cmde-logo-own-file-only.test.js` (8; 6 failed before).

### 8. The Member Seed Route Is Retired (Medium, Not Reachable In Production)

`POST /api/members/seed-member-data`.

**What it did.** For up to 100 member rows of the room it filled every empty
field with an invented value: email, phone, street address, date of birth, a
driver's licence number with state and expiry, prepaid minutes (60 to 539) and
a comp balance (0 to 150 dollars). Existing values were not overwritten.

**Was it reachable in production.** No. It returned 403 when `NODE_ENV` was
`production`, which is every Vercel deployment, preview included. It did run
for any owner or manager session under `next dev` or the test runner, against
whichever database the service key opened; the fallback URL in the file was
the production project. The pre-fix test run shows it writing (200).

**Fix.** The file is now a stub that answers 410 for every method in every
environment and imports no database client. No screen, script or test called
it.

**Not verified.** Whether any production member row holds values this route
once invented. That is a read of user rows, which this lane may not do, and
the invented values are not marked in any way.

**Test.** `cmde-seed-member-data-retired.test.js` (3; 3 failed before).

## Traced, Nothing To Change

- **Room staff cannot become platform admin.** `adminAuth.js` treats a staff
  row with role `admin` as platform admin for every room. `staff/index.js` and
  `staff/[id].js` only accept the eight room roles, `admin` not among them, so
  a room cannot create one.
- **Admin routes are not PIN-only.** All of `admin/*` except the three PIN
  routes go through `resolveAdminScope`, which needs a signed manager session;
  `leads` and `pilots` also need platform admin. The PIN routes need a verified
  bearer token and an owner or admin account, and verify the PIN in the
  database function with its lockout.
- **Internal and webhook routes verify a credential.** `billing-event` and
  `weekly-owner-report` verify an HMAC relay ticket bound to the payload;
  `login-bridge-probe` verifies a probe ticket or compares the cron secret with
  `timingSafeEqual`. Stripe uses `constructEvent` on the raw body. Both Twilio
  routes compute the HMAC and compare with `timingSafeEqual`. No secret is
  compared with `===`.
- **Staff session minting.** `staff-session/renew` takes the session from the
  body but requires its signature to be valid, the role to be owner, the age to
  be inside the renew window and the user to match a verified bearer token.
- **Streaming and display routes fetch no caller URL and store no HTML.**
  Takeover text is length-limited strings; takeover writes are manager only.
- **Reports, exports and analytics** are manager only (`guardManager`) and
  room scoped; date inputs that reach a filter string are checked with
  `isDateKey` first; search text has `% _ , ( )` removed.

## Confirmed, Not Fixed

- **One SMS number serves every room** (`webhooks/twilio/inbound`). The
  sender's room is guessed from the first 500 waitlist rows and the first 500
  member rows of all rooms, unordered. A number the system has never seen that
  texts `JOIN 1/2 NLH` is matched against up to 50 running games of all rooms
  and joins the first match. Fixing it needs a rule for which room a text is
  for (a number per room, or a room code in the text), which is a product
  decision. Medium.
- **The admin settings route does not validate its other free-form fields**
  (`bulk_time_packages`, `club_logo_url`, `house_rules`, `hard_stop_time`,
  `last_hard_stop_date`, `venue_type`). `PUT /api/settings` bounds package
  prices; this route does not. Manager only, own rooms. Not fixed because the
  readers of each field were not traced. Low to Medium.
- **`settings/logo` accepts SVG** into a public bucket. An SVG can carry
  script; it runs only if opened directly, on the storage host, not on the
  app's. Low.
- **`kiosk/tournament-register`** checks for an existing entry with `ilike` on
  the typed name without escaping `%` and `_`, so a name of `%` is told it is
  already registered. No bypass. Low.
- **`displays/index` POST** lets any staff session register a display for its
  own room with unchecked `device_type` and `display_mode` strings. Low.
- **`streaming/[tableId]/config`** lets only owner and manager turn the
  hole-card lock off, which leaves `admin` out, and tests `=== false`, so a
  value such as `0` skips the role check; the 15 minute delay is still
  enforced in that case. Low.
- **`admin/pin-verify`** carries its own copy of the platform-admin test
  instead of the one in `adminAuth.js`. Same result today. Low.

## Not Verified

- The World Hub pages that read the home game routes (fix 1) were not opened.
- `escapeCsvCell` in `exports/index` was not read, so whether exported cells
  that start with `=`, `+`, `-` or `@` are neutralised is unknown.
- What `commander_home_groups.settings` holds; `home-games/join/[code]` returns
  it to anyone who has the club code.
- The 49 `scan` files below, beyond what a scan shows.

## Tests Run

`npx vitest run` on the seven new files (64 tests, all pass; 42 failed against
the pre-fix copy), on the six CMD-D files, and on the 22 existing test files
that mention a route changed here: 35 files, 537 tests, all pass. The full
suite, the build and lint were not run (lint has no configuration for the
installed ESLint version in this checkout).

## Per-File Table

`result`: fixed (changed in this lane), good (nothing found in what was read),
noted (see Confirmed, Not Fixed or Not Verified).

| File | Read | Result |
|---|---|---|
| `members/seed-member-data.js` | line | fixed (8) |
| `staff-session/renew.js` | line | good |
| `staff-session/verify.js` | line | good |
| `internal/billing-event.js` | line | good |
| `internal/login-bridge-probe.js` | line | good |
| `internal/weekly-owner-report.js` | line | good |
| `webhooks/stripe/events.js` | line | good |
| `webhooks/twilio/status.js` | line | good |
| `webhooks/twilio/inbound.js` | line | fixed (6), noted |
| `admin/pin-setup.js` | line | good |
| `admin/pin-verify.js` | line | noted |
| `admin/pin-logout.js` | line | good |
| `admin/api-keys.js` | line | good |
| `admin/api-keys/[id].js` | line | good |
| `admin/audit-logs.js` | line | good |
| `admin/leads.js` | line | good |
| `admin/telemetry.js` | line | good |
| `admin/venues.js` | line | good |
| `admin/venues/[id]/settings.js` | line | fixed (2), noted |
| `admin/group-dashboard.js` | scan | good |
| `admin/pilots.js` | scan | good |
| `streaming/index.js` | line | fixed (3) |
| `streaming/[tableId]/config.js` | line | fixed (3), noted |
| `streaming/[tableId]/start.js` | line | fixed (3) |
| `streaming/[tableId]/stop.js` | line | fixed (3) |
| `displays/takeover.js` | line | good |
| `displays/index.js` | part (POST, lines 107 to 215) | noted |
| `displays/room-board.js` | scan | good |
| `kiosk/tournament-register.js` | part (POST, lines 134 to 262) | noted |
| `schedule/shifts.js` | part (roster output, lines 114 to 128) | good |
| `settings/logo.js` | part (DELETE and POST to the settings write) | fixed (7), noted |
| `reports/anomaly-radar.js` | scan, queries checked | good |
| `reports/audit-logs.js` | part (inputs and search, lines 40 to 97) | good |
| `reports/close-day-toke-summary.js` | scan, queries checked | good |
| `reports/daily.js` | scan, queries checked | good |
| `reports/export.js` | scan, queries checked | good |
| `reports/regulatory-audit-pack.js` | scan, queries checked | good |
| `reports/revenue.js` | scan, queries checked | good |
| `reports/staff-sla.js` | scan, queries checked | good |
| `reports/summary.js` | scan, queries checked | good |
| `reports/table-utilization.js` | part (date range and queries, lines 70 to 137) | good |
| `reports/waitlist-metrics.js` | scan, queries checked | good |
| `exports/index.js` | part (lines 78 to 215, 330 to 462) | noted |
| `exports/[id]/download.js` | part (handler, from line 43) | good |
| `exports/hendon-mob.js` | scan, queries checked | good |
| `exports/regulatory-packet.js` | part (guard and room, lines 50 to 66) | good |
| `analytics/daily.js` | part (lines 236 to 302) | good |
| `analytics/multi-venue-rollup.js` | part (lines 60 to 270) | fixed (5) |
| `analytics/players.js` | part (lines 34 to 80) | good |
| `analytics/room-intelligence.js` | scan, queries checked | good |
| `home-games/events/index.js` | part (GET) | fixed (1) |
| `home-games/events/[id].js` | part (GET) | fixed (1) |
| `home-games/groups/index.js` | part (GET) | good |
| `home-games/groups/[id].js` | part (GET) | good |
| `home-games/join/[code].js` | part (code handling, group read) | noted |
| `home-games/matchmaker.js` | part (games query, lines 203 to 236) | good |
| `home-games/[id]/posts.js` | part (membership check) | good |
| `home-games/groups/[id]/subscribe.js` | part (preferences write) | good |
| `home-games/events/[id]/rsvp.js` | scan | good |
| `home-games/events/[id]/reviews.js` | scan | good |
| `home-games/approve-rsvp.js` | scan | good |
| `home-games/groups/[id]/announcements.js` | scan | good |
| `home-games/groups/[id]/members.js` | scan | good |
| `home-games/recurring.js` | scan | good |
| `home-games/rsvps/[id].js` | scan | good |
| `system-info.js` | part (guard, queries, response) | fixed (4) |
| `activity.js` | part (search filter) | good |
| `clock-presets.js` | scan (room filter on every query) | good |
| `game-types.js` | scan (room filter on every query) | good |
| `seat-preferences.js` | part (guard, lines 39 to 60) | good |
| `announcements.js`, `arena-ledger.js`, `floor-call.js`, `floor-calls.js`, `incidents.js`, `membership-plans.js`, `my-commander-accounts.js`, `qr-scan.js`, `readiness.js`, `reputation.js`, `room-presets.js`, `shift-handoff.js`, `sync-tournament-to-club.js`, `table-assignments.js`, `table-ratings.js`, `usage.js` (16 files) | scan | good |
| `desktop-release.js`, `download.js`, `health.js`, `leads.js` (4 files) | scan (no guard, no room data matched) | good |

Not opened in this lane, by assignment: `reports/tax-packet.js`,
`analytics/room-economics.js`, `settings/kiosk-exit.js`, `home-games/discover.js`,
`home-games/groups/[id]/dm-player.js`, `broadcast.js`, `roster.js`,
`displays/[deviceId]/*`, `displays/heartbeat.js`, `displays/status.js`,
`kiosk/buy-time.js`, `kiosk/member-signup.js`, `schedule/broadcast.js`, the
root files that belong to lane CMD-C (`cashier.js`, `close-day.js`,
`open-day.js`, `time-clock.js`), the four subscription root files
(`check-access.js`, `check-subscription.js`, `create-subscription.js`,
`manage-subscription.js`), `setup-stripe-products.js`, and `settings.js`
(lines 288 to 318 and 505 to 600 were read to compare with fix 2; it was not
audited).

Every directory under `pages/api` appears in the earlier lanes' tables; no
directory was unnamed. The directories no lane has read beyond a skeleton, and
that this lane did not reach, are `ai`, `auth`, `billing`, `broadcasts`,
`checkin`, `commander`, `compliance`, `devices`, `distribution`, `floor`,
`freerolls`, `hands`, `high-hands`, `incidents`, `leaderboards`, `leagues`,
`marketplace`, `memberships`, `onboarding`, `player`, `print-jobs`, `profile`,
`public`, `responsible-gaming`, `squads`, `staff`, `tax`, `venues`. Some of
those have files read in part by lanes A, B and D; their tables say which.

## Integration Note (2026-12-10)

When lanes C, E and F were combined, two cross-lane points were settled:

- `pages/api/members/seed-member-data.js` is deleted outright instead of kept as a 410 stub. The route laws (try/catch, method check, rate limit, guarded mutation) apply to every file under `pages/api`, and a route that no longer exists answers 404 with nothing to guard. Its retirement test went with it.
- The SMS JOIN command in `pages/api/webhooks/twilio/inbound.js` now refuses when the exclusion record cannot be read (`unavailable`), the verdict lane C added to `checkPlayerSelfExclusion`. Lane E's call predated it and would have let the join through.

The pre-fix failure total for lane E's tests is 47, not 42.
