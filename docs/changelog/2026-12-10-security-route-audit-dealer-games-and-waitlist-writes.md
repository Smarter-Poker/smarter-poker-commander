# Security Route Audit: Dealer, Games, Tables And The Waitlist Writes (2026-12-10)

Branch `wip/security-cmd-f-dealer-games-waitlist-writes-2026-12-10`, lane CMD-F,
from lane CMD-D's branch (70db5e2, which carries CMD-A, CMD-B and CMD-D).
Source and tests only: no migration, nothing applied to production, no deploy.
The production database was read three times, catalog only
(`information_schema.columns` for eleven tables and the argument lists of
`fn_rate_limit_hit` and `fn_rate_limit_blocked`). No user rows were read.

Every fix has a handler test that runs the real route over the in-memory
database with the real `auth.js`. Each test file was also run against copies of
the routes as they stood before this change (kept beside the routes during the
work, never committed), and the restricted cases failed there. Nothing was run
against a real database, a browser, a tablet, a kiosk or production.

## What Was Read, Plainly

The assignment had two parts: read every line of 56 route files (dealer,
dealers, games, and the named remainder of tables, members and notifications),
then fix eight items CMD-D had confirmed and left.

| How it was read in this lane | Files |
|---|---|
| line: every statement read | 52 |
| part: see the list below | 4 |
| not opened | 0 |

What `line` means here: the file was printed with blank lines, comment lines,
import lines, log lines, lone closing brackets, the service client boilerplate,
the rate-limit and cache-header lines and the bodies of plain error answers
removed, and every other statement was read. Long lines were cut at between
105 and 190 characters depending on the batch, so the tail of some long
statements (mostly column lists and long message strings) was not seen.

The four `part` files, all in `dealers`:

- `dealers/toke-pool`: lines 380 to 928 (time clock and rotation loaders, the
  date window, the GET and POST handlers). Lines 1 to 379 (the distribution
  arithmetic and the payroll CSV builders) were not read.
- `dealers/rotations`: the POST dispatcher and every single-dealer action
  (lines 498 to 754) read as `line`. For the GET handler and the body of the
  whole-string push (lines 53 to 497) only the guard, request, table and filter
  lines were read.
- `dealers/push-string` and `dealers/fairness`: the POST handlers read as
  `line`. For the GET handlers and the helper functions above them only the
  guard, request, table and filter lines were read.

The eight inherited items needed the waitlist, services, hands and print-jobs
routes. Those are CMD-D's files; this lane read the handlers it changed and
`public-join`, `print-jobs/index`, `print-jobs/[id]`, `hands/sessions`,
`hands/game/[gameId]`, `services/my` and `services/request` in full.

## Fixed: The Eight Inherited Items

### 1. Waitlist Staff Writes Had No Role Rule (Medium)

`POST /api/waitlist`, `/waitlist/call`, `/waitlist/seat`, `/waitlist/[id]/call`,
`/waitlist/[id]/seat`, `/waitlist/[id]/pass`, `/waitlist/reorder`,
`POST /waitlist/table-changes`.

**Cause.** Each stopped at a staff session, so a dealer, cashier or security
session could add, call, seat, pass and reorder, while `PATCH` and `DELETE
/api/waitlist/[id]` already needed the desk roles.

**Senders mapped.**

| Route | Screens that send it | Rule now |
|---|---|---|
| `POST /waitlist` | waitlist desk, kiosk, seat drawer (Tables, a table's screen) | Manage Waitlist or Manage Games |
| `/waitlist/seat` | waitlist desk, seat drawer | Manage Waitlist or Manage Games |
| `/waitlist/[id]/call` | waitlist desk, Open Game | Manage Waitlist or Manage Games |
| `POST /waitlist/table-changes` | board on the desk, seat drawer | Manage Waitlist or Manage Games |
| `/waitlist/call`, `/waitlist/[id]/seat` | no page (two modals nothing mounts) | same as their twins above |
| `/waitlist/[id]/pass`, `/waitlist/reorder` | waitlist desk only | Manage Waitlist |

The kiosk has no credential of its own; it runs on the staff session of
whoever opened it, and the kiosk page is open to owner, manager, dual rate,
floor and brush, all of whom hold Manage Waitlist by default. Dealer and
player tablets send none of these routes.

**Fix.** `hasAnyPermission` / `denyUnlessAnyPermission` in `roleGuard.js`: the
staff page rule the screens obey (role default merged with the person's
overrides). Reading the list and the board is unchanged.

**What a room will notice.** Nothing by default. A person whose Manage
Waitlist was switched off on the Staff page can no longer pass or reorder, and
can add, call and seat only while they still hold Manage Games.

**Test.** `cmdf-waitlist-write-permissions.test.js` (98 with item 2; 37 failed
before).

### 2. A Call Could Text Any Wording To The Player (Medium)

`POST /api/waitlist/[id]/call`.

**Cause.** `message` from the request replaced the seat-ready wording and was
texted and pushed to the player from any staff session
(`waitlist/[id]/call.js:136`, `:230`).

**Fix.** A custom message needs Send Notifications, the rule
`/notifications/send` uses, and must be text of 320 characters or fewer. The
standard wording needs only the call itself.

**Callers traced.** The desk sends `{ notify_sms, notify_push }`, Open Game
sends `{ table_number }`. No screen sends `message`.

### 3. Anyone Could Send Floor Calls To Any Room (Medium)

`POST /api/services/request`.

**Cause.** `source: 'table_tablet'` plus a room and table number needed no
session and no credential (`services/request.js:64`), slowed only by a
per-instance counter of 6 a minute per address.

**Fix.**

- A paired tablet sends its floor device credential. The route verifies it
  (a forged, expired or unpaired credential is 401, never treated as an
  unpaired tablet) and takes the room and table from the credential; a body
  naming another room or table is 403.
- Both tablet pages (`tablet/[tableNumber].js`, `player/[tableNumber].js`) now
  send it through `deviceCredentialFetch`. If the room has unpaired the tablet
  since, the stored credential is dropped and the call is sent once more as an
  unpaired tablet.
- **Why the credential is not simply required.** A tablet holds one only after
  a staff member pairs it (a staff PIN on the tablet, or opening it from a
  signed-in browser). Pairing shipped on 2026-12-08 and nothing forces it, so
  an unpaired tablet has no credential to send. Requiring it would switch off
  floor, chip and food calls on every tablet not yet paired.
- So an unpaired tablet keeps working on a budget counted in Postgres
  (`fn_rate_limit_hit`): 12 calls per 10 minutes per table and 90 per room,
  then a 10 minute lockout. A budget that cannot be read refuses the call
  (503). A paired tablet is outside the budget, so pairing is the remedy for a
  table that has been flooded.
- From any tablet, paired or not: cash-out calls are refused (no tablet page
  sends them; the dealer tablet and the player's own app still do), and only a
  note of up to 300 characters and the payment choice are stored. A table that
  does not exist in the room is still 404.

**Callers traced.** The two tablet pages (updated). The dealer tablet and
Table Tablets send it on a staff session, the World Hub services page on the
player's token: all unchanged.

**What a room will notice.** Nothing, unless one unpaired table sends more
than 12 calls in 10 minutes; it is then told a staff member can pair the
tablet to lift the limit.

**Test.** `cmdf-service-request-tablet.test.js` (15; 10 failed before, of which
two are "allowed" cases that could not pass before because the old route did
not read the credential). `wave4-kiosk-tablets.test.js` pinned the old path
with no limiter; its mock now answers the limiter.

### 4. A Signed-In Player Could List Any Phone Number (Low)

`POST /api/waitlist/public-join`.

**Cause.** `player_phone` from the request went onto the entry (texted when
called) and onto an auto-created member row.

**Fix.** The phone is never taken from the request. It is the account phone
when `profiles.phone_verified` is true, else the phone the sign-in itself
confirmed, else none. The self-exclusion check still reads the account's
number, verified or not. A typed name is kept (the check-in page sends the
member's first name) but bounded to 60 characters with control characters
removed.

**Callers traced.** World Hub `hub/commander/waitlist/[venueId].js` (two
calls), `hub/commander/venue/[id].js`, `ClubWaitlistModal.jsx`: none sends a
name or phone. Commander `check-in/[code].js` sends `player_name` only.

**What a player will notice.** A player whose account phone was never verified
is no longer texted when called; push and in-app notices still reach them.

### 5. The Entry Route Sent The Full Name To Anyone Holding The Id (Low)

`GET /api/waitlist/[id]`.

**Fix.** Room staff and the entry's own account get the full row as before.
The holder of the entry's link gets the full name: the status page now sends
its link key as `x-waitlist-key`, the capability it already holds. Anyone else
gets `publicAlias` ("First L.").

### 6. Hand History Listed Every Room's Games (Low)

`GET /api/hands/sessions`, plus two unbounded page sizes.

**Fix.** The list is the closed games the caller held a seat in
(`commander_seats.player_id`), the rule `/hands/game/[gameId]` applies before
it shows hands. `hands/game/[gameId]` and `services/my` cap `limit` at 100.

**Not as asked, and why.** "Or their own room" does not apply: the route is
player-only (a bearer token, no staff session). Also, `commander_hand_history`
has no `player_seat_map` column in production (catalog read), so the seat row
is the only participation record there is.

Items 4 to 6 and 8: `cmdf-player-waitlist-and-hands.test.js` (24; 14 failed
before, one of them an "allowed" case that failed only because the old list
returned every room's game).

### 7. Any Staff Session Could Queue And Read Print Jobs (Low)

`/api/print-jobs`, `/api/print-jobs/[id]`.

**Fix.** Reading the queue or a job, and claim, printed, void, requeue and
reprint, answer the Print Station roles (owner, manager, admin, dual rate,
floor, brush). Queueing answers the Tournament Director roles that send it
(owner, manager, admin, dual rate, floor); the cashier may queue payout
receipts only, which is what TD Results sends.

**Test.** `cmdf-print-queue-roles.test.js` (27; 16 failed before).

### 8. The Floor Code Was Signed With A Constant When The Secret Was Missing (Low)

`POST /api/waitlist/checkin`.

**Fix.** With no `SUPABASE_JWT_SECRET` nothing is signed
(`generateVenueFloorQrToken` returns null) and a signed code presented for
checking is answered 503 `FLOOR_CODE_UNAVAILABLE`. The printed code format and
a room's configured code are unchanged. `wave-t-social-ops-compliance.law.test.js`
exercised the constant; it now sets a secret.

## Fixed: Found While Reading

All in `cmdf-floor-write-roles.test.js` (130; 68 failed before).

### 9. Game Writes With No Role Rule (Medium)

`POST /api/games`, `PATCH` and `DELETE /api/games/[id]` and
`/games/launch-interest` need a supervisor role. Their siblings did not:

| Route | What any staff session could do | Rule now |
|---|---|---|
| `POST /games/interest-trigger` | open a game, call the list, push to players | supervisor roles |
| `POST /games/[id]/break` | move every player off a table | supervisor roles |
| `POST`, `DELETE /games/[id]/must-move` | link and unlink must-move tables | supervisor roles |
| `POST /games/[id]/must-move-decline` | empty a seat (`cash_out`) | supervisor roles |
| `POST /games/must-move-status` `promote_main` | swap main and feeder | supervisor roles |
| `POST /games/must-move-status` (move a player) | move a seated player | Manage Waitlist or Manage Games |

Senders: Open Game, Tables, Floor and Must Move (owner, manager, dual rate,
floor); the waitlist desk also moves a must-move player, hence the last row.

### 10. Table Writes With No Role Rule (Medium)

| Route | Sender | Rule now |
|---|---|---|
| `PATCH`, `POST /tables/tags` | tag drawer on Tables and the waitlist desk | Manage Games or Manage Waitlist |
| `POST /tables/private-booking` | booking sheet on Tables | Manage Games |
| `POST /tables/provision-tables` | no page | Manage Games; `count` must be a whole number |

A private booking reserves the table and records a deposit as held; releasing
or cancelling marks it available. CMD-D gave `PATCH /api/tables/[id]` the same
key for the same change of status.

### 11. Whole-Room Dealer Moves With No Role Rule (Medium)

`POST /dealers/push-string`, `POST /dealers/fairness` (`apply_push`),
`POST /dealers/rotations` (`push_string`) and `POST /dealers/rotation` now need
a supervisor role. The first three are sent only from Dealer Rotation and
Dealers; nothing sends the fourth, which recorded a rotation row for any
dealer or typed name (the toke pool counts those rows as downs). The
single-dealer actions of `/dealers/rotations` (push, break, return, clock off)
are sent by dealer tablets and are unchanged, as is the fairness preview.

### 12. Notifications (Medium and Low)

- `DELETE /api/notifications/[id]`: any staff session of the room could delete
  any notification, the record of texts to players included. Staff now need
  Send Notifications (the Notifications page). A player deleting their own is
  unchanged.
- `PATCH /api/notifications/[id]/read`: marked a player's notification read for
  them, which `PATCH /api/notifications/[id]` refuses. Same rule here now.
- `POST /api/notifications/test-push`: any staff session could push its own
  title and text to every subscribed device of the room, or have the server
  send to an address of its choosing. Owner and manager only now; the button
  is on System Info and sends an empty body.

### 13. Added Minutes Had No Ceiling (Low)

`POST /api/dealer/sessions/[id]/add-time` took any positive value. It now takes
a whole number from 1 to 720, the rule `/dealer/session-action` `add_time`
already applies.

### 14. The Public Live Games Feed Sent A Staff Row Id (Low)

`GET /api/games/live` is public and sent every column of the game.
`dealer_staff_id` is no longer sent; no hub page reads it.

## Traced, Nothing To Change

- **Dealer tablet routes** (`dealer/seat`, `scan`, `scan-in`, `player-scan-in`,
  `player-unseat`, `seat-change`, `session-action`, `hand-count`,
  `sessions/*`): every one takes the room from the session or refuses a
  mismatch, and looks members and tables up inside that room.
- **`dealer/tablet-data`, `dealer/current`, `tables/dealer-scan`**: the
  2026-12-08 credential rules hold on every branch.
- **`dealers/index`, `dealers/[id]`** writes are manager only;
  **`dealers/schedule`** POST is role-limited; **`dealers/toke-pool`** POST is
  manager only.
- **`members/import`** and **`notifications/eod-digest`** are manager only.
- **`members/search`**: the typed term has commas, brackets and dots removed
  before it reaches the `or` filter, so it cannot add a condition.
- **`notifications/my`, `mark-all-read`, `subscribe`**: scoped to the caller's
  room or account.

## Confirmed, Not Fixed

- **Toke downs are counted from rotation rows a dealer session can create.**
  `dealers/toke-pool` counts `commander_dealer_rotations` rows per dealer;
  `POST /dealers/rotations` (push) and `dealer/scan-in` create them from a
  dealer tablet, which is how the floor works. A manager finalizes and can
  override each count. Needs a product rule. Medium.
- **`GET /dealers/toke-pool` answers any staff session** with saved runs
  (each dealer's amounts and hours). The Time Clock page, open to every role,
  shows the button to everyone, so the route matches the screen. Product
  decision.
- **Dealer tablet routes answer any staff role**, cashier and security
  included; no permission key covers the dealer tablet. `dealer/scan-in`
  starts a rotation for any employee whose card code or member number is
  entered. Low.
- **`session-action` `tournament_chip_update`** sets any entry's chips from
  any staff session (CMD-B listed the sibling tournament route).
- **Push endpoints are stored as given.** `notifications/push-subscribe` and
  `notifications/subscribe` accept any `https` address, and the server later
  posts to it. No list of known push services is applied. Low.
- **`tables/house-rules` POST** has no role rule; the dealer tablet sends it,
  so any rule must admit dealers.
- **`members/loyalty-sync` POST** stores `online_points` (up to 10,000,000) in
  an audit row from any staff session, and its answer includes the member's
  card code. It changes a displayed tier only. Low.
- **`members/search`** sends phone, email, comp balance and the exclusion
  reason to every staff role. Low.
- **`notifications/my`** shows a staff session every notification of the room,
  player-addressed texts included. Low.
- **Several routes rewrite the whole `desk_customization` document**
  (`dealer/seat-change`, `waitlist/table-changes`, `tables/house-rules`,
  `tables/private-booking`, `notifications/push-subscribe`), the document that
  also holds the device credential version. Two saves at once can lose one
  (listed on 2026-12-08).
- **Hand history depends on `commander_seats` rows surviving the game.** If a
  room's seats are cleared when a game closes, both hand routes show a player
  nothing. Not verified (user rows).
- **Still open from CMD-D's list and not in this lane's scope:**
  `leagues/[id]` GET columns, `responsible-gaming/check/[playerId]`,
  `members/seed-member-data`, `tournaments/[id]/register`.

## Verified

Run on the final tree: the five `cmdf-*` files (294 tests, all passing);
together with every existing test file that names a `pages/api` route,
`roleGuard`, `deviceCredential` or a changed page, and every `*.law.test.js`:
183 files, 2,363 tests, all passing (the `login-bridge-probe` lines that run
prints are that test's own fixtures); `eslint --config eslint.undef.config.mjs`
over all of `pages/api`, the changed library and page files and the new tests;
`npm run test:auth` (39 pass); `npm run test:security-floor` (12 pass);
`scripts/check-vendor-upstream-sync.mjs` (exit 0; `vendor/` not touched).
Against the routes as they stood before: 145 of the 294 failed.

Not run: the full vitest suite, `next build`, Playwright, anything against a
real database, a browser, a tablet or a kiosk. CI runs the full suite on the
pull request.

## Deploy Notes

No migration and no new environment variable. `fn_rate_limit_hit` with
`p_identifier_type` is already live (catalog read). `SUPABASE_JWT_SECRET` must
be present on the Commander project for signed floor codes to work; the
login-bridge probe already depends on it. No World Hub change is needed. This
branch carries the commits of CMD-B and CMD-D, and with them CMD-B's one
ordering point (the hub squad page should send its token first).

## Per-File Table

Read: `line` or `part` as defined above. Verdict: `fixed` (changed here),
`noted` (listed above), `good` (nothing found in what was read).

| Route file | Read | Verdict |
|---|---|---|
| `dealer/current.js` | line | good |
| `dealer/device-token.js` | line | good |
| `dealer/hand-count.js` | line | good |
| `dealer/player-scan-in.js` | line | good |
| `dealer/player-unseat.js` | line | good |
| `dealer/scan-in.js` | line | noted |
| `dealer/scan.js` | line | good |
| `dealer/seat-change.js` | line | noted |
| `dealer/seat.js` | line | good |
| `dealer/session-action.js` | line | noted |
| `dealer/sessions-batch.js` | line | good |
| `dealer/sessions/[id]/add-time.js` | line | fixed |
| `dealer/sessions/[id]/end.js` | line | good |
| `dealer/sessions/index.js` | line | good |
| `dealer/tablet-data.js` | line | good |
| `dealers/[id].js` | line | good |
| `dealers/fairness.js` | part | fixed |
| `dealers/index.js` | line | good |
| `dealers/push-string.js` | part | fixed |
| `dealers/rotation.js` | line | fixed |
| `dealers/rotations.js` | part | fixed |
| `dealers/schedule.js` | line | good |
| `dealers/toke-pool.js` | part | noted |
| `games/[id].js` | line | good |
| `games/[id]/balance.js` | line | good |
| `games/[id]/break.js` | line | fixed |
| `games/[id]/must-move-decline.js` | line | fixed |
| `games/[id]/must-move.js` | line | fixed |
| `games/index.js` | line | good |
| `games/interest-trigger.js` | line | fixed |
| `games/launch-interest.js` | line | good |
| `games/live.js` | line | fixed |
| `games/must-move-status.js` | line | fixed |
| `games/venue/[venueId].js` | line | good |
| `tables/balance-advisor.js` | line | good |
| `tables/by-number.js` | line | good |
| `tables/dealer-scan.js` | line | good |
| `tables/demand-advisor.js` | line | good |
| `tables/house-rules.js` | line | noted |
| `tables/private-booking.js` | line | fixed |
| `tables/provision-tables.js` | line | fixed |
| `tables/tags.js` | line | fixed |
| `tables/venue/[venueId].js` | line | good |
| `members/checkin.js` | line | good |
| `members/hours.js` | line | good |
| `members/import.js` | line | good |
| `members/loyalty-sync.js` | line | noted |
| `members/search.js` | line | noted |
| `notifications/[id].js` | line | fixed |
| `notifications/[id]/read.js` | line | fixed |
| `notifications/eod-digest.js` | line | good |
| `notifications/mark-all-read.js` | line | good |
| `notifications/my.js` | line | noted |
| `notifications/push-subscribe.js` | line | noted |
| `notifications/subscribe.js` | line | noted |
| `notifications/test-push.js` | line | fixed |

Changed for the eight inherited items (CMD-D's directories):

| Route file | Read here | Verdict |
|---|---|---|
| `waitlist/index.js` | part (POST guard and body) | fixed |
| `waitlist/call.js` | part (guard and body) | fixed |
| `waitlist/seat.js` | part (guard) | fixed |
| `waitlist/[id]/call.js` | part (guard, body, message lines) | fixed |
| `waitlist/[id]/seat.js` | part (guard) | fixed |
| `waitlist/[id]/pass.js` | part (guard) | fixed |
| `waitlist/reorder.js` | part (guard) | fixed |
| `waitlist/table-changes.js` | part (guard, settings write) | fixed |
| `waitlist/[id].js` | part (GET, start of DELETE) | fixed |
| `waitlist/public-join.js` | line | fixed |
| `waitlist/checkin.js` | part (lines 50 to 112, 196 to 420) | fixed |
| `services/request.js` | line | fixed |
| `services/my.js` | line | fixed |
| `hands/sessions.js` | line | fixed |
| `hands/game/[gameId].js` | line | fixed |
| `print-jobs/index.js` | line | fixed |
| `print-jobs/[id].js` | line | fixed |

Other files changed: `src/lib/commander/roleGuard.js`,
`src/lib/commander/deviceCredentialClient.js`,
`pages/commander/tablet/[tableNumber].js`,
`pages/commander/player/[tableNumber].js`,
`pages/commander/waitlist/status/[id].js`, and two existing tests
(`wave4-kiosk-tablets.test.js`, `wave-t-social-ops-compliance.law.test.js`).
