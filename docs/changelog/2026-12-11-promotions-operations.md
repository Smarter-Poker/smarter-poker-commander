# Promotions operations: one role table, Promotions Now, rules that run on read, the cage ledger, drawing records and results

2026-12-11, lane 3. Builds on today's Promotions work (jackpot pool close,
member names on high hands, payout split, Void Hand, role-gated payout
buttons). Nothing there is undone. No schema change, no vendor change, no
auth change, no scheduler, no stylesheet change.

## 1. One place for role rules

**What was wrong.** Every route kept its own role list. The award routes
compared `staff.role` exactly (`['owner', 'manager'].includes(staff.role)`),
so a staff row stored as "Manager" was refused; the drawing route lowercased
first. The Promotions page, the High Hands page and the Jackpot Pool Ledger
each had their own copy of the list.

**What changed.** `src/lib/commander/promotionRoles.js` names each action
(`award.record/approve/pay/void`, `highhand.verify/edit/prize/pay/void/delete/close_period/rollover`,
`drawing.view/entries/rules/draw/pay`, `jackpot.manage/drop/payout/close/ledger_post`,
`ledger.view`, `leaderboard.edit/entries/finalize/delete`, `comp.issue/void/rates`,
`promotion.create/edit/delete/settings`, `promotions.now`, `promotions.results`)
and who may do it. Comparisons ignore case and spaces. The lists are the ones
the routes enforced this morning; nothing is widened or narrowed.
Every route under `pages/api/promotions`, `high-hands`, `leaderboards` and
`comps`, both pages, the Drawing panel, the Jackpot Pool Ledger panel and
`leaderboardRoles.js` read it.

`tests/unit/promotionRoles.law.test.js` fails if any of those files writes a
role list literal, compares a role with a literal, uses a `*_ROLES` constant,
or calls `.includes(staff.role)`; and if a route there answers 403 on a role
without importing the table. Source pins in three older tests that pinned the
old literals now pin the table.

## 2. Promotions Now

A panel at the top of the Promotions page, on every tab
(`src/components/commander/promotions/PromotionsNowPanel.jsx`, data from the
new `GET /api/promotions/now`):

- Running Now: promotions whose dates, weekdays and hours are open now (with
  "Until 5:20 PM"), ones starting later today, the High Hand leader (or the
  winner once a period ended) with a live countdown to the period end, and
  live jackpot amounts.
- Needs Attention, one tap each: hands waiting to be verified (Verify),
  verified hands carrying their own prize (Mark Paid), awards pending
  (Approve) and approved (Mark Paid), drawings due (Open Drawing), a high-hand
  period ending within 10 minutes (Open High Hands), and an ended period:
  Ready To Award (Award Winner), already paid (Close Period) or no hand
  (Rollover Prize).
- "Nothing Needs Attention" when the list is empty.
- Each button is enabled only for a role the route accepts (the route returns
  `permissions` from the role table); otherwise disabled with the reason
  printed under the item (tablets have no hover).
- Every money action asks first with the same wording as the High Hands and
  awards screens, locks all buttons while its request runs, and the routes
  refuse a second payout (compare-and-set on the hand's notes, the award's
  status, the jackpot amount), so a double tap pays once.
- "Big Wins On TVs: On / Off" for owners and managers (item 3).

## 3. Automation without a scheduler (evaluated on read)

### High-hand period auto-close: decision

**Decision: an ended period is reported Ready To Award; it is not paid on
read.** Paying a high hand writes a cage payout row (`commander_cash_transactions`,
`promo-payout:high-hand:<id>`), which says cash left the drawer. When a list
is read nobody has handed the player anything, so an automatic payout would
put the drawer out by the prize. The manual Close Period is also two writes
(pay the hand, then stamp the period on the promotion's settings) with no
transaction across them. So:

- `src/lib/commander/highHandPeriod.js` computes the period boundaries from
  the promotion's `start_time`, `end_time` and `settings.interval_minutes`
  in the venue time zone (the same rule as the High Hands countdown), and
  whether the period that started at `period_started_at` has ended. The
  winner of an ended period is the best verified, unpaid, not voided hand
  recorded BEFORE the boundary (a hand recorded after it belongs to the next
  period).
- `GET /api/high-hands` returns `period` (`running`, `ready_to_award`,
  `ready_to_close`, `ended_no_hand`, with `ends_at`, `ended_at`, `winner`,
  `minutes_left`, `prize_pool`). It writes nothing; a second read returns the
  same answer (pinned by a route test that counts writes).
- Promotions Now shows Ready To Award; Award Winner runs the existing pay
  path with `close_period: true` (its existing "period already paid" guard
  applies) and then stamps `period_started_at` / `last_period_closed_at` at
  the boundary that ended the period, not at the tap, so hands recorded in
  between stay in the new period. Rollover Prize from the panel also stamps
  the period start; the High Hands page's own Rollover is unchanged.
- The High Hands page shows "Period Ended: Ready To Award ... Nothing Is Paid
  Until Someone Awards The Winner." above the leader card.

### Happy hour and other time-windowed promotions

`src/lib/commander/promotionSchedule.js`: a promotion with hours
(`start_time`/`end_time`, past midnight allowed) or weekdays (`days_of_week`
0-6, or `days_active` names) is running only inside them, within its dates.
`GET /api/promotions` adds `running_now` and `window` to every row; when the
list is asked for with `status=active` (that is how the room TVs ask:
`displays/promotions.js`, `combined.js`, `waitlist.js`) a windowed promotion
outside its hours is left out, so a Happy Hour shows on the TVs during the
happy hour with nobody toggling it. High Hand and Bad Beat promotions are
never hidden (a High Hand's times are its interval schedule and the High
Hands page reads the active one). `include_off_hours=1` returns everything.
The public `promotions/active` list carries `running_now` but still lists a
promotion that runs later. No status is written on read.

### Big wins on the TVs

`src/lib/commander/bigWinTakeover.js`. After a Bad Beat Jackpot payout
(`payout_jackpot`) and after a Close Period award (`pay` with `close_period`),
the server calls the existing takeover route handler in-process with the
caller's own headers (`POST /api/displays/takeover`, `action: 'trigger'`,
`kind: 'bbj'` "Bad Beat Jackpot Hit" or `kind: 'high_hand'` "High Hand
Winner", the winner's name and table or hand, the amount, 20 seconds). The
route's own auth (`guardManager`), venue check, storage and activity log
apply unchanged; the route file is not touched. A failed takeover never fails
the payout; the response carries `tv_takeover: { sent, skipped, error }`. A
plain Mark Paid of one hand is not announced. A refused second payout
announces nothing.

Per room, on by default: `commander_venue_settings.desk_customization.promotions.tv_big_wins`
(existing JSON). `GET/POST /api/promotions` with `resource: 'settings'`
reads and sets it (owner, manager; written with the existing `setDeskKey`).

## 4. Promotions Ledger and Daily Report

New Ledger tab (`PromotionsLedgerTab.jsx`, `GET /api/promotions/ledger`,
`src/lib/commander/promotionsLedger.js`). For a range of the venue's business
days (default today, at most 93 days): every award recorded, approved, paid
and voided (`commander_promotion_awards`), every promotion cage payout and its
void (`commander_cash_transactions` keyed `promo-payout:*`), every high hand
paid, and every jackpot pool drop, seed, payout and transfer (the dedicated
`commander_jackpot_ledger` when installed, else its JSON mirror, as the
Jackpot Pool Ledger panel reads it), with who, when, amount and source. Event
filter, row count and total, Export CSV (ledger plus report). The Daily
Report: jackpot money held now (live progressive pools plus pool funds)
against jackpot paid out, pool drops, high hand prizes paid, awards paid and
voided (count and amount), cage paid out and voided. Money figures come from
the cage rows, so a voided payout is not counted as paid.

Readable by owner, manager, admin, dual rate, floor and cashier
(`ledger.view`).

## 5. Drawing dispute record

When a drawing is drawn, the draw row in `settings.drawing.draws[]` keeps
`record` (`src/lib/commander/drawingRecord.js`): the eligible entrants in
ticket order, each with total, manual and seat-time tickets and their ticket
numbers, the method in words, the seed, the winning ticket and a receipt
(SHA-256 over the seed, the total and each entrant's key and tickets). The
award row's metadata also carries the method and the receipt. The drawing
GET checks each record (re-derives the winner from the seed and checks the
receipt) and returns `record_check`. To bound the settings JSON, draws older
than the newest 50 keep their receipt but drop the entrant list.

The Drawings tab has View Drawing Record on the latest winner and on every
draw: a dialog with the check result, method, seed, receipt and the entrant
table (winner highlighted), and Print Record (a plain printable page). A draw
made before this says "This Drawing Was Made Before Drawing Records Were
Kept."

## 6. Promotion results

On the Analytics tab (`PromotionResultsPanel.jsx`, `GET /api/promotions/results`,
`src/lib/commander/promotionResults.js`), owner, manager and admin: for each
promotion with hours or weekdays, over the last 2, 4, 6 or 8 weeks, hours
played and the average waitlist length during its windows against the same
weekday and hours on days it did not run (before it was created, outside its
dates); when there is no such day, the same hours on weekdays it never runs;
otherwise "No Comparable Hours Without It". Printed as "Hours Played +12%
During Happy Hour" and "Average Waitlist +36% During Happy Hour", with the
raw averages and window counts under them.

Data used: `commander_table_sessions` (seat time; paused minutes taken off),
`commander_waitlist_history` (one row when a player leaves the list, with
`wait_time_minutes`, so the wait is the interval ending at the row's time)
and the live `commander_waitlist`. Limits, stated on the panel:
- Past on/off status of a promotion is not recorded anywhere, so a window
  counts as "with" whenever the promotion was configured to run.
- Hours played covers rooms that seat players through time-billing sessions;
  seats recorded only in `commander_table_seats` have no history of when
  they ended and are not counted.
- Waitlist history rows are written by the waitlist routes on remove and by
  the seat function on seat; entries removed by other paths (if any) are not
  in it.
- At most 20,000 rows per source are read (the panel says when capped).

## 7. Splitting promotions.js into lazy tab components (second PR)

`pages/commander/promotions.js` went from about 3,070 lines to about 2,180.
Each tab's content is its own component under
`src/components/commander/promotions/tabs/` (`PromotionsTab`, `HighHandsTab`,
`PromoCodesTab`, `AnalyticsTab`; Drawings is the existing `DrawingPanel` and
Ledger the new `PromotionsLedgerTab`), each loaded with `next/dynamic` when the
tab is first rendered. The page keeps all state, effects and handlers and
passes what a tab reads in one `ctx` object; the JSX moved unchanged, so the
behaviour is the same. `HighHandCard` moved with the High Hands tab. The
shared constants and helpers (`HAND_RANKS`, `TYPE_FILTER_OPTIONS`,
`isPromoActive`, `formatHandRankLabel`, `extractError`, `PAYOUT_ROLE_REASON`)
are in `tabs/promotionsShared.js`; the page re-exports `isPromoActive` and
`formatHandRankLabel`. `npm run lint:undef` was used to prove every name a
tab reads is passed in or imported. Source pins in four older tests now read
the page together with its tab files.

## Tests

- `tests/unit/promotionRoles.law.test.js` (law + table).
- `tests/unit/promotions-operations-rules.test.js` (25): schedule, period
  boundaries, Promotions Now, ledger and report, drawing record (including a
  tampered list failing the receipt), results, big-win body.
- `tests/unit/promotions-operations-routes.test.js` (13), real handlers on
  the in-memory database with real auth: an ended period is Ready To Award on
  two reads with zero writes and no cage row; Promotions Now offers Award
  Winner enabled for a manager and not for floor; a BBJ payout puts "Bad Beat
  Jackpot Hit" on the TVs through the real takeover route (and its activity
  log), not when the room turned it off, and a second payout click is refused
  with one cage row; Close Period award announces once and a second click
  pays nothing; the setting is refused to floor; an award approved by a
  staff row stored as "Manager"; a draw stores a record that verifies and an
  old draw reports none; the ledger for floor (and 403 for a dealer, 400 for
  a reversed range); results for a manager (403 for floor); `status=active`
  leaves out a promotion outside its hours with no write.
- The tab split: every unit test and the promotions e2e spec pass; the spec
  also opens every tab once and checks each loads its content with no page
  error.
- Updated pins: `promotions-displays-backlog.test.js`,
  `comps-high-hands-audit.test.js`, `qaWave2F.law.test.js`.
- `tests/e2e/promotions-operations.spec.ts` (Chromium, every API mocked):
  Promotions Now lists items; Award Winner asks first, sends nothing before
  the confirm, then sends the pay with `close_period` and the period PATCH;
  floor sees Award Winner, Mark Paid and Big Wins disabled and can Verify;
  empty state; Ledger report, filter and CSV download; View Drawing Record
  with entrants and the old-drawing message; Analytics results sentences.

## Not done

- No drop history for progressive jackpot cards: "Add Drop" changes
  `commander_progressive_jackpots.current_amount` and writes no row, so the
  ledger cannot list those drops (the report counts the pool's amount as
  held). A drop row needs a table or a column for it.
- Nothing was paid, voided, drawn, broadcast or put on a real TV.
