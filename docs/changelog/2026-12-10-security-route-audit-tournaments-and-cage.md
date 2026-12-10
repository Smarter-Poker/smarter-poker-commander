# Security Route Audit: Tournaments And The Cage, Read In Full (2026-12-10)

Branch `wip/security-cmd-c-tournaments-2026-12-10`, lane CMD-C, on top of lane
CMD-B's branch (PR #289, commit e254144). Source and tests only: no migration,
nothing applied to production, no deploy. The production database was read
three times, catalog only (`pg_trigger` and `pg_constraint` for
`commander_venue_settings`, `information_schema.columns` for
`commander_table_sessions`).

Every route fix has a handler test that runs the real route over the in-memory
database with the real `auth.js`. Each test file was also run inside an export
of the base commit (`git archive e254144`), where the restricted cases failed.
Nothing was run against a real database, a browser, a kiosk or production.

## What Was Read, Plainly

The scope was deliberately small so that it would be finished, and it was.

| How it was read in this lane | Route files |
|---|---|
| line: every statement read | 72 |
| part: only the handlers or call sites named below | 9 |

The 72: all 41 files under `pages/api/tournaments` that neither earlier lane
had read in full; `payout.js` and `entries/[entryId]/pay.js` again in full
(they are changed here); and 29 cage files (`cashier/vault-markers`, `receipt`,
`session-totals`, `title31`, `fills`, `close-day`, `open-day`, `time-clock`,
`comps/transactions`, five `sessions` files, three `time-billing` files, five
`escrow` files, seven `promotions` files). The per-file table is at the end.

How the reading was done, so the word "line" is not taken for more than it is:

- Blank lines and comment-only lines were stripped before reading. Every
  statement was read.
- From `tournaments/[id]/floor-view.js` onwards, lines holding only a closing
  bracket and lines holding only `success: false,` were stripped too.
- For the cage files from `open-day.js` onwards, `console.warn` and
  `console.error` lines were stripped.
- Output was cut at 160 to 230 characters a line. A handful of very long lines
  (long message strings, one long validation condition in
  `tournaments/index.js`) were therefore not read to their end.

## Fixed

### 1. Dual Custody Did Not Reach Tournament Money (High)

`POST /api/tournaments/[id]/entries/[entryId]/pay` (void, and forced re-pay),
`DELETE /api/tournaments/[id]/entries` (staff unregister refund).

**Cause.** The room's Dual Custody Threshold was applied by a helper private to
`pages/api/cashier.js`. The tournament routes void cage rows themselves and
never called it, so a floor or cashier session could void a paid prize of any
size, or refund a buy-in of any size, with no manager.

**Fix.** The rule moved to `src/lib/commander/dualCustody.js`
(`refuseWithoutDualCustody`, `resolveApprovingStaff`). `cashier.js` calls it
unchanged, and the three tournament paths now call the same function: above the
threshold the person who approved must be an owner, manager or admin (their
session, or their PIN-verified override). A threshold that cannot be read is
503. The refund is judged before the entry is cancelled, so a refused request
changes nothing.

**Screens traced.** The staff unregister refund is sent by no Commander
screen, so applying it there breaks nothing. The prize void and re-pay are
sent by `PayoutPaySheet` (TD Results and TD Payouts), which had no way to
supply a manager PIN. Rather than leave the prize void open, the sheet now
takes one: on `MANAGER_APPROVAL_REQUIRED` it asks for a manager or owner PIN,
has `/api/staff/verify-pin` check it and repeats the action with that signed
session, the way the cashier page does. **That sheet change is not covered by
a test and was not run in a browser.**

**What a room will notice.** A floor or cashier session voiding a prize
payment above the threshold (500 when unset), or re-paying one, is asked for a
manager or owner PIN. At or below the threshold nothing changes.

**Tests.** `cmdc-tournament-dual-custody.test.js` (14; 9 failed before). Two
CMD-B tests were adjusted because they are about roles: the unregister test
used 5,000 buy-ins (now 220), the money-roles test recorded 250,000 against a
400 pool (the event now carries a guarantee).

### 2. Recorded Payouts Had No Ceiling Against The Prize Pool (High)

`POST` and `PUT /api/tournaments/[id]/payout`.

**Cause.** Both wrote whatever amounts the request named. The pay route then
pays up to the recorded amount out of the drawer. A final `PUT` also wrote
`actual_prizepool` as the sum of the request, so the pool figure itself
followed the request. Reconciliation only reported it afterwards.

**Fix.** A write that would raise the recorded total above the pool is refused
(400 `PAYOUTS_EXCEED_PRIZE_POOL`), whole, before anything is written. The
ceiling is the pool the tournament computes, at its most generous, so no
existing rule is cut short: the effective prize pool (a manager's Actual Prize
Pool when set, otherwise the larger of what was collected and the guarantee,
so an overlay stays payable), what was collected and the guarantee by
themselves (a partial final save lowers Actual Prize Pool to that partial sum
and must not lock out the rest), and the total of the tournament's own payout
table (satellite seats the room promised even when underfunded, fixed-amount
places). A write that does not raise the total is never refused, so a
correction downwards always goes through. A pool that cannot be read is 503.

**How the pool is computed (traced).** `collectedPrizePool` (entries, rebuys
and add-ons less the bounty slice), `effectivePrizePool`, `buildPayoutTable`,
all in `payout.js`; the same three that reconciliation, the public clock and
the TD screens use. Actual Prize Pool can be set by owner and manager only
(`PATCH /api/tournaments/[id]`), or by Merge Flights.

**Callers traced.** TD Payouts (save, and the deal calculator) and TD Results
(finalize) send amounts taken from that same table, so they stay inside it.

**Left.** The check reads, compares and then writes; two payout writes at the
same moment could each pass. Closing that needs a database-side rule.

**Test.** `cmdc-payout-prize-pool-ceiling.test.js` (11; 5 failed before).

### 3. Undoing A Bust Could Wipe A Prize That Was Already Paid (High, new)

`POST /api/tournaments/[id]/entries/[entryId]/restore`.

**Cause.** `force: true` clears the recorded payout (amount, place, paid
status) so a mis-busted money finisher can be put back in. It never checked
whether the payout had been paid, and the route answers any staff session.
The cash row stayed in the drawer with nothing owed against it, and the
player, live again, could bust and be paid a second time.

**Fix.** A paid payout (paid flag, paid time, or a live cash row for that
entry) is refused with 409 `PAYOUT_PAID` until the payment is voided on the
Payouts screen. An unpaid payout is cleared as before, so the dealer tablet's
Undo Bust still works. A ledger that cannot be read is 503.

**Callers traced.** TD Players, the dealer tablet and Table Tablets; all show
the server's message when the undo is refused.

**Test.** `cmdc-restore-paid-payout.test.js` (6; 3 failed before).

### 4. Time Billing: Any Role, Any Rate, Free Prepaid Minutes (High, new)

`POST /api/time-billing/sessions`, `PATCH /api/time-billing/sessions/[id]`,
`POST /api/time-billing/sessions/[id]/stop`.

**Cause.** All three stopped at a staff session. The start stored whatever
`rate_per_hour` the request named, and the stop route bills at it (a session
at one cent an hour). `deduct_prepaid: false` let a member be given allocated
minutes that never came off their balance; Close Day's force close ends any
session with allocated minutes at no charge and credits the unused minutes to
the member, so this minted prepaid time. `add_time` had the same switch.

**Fix.** The three answer owner, manager, admin, dual rate and cashier
(`CASHIER_ROLES`, the Time Billing page). A rate in the request must be one
the room has saved (its base rate or its rate for that table's game), else 409
`PRICE_MISMATCH`; an unreadable rate is 503. A member's allocated minutes are
always deducted. Added minutes are deducted by the page's own rule (the
session is prepaid, or the member holds prepaid minutes), worked out from the
stored rows. One allocation is capped at 100,000 minutes.

**Callers traced.** `pages/commander/time-billing.js` is the only caller of
all three. It sends the room's base rate, deducts whenever a member is given
minutes, and uses the same add-time rule, so nothing changes for it.

**What a room will notice.** Nothing, unless the rate is changed in Settings
while the page is open: that start is told to refresh.

**Left.** Force close still treats any session with allocated or added
minutes as prepaid: a pay-as-you-go member given the +60 button's minutes is
ended at no charge and credited what was unused, and a walk-in with a time
limit is ended at no charge. The stop route charges a prepaid session again
for elapsed time. Both need the session to record the minutes actually
deducted (`commander_table_sessions` has no column for it; catalog read).

**Test.** `cmdc-time-billing-start.test.js` (13; 8 failed before).

### 5. Chip Fills: The Co-Signer Could Be The Requester (Medium)

`POST /api/cashier/fills`.

**Cause.** The co-sign PIN only had to belong to an owner or manager, so the
manager who asked for a fill of 1,000 or more could co-sign it.

**Fix.** The co-signer must be someone other than the person who requested the
ticket. New tickets keep the requester's staff id; tickets written before this
change carry only a name and are compared by name. A correct PIN from the
wrong person is refused (403 `CO_SIGNER_IS_REQUESTER`) without drawing on the
PIN budget.

**What a room will notice.** A room with one manager and no second owner or
manager on shift cannot complete a fill of 1,000 or more that the manager
requested; a cashier requests it and the manager co-signs.

### 6. Two Cage Saves At Once Lost One (High for markers and pools)

`POST /api/cashier/fills`, `POST /api/cashier/vault-markers`,
`POST /api/promotions/jackpot-ledger`.

**Cause.** Fill tickets, the vault count, player markers, drop
reconciliations and the jackpot pools all live in one jsonb value
(`commander_venue_settings.desk_customization`). Each route read it, changed
its part and upserted the whole value. Two saves at the same moment both
started from the same copy and the second erased the first: a marker handed
out or a repayment taken with no record, a pool drop or payout gone, the vault
audit hash chain forked. The lane was asked to fix this for fills; the vault
and the jackpot ledger have the identical write and carry more money.

**Fix.** `src/lib/commander/deskCustomizationWrite.js`: the write applies only
to the value that was read (the row's `updated_at` is the version; the table
has no trigger, so the helper always sets a new one) and matches no row
otherwise. The request that lost the race answers 409 `DESK_CHANGED` and
writes nothing. The jackpot ledger now makes this write before its ledger row.

**Left.** About eighteen other routes write the same value unconditionally
(settings, displays takeover, open day, player boxes, table changes and
others). A save from one of those can still erase a cage entry. The cure is
one database function that changes a single path; that is a migration.

**Test for 5 and 6.** `cmdc-fill-cosign-and-desk-lost-update.test.js` (10; 7
failed before).

### 7. An Unreadable Exclusion Record Let The Player Through (Medium)

`checkPlayerSelfExclusion`; `POST /api/waitlist/public-join`,
`POST /api/squads/[id]/submit`, and its three other callers.

**Cause.** A failed lookup was logged and then read as "not excluded".

**Fix.** The verdict carries `unavailable: true` when a lookup failed, and all
five callers refuse on it with 503 (`public-join`, squad submit,
`kiosk/tournament-register`, `tournaments/[id]/register`, `waitlist/checkin`).

**Test.** `cmdc-exclusion-check-unavailable.test.js` (7; 5 failed before). It
runs the library, `public-join` and squad submit. The same two lines in the
other three callers have no handler test of their own.

### 8. Tournament Routes With No Role Rule (Medium)

Sixteen route files that only the Tournament Director screens call answered
any staff session. They now answer owner, manager, dual rate and floor
(`denyNonDirector`, the rule the clock already used): bag and tag, resume day,
final table, seat conflict repair, break table, balance execute, auto-break
execute, seat draw, assign and release tables, dealer rotation, notify, clock
banner (`message`), and the writes of templates and season leaderboards.
Reads are unchanged. The banner type is now one short word and a pushed
message is capped at 300 characters.

The three money reads behind TD Results and TD Reports (`reconciliation`,
`export`, `reports`: revenue, fees, cash over and short, W-2G candidates,
finishers' names and towns) now answer the roles that see cage records
(`CASHIER_VIEW_ROLES`), the cashier included.

**Callers traced.** `td/[tournamentId]/index`, `clock`, `tables`, `dealers`,
`players`, `results`, `reports`; `tournament-settings`, `tournaments/index`,
`tournaments/[id]/settings`, `tournament-leaderboards`. All are director
pages; the cashier reaches TD Results only.

**Left alone on purpose.** `eliminate`, `restore`, `move-player`,
`hand-for-hand` and `convert-waitlist`: the dealer tablet and Table Tablets
send the first four, and `convert-waitlist` is the same question as staff
registration, which CMD-B left for a product decision.

**Test.** `cmdc-tournament-route-roles.test.js` (53; 29 failed before).

### 9. Three Contained Cage Fixes (Medium)

- `POST /api/comps/transactions` issued a manual comp of any size. It now has
  the 100,000 ceiling CMD-B put on `comps/balances`.
- `POST /api/close-day` filed the close under `closed_by_name` from the
  request. It is now the verified person: the manager whose PIN the screen
  took (the page now sends that signed session) or the session on the device.
- `GET /api/open-day` sent the opening cage bank and the jackpot pools to any
  staff role; the wizard that reads it sits on the dashboard. Those figures
  now go to the roles that open the room or work the cage.

**Test.** `cmdc-cage-small-fixes.test.js` (7; 5 failed before).

## Confirmed, Not Fixed

- **Cancelling a tournament before the start refunds every buy-in with no
  dual custody** (`PATCH` and `DELETE /api/tournaments/[id]`; owner, manager,
  dual rate). An explicit role rule exists; whether dual rate should need a
  manager for a large field is a product question.
- **Tournament voids ignore a closed business day.** The cage refuses a void
  on a day Close Day has filed; the prize void and the buy-in refund do not.
- **A player can report their own chip count up to two billion**
  (`POST /api/tournaments/[id]/my-chips`), and bag and tag carries it to the
  next day. No stored figure bounds a stack reliably (a busted player's chips
  are zeroed, not moved), so a bound would refuse honest reports.
- **Any signed display or staff session can advance a level early**
  (`clock` `next_level` with the current `from_level`), by design for TVs.
- **Self check-in opens a session at any venue with no presence check**
  (`POST /api/sessions`, player path); sessions feed hours leaderboards.
- **Markers and awards have no idempotency key**: a double tap issues two
  markers (`vault-markers`), two paid awards (`promotions/[id]/awards` with
  `mark_paid`) or two satellite vouchers. A jackpot payout equal to its reset
  amount can be paid twice (the compare value does not change).
- **Close Day files the screen's totals**, not totals recomputed by the route.
- **The opening bank can be recorded again later the same day** by a floor
  session, which changes the expected drawer.
- **Several reads answer any staff role**: `time-clock` (everyone's hours),
  `comps/balances` and `comps/transactions` (comp ledger, profile email),
  jackpot pool balances, a member's tournament winnings (`player-results`).
- **`hand-for-hand` and `satellite-tickets` rewrite the whole tournament
  `settings` value from a stale read**, which can undo a clock write.
- **The buy-in refund finds the row by player name**; two entrants with the
  same name can have the wrong row voided.
- Low: unbounded `limit` in `tournaments/my`; `media_url` unvalidated in
  `story`; seat draws use `Math.random`; `sessions/[id]` PATCH stores display
  fields unvalidated; `time-clock` PATCH stores raw timestamps; a manager can
  edit their own timecard; online qualifier import has no row cap.

## Verified

Run on the final tree: the eight `cmdc-*` files (121 tests); every existing
test file that names an API route or a changed library, 168 files and 2,025
tests in all, passing; the blocking `lint:undef` rule over `pages/api`,
`src/lib/commander`, the pay sheet and the close-day page;
`npm run test:auth`; `npm run test:security-floor`.

Not run: the full vitest suite, `next build`, the vendor sync check (vendor/
not touched), Playwright, anything against a real database or browser. CI runs
the full suite on the pull request.

## Deploy Notes

No migration and no new environment variable. No ordering against the hub.

## Coverage Table

`line` = every statement read in this lane (see the caveats above); `part` =
only the handlers or call sites named. Verdict: `fixed`, `noted` (listed
above), `good`.

| Route file | Read | Verdict |
|---|---|---|
| `tournaments/index.js` | line | good |
| `tournaments/[id].js` | line | noted |
| `tournaments/my.js` | line | noted |
| `tournaments/copy-day.js` | line | good |
| `tournaments/player-results.js` | line | noted |
| `tournaments/series-poy.js` | line | good |
| `tournaments/templates.js` | line | fixed |
| `tournaments/templates/[id].js` | line | fixed |
| `tournaments/leaderboards.js` | line | fixed |
| `tournaments/leaderboards/[id].js` | line | fixed |
| `tournaments/[id]/auto-break.js` | line | fixed |
| `tournaments/[id]/bag-and-tag.js` | line | fixed |
| `tournaments/[id]/balance-execute.js` | line | fixed |
| `tournaments/[id]/balance-suggest.js` | line | good |
| `tournaments/[id]/break-table.js` | line | fixed |
| `tournaments/[id]/chip-history.js` | line | good |
| `tournaments/[id]/clock.js` | line | noted |
| `tournaments/[id]/clone.js` | line | good |
| `tournaments/[id]/convert-waitlist.js` | line | noted |
| `tournaments/[id]/dealers.js` | line | fixed |
| `tournaments/[id]/eliminate.js` | line | noted |
| `tournaments/[id]/export.js` | line | fixed |
| `tournaments/[id]/final-table.js` | line | fixed |
| `tournaments/[id]/floor-view.js` | line | good |
| `tournaments/[id]/hand-for-hand.js` | line | noted |
| `tournaments/[id]/merge-flights.js` | line | noted |
| `tournaments/[id]/message.js` | line | fixed |
| `tournaments/[id]/move-player.js` | line | good |
| `tournaments/[id]/my-chips.js` | line | noted |
| `tournaments/[id]/mystery-bounty.js` | line | good |
| `tournaments/[id]/notify.js` | line | fixed |
| `tournaments/[id]/notify-alternates.js` | line | good |
| `tournaments/[id]/payout.js` | line | fixed |
| `tournaments/[id]/reconciliation.js` | line | fixed |
| `tournaments/[id]/reports.js` | line | fixed |
| `tournaments/[id]/resume-day.js` | line | fixed |
| `tournaments/[id]/satellite-tickets.js` | line | noted |
| `tournaments/[id]/seat-conflicts.js` | line | fixed |
| `tournaments/[id]/seat-draw.js` | line | fixed |
| `tournaments/[id]/story.js` | line | noted |
| `tournaments/[id]/tables.js` | line | fixed |
| `tournaments/[id]/entries/[entryId]/pay.js` | line | fixed |
| `tournaments/[id]/entries/[entryId]/restore.js` | line | fixed |
| `tournaments/[id]/entries.js` | part (DELETE) | fixed |
| `tournaments/[id]/register.js` | part (exclusion call) | fixed |
| `cashier.js` | part (POST, PATCH) | fixed |
| `cashier/fills.js` | line | fixed |
| `cashier/vault-markers.js` | line | fixed |
| `cashier/receipt.js` | line | good |
| `cashier/session-totals.js` | line | good |
| `cashier/title31.js` | line | good |
| `close-day.js` | line | fixed |
| `open-day.js` | line | fixed |
| `time-clock.js` | line | noted |
| `comps/transactions.js` | line | fixed |
| `comps/balances.js` | part (GET, void) | noted |
| `sessions/index.js` | line | noted |
| `sessions/[id].js` | line | noted |
| `sessions/[id]/checkout.js` | line | good |
| `sessions/current.js` | line | good |
| `sessions/venue/[venueId].js` | line | good |
| `time-billing/sessions/index.js` | line | fixed |
| `time-billing/sessions/[id]/index.js` | line | fixed |
| `time-billing/sessions/[id]/stop.js` | line | fixed |
| `escrow/index.js` | line | good |
| `escrow/deposit.js` | line | good |
| `escrow/create-payment-intent.js` | line | good |
| `escrow/[id]/release.js` | line | good |
| `escrow/[id]/refund.js` | line | good |
| `promotions/index.js` | line | noted |
| `promotions/active.js` | line | good |
| `promotions/[id].js` | line | good |
| `promotions/jackpot-ledger.js` | line | fixed |
| `promotions/[id]/awards.js` | line | noted |
| `promotions/[id]/awards/[awardId].js` | line | good |
| `promotions/[id]/drawing.js` | line | good |
| `waitlist/public-join.js` | part (exclusion call) | fixed |
| `waitlist/checkin.js` | part (exclusion call) | fixed |
| `squads/[id]/submit.js` | part (exclusion call) | fixed |
| `kiosk/tournament-register.js` | part (exclusion call) | fixed |
| `webhooks/stripe/events.js` | part (escrow hold) | good |

Not read in this lane, still as the earlier tables say: every other file under
`pages/api`, including `tournaments/[id]/entries/[entryId]/rebuy`, `addon`,
`chips`, `promote`, `seat` and `time-billing/sessions/[id]/payment` (CMD-B
read those), and all waitlist, reports, exports, displays and notifications
files CMD-B listed as unopened.
