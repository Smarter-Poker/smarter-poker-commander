# Security Route Audit: The Unread Routes, First Pass (2026-12-10)

Branch `wip/security-cmd-b-unread-routes-2026-12-10`, lane CMD-B, from `main`
f747b86 (which holds lane CMD-A's work, PR #288). Source and tests only: no
migration, nothing applied to production, no deploy. The production database
was read once, catalog only (`pg_trigger` and `pg_proc` for
`commander_staff`).

Every fix has a handler test that runs the real route over the in-memory
database with the real `auth.js`. Each test was also run against a copy of the
route as it stood on `main`, and the restricted cases failed there. Nothing was
run against a real database, a browser, a kiosk or production.

## What Was Read, Plainly

The assignment was to read the 148 route files CMD-A never opened, every line,
money first. That was not achieved. This lane ran out of working room after
the fixes below and stopped adding breadth rather than skim.

| How it was read in this lane | Files |
|---|---|
| line: every statement read | 18 |
| part: only the handlers named in the findings below | 8 |
| not opened in this lane | 333 |

Of CMD-A's 148 never-opened files, 11 were read line by line here
(`tournaments/[id]/payout`, `entries`, `register`, `entries/[entryId]/rebuy`,
`addon`, `chips`, `promote`, `seat`, `cashier/fills`, `staff/index`,
`staff/[id]`) and one in part (`waitlist/public-join`). **136 are still
unopened by either lane**, among them 41 of the 49 tournament files (clock,
eliminate, merge-flights, reconciliation, bag-and-tag, satellite-tickets,
mystery-bounty, the rest), `cashier/vault-markers`, `cashier/receipt`,
`cashier/session-totals`, `cashier/title31`, `close-day`, `time-clock`,
`comps/transactions`, `sessions/[id]/checkout`, and every waitlist, reports,
exports, displays and notifications file in the list. The other 7 `line` files
are ones CMD-A had opened and this lane read again in full to fix.

For three of the `line` files (`tournaments/[id]/entries`, `register`,
`cashier/fills`) import lines, log lines, closing brackets and the bodies of
error responses were filtered out of what was read; every other statement was
read. Most of the fixes below turned on a line that a guard check does not show,
so the same kinds of defect should be expected in the 136.

## Fixed

### 1. Any Staff Session Could Record Or Pay Tournament Prizes (High)

`POST` and `PUT /api/tournaments/[id]/payout`,
`POST /api/tournaments/[id]/entries/[entryId]/pay`.

**Cause.** Both stopped at `guardStaff`. A dealer, brush or security session
could write any payout amount onto any entry, and the pay route then writes a
`cash_out` row to the drawer for up to that amount (its only ceiling is the
recorded amount). Voiding a payment was open the same way.

**Fix.** Both answer owner, manager, admin, dual rate, floor and cashier: the
Tournament Director pages (`/commander/td`) plus the cashier on TD Results,
which is where the route access map already sends the cage. Reading the payout
table is unchanged.

**Callers traced.** `pages/commander/td/[tournamentId]/payouts.js` and
`results.js` (payout), `src/lib/commander/payoutPayments.js` used by
`CagePayoutsCard` and `PayoutPaySheet` (pay). All run on those roles.

**Test.** `cmdb-tournament-money-roles.test.js` (17; 10 failed before).

### 2. Any Staff Session Could Void A Tournament Buy-In (High)

`DELETE /api/tournaments/[id]/entries`.

**Cause.** A staff caller who cancels a registration before the start also
voids the player's buy-in row in the cage ledger (`refundTournamentMoney`).
The route accepted any staff session, and also any signed-in account linked to
a staff row of any role with no staff session at all. So a dealer could void a
buy-in of any size. CMD-A's dual-custody rule for cage voids did not reach it.

**Fix.** Cancelling somebody else's entry needs owner, manager, admin, dual
rate, floor or cashier, for the staff session and for the linked account
alike. A dealer's own account is treated as a player: it may cancel its own
entry before the start and nothing is refunded.

**Callers traced.** No Commander screen sends this as staff. The World Hub
pages `hub/commander/tournament/[id]/register.js` and `tournaments/index.js`
send it as the player for their own entry, which still works.

**Test.** `cmdb-tournament-unregister-refund.test.js` (8; 5 failed before).

### 3. The Kiosk Sold Time At Whatever Price The Request Named (High)

`POST /api/kiosk/buy-time`.

**Cause.** `minutes` and `amount` both came from the request and a staff PIN
approved the pair, so 720 minutes for one dollar was a valid sale.

**Fix.** The price is the room's Time Billing Rate for the minutes bought,
worked out in the route with the kiosk's own formula; the kiosk's fallback of
12 an hour applies when the room has set no rate, exactly as the screen
charges today. A request naming any other amount is refused (409
`PRICE_MISMATCH`) before the PIN is looked at, and the ledger records the
room's price. A rate that cannot be read refuses the sale (503).

**Callers traced.** `pages/commander/kiosk.js` is the only caller and sends
exactly this amount. `w2c-pin-guess-budget.test.js` sent 60 minutes for 20
with no rate set; it now sends 12.

**What a room will notice.** Nothing, unless a kiosk was opened before the
rate was changed in Settings: that kiosk is told to start the purchase again.

**Test.** `cmdb-kiosk-buy-time-price.test.js` (6; 4 failed before).

### 4. Staff Writes With No Role Rule (High and Medium)

Each stopped at a staff session. Each now answers the roles, or the staff page
permission, of the screens that send it.

| Route | Now needs | Why that rule |
|---|---|---|
| `POST /api/time-billing/sessions/[id]/payment` (High: pays a session out of a member's comps or prepaid minutes) | owner, manager, admin, dual rate, cashier | The roles of the Time Billing page; `CASHIER_ROLES` |
| `POST /api/sessions/[id]/buyin` | those plus floor | No screen sends it today; the roles that see cage records |
| `POST /api/tables` | Manage Games or Manage Waitlist | Tables and Floor pages; the waitlist desk (brush) opens a table |
| `PATCH /api/tables` (floor layout) | Manage Games | Floor page |
| `DELETE /api/tables/[id]` | Manage Games | Tables page only |
| `DELETE /api/members/[id]` (suspends the member) | owner, manager, admin, dual rate, floor, cashier | Members pages; no screen sends it |
| `GET /api/analytics/room-economics` | owner, manager, admin, dual rate, floor, or View Analytics | The panel sits on Analytics, Churn and Promotions |

The time-billing payment judges the person who approved when a PIN override
is sent, as the cage does.

**Callers traced.** `pages/commander/time-billing.js`; `AddBuyinModal` (not
mounted by any page); `tables.js`, `floor.js`, `waitlist/desk.js`;
`RoomEconomicsWinBackPanel.jsx`. `PATCH /api/tables/[id]` is sent by many
screens (open game, seat drawer, floor sheet) and was left alone.

**Test.** `cmdb-staff-write-roles.test.js` (35; 23 failed before).

### 5. A Jackpot Could Pay More Than Its Pool, And Twice (Medium)

`POST /api/promotions` (`resource: 'jackpot'`, `payout_jackpot`). Owner and
manager only.

**Cause.** The payout was whatever the request named (a 2,000 pool paid as
200,000 wrote a 200,000 cage payout row and a paid award), and the reset was
unconditional, so two payouts sent together both paid.

**Fix.** A payout above the pool is refused. The reset only applies to the
pool that was read (the guard `add_drop` already uses); a payout that lost the
race is refused with 409 and pays nothing.

**Callers traced.** `pages/commander/promotions.js` pays `current_amount`.

**Test.** `cmdb-jackpot-payout-pool.test.js` (5; 3 failed before).

### 6. Comp Awards Had No Ceiling, And The PIN Flag Was Taken From The Body (Medium)

`POST` and `PATCH /api/comps/balances`. Owner, manager, dual rate only.

**Cause.** One award could credit any number of comp dollars, prepaid minutes
or membership days. Separately, the comp ledger recorded "PIN verified"
whenever the body said `authorized_pin: true`.

**Fix.** Sanity ceilings per award: 100,000 comp dollars, 100,000 minutes,
3,660 membership days. These are not room policy; the first two are the
largest values other routes already accept for the same things. The PIN flag
is set only by a verified override session, as in `comps/redeem`.

**Decision.** The ceilings are this lane's choice, because no stored rule
exists. They sit far above anything the Comps page sends.

**Callers traced.** `pages/commander/comps.js` sends the override session
with every award and void, so its ledger rows still show the PIN check.
`churn-prediction.js` sends no override and never had a real PIN check; its
rows now say so.

**Test.** `cmdb-comp-award-bounds.test.js` (7; 5 failed before).

### 7. A Squad Skipped The Waitlist's Exclusion And Cap Checks (Medium)

`POST /api/squads/[id]/submit`.

**Cause.** Every member went straight onto the room's waitlist. A
self-excluded or banned player joined as a squad member, and the room's Max
Waitlist Size did not apply.

**Fix.** Submit calls the two functions `waitlist/public-join` calls
(`checkPlayerSelfExclusion` for each member, `waitlistCapacity` for the room).
A squad that would take the list past the cap is refused whole. The refusal
for an excluded member does not say which member.

**Test.** `cmdb-squad-submit-checks.test.js` (5; 3 failed before).

### 8. The Squad Page Route Gave Out The Invite Code (Medium)

`GET /api/squads/[id]`.

**Cause.** No guard and `select('*')`: anyone holding the squad id was sent
`invite_code`.

**Fix.** The invite code goes only to a signed-in leader or member of that
squad. Everyone else, a caller with no token included, gets the rest.

**Not as asked, and why.** The request was to withhold member ids from
anonymous callers too. The World Hub squad page
(`pages/hub/commander/squads/[id].js`) reads this route with no token and
decides from `leader_id` and each member's `player_id` whether to show Submit,
Remove and Leave. Withholding them would switch those buttons off for
everyone, so they are still sent.

**What players will notice until the hub changes.** The same page shows and
copies `squad.invite_code` from this response. With no token it now gets none,
so a leader sees an empty invite code and Copy and Share do nothing. The hub
page already has `getAccessToken()`; `fetchSquad` needs to send it as
`Authorization: Bearer`. That hub change should ship before or with this one.
After it, the two id fields can be withheld from anonymous callers.

**Test.** `cmdb-squad-detail-invite-code.test.js` (6; 3 failed before).

## Traced, Nothing To Change

- **Staff PINs are not stored in plain text.** `commander_staff` has a live
  `BEFORE INSERT OR UPDATE OF pin_code, pin_hash` trigger
  (`fn_commander_staff_hash_pin`, read from the catalog) that hashes
  `pin_code` into `pin_hash` and sets `pin_code` to null. Writing `pin_code`
  in `staff/index.js` and `staff/[id].js` is how a PIN gets hashed, so writing
  null there would stop PINs being set. No reader of the plain column exists
  in this repository or the World Hub: every check goes through
  `fn_verify_staff_pin`, whose plain-text branch was removed on 2026-08-14.
  Not verified: whether any row still holds a plain value from before the
  trigger. That is a count of user rows, which this lane may not read:
  `select count(*) from commander_staff where pin_code is not null`. If it is
  not zero, a migration should null them.
- **`time-billing/sessions/[id]` `add_time`.** Added minutes do not enter the
  bill. `stop.js` charges elapsed time (less pauses) in half hours at the
  session rate and never reads `time_added_minutes`; the added minutes only
  move the time-up alert. Skipping the prepaid deduction therefore gives
  nothing away. Not checked: whether a session that did deduct prepaid minutes
  is then charged again for the same time at stop.

## Confirmed, Not Fixed

- **Tournament rebuy and add-on have no role rule**
  (`entries/[entryId]/rebuy`, `addon`). The dealer tablet
  (`pages/commander/dealer/[tableNumber].js`) and Table Tablets send both, so
  every role but cashier and security has a screen for them. The price and
  chips come from the tournament, not the request.
- **Chip counts, seat moves, alternate promotion and staff registration have
  no role rule** (`entries/[entryId]/chips`, `seat`, `promote`,
  `tournaments/[id]/register`). Each needs the product to say whether dealer
  tablets may send them.
- **Dual custody does not reach tournament money.** A floor or cashier session
  can void a buy-in (fix 2) or a prize payment of any size with no manager
  PIN. The threshold rule lives inside `cashier.js` and is not shared.
- **Recorded payouts have no ceiling against the prize pool.** A permitted
  role can record more than the pool; reconciliation reports it afterwards.
- **A player's own app registration creates a live entry with no payment
  row** (`POST /api/tournaments/[id]/entries`), and every prize-pool figure
  counts entries. Looks intended (register in the app, pay at the cage), but
  nothing marks the entry unpaid.
- **`tournaments/[id]/register`** posts a fixed-text story to `social_stories`
  as whichever `player_id` staff sent.
- **`cashier/fills`**: the manager who co-signs a fill of 1,000 or more may be
  the person who requested it, and each save rewrites the whole
  `desk_customization` value, so two saves at once can lose one.
- **`checkPlayerSelfExclusion` allows the player when its own lookup fails.**
  It logs and returns "not excluded". This affects `public-join` and now
  squad submit.
- **`comps/balances`** still passes `type` from the request to the ledger, and
  its GET and the rest of the void handler were not read here.
- **`PATCH /api/tables/[id]`** has no role rule.
- Still open from CMD-A's list and not looked at here: `home-games/discover`
  preference notes, `ai/recommendations/[playerId]`.

## Verified

Run: the eight `cmdb-*` test files (89 tests), together with every existing
test file that names `pages/api` (the ten `cmda-*` files included) and the law
tests: 172 files, 1,962 tests, all passing on the final tree (the
`login-bridge-probe` lines that run prints are that test's own fixtures);
`eslint --config eslint.undef.config.mjs` over `pages/api` and `roleGuard.js`;
`npm run test:auth` (39 pass); `npm run test:security-floor` (12 pass).

Not run: the full vitest suite, `next build`, the vendor sync check (vendor/
not touched), Playwright, anything against a real database or browser. CI runs
the full suite on the pull request.

## Deploy Notes

No migration and no new environment variable. One ordering point: the World
Hub squad page should send its token to `GET /api/commander/squads/[id]`
before or with this change (fix 8), or leaders lose the invite code on that
page.

## Coverage Table

CMD-A read: its own level (`line`, `skeleton`, `guards`, `sweeps` = not
opened). CMD-B read: `line` = every statement read in this lane; `part` = only
the handlers named above; `-` = not opened in this lane. Verdict: `fixed`
(changed here), `noted` (listed above), `good` (nothing found in what was
read); for a file this lane did not open, CMD-A's verdict is carried over
unchanged.

| Route file | CMD-A read | CMD-B read | Verdict |
|---|---|---|---|
| `activity.js` | skeleton | - | good |
| `admin/api-keys.js` | skeleton | - | good |
| `admin/api-keys/[id].js` | skeleton | - | good |
| `admin/audit-logs.js` | skeleton | - | good |
| `admin/group-dashboard.js` | skeleton | - | good |
| `admin/leads.js` | skeleton | - | good |
| `admin/pilots.js` | skeleton | - | good |
| `admin/pin-logout.js` | line | - | good |
| `admin/pin-setup.js` | line | - | good |
| `admin/pin-verify.js` | line | - | good |
| `admin/telemetry.js` | skeleton | - | good |
| `admin/venues.js` | skeleton | - | good |
| `admin/venues/[id]/settings.js` | skeleton | - | good |
| `ai/churn-prediction.js` | skeleton | - | good |
| `ai/game-start.js` | skeleton | - | good |
| `ai/recommendations/[playerId].js` | skeleton | - | noted |
| `ai/table-balance/[venueId].js` | skeleton | - | good |
| `ai/wait-time/[venueId].js` | skeleton | - | good |
| `analytics/daily.js` | skeleton | - | good |
| `analytics/multi-venue-rollup.js` | skeleton | - | good |
| `analytics/players.js` | skeleton | - | good |
| `analytics/room-economics.js` | skeleton | part | fixed |
| `analytics/room-intelligence.js` | skeleton | - | good |
| `announcements.js` | skeleton | - | good |
| `arena-ledger.js` | skeleton | - | good |
| `auth/sso-exchange.js` | skeleton | - | good |
| `billing/index.js` | skeleton | - | good |
| `broadcasts/fill-table.js` | skeleton | - | good |
| `broadcasts/weekly-recap.js` | skeleton | - | good |
| `cashier.js` | skeleton | - | fixed |
| `cashier/chip-preorder.js` | skeleton | - | good |
| `cashier/fills.js` | sweeps | line | noted |
| `cashier/player-boxes.js` | skeleton | - | good |
| `cashier/receipt.js` | sweeps | - | prior |
| `cashier/session-totals.js` | sweeps | - | prior |
| `cashier/title31.js` | sweeps | - | prior |
| `cashier/vault-markers.js` | sweeps | - | prior |
| `check-access.js` | sweeps | - | prior |
| `check-subscription.js` | sweeps | - | prior |
| `checkin/self.js` | sweeps | - | prior |
| `clock-presets.js` | skeleton | - | good |
| `close-day.js` | sweeps | - | prior |
| `commander/verify-sms.js` | sweeps | - | prior |
| `compliance/self-exclusion.js` | skeleton | - | good |
| `comps/balances.js` | line | part | fixed |
| `comps/rates.js` | skeleton | - | good |
| `comps/redeem.js` | line | - | fixed |
| `comps/transactions.js` | sweeps | - | prior |
| `create-subscription.js` | sweeps | - | prior |
| `dealer/current.js` | sweeps | - | prior |
| `dealer/device-token.js` | sweeps | - | prior |
| `dealer/hand-count.js` | skeleton | - | good |
| `dealer/player-scan-in.js` | skeleton | - | good |
| `dealer/player-unseat.js` | skeleton | - | good |
| `dealer/scan-in.js` | skeleton | - | good |
| `dealer/scan.js` | skeleton | - | good |
| `dealer/seat-change.js` | skeleton | - | good |
| `dealer/seat.js` | skeleton | - | good |
| `dealer/session-action.js` | skeleton | - | good |
| `dealer/sessions-batch.js` | skeleton | - | good |
| `dealer/sessions/[id]/add-time.js` | sweeps | - | prior |
| `dealer/sessions/[id]/end.js` | sweeps | - | prior |
| `dealer/sessions/index.js` | skeleton | - | good |
| `dealer/tablet-data.js` | sweeps | - | prior |
| `dealers/[id].js` | skeleton | - | good |
| `dealers/fairness.js` | skeleton | - | good |
| `dealers/index.js` | skeleton | - | good |
| `dealers/push-string.js` | skeleton | - | good |
| `dealers/rotation.js` | skeleton | - | good |
| `dealers/rotations.js` | skeleton | - | good |
| `dealers/schedule.js` | skeleton | - | good |
| `dealers/toke-pool.js` | skeleton | - | good |
| `desktop-release.js` | skeleton | - | good |
| `devices/revoke.js` | skeleton | - | good |
| `displays/[deviceId]/config.js` | sweeps | - | prior |
| `displays/[deviceId]/content.js` | sweeps | - | prior |
| `displays/[deviceId]/heartbeat.js` | sweeps | - | prior |
| `displays/heartbeat.js` | sweeps | - | prior |
| `displays/index.js` | sweeps | - | prior |
| `displays/room-board.js` | sweeps | - | prior |
| `displays/status.js` | sweeps | - | prior |
| `displays/takeover.js` | sweeps | - | prior |
| `distribution/health.js` | skeleton | - | good |
| `distribution/sync.js` | skeleton | - | good |
| `download.js` | skeleton | - | good |
| `escrow/[id]/refund.js` | sweeps | - | prior |
| `escrow/[id]/release.js` | sweeps | - | prior |
| `escrow/create-payment-intent.js` | sweeps | - | prior |
| `escrow/deposit.js` | sweeps | - | prior |
| `escrow/index.js` | sweeps | - | prior |
| `exports/[id]/download.js` | sweeps | - | prior |
| `exports/hendon-mob.js` | sweeps | - | prior |
| `exports/index.js` | sweeps | - | prior |
| `exports/regulatory-packet.js` | sweeps | - | prior |
| `floor-call.js` | skeleton | - | good |
| `floor-calls.js` | skeleton | - | good |
| `floor/requests.js` | skeleton | - | good |
| `floor/shift-handover.js` | skeleton | - | good |
| `freerolls/[id]/qualifications.js` | line | - | good |
| `freerolls/index.js` | skeleton | - | good |
| `game-types.js` | skeleton | - | good |
| `games/[id].js` | skeleton | - | good |
| `games/[id]/balance.js` | skeleton | - | good |
| `games/[id]/break.js` | skeleton | - | good |
| `games/[id]/must-move-decline.js` | guards | - | good |
| `games/[id]/must-move.js` | skeleton | - | good |
| `games/index.js` | guards | - | good |
| `games/interest-trigger.js` | guards | - | good |
| `games/launch-interest.js` | skeleton | - | good |
| `games/live.js` | skeleton | - | good |
| `games/must-move-status.js` | skeleton | - | good |
| `games/venue/[venueId].js` | guards | - | good |
| `hands/[handId]/analyze.js` | sweeps | - | prior |
| `hands/[handId]/index.js` | sweeps | - | prior |
| `hands/game/[gameId].js` | sweeps | - | prior |
| `hands/sessions.js` | sweeps | - | prior |
| `health.js` | skeleton | - | good |
| `high-hands/[id].js` | skeleton | - | good |
| `high-hands/index.js` | skeleton | - | good |
| `home-games/[id]/posts.js` | skeleton | - | good |
| `home-games/approve-rsvp.js` | skeleton | - | good |
| `home-games/discover.js` | skeleton | - | noted |
| `home-games/events/[id].js` | skeleton | - | good |
| `home-games/events/[id]/reviews.js` | skeleton | - | good |
| `home-games/events/[id]/rsvp.js` | skeleton | - | good |
| `home-games/events/index.js` | skeleton | - | good |
| `home-games/groups/[id].js` | skeleton | - | good |
| `home-games/groups/[id]/announcements.js` | skeleton | - | good |
| `home-games/groups/[id]/broadcast.js` | skeleton | - | good |
| `home-games/groups/[id]/dm-player.js` | skeleton | - | good |
| `home-games/groups/[id]/members.js` | guards | - | good |
| `home-games/groups/[id]/roster.js` | skeleton | - | good |
| `home-games/groups/[id]/subscribe.js` | skeleton | - | good |
| `home-games/groups/index.js` | skeleton | - | good |
| `home-games/join/[code].js` | skeleton | - | good |
| `home-games/matchmaker.js` | skeleton | - | good |
| `home-games/recurring.js` | skeleton | - | good |
| `home-games/rsvps/[id].js` | skeleton | - | good |
| `incidents.js` | skeleton | - | good |
| `incidents/[id].js` | guards | - | good |
| `incidents/[id]/resolve.js` | guards | - | good |
| `internal/billing-event.js` | line | - | good |
| `internal/login-bridge-probe.js` | sweeps | - | prior |
| `internal/weekly-owner-report.js` | skeleton | - | good |
| `kiosk/buy-time.js` | line | line | fixed |
| `kiosk/member-signup.js` | guards | - | good |
| `kiosk/tournament-register.js` | line | - | good |
| `leaderboards/[id].js` | skeleton | - | good |
| `leaderboards/[id]/entries.js` | guards | - | good |
| `leaderboards/active.js` | skeleton | - | good |
| `leaderboards/index.js` | skeleton | - | good |
| `leads.js` | sweeps | - | prior |
| `leagues/[id]/index.js` | line | - | good |
| `leagues/[id]/join.js` | skeleton | - | good |
| `leagues/[id]/standings.js` | line | - | good |
| `leagues/active.js` | skeleton | - | good |
| `leagues/index.js` | skeleton | - | good |
| `leagues/my.js` | skeleton | - | good |
| `manage-subscription.js` | skeleton | - | good |
| `marketplace/dealers.js` | line | - | good |
| `marketplace/dealers/[id]/book.js` | line | - | good |
| `marketplace/equipment.js` | skeleton | - | good |
| `marketplace/equipment/[id]/rent.js` | skeleton | - | good |
| `members/[id].js` | line | part | fixed |
| `members/card.js` | skeleton | - | good |
| `members/checkin.js` | skeleton | - | good |
| `members/hours.js` | line | - | good |
| `members/import.js` | skeleton | - | good |
| `members/index.js` | skeleton | - | fixed |
| `members/loyalty-sync.js` | skeleton | - | good |
| `members/scan.js` | line | - | fixed |
| `members/search.js` | skeleton | - | good |
| `members/seed-member-data.js` | skeleton | - | good |
| `membership-plans.js` | skeleton | - | good |
| `memberships/auto-renew.js` | skeleton | - | good |
| `my-commander-accounts.js` | sweeps | - | prior |
| `notifications/[id].js` | sweeps | - | prior |
| `notifications/[id]/read.js` | sweeps | - | prior |
| `notifications/eod-digest.js` | sweeps | - | prior |
| `notifications/mark-all-read.js` | sweeps | - | prior |
| `notifications/my.js` | sweeps | - | prior |
| `notifications/push-subscribe.js` | sweeps | - | prior |
| `notifications/send.js` | skeleton | - | fixed |
| `notifications/subscribe.js` | sweeps | - | prior |
| `notifications/test-push.js` | sweeps | - | prior |
| `onboarding/request.js` | sweeps | - | prior |
| `open-day.js` | guards | - | good |
| `player/table-concierge.js` | guards | - | good |
| `print-jobs/[id].js` | skeleton | - | good |
| `print-jobs/index.js` | skeleton | - | good |
| `profile/index.js` | line | - | fixed |
| `profile/stats.js` | skeleton | - | good |
| `promotions/[id].js` | skeleton | - | good |
| `promotions/[id]/awards.js` | skeleton | - | good |
| `promotions/[id]/awards/[awardId].js` | skeleton | - | good |
| `promotions/[id]/drawing.js` | skeleton | - | good |
| `promotions/active.js` | skeleton | - | good |
| `promotions/index.js` | skeleton | part | fixed |
| `promotions/jackpot-ledger.js` | skeleton | - | good |
| `public/embed-feed.js` | sweeps | - | prior |
| `public/venue-live-snapshot.js` | sweeps | - | prior |
| `qr-scan.js` | skeleton | - | good |
| `readiness.js` | sweeps | - | prior |
| `reports/anomaly-radar.js` | sweeps | - | prior |
| `reports/audit-logs.js` | sweeps | - | prior |
| `reports/close-day-toke-summary.js` | sweeps | - | prior |
| `reports/daily.js` | sweeps | - | prior |
| `reports/export.js` | sweeps | - | prior |
| `reports/regulatory-audit-pack.js` | sweeps | - | prior |
| `reports/revenue.js` | sweeps | - | prior |
| `reports/staff-sla.js` | sweeps | - | prior |
| `reports/summary.js` | sweeps | - | prior |
| `reports/table-utilization.js` | sweeps | - | prior |
| `reports/tax-packet.js` | sweeps | - | prior |
| `reports/waitlist-metrics.js` | sweeps | - | prior |
| `reputation.js` | skeleton | - | good |
| `responsible-gaming/check/[playerId].js` | skeleton | - | good |
| `responsible-gaming/coalition-alerts.js` | skeleton | - | good |
| `responsible-gaming/exclusion.js` | skeleton | - | fixed |
| `responsible-gaming/limits.js` | skeleton | - | good |
| `room-presets.js` | guards | - | good |
| `schedule/broadcast.js` | guards | - | good |
| `schedule/shifts.js` | guards | - | good |
| `seat-preferences.js` | skeleton | - | good |
| `services/[id].js` | skeleton | - | good |
| `services/index.js` | skeleton | - | good |
| `services/my.js` | skeleton | - | good |
| `services/request.js` | skeleton | - | good |
| `sessions/[id].js` | sweeps | - | prior |
| `sessions/[id]/buyin.js` | line | line | fixed |
| `sessions/[id]/checkout.js` | sweeps | - | prior |
| `sessions/current.js` | sweeps | - | prior |
| `sessions/index.js` | sweeps | - | prior |
| `sessions/venue/[venueId].js` | sweeps | - | prior |
| `settings.js` | sweeps | - | prior |
| `settings/kiosk-exit.js` | line | - | fixed |
| `settings/logo.js` | sweeps | - | prior |
| `setup-stripe-products.js` | line | - | good |
| `shift-handoff.js` | sweeps | - | prior |
| `squads/[id]/decline.js` | line | - | good |
| `squads/[id]/index.js` | line | line | fixed |
| `squads/[id]/join.js` | line | - | good |
| `squads/[id]/leave.js` | line | - | good |
| `squads/[id]/members/[memberId].js` | line | - | good |
| `squads/[id]/submit.js` | line | line | fixed |
| `squads/index.js` | line | - | fixed |
| `squads/join/[code].js` | line | - | good |
| `squads/my.js` | line | - | good |
| `staff-session/renew.js` | sweeps | - | prior |
| `staff-session/verify.js` | sweeps | - | prior |
| `staff/[id].js` | sweeps | line | good |
| `staff/generate-claim.js` | sweeps | - | prior |
| `staff/index.js` | sweeps | line | good |
| `staff/venue/[venueId].js` | line | - | good |
| `staff/verify-pin.js` | sweeps | - | prior |
| `streaming/[tableId]/config.js` | skeleton | - | good |
| `streaming/[tableId]/start.js` | skeleton | - | good |
| `streaming/[tableId]/stop.js` | skeleton | - | good |
| `streaming/index.js` | skeleton | - | good |
| `sync-tournament-to-club.js` | guards | - | good |
| `system-info.js` | skeleton | - | good |
| `table-assignments.js` | skeleton | - | good |
| `table-ratings.js` | skeleton | - | good |
| `tables/[id].js` | skeleton | part | fixed |
| `tables/balance-advisor.js` | guards | - | good |
| `tables/by-number.js` | skeleton | - | good |
| `tables/dealer-scan.js` | sweeps | - | prior |
| `tables/demand-advisor.js` | guards | - | good |
| `tables/house-rules.js` | guards | - | good |
| `tables/index.js` | skeleton | line | fixed |
| `tables/private-booking.js` | guards | - | good |
| `tables/provision-tables.js` | line | - | good |
| `tables/tags.js` | guards | - | good |
| `tables/venue/[venueId].js` | line | - | good |
| `tax/w2g.js` | guards | - | good |
| `time-billing/sessions/[id]/index.js` | line | part | good |
| `time-billing/sessions/[id]/payment.js` | skeleton | line | fixed |
| `time-billing/sessions/[id]/stop.js` | skeleton | part | good |
| `time-billing/sessions/index.js` | skeleton | - | good |
| `time-clock.js` | sweeps | - | prior |
| `tournaments/[id].js` | sweeps | - | prior |
| `tournaments/[id]/auto-break.js` | sweeps | - | prior |
| `tournaments/[id]/bag-and-tag.js` | sweeps | - | prior |
| `tournaments/[id]/balance-execute.js` | sweeps | - | prior |
| `tournaments/[id]/balance-suggest.js` | sweeps | - | prior |
| `tournaments/[id]/break-table.js` | sweeps | - | prior |
| `tournaments/[id]/chip-history.js` | sweeps | - | prior |
| `tournaments/[id]/clock.js` | sweeps | - | prior |
| `tournaments/[id]/clone.js` | sweeps | - | prior |
| `tournaments/[id]/convert-waitlist.js` | sweeps | - | prior |
| `tournaments/[id]/dealers.js` | sweeps | - | prior |
| `tournaments/[id]/eliminate.js` | sweeps | - | prior |
| `tournaments/[id]/entries.js` | sweeps | line | fixed |
| `tournaments/[id]/entries/[entryId]/addon.js` | sweeps | line | noted |
| `tournaments/[id]/entries/[entryId]/chips.js` | sweeps | line | noted |
| `tournaments/[id]/entries/[entryId]/pay.js` | line | line | fixed |
| `tournaments/[id]/entries/[entryId]/promote.js` | sweeps | line | noted |
| `tournaments/[id]/entries/[entryId]/rebuy.js` | sweeps | line | noted |
| `tournaments/[id]/entries/[entryId]/restore.js` | sweeps | - | prior |
| `tournaments/[id]/entries/[entryId]/seat.js` | sweeps | line | noted |
| `tournaments/[id]/export.js` | sweeps | - | prior |
| `tournaments/[id]/final-table.js` | sweeps | - | prior |
| `tournaments/[id]/floor-view.js` | sweeps | - | prior |
| `tournaments/[id]/hand-for-hand.js` | sweeps | - | prior |
| `tournaments/[id]/merge-flights.js` | sweeps | - | prior |
| `tournaments/[id]/message.js` | sweeps | - | prior |
| `tournaments/[id]/move-player.js` | sweeps | - | prior |
| `tournaments/[id]/my-chips.js` | line | - | good |
| `tournaments/[id]/mystery-bounty.js` | sweeps | - | prior |
| `tournaments/[id]/notify-alternates.js` | sweeps | - | prior |
| `tournaments/[id]/notify.js` | sweeps | - | prior |
| `tournaments/[id]/payout.js` | sweeps | line | fixed |
| `tournaments/[id]/reconciliation.js` | sweeps | - | prior |
| `tournaments/[id]/register.js` | sweeps | line | noted |
| `tournaments/[id]/reports.js` | sweeps | - | prior |
| `tournaments/[id]/resume-day.js` | sweeps | - | prior |
| `tournaments/[id]/satellite-tickets.js` | sweeps | - | prior |
| `tournaments/[id]/seat-conflicts.js` | sweeps | - | prior |
| `tournaments/[id]/seat-draw.js` | sweeps | - | prior |
| `tournaments/[id]/story.js` | skeleton | - | good |
| `tournaments/[id]/tables.js` | sweeps | - | prior |
| `tournaments/copy-day.js` | sweeps | - | prior |
| `tournaments/index.js` | sweeps | - | prior |
| `tournaments/leaderboards.js` | sweeps | - | prior |
| `tournaments/leaderboards/[id].js` | sweeps | - | prior |
| `tournaments/my.js` | skeleton | - | good |
| `tournaments/player-results.js` | sweeps | - | prior |
| `tournaments/series-poy.js` | sweeps | - | prior |
| `tournaments/templates.js` | sweeps | - | prior |
| `tournaments/templates/[id].js` | sweeps | - | prior |
| `usage.js` | sweeps | - | prior |
| `venues/[id].js` | skeleton | - | good |
| `venues/[id]/analytics.js` | skeleton | - | good |
| `venues/[id]/follow.js` | skeleton | - | good |
| `venues/[id]/photos.js` | skeleton | - | good |
| `venues/[id]/posts.js` | skeleton | - | good |
| `venues/[id]/posts/[postId].js` | skeleton | - | good |
| `venues/[id]/reviews.js` | skeleton | - | good |
| `venues/index.js` | sweeps | - | prior |
| `waitlist/[id].js` | sweeps | - | prior |
| `waitlist/[id]/call.js` | sweeps | - | prior |
| `waitlist/[id]/pass.js` | sweeps | - | prior |
| `waitlist/[id]/seat.js` | sweeps | - | prior |
| `waitlist/[id]/self-action.js` | sweeps | - | prior |
| `waitlist/arrive.js` | sweeps | - | prior |
| `waitlist/audit-trail.js` | sweeps | - | prior |
| `waitlist/call.js` | sweeps | - | prior |
| `waitlist/checkin.js` | sweeps | - | prior |
| `waitlist/index.js` | sweeps | - | prior |
| `waitlist/my.js` | sweeps | - | prior |
| `waitlist/public-join.js` | sweeps | part | noted |
| `waitlist/reorder.js` | sweeps | - | prior |
| `waitlist/seat.js` | sweeps | - | prior |
| `waitlist/sms-reply.js` | sweeps | - | prior |
| `waitlist/table-changes.js` | sweeps | - | prior |
| `waitlist/venue/[venueId].js` | sweeps | - | prior |
| `webhooks/stripe/events.js` | sweeps | - | prior |
| `webhooks/twilio/inbound.js` | sweeps | - | prior |
| `webhooks/twilio/status.js` | line | - | good |
