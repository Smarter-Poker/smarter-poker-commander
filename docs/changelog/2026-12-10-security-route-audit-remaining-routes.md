# Security Route Audit: The Remaining Routes (2026-12-10)

Branch `wip/security-cmd-a-route-audit-2026-12-10`, lane CMD-A, from
`origin/main` 9fb5e39. Continuation of the 2026-12-08 review, which read 56 of
the 359 files under `pages/api` line by line. Source and tests only: no
migration, nothing applied to production, no deploy.

Every fix has a handler test that runs the real route over the in-memory
database (`tests/unit/helpers/w2cHarness.js`) with the real `auth.js`. Each
test was also run against a copy of the route as it stood on `origin/main`
and the restricted cases failed there. Nothing was run against a real
database, a browser, a kiosk or production.

## What was read, plainly

The assignment was to read every route file line by line. That was not
achieved. Of the 359 files:

| How it was read in this lane | Files |
|---|---|
| line: every code line read | 36 |
| skeleton: every guard, room check, role check, request read, query filter and write read; other lines not | 154 |
| guards: the guard, room-check and role-check lines only | 21 |
| sweeps: not opened; covered only by the repository-wide sweeps below, and by the family verdicts of the 2026-12-08 and 2026-12-09 changelogs | 148 |

The sweeps ran over all 359 files: routes with no guard; functions that write
with no room, owner or caller check in scope; staff identity or names taken
from the request; every PIN and code check; every outbound `fetch`; every
spread of a request body into a write; every request value interpolated into
a filter string. The per-file table is at the end of this file. The 148
`sweeps` files, tournaments above all (49 files), still need a line-by-line
read. Most of the ten fixes below turned on a line the guard and room checks
do not show (a spread of the request body, a field with no role check, a
value taken from the request), so the same class of defect should be expected
in files that were not read in full.

## Fixed

### 1. A player could rewrite any column of their own account (Critical)

`PATCH /api/profile` (`pages/api/profile/index.js`).

**Cause.** `const { preferences, ...profileUpdates } = req.body` went straight
into `profiles.update(...)` with the service role. `profiles` is the platform
account table (`role`, `is_admin`, `is_vip`, `vip_tier`, `diamonds`,
`kyc_status`, `age_verified`, `phone_verified`, `email_verified`,
`access_tier`, `stripe_customer_id`, ...). Its guard triggers
(`fn_guard_profile_privileged_columns`, `fn_guard_profile_trust_columns`)
return early when `fn_is_service_context()` is true, which it is for a
service-role request (read from the live catalog: `pg_trigger`, `pg_proc`).
So one request from any signed-in player set any of those on their own
account. `preferences` was spread after `player_id`, so a request could also
overwrite another player's `commander_player_preferences` row.

**Fix.** Only the fields the two profile screens send are accepted
(`display_name`, `email`, `phone`, `bio`, `avatar_url`, `settings`; six
preference fields); any other key refuses the whole request. The write is made
as the caller, with their own token (`getUserScopedClient`, the client the
home-games routes already use), so row-level security and the profile guard
triggers decide it exactly as for an edit made in the hub. `player_id` is
always the caller's.

**Callers traced.** World Hub `pages/hub/commander/profile/edit.js` (the five
text fields) and `profile/settings.js` (`{ settings }`). Both still work. The
`authenticated` role holds UPDATE on all six columns and INSERT/UPDATE on
`commander_player_preferences`; both tables have own-row policies (catalog
read).

**What a player will notice.** Nothing, except that changing the phone or
email here now clears `phone_verified` / `email_verified`, as the database
intends for a browser edit (the service-role write skipped that).

**Not verified.** Whether any account already used this. Look for `profiles`
rows whose `role`, `is_admin`, `is_vip`, `access_tier`, `kyc_status` or
verified flags changed without a matching server event.

**Test.** `cmda-profile-mass-assignment.test.js` (7; 4 failed before).

### 2. Any staff session could credit prepaid time or extend a membership (High)

`PUT /api/members/[id]`.

**Cause.** Setting `time_balance_minutes` outright needed a manager, but
`time_balance_delta` (up to 100,000 minutes) and `membership_expires` had no
role check, so a dealer or brush session could credit hours or extend a paid
membership.

**Fix.** Both need owner, manager, admin, dual rate, floor or cashier: the
roles the cashier and member screens already require. The role judged is the
person who approved when a PIN override is sent.

**Callers traced.** `pages/commander/cashier.js` (add time, sell membership,
both void reversals), `pages/commander/members/[id].js` (add time),
`MemberDetailPanel.jsx` (sends neither field). All run on those roles.

**Test.** `cmda-member-paid-fields-role.test.js` (7; 3 failed before).

### 3. Any staff session could credit comps to every member (High)

`POST /api/analytics/room-economics` (`queue_win_back_campaign`).

**Cause.** The action credits up to 5,000 comp dollars to each recipient and
messages them, behind `guardWriteStaff` only. A single comp award
(`comps/balances`) needs owner, manager or dual rate.

**Fix.** A campaign that issues comps needs the staff page's Issue Comps
permission; one that issues none needs Send Notifications
(`hasPermission` in `roleGuard.js`: role default merged with the person's
overrides, the rule the screens use).

**What a room will notice.** A floor session that opens the win-back panel on
the Promotions page can still queue a message-only campaign, but not one that
issues comps, unless the owner grants that person Issue Comps.

**Test.** `cmda-winback-comp-permission.test.js` (7; 4 failed before).

### 4. Comp redemption credited whatever minutes the request named (High)

`POST /api/comps/redeem` (desk flow, `cash_time`).

**Cause.** `time_minutes` from the request was used as the time credit
whenever it was sent, so one dollar of comps could be redeemed for any number
of prepaid minutes. Also `authorized_by` from the request was preferred over
the verified staff member, and `authorized_pin: true` in the body recorded a
PIN check that was never made.

**Fix.** The room's `time_billing_rate` is the ceiling (a request may ask for
fewer minutes). The authorizer is the verified staff member; the PIN flag is
recorded only for a verified override.

**Callers traced.** `pages/commander/comps.js` sends the amount at the room
rate, the PIN-verified override session and that person's name, so nothing
changes for it.

**Test.** `cmda-comp-redeem-time-ceiling.test.js` (6; 3 failed before).

### 5. Dual custody was a rule of the cashier screen only (High)

`PATCH` and `POST /api/cashier`. This is also the decision on wave 5's first
product item (a cashier may void their own transaction).

**Cause.** The screen asks for a manager or owner PIN before a void, a chip
fill or a table credit above the room's Dual Custody Threshold (Settings; 500
when unset). The route never looked, so a cage session could void its own
5,000 buy-in, or record a 50,000 chip fill, by calling the route directly.

**Fix.** The route applies the room's own threshold to the person who
approved: above it, owner, manager or admin. A threshold that cannot be read
is 503.

**Decision on own-transaction voids.** A void above the threshold now needs a
manager whoever recorded the transaction, which the screen can already supply.
A cashier voiding their own transaction at or below the threshold is left as
it is: requiring a second person there would change every small correction at
the cage, the screen does not ask for one today, and the room already has a
setting (the threshold, which can be 0) to demand it. That stays the room's
choice.

**Callers traced.** `pages/commander/cashier.js` is the only caller of both
(`requestPinFor`, `executeVoid`), and already requires the manager PIN above
the threshold.

**Tests.** `cmda-cashier-dual-custody.test.js` (10; 5 failed before).
`wave2-cashier.test.js`: the chip-fill case recorded a 2,500 fill as a
cashier; it is about the CHECK-constraint fallback, so it now records it as a
manager.

### 6. Any staff session could message the room's players (Medium)

`POST /api/notifications/send`.

**Cause.** No role check: a dealer, cashier, brush or security session could
text, email or push every member, or text one typed phone number, in the
room's name.

**Fix.** Requires the Send Notifications permission (owner, manager, dual
rate and floor by default; others when granted).

**What a room will notice.** The Send SMS button on the member AI insights
card is refused for a cashier unless the owner grants that person Send
Notifications. The Notifications and Announcements pages were already limited
to roles that hold it.

**Test.** `cmda-notification-send-permission.test.js` (8; 5 failed before).

### 7. A banned player could lift the room's ban (Medium)

`DELETE /api/responsible-gaming/exclusion` (player path).

**Cause.** The lift checked only that the row was on the caller's account and
a week old, not who placed it, so a `venue_ban` or a staff cooling-off could
be lifted by the player.

**Fix.** A player lifts only an exclusion of type `self`. The room lifts what
the room placed (PATCH, manager session), unchanged.

**Callers traced.** World Hub `pages/hub/commander/responsible-gaming/index.js`
(the player's own page). A lift button it may show on a room-placed
restriction now answers 403.

**Test.** `cmda-exclusion-self-lift.test.js` (4; 2 failed before).

### 8. The kiosk exit PIN could be walked from the kiosk (Medium)

`POST /api/settings/kiosk-exit`.

**Cause.** Only a per-instance limit stood in front of a four to eight digit
PIN, and the kiosk runs on a staff session, so the player at the kiosk could
try every PIN and leave kiosk mode into that session.

**Fix.** Wrong PINs draw on the durable budget of `pinGuessBudget.js`
(`openPinGate`): more than 8 in 10 minutes locks that session's PIN prompts
for 10 minutes. A budget that cannot be read or counted is 503. The no-PIN
call the kiosk makes to learn whether a PIN is set is never counted.

**Test.** `cmda-kiosk-exit-pin-budget.test.js` (6; 3 failed before).

### 9. Member identity documents went to every staff session (Medium)

`GET /api/members`, `GET/PUT/DELETE /api/members/[id]`, `POST /api/members/scan`.

**Cause.** Every column of a member was returned to any staff session: date
of birth, ID type, number, state and expiry, home address. The check-in kiosk
(player-facing, a brush session in most rooms) searches that list, and dealer
and security tablets could ask the same routes.

**Fix.** Those six fields are sent only to owner, manager, admin, dual rate,
floor and cashier (`src/lib/commander/memberPrivacy.js`). A session that is
not sent them cannot blank them with a save either.

**Callers traced.** Kiosk, print station, leaderboard display, incidents,
notifications, activity and exports read none of the six fields. The Members
and Cashier pages run on the roles that still receive them.

**Left.** A kiosk opened on a floor or dual rate session still receives them;
the kiosk needs a credential of its own (already listed on 2026-12-08).

**Test.** `cmda-member-id-documents-by-role.test.js` (6; 4 failed before).

### 10. The squad list gave out private invite codes (Medium)

`GET /api/squads`.

**Cause.** No guard and `select('*')`: every squad of every room, with
`invite_code` (what a private squad asks for before letting someone join)
and each member's account id.

**Fix.** A staff session gets its own room's squads with no invite codes; a
signed-in player gets the squads they lead or belong to, with the invite code
only on those they lead; anyone else 401. No page calls this list (the hub
reads `/squads/my`).

**Test.** `cmda-squads-list-scope.test.js` (5; 5 failed before; the leader
case failed before only because the old list returned every squad).

## Wave 5's second product item: a marker's credit limit

Left, and it needs a product rule. No stored per-member limit exists. The one
tightening that needs no schema (asking for the manager PIN when the player's
open markers plus this one reach the threshold, instead of this marker alone)
contradicts a rule a law test pins: `wave-p-vault-poy-concierge-economics`
expects 2,000 outstanding plus a 1,500 marker to need no manager PIN. Until
there is a stored limit, the request's limit stays bounded (wave 5) but is not
a control; the controls are the per-marker manager sign-off at 2,500 and the
500 open marker cap.

## Confirmed, not fixed

- **`GET /api/squads/[id]` has no guard** and returns the invite code and
  member ids to anyone holding the squad id. The hub's squad page reads it
  with no token, so guarding it here breaks that page. The id is a UUID and is
  no longer listed (fix 10). Needs the hub to send the token first.
- **`POST /api/squads/[id]/submit`** puts every squad member on a room's
  waitlist without the checks `waitlist/public-join` makes (self-exclusion,
  waitlist cap).
- **Role checks are missing on many staff write routes** where the screen is
  limited by role but no permission key defines the rule: tournament money
  (`tournaments/[id]/entries/[entryId]/pay`, payout, rebuy, add-on), table
  create and delete (`tables/index`, `tables/[id]`), `sessions/[id]/buyin`,
  `time-billing/sessions/[id]/payment`, `DELETE /api/members/[id]` (suspends
  a member), `GET /api/analytics/room-economics` (revenue to any staff
  session). Each needs the product to say which roles.
- **`kiosk/buy-time`** takes minutes and price from the request; a staff PIN
  approves whatever pair is sent. A price derived from the room's rate or
  packages would close it.
- **Comp awards and jackpot payouts have no upper bound**
  (`comps/balances` amount, minutes and days; `promotions/index`
  `payout_jackpot` may exceed the pool). Manager-only actions.
- **`comps/balances` award and void** still accept `authorized_pin` from the
  body for the PIN flag (the name is verified-first there).
- **`time-billing/sessions/[id]` `add_time`** lets the request decide whether
  prepaid minutes are deducted. Not confirmed as a loss: what the added
  minutes cost at stop was not traced.
- **Staff PINs are also stored in `commander_staff.pin_code`** beside the
  hash (`staff/index.js:348`, `staff/[id].js:208`). Not changed: what reads
  the plain column was not traced.
- **`home-games/discover` (players)** returns each listed player's own
  preference `notes` to any signed-in user; `ai/recommendations/[playerId]`
  reads `commander_player_preferences` by id with no room check.

## Verified

Run: the ten `cmda-*` test files (66 tests) together with every existing test
file that names a changed file and the route-scanning law tests, 69 files /
805 tests in all, all passing; the blocking `lint:undef` rule over all of
`pages/api` and the two changed library files; `npm run test:auth` (39 pass);
`npm run test:security-floor` (12 pass). Not run: the full vitest suite,
`next build`, the vendor sync check (vendor/ not touched), anything against a
real database or browser. CI runs the full suite on the pull request.

## Deploy notes

No migration and no new environment variable. `profile/index.js` now needs
`NEXT_PUBLIC_SUPABASE_ANON_KEY` at run time (the home-games routes already
do). The hub needs no change.

## Coverage table

`line` = every code line read. `skeleton` = guards, room and role checks,
request reads, query filters and writes read. `guards` = guard, room-check
and role-check lines only. `sweeps` = not opened in this lane. Verdict:
`fixed` (changed here), `noted` (listed above), `good` (nothing found in what
was read), `prior` (not opened here; its family has a verdict in the
2026-12-08 or 2026-12-09 changelogs).

| Route file | Read | Verdict |
|---|---|---|
| `activity.js` | skeleton | good |
| `admin/api-keys.js` | skeleton | good |
| `admin/api-keys/[id].js` | skeleton | good |
| `admin/audit-logs.js` | skeleton | good |
| `admin/group-dashboard.js` | skeleton | good |
| `admin/leads.js` | skeleton | good |
| `admin/pilots.js` | skeleton | good |
| `admin/pin-logout.js` | line | good |
| `admin/pin-setup.js` | line | good |
| `admin/pin-verify.js` | line | good |
| `admin/telemetry.js` | skeleton | good |
| `admin/venues.js` | skeleton | good |
| `admin/venues/[id]/settings.js` | skeleton | good |
| `ai/churn-prediction.js` | skeleton | good |
| `ai/game-start.js` | skeleton | good |
| `ai/recommendations/[playerId].js` | skeleton | noted |
| `ai/table-balance/[venueId].js` | skeleton | good |
| `ai/wait-time/[venueId].js` | skeleton | good |
| `analytics/daily.js` | skeleton | good |
| `analytics/multi-venue-rollup.js` | skeleton | good |
| `analytics/players.js` | skeleton | good |
| `analytics/room-economics.js` | skeleton | fixed |
| `analytics/room-intelligence.js` | skeleton | good |
| `announcements.js` | skeleton | good |
| `arena-ledger.js` | skeleton | good |
| `auth/sso-exchange.js` | skeleton | good |
| `billing/index.js` | skeleton | good |
| `broadcasts/fill-table.js` | skeleton | good |
| `broadcasts/weekly-recap.js` | skeleton | good |
| `cashier.js` | skeleton | fixed |
| `cashier/chip-preorder.js` | skeleton | good |
| `cashier/fills.js` | sweeps | prior |
| `cashier/player-boxes.js` | skeleton | good |
| `cashier/receipt.js` | sweeps | prior |
| `cashier/session-totals.js` | sweeps | prior |
| `cashier/title31.js` | sweeps | prior |
| `cashier/vault-markers.js` | sweeps | prior |
| `check-access.js` | sweeps | prior |
| `check-subscription.js` | sweeps | prior |
| `checkin/self.js` | sweeps | prior |
| `clock-presets.js` | skeleton | good |
| `close-day.js` | sweeps | prior |
| `commander/verify-sms.js` | sweeps | prior |
| `compliance/self-exclusion.js` | skeleton | good |
| `comps/balances.js` | line | noted |
| `comps/rates.js` | skeleton | good |
| `comps/redeem.js` | line | fixed |
| `comps/transactions.js` | sweeps | prior |
| `create-subscription.js` | sweeps | prior |
| `dealer/current.js` | sweeps | prior |
| `dealer/device-token.js` | sweeps | prior |
| `dealer/hand-count.js` | skeleton | good |
| `dealer/player-scan-in.js` | skeleton | good |
| `dealer/player-unseat.js` | skeleton | good |
| `dealer/scan-in.js` | skeleton | good |
| `dealer/scan.js` | skeleton | good |
| `dealer/seat-change.js` | skeleton | good |
| `dealer/seat.js` | skeleton | good |
| `dealer/session-action.js` | skeleton | good |
| `dealer/sessions-batch.js` | skeleton | good |
| `dealer/sessions/[id]/add-time.js` | sweeps | prior |
| `dealer/sessions/[id]/end.js` | sweeps | prior |
| `dealer/sessions/index.js` | skeleton | good |
| `dealer/tablet-data.js` | sweeps | prior |
| `dealers/[id].js` | skeleton | good |
| `dealers/fairness.js` | skeleton | good |
| `dealers/index.js` | skeleton | good |
| `dealers/push-string.js` | skeleton | good |
| `dealers/rotation.js` | skeleton | good |
| `dealers/rotations.js` | skeleton | good |
| `dealers/schedule.js` | skeleton | good |
| `dealers/toke-pool.js` | skeleton | good |
| `desktop-release.js` | skeleton | good |
| `devices/revoke.js` | skeleton | good |
| `displays/[deviceId]/config.js` | sweeps | prior |
| `displays/[deviceId]/content.js` | sweeps | prior |
| `displays/[deviceId]/heartbeat.js` | sweeps | prior |
| `displays/heartbeat.js` | sweeps | prior |
| `displays/index.js` | sweeps | prior |
| `displays/room-board.js` | sweeps | prior |
| `displays/status.js` | sweeps | prior |
| `displays/takeover.js` | sweeps | prior |
| `distribution/health.js` | skeleton | good |
| `distribution/sync.js` | skeleton | good |
| `download.js` | skeleton | good |
| `escrow/[id]/refund.js` | sweeps | prior |
| `escrow/[id]/release.js` | sweeps | prior |
| `escrow/create-payment-intent.js` | sweeps | prior |
| `escrow/deposit.js` | sweeps | prior |
| `escrow/index.js` | sweeps | prior |
| `exports/[id]/download.js` | sweeps | prior |
| `exports/hendon-mob.js` | sweeps | prior |
| `exports/index.js` | sweeps | prior |
| `exports/regulatory-packet.js` | sweeps | prior |
| `floor-call.js` | skeleton | good |
| `floor-calls.js` | skeleton | good |
| `floor/requests.js` | skeleton | good |
| `floor/shift-handover.js` | skeleton | good |
| `freerolls/[id]/qualifications.js` | line | good |
| `freerolls/index.js` | skeleton | good |
| `game-types.js` | skeleton | good |
| `games/[id].js` | skeleton | good |
| `games/[id]/balance.js` | skeleton | good |
| `games/[id]/break.js` | skeleton | good |
| `games/[id]/must-move-decline.js` | guards | good |
| `games/[id]/must-move.js` | skeleton | good |
| `games/index.js` | guards | good |
| `games/interest-trigger.js` | guards | good |
| `games/launch-interest.js` | skeleton | good |
| `games/live.js` | skeleton | good |
| `games/must-move-status.js` | skeleton | good |
| `games/venue/[venueId].js` | guards | good |
| `hands/[handId]/analyze.js` | sweeps | prior |
| `hands/[handId]/index.js` | sweeps | prior |
| `hands/game/[gameId].js` | sweeps | prior |
| `hands/sessions.js` | sweeps | prior |
| `health.js` | skeleton | good |
| `high-hands/[id].js` | skeleton | good |
| `high-hands/index.js` | skeleton | good |
| `home-games/[id]/posts.js` | skeleton | good |
| `home-games/approve-rsvp.js` | skeleton | good |
| `home-games/discover.js` | skeleton | noted |
| `home-games/events/[id].js` | skeleton | good |
| `home-games/events/[id]/reviews.js` | skeleton | good |
| `home-games/events/[id]/rsvp.js` | skeleton | good |
| `home-games/events/index.js` | skeleton | good |
| `home-games/groups/[id].js` | skeleton | good |
| `home-games/groups/[id]/announcements.js` | skeleton | good |
| `home-games/groups/[id]/broadcast.js` | skeleton | good |
| `home-games/groups/[id]/dm-player.js` | skeleton | good |
| `home-games/groups/[id]/members.js` | guards | good |
| `home-games/groups/[id]/roster.js` | skeleton | good |
| `home-games/groups/[id]/subscribe.js` | skeleton | good |
| `home-games/groups/index.js` | skeleton | good |
| `home-games/join/[code].js` | skeleton | good |
| `home-games/matchmaker.js` | skeleton | good |
| `home-games/recurring.js` | skeleton | good |
| `home-games/rsvps/[id].js` | skeleton | good |
| `incidents.js` | skeleton | good |
| `incidents/[id].js` | guards | good |
| `incidents/[id]/resolve.js` | guards | good |
| `internal/billing-event.js` | line | good |
| `internal/login-bridge-probe.js` | sweeps | prior |
| `internal/weekly-owner-report.js` | skeleton | good |
| `kiosk/buy-time.js` | line | noted |
| `kiosk/member-signup.js` | guards | good |
| `kiosk/tournament-register.js` | line | good |
| `leaderboards/[id].js` | skeleton | good |
| `leaderboards/[id]/entries.js` | guards | good |
| `leaderboards/active.js` | skeleton | good |
| `leaderboards/index.js` | skeleton | good |
| `leads.js` | sweeps | prior |
| `leagues/[id]/index.js` | line | good |
| `leagues/[id]/join.js` | skeleton | good |
| `leagues/[id]/standings.js` | line | good |
| `leagues/active.js` | skeleton | good |
| `leagues/index.js` | skeleton | good |
| `leagues/my.js` | skeleton | good |
| `manage-subscription.js` | skeleton | good |
| `marketplace/dealers.js` | line | good |
| `marketplace/dealers/[id]/book.js` | line | good |
| `marketplace/equipment.js` | skeleton | good |
| `marketplace/equipment/[id]/rent.js` | skeleton | good |
| `members/[id].js` | line | fixed |
| `members/card.js` | skeleton | good |
| `members/checkin.js` | skeleton | good |
| `members/hours.js` | line | good |
| `members/import.js` | skeleton | good |
| `members/index.js` | skeleton | fixed |
| `members/loyalty-sync.js` | skeleton | good |
| `members/scan.js` | line | fixed |
| `members/search.js` | skeleton | good |
| `members/seed-member-data.js` | skeleton | good |
| `membership-plans.js` | skeleton | good |
| `memberships/auto-renew.js` | skeleton | good |
| `my-commander-accounts.js` | sweeps | prior |
| `notifications/[id].js` | sweeps | prior |
| `notifications/[id]/read.js` | sweeps | prior |
| `notifications/eod-digest.js` | sweeps | prior |
| `notifications/mark-all-read.js` | sweeps | prior |
| `notifications/my.js` | sweeps | prior |
| `notifications/push-subscribe.js` | sweeps | prior |
| `notifications/send.js` | skeleton | fixed |
| `notifications/subscribe.js` | sweeps | prior |
| `notifications/test-push.js` | sweeps | prior |
| `onboarding/request.js` | sweeps | prior |
| `open-day.js` | guards | good |
| `player/table-concierge.js` | guards | good |
| `print-jobs/[id].js` | skeleton | good |
| `print-jobs/index.js` | skeleton | good |
| `profile/index.js` | line | fixed |
| `profile/stats.js` | skeleton | good |
| `promotions/[id].js` | skeleton | good |
| `promotions/[id]/awards.js` | skeleton | good |
| `promotions/[id]/awards/[awardId].js` | skeleton | good |
| `promotions/[id]/drawing.js` | skeleton | good |
| `promotions/active.js` | skeleton | good |
| `promotions/index.js` | skeleton | noted |
| `promotions/jackpot-ledger.js` | skeleton | good |
| `public/embed-feed.js` | sweeps | prior |
| `public/venue-live-snapshot.js` | sweeps | prior |
| `qr-scan.js` | skeleton | good |
| `readiness.js` | sweeps | prior |
| `reports/anomaly-radar.js` | sweeps | prior |
| `reports/audit-logs.js` | sweeps | prior |
| `reports/close-day-toke-summary.js` | sweeps | prior |
| `reports/daily.js` | sweeps | prior |
| `reports/export.js` | sweeps | prior |
| `reports/regulatory-audit-pack.js` | sweeps | prior |
| `reports/revenue.js` | sweeps | prior |
| `reports/staff-sla.js` | sweeps | prior |
| `reports/summary.js` | sweeps | prior |
| `reports/table-utilization.js` | sweeps | prior |
| `reports/tax-packet.js` | sweeps | prior |
| `reports/waitlist-metrics.js` | sweeps | prior |
| `reputation.js` | skeleton | good |
| `responsible-gaming/check/[playerId].js` | skeleton | good |
| `responsible-gaming/coalition-alerts.js` | skeleton | good |
| `responsible-gaming/exclusion.js` | skeleton | fixed |
| `responsible-gaming/limits.js` | skeleton | good |
| `room-presets.js` | guards | good |
| `schedule/broadcast.js` | guards | good |
| `schedule/shifts.js` | guards | good |
| `seat-preferences.js` | skeleton | good |
| `services/[id].js` | skeleton | good |
| `services/index.js` | skeleton | good |
| `services/my.js` | skeleton | good |
| `services/request.js` | skeleton | good |
| `sessions/[id].js` | sweeps | prior |
| `sessions/[id]/buyin.js` | line | noted |
| `sessions/[id]/checkout.js` | sweeps | prior |
| `sessions/current.js` | sweeps | prior |
| `sessions/index.js` | sweeps | prior |
| `sessions/venue/[venueId].js` | sweeps | prior |
| `settings.js` | sweeps | prior |
| `settings/kiosk-exit.js` | line | fixed |
| `settings/logo.js` | sweeps | prior |
| `setup-stripe-products.js` | line | good |
| `shift-handoff.js` | sweeps | prior |
| `squads/[id]/decline.js` | line | good |
| `squads/[id]/index.js` | line | noted |
| `squads/[id]/join.js` | line | good |
| `squads/[id]/leave.js` | line | good |
| `squads/[id]/members/[memberId].js` | line | good |
| `squads/[id]/submit.js` | line | noted |
| `squads/index.js` | line | fixed |
| `squads/join/[code].js` | line | good |
| `squads/my.js` | line | good |
| `staff-session/renew.js` | sweeps | prior |
| `staff-session/verify.js` | sweeps | prior |
| `staff/[id].js` | sweeps | prior |
| `staff/generate-claim.js` | sweeps | prior |
| `staff/index.js` | sweeps | prior |
| `staff/venue/[venueId].js` | line | good |
| `staff/verify-pin.js` | sweeps | prior |
| `streaming/[tableId]/config.js` | skeleton | good |
| `streaming/[tableId]/start.js` | skeleton | good |
| `streaming/[tableId]/stop.js` | skeleton | good |
| `streaming/index.js` | skeleton | good |
| `sync-tournament-to-club.js` | guards | good |
| `system-info.js` | skeleton | good |
| `table-assignments.js` | skeleton | good |
| `table-ratings.js` | skeleton | good |
| `tables/[id].js` | skeleton | noted |
| `tables/balance-advisor.js` | guards | good |
| `tables/by-number.js` | skeleton | good |
| `tables/dealer-scan.js` | sweeps | prior |
| `tables/demand-advisor.js` | guards | good |
| `tables/house-rules.js` | guards | good |
| `tables/index.js` | skeleton | noted |
| `tables/private-booking.js` | guards | good |
| `tables/provision-tables.js` | line | good |
| `tables/tags.js` | guards | good |
| `tables/venue/[venueId].js` | line | good |
| `tax/w2g.js` | guards | good |
| `time-billing/sessions/[id]/index.js` | line | noted |
| `time-billing/sessions/[id]/payment.js` | skeleton | noted |
| `time-billing/sessions/[id]/stop.js` | skeleton | good |
| `time-billing/sessions/index.js` | skeleton | good |
| `time-clock.js` | sweeps | prior |
| `tournaments/[id].js` | sweeps | prior |
| `tournaments/[id]/auto-break.js` | sweeps | prior |
| `tournaments/[id]/bag-and-tag.js` | sweeps | prior |
| `tournaments/[id]/balance-execute.js` | sweeps | prior |
| `tournaments/[id]/balance-suggest.js` | sweeps | prior |
| `tournaments/[id]/break-table.js` | sweeps | prior |
| `tournaments/[id]/chip-history.js` | sweeps | prior |
| `tournaments/[id]/clock.js` | sweeps | prior |
| `tournaments/[id]/clone.js` | sweeps | prior |
| `tournaments/[id]/convert-waitlist.js` | sweeps | prior |
| `tournaments/[id]/dealers.js` | sweeps | prior |
| `tournaments/[id]/eliminate.js` | sweeps | prior |
| `tournaments/[id]/entries.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/addon.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/chips.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/pay.js` | line | noted |
| `tournaments/[id]/entries/[entryId]/promote.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/rebuy.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/restore.js` | sweeps | prior |
| `tournaments/[id]/entries/[entryId]/seat.js` | sweeps | prior |
| `tournaments/[id]/export.js` | sweeps | prior |
| `tournaments/[id]/final-table.js` | sweeps | prior |
| `tournaments/[id]/floor-view.js` | sweeps | prior |
| `tournaments/[id]/hand-for-hand.js` | sweeps | prior |
| `tournaments/[id]/merge-flights.js` | sweeps | prior |
| `tournaments/[id]/message.js` | sweeps | prior |
| `tournaments/[id]/move-player.js` | sweeps | prior |
| `tournaments/[id]/my-chips.js` | line | good |
| `tournaments/[id]/mystery-bounty.js` | sweeps | prior |
| `tournaments/[id]/notify-alternates.js` | sweeps | prior |
| `tournaments/[id]/notify.js` | sweeps | prior |
| `tournaments/[id]/payout.js` | sweeps | prior |
| `tournaments/[id]/reconciliation.js` | sweeps | prior |
| `tournaments/[id]/register.js` | sweeps | prior |
| `tournaments/[id]/reports.js` | sweeps | prior |
| `tournaments/[id]/resume-day.js` | sweeps | prior |
| `tournaments/[id]/satellite-tickets.js` | sweeps | prior |
| `tournaments/[id]/seat-conflicts.js` | sweeps | prior |
| `tournaments/[id]/seat-draw.js` | sweeps | prior |
| `tournaments/[id]/story.js` | skeleton | good |
| `tournaments/[id]/tables.js` | sweeps | prior |
| `tournaments/copy-day.js` | sweeps | prior |
| `tournaments/index.js` | sweeps | prior |
| `tournaments/leaderboards.js` | sweeps | prior |
| `tournaments/leaderboards/[id].js` | sweeps | prior |
| `tournaments/my.js` | skeleton | good |
| `tournaments/player-results.js` | sweeps | prior |
| `tournaments/series-poy.js` | sweeps | prior |
| `tournaments/templates.js` | sweeps | prior |
| `tournaments/templates/[id].js` | sweeps | prior |
| `usage.js` | sweeps | prior |
| `venues/[id].js` | skeleton | good |
| `venues/[id]/analytics.js` | skeleton | good |
| `venues/[id]/follow.js` | skeleton | good |
| `venues/[id]/photos.js` | skeleton | good |
| `venues/[id]/posts.js` | skeleton | good |
| `venues/[id]/posts/[postId].js` | skeleton | good |
| `venues/[id]/reviews.js` | skeleton | good |
| `venues/index.js` | sweeps | prior |
| `waitlist/[id].js` | sweeps | prior |
| `waitlist/[id]/call.js` | sweeps | prior |
| `waitlist/[id]/pass.js` | sweeps | prior |
| `waitlist/[id]/seat.js` | sweeps | prior |
| `waitlist/[id]/self-action.js` | sweeps | prior |
| `waitlist/arrive.js` | sweeps | prior |
| `waitlist/audit-trail.js` | sweeps | prior |
| `waitlist/call.js` | sweeps | prior |
| `waitlist/checkin.js` | sweeps | prior |
| `waitlist/index.js` | sweeps | prior |
| `waitlist/my.js` | sweeps | prior |
| `waitlist/public-join.js` | sweeps | prior |
| `waitlist/reorder.js` | sweeps | prior |
| `waitlist/seat.js` | sweeps | prior |
| `waitlist/sms-reply.js` | sweeps | prior |
| `waitlist/table-changes.js` | sweeps | prior |
| `waitlist/venue/[venueId].js` | sweeps | prior |
| `webhooks/stripe/events.js` | sweeps | prior |
| `webhooks/twilio/inbound.js` | sweeps | prior |
| `webhooks/twilio/status.js` | line | good |
