# Security Route Audit: Public, Player And Staff Routes (2026-12-10)

Branch `wip/security-cmd-d-waitlist-reports-displays-2026-12-10`, lane CMD-D,
from lane CMD-B's branch (e254144, PR #289, not merged when this was written).
Source and tests only: no migration, nothing applied to production, no deploy.
The production database was not read at all in this lane.

Every fix has a handler test that runs the real route over the in-memory
database with the real `auth.js`. Each test file was also run against a copy
of each route as it stood before this change, and the restricted cases failed
there. Nothing was run against a real database, a browser, a kiosk, a tablet
or production.

## What Was Read, Plainly

The assignment was to read every line of 202 route files (the public and
player-facing directories first, then the staff directories). That was not
achieved. This lane ran out of working room and stopped adding breadth.

| How it was read in this lane | Files |
|---|---|
| line: every statement read | 56 |
| part: only the lines named below for that file | 29 |
| not opened in this lane | 117 |

What `line` means here: the file was printed with import lines, comment lines,
log lines, lone closing brackets, the Supabase client boilerplate and the
bodies of plain 400, 404, 405 and 500 answers filtered out, and every other
statement was read. For `public/embed-feed`, `public/venue-live-snapshot`,
`waitlist/table-changes` and `waitlist/checkin` that includes the pure helper
functions.

What `part` means, per file:

- guard, request reads, table names, column lists, filters and writes only
  (a pattern search, not a read): `leaderboards/[id]/entries` (guards and role
  lines only), `squads/join/[code]`, `squads/my`,
  `responsible-gaming/check/[playerId]` (plus lines 84 to 200),
  `responsible-gaming/limits`, `ai/game-start`, `ai/wait-time/[venueId]`,
  `tables/by-number`, `tables/venue/[venueId]`, `members/search`,
  `members/hours`, `dealer/hand-count`, `games/live`, `games/[id]/balance`,
  `exports/index`, `exports/[id]/download`, `exports/regulatory-packet`,
  `analytics/multi-venue-rollup`, `notifications/[id]`,
  `notifications/mark-all-read`, `notifications/subscribe`,
  `internal/weekly-owner-report`;
- the same search plus the answer the route sends: `dealer/scan`,
  `dealer/player-scan-in`, `dealer/scan-in`, `dealer/seat` (looking only for
  whole member rows in the answer);
- `reports/tax-packet`: the handler from the guard to the first query, and
  the search above for the rest;
- `webhooks/stripe/events`: lines 1 to 110 only; `webhooks/twilio/inbound`:
  the signature lines only.

Fully finished directories (every file `line`): `waitlist` (17), `public` (2),
`print-jobs` (2), `hands` (4), `services` (4). Everything else is partly read
or unread, as the table at the end says file by file. **Not opened at all:**
`streaming` (4), `dealers` (8), `admin` (12), `staff-session` (2),
`settings/logo`, 15 of the 19 `home-games` files, 11 of the 12 `reports`
files apart from the search above, `displays/index`, `displays/room-board`,
`displays/takeover`, `kiosk/tournament-register`, `schedule/shifts`, and every
`pages/api` file outside the named directories. Three repository-wide
searches did cover the unread files: every outbound `fetch(` in the named
directories (all go to fixed addresses: Twilio, OneSignal, the QR image
service, the configured analysis service), every `commander_members` read
with `select('*')`, and a list of which guard each file calls. A guard list
is not a read; two earlier lanes found their defects on lines it does not
show, and fixes 3, 4 and 5 below were on such lines.

## Fixed

### 1. Any Staff Session Could Read The Tax Packet (High)

`GET /api/reports/tax-packet`.

**Cause.** The route stopped at `guardStaff` and the room check
(`reports/tax-packet.js:389`). A dealer, brush or security session could ask
for the W-2G and annual win/loss packet: each reportable winner by name with
gross, net and withholding amounts. Every other reports route requires a
manager; the W-2G route beside it (`/api/tax/w2g`) requires the cage and
floor roles.

**Fix.** The route answers owner, manager, admin, dual rate, floor and
cashier (`CASHIER_VIEW_ROLES`), the rule `/api/tax/w2g` already uses.

**Callers traced.** `pages/commander/reports/tax-compliance.js` (owner and
manager only) and `pages/commander/td/[tournamentId]/payouts.js` (owner,
manager, dual rate, floor). Both still work. No World Hub page calls it.

**Test.** `cmdd-tax-packet-roles.test.js` (9; 4 failed before).

### 2. Any Staff Session Could Change A Table (Medium)

`PATCH /api/tables/[id]`. Left open by CMD-B because many screens send it.

**Cause.** `handlePatch` checked the session and the room, never the role
(`tables/[id].js:145`). A dealer, cashier, brush or security session could
rename a table, change its game, stakes, seat count and mode, or mark a table
in use as available.

**Decision.** The screens that send it are `tables.js`, `open-game.js`,
`FloorTableActionSheet` (Floor) and `SeatActionDrawer` (Tables, Floor and a
single table's screen). All of those pages are open to owner, manager, dual
rate and floor only, which is exactly who holds Manage Games by default. The
waitlist desk, the kiosk and the dealer and player tablets do not send it.
So the key is `manage_games`, the rule `DELETE` on the same route and the
floor layout already use, with the per-person override from the Staff page.

**What a room will notice.** Nothing on those screens. A person whose Manage
Games was switched off on the Staff page can no longer change a table.

**Test.** `cmdd-table-patch-permission.test.js` (13; 5 failed before).

### 3. The Member Card Route Sent Identity Documents To Every Staff Session (Medium)

`GET /api/members/card`.

**Cause.** `select('*')` and the whole row in the answer
(`members/card.js:42`). CMD-A stopped the member list, detail and scan routes
sending date of birth, ID type, number, state and expiry, and home address to
brush, dealer and security sessions; this route returned the same row and was
missed.

**Fix.** The answer goes through `memberRowFor` (`memberPrivacy.js`), so
those six fields go only to owner, manager, admin, dual rate, floor and
cashier.

**Callers traced.** `pages/commander/print-station.js` only. The card it
prints uses name, member number, tier, photo and QR code.

**Test.** `cmdd-member-card-id-documents.test.js` (10; 3 failed before).

### 4. Players' Private Preference Notes Went To Any Signed-In User (Medium)

`GET /api/home-games/discover?type=players`. From CMD-A's left list.

**Cause.** The route read every column of `commander_player_preferences` and
sent each listed player's `notes`, a note the player writes for themselves
(`home-games/discover.js:252`).

**Fix.** The route reads only `player_id`, `preferred_games` and
`preferred_stakes`, and `notes` is not sent.

**Callers traced.** No Commander page calls it. The World Hub's home-games
pages read their own `/api/public/home-games/discover`; no hub file reads
`notes` from this route (searched the hub clone, read-only).

**Test.** `cmdd-discover-players-notes.test.js` (4; 2 failed before, both
from the note being present).

### 5. The Kiosk Sign-Up Wrote A Typed Email Into A Filter String (Medium)

`POST /api/kiosk/member-signup`.

**Cause.** The email a player types went into a PostgREST `or` string
(`kiosk/member-signup.js:73`). An address may contain commas, so
`x@y.co,address.like.10*` added a condition of the player's own, and
"already registered" or not was the answer: a yes/no question about another
member's row from a player-facing screen. The route's own escaping puts a
backslash before `_`, so only columns with no underscore in the name could be
asked about (address, notes, phone, email), not ID number or date of birth.

**Fix.** Phone, email and name are each their own filter parameter. Nothing
typed at the kiosk reaches a filter string.

**Callers traced.** `pages/commander/kiosk.js` only; it sends the same body.

**Test.** `cmdd-kiosk-signup-filter.test.js` (5; 3 failed before, of which
one, "an email already registered is not duplicated", failed only because the
in-memory database does not evaluate `ilike` inside `or`; it is not a
before/after for this defect). The phone duplicate check is not exercised by
the test: the in-memory `ilike` is an exact match.

### 6. Any Staff Session Could Create Or Rewrite A Leaderboard (Medium)

`POST /api/leaderboards`, `PUT` and `PATCH /api/leaderboards/[id]`.

**Cause.** Both stopped at a staff session and the room check. A dealer,
cashier, brush or security session could create a board or change its prizes,
dates, rules and status. Deleting one, and every score entry, already needed
owner or manager.

**Fix.** Both answer owner, manager, admin, dual rate and floor
(`SUPERVISOR_ROLES`): the roles the Leaderboard Builder is open to, and the
only screen that sends them. Reading is unchanged (the leaderboard TV reads
on whatever session it was opened with).

**Test.** `cmdd-league-leaderboard-write-roles.test.js` (33 with fix 7; 18
failed before).

### 7. Any Staff Session Could Create Or Rewrite A League (Medium)

`POST /api/leagues`, `PUT` and `PATCH /api/leagues/[id]`.

**Cause and fix.** As fix 6: prize pool, season and status were open to any
staff session; they now answer the roles the Leagues page is open to. A
player joining a league and the public league page are unchanged.

**Decision for 6 and 7.** No permission key covers leaderboards or leagues,
so the rule is the page's own role list. That is this lane's choice of the
narrowest rule that keeps both screens working.

## Traced, Nothing To Change

- **`ai/recommendations/[playerId]`** (CMD-A's left list). Sessions and
  waitlist history are filtered by the caller's room, and the route answers
  "no activity" before it reads preferences for a player with none in that
  room. The only preference it uses is `table_vibe`, inside one sentence.
- **Marketplace prices.** `marketplace/dealers/[id]/book` and
  `marketplace/equipment/[id]/rent` take the rate, total and deposit from the
  listing, the room from the session, and only dates, hours (1 to 12) and
  notes from the request.
- **Home games carry no price or amount** in any of the 19 files (searched),
  and the three messaging routes read here hand the caller's own id to a
  database function that checks membership.
- **Webhook signatures.** `waitlist/sms-reply` and `webhooks/twilio/inbound`
  verify the Twilio signature in constant time and refuse when the token is
  not configured. The address they sign is built from the request's host
  header, which gives nothing without the token.
- **Waitlist reads.** The public list sends a hashed key and first name plus
  last initial; self-actions and check-in need the signed link token.
- **`public/*`** send counts and game descriptions, no player.

## Confirmed, Not Fixed

- **`tournaments/[id]/register`** posts a fixed-text story to
  `social_stories` as whichever `player_id` staff sent. CMD-C owns the file.
- **Waitlist staff writes have no role rule** (`waitlist/index` POST,
  `waitlist/call`, `waitlist/seat`, `waitlist/[id]/call`, `waitlist/[id]/seat`,
  `waitlist/[id]/pass`, `waitlist/reorder`, `waitlist/table-changes`), while
  `PATCH` and `DELETE /api/waitlist/[id]` require the waitlist desk roles.
  The kiosk, Open Game, a table's screen and the seat drawer send several of
  them, so one rule needs each screen mapped first. Medium.
- **`POST /api/waitlist/[id]/call` texts free text.** `message` from the
  request replaces the seat-ready wording and goes to the player's phone from
  any staff session; `notifications/send` needs Send Notifications. Medium.
- **`waitlist/public-join` takes the name and phone from the request.** A
  signed-in player can put any phone number on a list (it is texted when
  called, and a member row is created with it). Low.
- **`waitlist/checkin` accepts a guessable floor code**
  (`waitlist/checkin.js:102`, the room number in a fixed phrase) and its
  signing secret falls back to a constant when the environment value is
  missing (`waitlist/checkin.js:68`). Check-in only marks the caller's own
  entry (the signed link token is still required), so what is lost is the
  proof of being in the room. Not changed: printed codes in rooms may be the
  old form. Low.
- **`GET /api/waitlist/[id]`** sends the full player name to anyone holding
  the entry id, no token. Low (the id is a UUID and the public list no longer
  gives it out).
- **`POST /api/services/request` has an unauthenticated path.** A request
  with `source: 'table_tablet'`, a room and a table number needs no session
  and no device credential, so anyone can send floor, chip or cash-out calls
  to any room's tables, slowed only by a per-instance limit of 6 a minute per
  address. The player tablet pages send exactly this with no credential, so
  closing it needs those pages to send the paired device credential first.
  Medium.
- **`hands/sessions`** lists the last closed games of every room to any
  signed-in player as "their" sessions (no participation filter). Room name,
  game and date only. Low.
- **Unbounded page sizes**: `hands/game/[gameId]` and `services/my` take
  `limit` from the request with no ceiling. Low.
- **`print-jobs`**: any staff role can queue receipts of any type (payout
  included) with any content, and read every queued payload. Low.
- **`leagues/[id]` GET** is public and sends every column, the organizer's
  account id included. Low.
- **`responsible-gaming/check/[playerId]`** answers any staff session for any
  player id, member of the room or not, and its spend totals are read across
  all rooms. Looks intended (limits follow the player); needs a product rule.
- **Unconfirmed, seen in a search only:** `members/seed-member-data` appears
  to write generated dates of birth and ID numbers into member rows that lack
  them (manager only). Not read.

## Verified

Run on the final tree: the six `cmdd-*` files (74 tests, all passing);
together with the 18 existing test files that name a changed file or
`roleGuard` / `memberPrivacy` and every `*.law.test.js`: 85 files, 1,058
tests, all passing; `eslint --config eslint.undef.config.mjs` over all of
`pages/api`, the two library files and the new tests; `npm run test:auth`
(39 pass); `npm run test:security-floor` (12 pass). Against copies of the
nine routes as they stood before this change: 35 of the 74 failed (34
restricted cases plus the one harness case named under fix 5).

Not run: the full vitest suite, `next build`, the vendor sync check (vendor/
not touched), Playwright, anything against a real database or browser. CI
runs the full suite on the pull request.

## Deploy Notes

No migration, no new environment variable, no World Hub change needed. This
branch is based on CMD-B's branch (PR #289), so it carries that lane's commit
and its one ordering point (the hub squad page should send its token first).

## Coverage Table

Every `pages/api` file outside lane CMD-C's directories. Read: `line`, `part`
or `-` (not opened in this lane), as defined above. Verdict: `fixed` (changed
here), `noted` (listed above), `good` (nothing found in what was read),
`unread` (not opened here; see the two earlier changelogs for what, if
anything, those lanes read).

| Route file | Read | Verdict |
|---|---|---|
| `activity.js` | - | unread |
| `admin/api-keys.js` | - | unread |
| `admin/api-keys/[id].js` | - | unread |
| `admin/audit-logs.js` | - | unread |
| `admin/group-dashboard.js` | - | unread |
| `admin/leads.js` | - | unread |
| `admin/pilots.js` | - | unread |
| `admin/pin-logout.js` | - | unread |
| `admin/pin-setup.js` | - | unread |
| `admin/pin-verify.js` | - | unread |
| `admin/telemetry.js` | - | unread |
| `admin/venues.js` | - | unread |
| `admin/venues/[id]/settings.js` | - | unread |
| `ai/churn-prediction.js` | - | unread |
| `ai/game-start.js` | part | good |
| `ai/recommendations/[playerId].js` | line | good |
| `ai/table-balance/[venueId].js` | - | unread |
| `ai/wait-time/[venueId].js` | part | good |
| `analytics/daily.js` | - | unread |
| `analytics/multi-venue-rollup.js` | part | good |
| `analytics/players.js` | - | unread |
| `analytics/room-economics.js` | - | unread |
| `analytics/room-intelligence.js` | - | unread |
| `announcements.js` | - | unread |
| `arena-ledger.js` | - | unread |
| `auth/sso-exchange.js` | - | unread |
| `billing/index.js` | - | unread |
| `broadcasts/fill-table.js` | - | unread |
| `broadcasts/weekly-recap.js` | - | unread |
| `check-access.js` | - | unread |
| `check-subscription.js` | - | unread |
| `checkin/self.js` | - | unread |
| `clock-presets.js` | - | unread |
| `commander/verify-sms.js` | - | unread |
| `compliance/self-exclusion.js` | - | unread |
| `create-subscription.js` | - | unread |
| `dealer/current.js` | - | unread |
| `dealer/device-token.js` | - | unread |
| `dealer/hand-count.js` | part | good |
| `dealer/player-scan-in.js` | part | good |
| `dealer/player-unseat.js` | - | unread |
| `dealer/scan-in.js` | part | good |
| `dealer/scan.js` | part | good |
| `dealer/seat-change.js` | - | unread |
| `dealer/seat.js` | part | good |
| `dealer/session-action.js` | - | unread |
| `dealer/sessions-batch.js` | - | unread |
| `dealer/sessions/[id]/add-time.js` | - | unread |
| `dealer/sessions/[id]/end.js` | - | unread |
| `dealer/sessions/index.js` | - | unread |
| `dealer/tablet-data.js` | - | unread |
| `dealers/[id].js` | - | unread |
| `dealers/fairness.js` | - | unread |
| `dealers/index.js` | - | unread |
| `dealers/push-string.js` | - | unread |
| `dealers/rotation.js` | - | unread |
| `dealers/rotations.js` | - | unread |
| `dealers/schedule.js` | - | unread |
| `dealers/toke-pool.js` | - | unread |
| `desktop-release.js` | - | unread |
| `devices/revoke.js` | - | unread |
| `displays/[deviceId]/config.js` | line | good |
| `displays/[deviceId]/content.js` | line | noted |
| `displays/[deviceId]/heartbeat.js` | line | good |
| `displays/heartbeat.js` | line | good |
| `displays/index.js` | - | unread |
| `displays/room-board.js` | - | unread |
| `displays/status.js` | line | good |
| `displays/takeover.js` | - | unread |
| `distribution/health.js` | - | unread |
| `distribution/sync.js` | - | unread |
| `download.js` | - | unread |
| `exports/[id]/download.js` | part | good |
| `exports/hendon-mob.js` | - | unread |
| `exports/index.js` | part | good |
| `exports/regulatory-packet.js` | part | good |
| `floor-call.js` | - | unread |
| `floor-calls.js` | - | unread |
| `floor/requests.js` | - | unread |
| `floor/shift-handover.js` | - | unread |
| `freerolls/[id]/qualifications.js` | - | unread |
| `freerolls/index.js` | - | unread |
| `game-types.js` | - | unread |
| `games/[id].js` | - | unread |
| `games/[id]/balance.js` | part | good |
| `games/[id]/break.js` | - | unread |
| `games/[id]/must-move-decline.js` | - | unread |
| `games/[id]/must-move.js` | - | unread |
| `games/index.js` | - | unread |
| `games/interest-trigger.js` | - | unread |
| `games/launch-interest.js` | - | unread |
| `games/live.js` | part | good |
| `games/must-move-status.js` | - | unread |
| `games/venue/[venueId].js` | - | unread |
| `hands/[handId]/analyze.js` | line | good |
| `hands/[handId]/index.js` | line | good |
| `hands/game/[gameId].js` | line | noted |
| `hands/sessions.js` | line | noted |
| `health.js` | - | unread |
| `high-hands/[id].js` | - | unread |
| `high-hands/index.js` | - | unread |
| `home-games/[id]/posts.js` | - | unread |
| `home-games/approve-rsvp.js` | - | unread |
| `home-games/discover.js` | line | fixed |
| `home-games/events/[id].js` | - | unread |
| `home-games/events/[id]/reviews.js` | - | unread |
| `home-games/events/[id]/rsvp.js` | - | unread |
| `home-games/events/index.js` | - | unread |
| `home-games/groups/[id].js` | - | unread |
| `home-games/groups/[id]/announcements.js` | - | unread |
| `home-games/groups/[id]/broadcast.js` | line | good |
| `home-games/groups/[id]/dm-player.js` | line | good |
| `home-games/groups/[id]/members.js` | - | unread |
| `home-games/groups/[id]/roster.js` | line | good |
| `home-games/groups/[id]/subscribe.js` | - | unread |
| `home-games/groups/index.js` | - | unread |
| `home-games/join/[code].js` | - | unread |
| `home-games/matchmaker.js` | - | unread |
| `home-games/recurring.js` | - | unread |
| `home-games/rsvps/[id].js` | - | unread |
| `incidents.js` | - | unread |
| `incidents/[id].js` | - | unread |
| `incidents/[id]/resolve.js` | - | unread |
| `internal/billing-event.js` | - | unread |
| `internal/login-bridge-probe.js` | - | unread |
| `internal/weekly-owner-report.js` | part | good |
| `kiosk/buy-time.js` | - | unread |
| `kiosk/member-signup.js` | line | fixed |
| `kiosk/tournament-register.js` | - | unread |
| `leaderboards/[id].js` | line | fixed |
| `leaderboards/[id]/entries.js` | part | good |
| `leaderboards/active.js` | line | good |
| `leaderboards/index.js` | line | fixed |
| `leads.js` | - | unread |
| `leagues/[id]/index.js` | line | fixed |
| `leagues/[id]/join.js` | line | good |
| `leagues/[id]/standings.js` | line | good |
| `leagues/active.js` | line | good |
| `leagues/index.js` | line | fixed |
| `leagues/my.js` | - | unread |
| `manage-subscription.js` | - | unread |
| `marketplace/dealers.js` | - | unread |
| `marketplace/dealers/[id]/book.js` | line | good |
| `marketplace/equipment.js` | - | unread |
| `marketplace/equipment/[id]/rent.js` | line | good |
| `members/[id].js` | - | unread |
| `members/card.js` | line | fixed |
| `members/checkin.js` | - | unread |
| `members/hours.js` | part | good |
| `members/import.js` | - | unread |
| `members/index.js` | - | unread |
| `members/loyalty-sync.js` | - | unread |
| `members/scan.js` | - | unread |
| `members/search.js` | part | good |
| `members/seed-member-data.js` | - | unread |
| `membership-plans.js` | - | unread |
| `memberships/auto-renew.js` | - | unread |
| `my-commander-accounts.js` | - | unread |
| `notifications/[id].js` | part | good |
| `notifications/[id]/read.js` | - | unread |
| `notifications/eod-digest.js` | - | unread |
| `notifications/mark-all-read.js` | part | good |
| `notifications/my.js` | - | unread |
| `notifications/push-subscribe.js` | - | unread |
| `notifications/send.js` | - | unread |
| `notifications/subscribe.js` | part | good |
| `notifications/test-push.js` | - | unread |
| `onboarding/request.js` | - | unread |
| `player/table-concierge.js` | - | unread |
| `print-jobs/[id].js` | line | good |
| `print-jobs/index.js` | line | noted |
| `profile/index.js` | - | unread |
| `profile/stats.js` | - | unread |
| `public/embed-feed.js` | line | good |
| `public/venue-live-snapshot.js` | line | good |
| `qr-scan.js` | - | unread |
| `readiness.js` | - | unread |
| `reports/anomaly-radar.js` | - | unread |
| `reports/audit-logs.js` | - | unread |
| `reports/close-day-toke-summary.js` | - | unread |
| `reports/daily.js` | - | unread |
| `reports/export.js` | - | unread |
| `reports/regulatory-audit-pack.js` | - | unread |
| `reports/revenue.js` | - | unread |
| `reports/staff-sla.js` | - | unread |
| `reports/summary.js` | - | unread |
| `reports/table-utilization.js` | - | unread |
| `reports/tax-packet.js` | part | fixed |
| `reports/waitlist-metrics.js` | - | unread |
| `reputation.js` | - | unread |
| `responsible-gaming/check/[playerId].js` | part | noted |
| `responsible-gaming/coalition-alerts.js` | - | unread |
| `responsible-gaming/exclusion.js` | - | unread |
| `responsible-gaming/limits.js` | part | good |
| `room-presets.js` | - | unread |
| `schedule/broadcast.js` | line | good |
| `schedule/shifts.js` | - | unread |
| `seat-preferences.js` | - | unread |
| `services/[id].js` | line | good |
| `services/index.js` | line | good |
| `services/my.js` | line | noted |
| `services/request.js` | line | noted |
| `settings.js` | - | unread |
| `settings/kiosk-exit.js` | - | unread |
| `settings/logo.js` | - | unread |
| `setup-stripe-products.js` | - | unread |
| `shift-handoff.js` | - | unread |
| `squads/[id]/decline.js` | - | unread |
| `squads/[id]/index.js` | - | unread |
| `squads/[id]/join.js` | - | unread |
| `squads/[id]/leave.js` | - | unread |
| `squads/[id]/members/[memberId].js` | - | unread |
| `squads/[id]/submit.js` | - | unread |
| `squads/index.js` | - | unread |
| `squads/join/[code].js` | part | good |
| `squads/my.js` | part | good |
| `staff-session/renew.js` | - | unread |
| `staff-session/verify.js` | - | unread |
| `staff/[id].js` | - | unread |
| `staff/generate-claim.js` | - | unread |
| `staff/index.js` | - | unread |
| `staff/venue/[venueId].js` | - | unread |
| `staff/verify-pin.js` | - | unread |
| `streaming/[tableId]/config.js` | - | unread |
| `streaming/[tableId]/start.js` | - | unread |
| `streaming/[tableId]/stop.js` | - | unread |
| `streaming/index.js` | - | unread |
| `sync-tournament-to-club.js` | - | unread |
| `system-info.js` | - | unread |
| `table-assignments.js` | - | unread |
| `table-ratings.js` | - | unread |
| `tables/[id].js` | line | fixed |
| `tables/balance-advisor.js` | - | unread |
| `tables/by-number.js` | part | good |
| `tables/dealer-scan.js` | - | unread |
| `tables/demand-advisor.js` | - | unread |
| `tables/house-rules.js` | - | unread |
| `tables/index.js` | - | unread |
| `tables/private-booking.js` | - | unread |
| `tables/provision-tables.js` | - | unread |
| `tables/tags.js` | - | unread |
| `tables/venue/[venueId].js` | part | good |
| `tax/w2g.js` | - | unread |
| `usage.js` | - | unread |
| `venues/[id].js` | line | good |
| `venues/[id]/analytics.js` | - | unread |
| `venues/[id]/follow.js` | - | unread |
| `venues/[id]/photos.js` | - | unread |
| `venues/[id]/posts.js` | - | unread |
| `venues/[id]/posts/[postId].js` | line | good |
| `venues/[id]/reviews.js` | - | unread |
| `venues/index.js` | line | good |
| `waitlist/[id].js` | line | noted |
| `waitlist/[id]/call.js` | line | noted |
| `waitlist/[id]/pass.js` | line | noted |
| `waitlist/[id]/seat.js` | line | noted |
| `waitlist/[id]/self-action.js` | line | good |
| `waitlist/arrive.js` | line | good |
| `waitlist/audit-trail.js` | line | good |
| `waitlist/call.js` | line | noted |
| `waitlist/checkin.js` | line | noted |
| `waitlist/index.js` | line | noted |
| `waitlist/my.js` | line | good |
| `waitlist/public-join.js` | line | noted |
| `waitlist/reorder.js` | line | noted |
| `waitlist/seat.js` | line | noted |
| `waitlist/sms-reply.js` | line | good |
| `waitlist/table-changes.js` | line | noted |
| `waitlist/venue/[venueId].js` | line | good |
| `webhooks/stripe/events.js` | part | good |
| `webhooks/twilio/inbound.js` | part | good |
| `webhooks/twilio/status.js` | - | unread |
