# Cashier runbook

What the cage's errors mean, how to read the cashier probe and the nightly
cage reconciliation, and how to undo a wrong registration or a duplicate
charge. Added 2026-12-18 with `/api/internal/cashier-probe` and
`/api/internal/cage-reconciliation` (changelog
`docs/changelog/2026-12-18-cashier-probe-and-reconciliation.md`).

## 1. Error codes

Codes are returned as `error.code` (tournament routes) or top-level `code`
(cashier routes). The message beside them is what the cashier sees.

### Member lookup (Cashier scan: `POST /api/commander/members/scan`, `src/lib/commander/memberQrLookup.js`)

| Code | Meaning | What to do |
|---|---|---|
| `QR_REQUIRED`, `INVALID_QR_FORMAT`, `INVALID_MOBILE_PASS` | Nothing usable was scanned. | Rescan, or search the member by name. |
| `NOT_FOUND` (404) | No member with that card in this room. | Search by name; enroll if new. A 404 falls through to search on the Cashier page. |
| `CARD_OTHER_VENUE` (403) | The card belongs to another club. No details are shown on purpose. | Ask for this club's card. |
| `CARD_REVOKED`, `CARD_REPLACED` | An old or revoked card. A security alert is filed. | Use the member's current card (Members page). |
| `AMBIGUOUS_CARD`, `AMBIGUOUS_PHONE` | More than one member matches. | Search by name and pick the right one. |
| `MEMBER_BANNED`, `MEMBER_SUSPENDED`, `SELF_EXCLUDED` (403) | The member may not play. Terminal: the page never falls through to search. | Do not register. Manager handles. |
| `MEMBERSHIP_PAYMENT_REQUIRED` | Membership must be paid first. | Sell the membership on the Cashier page. |
| `EXCLUSION_CHECK_UNAVAILABLE`, `CARD_VERIFICATION_UNAVAILABLE` (503) | A required check could not be read. Fail-closed. | Retry. If it persists, the database is degraded (check the probe below). |
| scan velocity lock (423) | Too many scans of one card in a short time. | Manager badge or PIN override. |

### Tournament registration (`POST /api/commander/tournaments/<id>/register`)

| Code | Meaning | What to do |
|---|---|---|
| `ALREADY_REGISTERED` | The player (by account or member card) already has a live entry. | Check the roster. Nothing was charged for this attempt. |
| `IDEMPOTENCY_KEY_REUSED` | The same registration attempt was resubmitted for a different player. | Start a new registration. |
| `REGISTRATION_CANCELLED` | This attempt's entry was cancelled after it was submitted. | Start a new registration. |
| `TICKET_ALREADY_SUBMITTED` | The registration ticket was already used. | Review the roster and the cage payment before taking money again. |
| `REGISTRATION_CLOSED`, `LATE_REG_CLOSED`, `TOURNAMENT_FULL` | Event not open, late registration over, or field full with alternates refused. | Floor decision. |
| `MEMBER_NOT_IN_VENUE`, `WRONG_VENUE` | The member card or the event belongs to another room. | Check the selected club. |
| `MEMBER_LOOKUP_FAILED`, `GATE_CHECK_FAILED`, `EXCLUSION_CHECK_UNAVAILABLE` (503) | A registration check could not be evaluated. Nothing was written. | Retry; the same attempt is safe to repeat. |
| `SELF_EXCLUDED`, `MEMBER_BANNED`, `MEMBER_SUSPENDED`, `LIMIT_EXCEEDED` | The player may not register (exclusion, status, or daily spend limit). | Do not register. |
| `REENTRY_NOT_ELIGIBLE`, `REENTRY_PLAYER_MISMATCH`, `ORIGINAL_ENTRY_NOT_FOUND` | Re-entry is for a busted entry of the same player. | Use Rebuy for a live player. |
| `BOUNTY_REENTRY`, `BUST_NOT_RECORDED` | A bounty event sells no rebuys: a knockout was paid for. | The Cashier's Rebuy key makes a new entry once the bust is recorded at the table. |
| `PRIZE_RECORDED` | The busted player has a prize recorded. | The Director clears the prize first. |
| `DAY_BAGGED` | Stacks are bagged for the day. | Rebuy when play resumes. |
| `INVALID_PAYMENT_METHOD` | A buy-in, entry, rebuy or add-on was sent with something other than cash or chips. Players never buy in with a card. | Take it in cash or chips. |
| `INVALID_IDEMPOTENCY_KEY`, `INVALID_TICKET`, `MISSING_FIELDS` | A malformed request (a client bug, not a cashier error). | Report it. |
| `CROSS_EVENT_CONFLICT`, `FREEROLL_HOURS_SHORTFALL`, `UNBALANCED_SPLIT_TENDER`, voucher codes | Event rules refused the entry. | Floor decision. |
| `SERVER_ERROR` (500) | Unexpected. Server log line `[tournaments/register]` has the cause. | Retry the SAME attempt (the screen keeps its key, so it cannot double-charge), then check the roster. |

### Cashier ledger (`/api/commander/cashier`, `/api/commander/cashier/*`)

| Code | Meaning | What to do |
|---|---|---|
| `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_CONFLICT` | Every cage write carries a one-use key; a repeat returns the original row, a key reused for something else is refused. | A reuse means a client bug or a manual replay; review the original row. |
| `VOID_REASON_REQUIRED` | A void or refund needs a reason. | Enter one. |
| `DAY_CLOSED` | The transaction's business day is closed. | Correct it with a manager adjustment on the open day instead. |
| `INVALID_OPENING_BANK` | The opening bank entered on `PATCH /api/commander/cashier` (`set_opening_bank`) is missing, negative, or above $10,000,000. | Enter a valid opening bank between $0 and $10,000,000. |
| `BUSINESS_DATE_CHANGED` | The room rolled over to a new business day before the opening bank save arrived. | Refresh the Cashier page and confirm the current business day before saving. |
| `MANAGER_APPROVAL_REQUIRED`, `DUAL_CUSTODY_CHECK_UNAVAILABLE` | Above the room's Dual Custody Threshold (or high-dollar cash-out threshold, default $5,000) a manager or owner must approve. | Manager PIN. |
| `SECOND_FACTOR_REQUIRED` | The room's policy requires an authenticator code for cage money. | Sign in with the linked account and code. |
| `MEMBER_NOT_FOUND`, `INVALID_MEMBER`, `MEMBER_CHECK_UNAVAILABLE` | The member id on the transaction could not be verified. | Reselect the member. |
| `SELF_EXCLUDED`, `MEMBER_BANNED`, `MEMBER_SUSPENDED`, `LIMIT_EXCEEDED`, `EXCLUSION_CHECK_UNAVAILABLE` | Responsible Gaming check blocked the member-linked inflow (`buy_in`, `add_on`, `time_purchase`, `membership`, or `/api/commander/cashier/chip-preorder`), or could not be read (503 fail-closed). Cash-outs and voids are never blocked. | Do not take money in from an excluded, banned, suspended, or over-limit member; retry on 503. |
| `COMP_REQUIRES_MEMBER` | A `comp` buy-in or split-tender comp leg was submitted with no member card selected. | Select the member card before redeeming comps. |
| `INSUFFICIENT_COMP_BALANCE` | The member's `comp_balance` is lower than the comp amount requested (or was spent concurrently). | Reduce the comp amount or use another tender. |
| `UNBALANCED_SPLIT_TENDER` | A two-leg `split_tender` buy-in or add-on did not have two distinct valid payment methods summing to the transaction total. | Balance the two tender legs to match the total. |
| `INVALID_DENOMINATIONS` | The optional strap/bill and chip `denominations` breakdown on `/api/commander/cashier/drawers` open or close contained negative, unknown, or non-numeric entries. | Enter valid non-negative counts for each denomination. |
| `BOX_BELONGS_TO_ANOTHER_MEMBER` (player boxes) | The box number is another member's box. | Check the box number. |
| `IDENTITY_CONFIRMATION_REQUIRED` (player boxes, markers) | The box or marker is under a name only; money out needs the cashier to confirm who the player is. | Confirm identity in the dialog. |
| `MEMBERSHIP_NOT_POSTED` | A membership sale or refund did not post. | Retry the same request. |

### Elsewhere

- `PLAYER_HAS_LIVE_ENTRY` (`entries/<entryId>/restore`): undoing an elimination would give a player who already re-entered two stacks. Cancel or eliminate the re-entry first.
- `ID_EXPIRY_REQUIRED` (member records, `src/lib/commander/memberIdTypes.js`): a temporary paper ID needs its expiry date.
- `REFUND_CHECK_UNAVAILABLE` (`entries` DELETE): the buy-in to refund could not be read; nothing was cancelled. Retry.
- Cancel A Registration answers: section 4.

## 2. The cashier probe

`GET https://smarter.poker/api/commander/internal/cashier-probe`, hourly, via
the Open Claw dispatcher and a hub relay that adds `X-Probe-Ticket` (or the
CRON_SECRET bearer). Each run is in `cron_execution_log` as
`/commander/internal/cashier-probe`.

In the sandbox venue (`CASHIER_PROBE_VENUE_ID`) it scans the probe member,
registers them into the probe tournament, checks the entry and its buy-in row
(type `buy_in`, the tournament, the buy-in plus fee, note starting with
`[MEMBER:<member id>]`), voids the buy-in with the Cashier void, cancels the
entry with the staff unregister and checks both took.

Before that undo it pays the same entry a prize: the payout (5) is recorded as a
deal (`PUT payout`, which leaves the entry's status alone), paid with Pay, a
second Pay must be refused, the payment is voided and the recorded payout
cleared. The single payout form is not used: it marks the entry `cashed`, and a
cashed entry can never be cancelled again before the start.

Before the payout it proves seeding adoption (`src/lib/probe/cashierProbeAdoption.mjs`,
2026-12-22): it calls `commander_adopt_live_entry` on the registered entry the
way the freeroll seeders and the league Championship Final do for a qualifier
known by member card (no account, the probe member's id, the marker
`probe_adoption_check`, no stack and no seat). The answer must be that same
entry, the member must still have exactly one live entry, and the entry must
keep its status, stack and seat. `adoption_undo` then writes the entry's
metadata back without the marker and the two keys the function stamps. No
freeroll is created.

After the payout it takes a paid rebuy and a paid add-on on the same entry
(`src/lib/probe/cashierProbeCharges.mjs`, 2026-12-22), through the real
`POST /api/commander/tournaments/<id>/entries/<entryId>/rebuy` and `.../addon`,
each with an idempotency key, and sends each a second time with the same key.
The second answer must be the replay (200, `replayed: true`), with still one
cash row, tagged `[MEMBER:<member id>]`, reading as that kind of charge for that
entry. Each row is voided with the Cashier void and the books must be as they
were. This is the 2026-12-17 incident: a paid member rebuy retried with its key
was answered `MAX_REBUYS_REACHED` instead of the original charge, so a cashier
could collect twice. The rebuy goes first because it puts the entry in play
(status `active`), which an add-on needs. The add-on must also leave exactly one
receipt queued for the room printer; the probe voids it with the charge.

### Rebuys, copies and add-ons (2026-12-24)

- A rebuy (`rebuy.js`, `commander_txn_tournament_rebuy` with `p_reseat`) puts the
  same entry back in with a new stack at another table when one has a chair, else
  at the old one, else first come on the alternates list. The dealer there checks
  the receipt. When the event sells no rebuy but late registration is open, the
  same Rebuy key makes a new entry at the full buy-in, seated the same way.
- Its receipt always prints, a replayed answer included. If this computer's
  printer does not take it, it goes to the room printer as a `rebuy` job. The
  window says which, and `Print Rebuy Receipt` prints it again.
- Copies: More Cashier Tools, `Receipt Copies To Print In This Room`, one choice for every computer in the room. Two (player, dealer) or
  three (and cashier / casino). Saved with the room.
- Add-ons are taken by the dealer on the table's tablet only. The receipt is an
  `addon` print job; it prints at whichever station prints `table_break`. Nothing
  comes out when no such station is open: the job waits in the Print Station queue.

- Voiding a rebuy or an add-on (Transaction Log) also puts the player back: seat,
  chips, count and finishing place. `CHARGE_NOT_VOIDED` (409): an add-on taken after
  the rebuy is voided first. `VOID_UNCONFIRMED` (503): look at the original row, then
  try again. A player who has already busted again keeps that result; only the money
  goes back, and the message says so.
- Add-on cash stays under `Add-On Cash At Tables` until a cashier presses Received.
  Until then it is not in Expected Cash.
- The room printer is on when a Print Station with Auto Print and Table Break, or
  CloudPRNT, asked for jobs in the last 150 seconds. Jobs over six hours old never
  print by themselves.
- Rehearse it with `tournament-money-practice-run.md`.

The probe takes the add-on while the rebuy stands, then voids the add-on, then the
rebuy, and each undo must leave the entry as that charge found it.

The probe tournament must allow both, or `rebuy` / `addon` fails with
`PROBE_TOURNAMENT_NOT_CONFIGURED` (never a skip). Set on the sandbox tournament
(`CASHIER_PROBE_TOURNAMENT_ID`): `allows_rebuys` true, `rebuy_amount` above 0,
`max_rebuys` 1 (with no cap a retry that is not replayed is not refused, so the
regression could not show), `rebuy_end_level` empty or at least 1,
`allows_addon` true, `addon_amount` above 0.

Once per business day it works a cash drawer of its own: opens one with 100,
sends the same open again (one drawer) and a different open (refused), takes a
10 buy-in and voids it (the row joins the drawer and comes back out of it), adds
50 (sent twice, one move), drops 20, and closes with 130 counted, nothing over
or short. A closed drawer cannot be deleted, so this is one row a day. The other
hours say `cashier_drawer ... DONE_TODAY` under `skipped[]`; that is not a
failure. A drawer whose check failed is closed with the note `Cashier Probe
Incomplete` and does not count, so the next hour checks again and the alert
(two failures in a row) still goes out. Expect one extra row an hour until the
fault is fixed.

Then it does one of each cage operation, and voids each through its own void
before the next starts:

| Operation | Through | Amount |
|---|---|---|
| `cash_buy_in` (sent twice with one key, looked up by that key, signed and verified as a digital receipt before and after void, plus `title31_check`) | Cashier POST, `GET /api/commander/cashier?attempt_key=`, `POST /api/commander/receipts/sign-cashier`, `GET /api/public/verify-receipt`, `GET /api/commander/cashier/title31`, Cashier void | 10 cash |
| `cash_out` | Cashier POST, Cashier void | 10 cash |
| `chip_fill`, `table_credit` (table 1) | Cashier POST, Cashier void | 10 chips |
| `add_time` (60 minutes) | `cashier/prepaid` POST and PATCH | the room's hourly rate (10) |
| `membership` (weekly plan) | `cashier/membership` POST and PATCH | 10 cash |
| `fill_ticket` (chip runner ticket, table 1, `src/lib/probe/cashierProbeTicket.mjs`) | `cashier/fills` POST and GET, moves no money | 10 |
| `opening_bank_check` (sandbox opening bank round-trip, `src/lib/probe/cashierProbeExtended.mjs`) | `PATCH /api/commander/cashier` (`set_opening_bank`), `GET /api/commander/cashier`, restores prior `last_open_day` | 250 |
| `chip_preorder_check` (sandbox chip pre-order round-trip, `src/lib/probe/cashierProbeExtended.mjs`) | `/api/commander/cashier/chip-preorder` POST, GET and PATCH, removes sandbox pre-order | 10 |
| `player_box_check` (sandbox box `PROBE-BOX-1` deposit, idempotent replay, withdrawal and cleanup, `src/lib/probe/cashierProbeExtended.mjs`) | `/api/commander/cashier/player-boxes` POST and GET, removes `PROBE-BOX-1` | 10 |

Each has the steps `<name>` (the route accepted it), `<name>_confirm` (exactly
one ledger row, right type, amount, method and member or table; the drawer net
of the Cashier summary and the member moved by exactly that), `<name>_undo`
(the void) and `<name>_undo_confirm` (live ledger rows, drawer net, card
minutes, comps and membership exactly as before the run). While `cash_buy_in`
is live, `cash_buy_in_receipt` mints a signed cashier receipt token and verifies
it is authentic and unvoided, `title31_check` confirms the room's Title 31
aggregation returns finite `ctr_count` and `mtl_count` totals, and after the
void `cash_buy_in_receipt_voided` confirms the token now verifies as voided and
cannot be re-signed (HTTP 409). For `fill_ticket`, `src/lib/probe/cashierProbeTicket.mjs`
creates a chip runner ticket, confirms it appears in `GET /api/commander/cashier/fills`,
cancels it, and removes its own cancelled ticket from `commander_venue_settings.desk_customization`
atomically so nothing accumulates; tickets anyone else asked for are never touched.

It calls the real route handlers in-process with a staff session for
`CASHIER_PROBE_STAFF_ID`. A run is expected to take about 25 seconds, about 32
when the day's drawer is due. The drawer check does not start later than 22
seconds in, and no operation later than 38; the hub relay gives up at 55.

Reading the answer: `steps[]` has `name`, `ok`, `ms`, `detail`, `code`.
`failure_code` and `failed_steps` lead the 500 body. `skipped[]` names every
step that was not checked and why; a skipped step alone never fails the run.

A room provisioned before 2026-12-18 has no time rate, plan or dealer
rotation, so `table_credit`, `add_time`, `membership`, `fill_ticket`,
`opening_bank_check`, `chip_preorder_check` and `player_box_check` are skipped with
`PREREQUISITE_MISSING`. Running `scripts/sandbox/extend-cashier-sandbox.sql`
once adds them and marks the room; after that a missing one is a failure.

| Failing step | Likely cause |
|---|---|
| `config` (`PROBE_NOT_CONFIGURED`) | One of the four env vars is missing on the Vercel project. |
| `sandbox_guard` (`SANDBOX_REFUSED`) | Refused before any write. The detail says why: venue not flagged sandbox, it is the floor sandbox venue, the tournament started or has no buy-in, member or staff row linked to an account, staff row inactive or without a cage role. Fix the sandbox setup, never the guard. |
| `no_run_in_progress` (`RUN_IN_PROGRESS`) | Another run wrote within the last 90 seconds and may still be going. Nothing was written. Run it again in two minutes. |
| `no_leftover_ledger_row` (`LEFTOVER_LEDGER_ROW`) | An earlier run was cut off with a cage operation live. This run voided it (`leftover_void_ledger_row`); look at that earlier run. Only rows processed by the probe's staff row, in the sandbox, with a key the probe makes are touched. |
| `read_books` (`LEFTOVER_NOT_CLEANED`) | That cleanup void was refused, so no cage operation was started. The `leftover_void_ledger_row` detail has the route's reason; void the row on the sandbox's Transaction Log if it does not clear. |
| `no_leftover_drawer` (`LEFTOVER_DRAWER`) | An earlier run was cut off with its drawer open. This run closed it at what it should hold (`leftover_close_drawer`, note `Cashier Probe Recovery`). Look at that earlier run. |
| `no_leftover_drawer` (`DRAWER_NOT_OURS`), `drawer_day` (`DRAWER_STILL_OPEN`) | The probe's staff row holds a drawer the probe did not open, or one that would not close. It was left alone and no drawer was checked; everything else was. Nobody can sign in as that staff row, so find out who wrote it, then close it on Cashier Drawers with a manager's PIN. |
| `no_leftover_ticket` (`LEFTOVER_TICKET`) | An earlier run was cut off with its chip runner ticket in the list. This run cancelled and removed it. |
| `no_leftover_opening_bank` (`LEFTOVER_OPENING_BANK`) | An earlier run was cut off before restoring the sandbox opening bank. This run cleared the leftover probe record. |
| `no_leftover_preorder` (`LEFTOVER_PREORDER`) | An earlier run was cut off with a sandbox chip pre-order still present. This run cancelled and deleted it. |
| `no_leftover_player_box` (`LEFTOVER_PLAYER_BOX`) | An earlier run was cut off with `PROBE-BOX-1` still present. This run removed `PROBE-BOX-1`. |
| `no_leftover_entry` (`LEFTOVER_ENTRY`) | An earlier run did not undo itself. This run undid it; look at that earlier run's failure. |
| `scan_member` | The cashier scan is broken (or the probe card changed). |
| `register_left_nothing` (`REGISTER_LEFT_ENTRY`) | Registration answered with an error after writing the entry. It was undone; treat as a registration incident. |
| `register` | Registration is broken; `code` is the route's own code (table above). |
| `confirm_entry`, `confirm_buy_in_row` | Registration answered 201 but did not write what the cage relies on (entry, member link, tagged buy-in row). Money-affecting: treat as an incident. |
| `undo_void_cash_row` | The Cashier void is broken, or the room's dual custody / second factor now refuses the probe's role (make the probe staff a manager, keep the buy-in under the threshold). |
| `undo_cancel_entry`, `confirm_undo` | The unregister did not cancel the entry or the buy-in stayed live. |
| `cash_buy_in`, `cash_out`, `chip_fill`, `table_credit`, `add_time`, `membership` | That cage operation is broken; `code` is the route's own (section 1). `PREREQUISITE_MISSING`: the extended room lost its rate, plan or rotation; run the extension SQL again. |
| `cash_buy_in_retry` | The same buy-in sent again was not answered with the original transaction. A double tap can charge twice: treat as an incident. |
| `cash_buy_in_lookup` (`LOOKUP_WRONG`, `LOOKUP_FAILED`) | "Was it recorded?" answers wrongly. After a lost answer the Cashier page would tell the cashier the wrong thing: treat as an incident. |
| `cash_buy_in_receipt` (`RECEIPT_SIGN_FAILED`, `RECEIPT_TOKEN_MISSING`, `RECEIPT_VERIFY_FAILED`, `RECEIPT_VERIFY_WRONG`) | Signing or verifying a live cashier digital receipt failed, or the verification payload did not report `authentic: true`, `voided: false`, `kind: 'cashier'`. Check `COMMANDER_STAFF_SESSION_SECRET` / receipt signing keyring. |
| `cash_buy_in_receipt_voided` (`RECEIPT_VERIFY_FAILED`, `RECEIPT_VOID_WRONG`) | After voiding the buy-in, public receipt verification still treated the receipt as authentic/unvoided, or `POST /api/commander/receipts/sign-cashier` did not refuse re-signing with 409. Treat as a receipt-integrity incident. |
| `title31_check` (`TITLE31_FAILED`, `TITLE31_WRONG`) | `GET /api/commander/cashier/title31` failed or returned non-finite `ctr_count` / `mtl_count` compliance totals. |
| `payout_record`, `payout_pay`, `payout_confirm` | A prize cannot be recorded or paid, or paying it did not write one tagged cash-out row and mark the entry paid. |
| `payout_pay_again` (`PAYOUT_PAID_TWICE`) | A second Pay was not refused. A prize can leave the drawer twice: treat as an incident. |
| `payout_undo_void`, `payout_undo_clear`, `payout_undo_confirm` | The payment could not be voided, or the entry is still paid or owed. The next run finishes it. |
| `payout` (skipped, `STOPPED`) | Not started because the registration or the books before it were already wrong; see the failing step. |
| `adoption_check` (`ADOPTED_ANOTHER_ENTRY`, `ADOPTION_WRONG`, `ADOPTION_FAILED`, `ADOPTION_IDENTITY`) | Seeding would give this player a second seat or the wrong entry (another id, two live entries), moved an entry it was given no stack or seat for, or the function is missing or failing (migration 20261218160712). A qualifier who also registered would be seated twice or abort the seeding: treat as an incident before the next freeroll or league final. `ADOPTION_IDENTITY`: the probe entry has an account; use a member card with none. |
| `adoption_undo` (`UNDO_INCOMPLETE`) | The marker could not be taken back off the probe entry. Harmless to money; the entry is cancelled by the undo anyway. |
| `charge_settings` | The probe tournament's rebuy and add-on settings could not be read; neither charge was taken. |
| `rebuy`, `addon` (`PROBE_TOURNAMENT_NOT_CONFIGURED`) | The sandbox tournament does not allow a paid rebuy or add-on; the detail says which setting. Set them as above. Any other code is the route's own (`CHARGE_FAILED` when it had none); `FIRST_SEND_REPLAYED`: a new key was answered as a replay. |
| `rebuy_retry`, `addon_retry` (`MAX_REBUYS_REACHED`, `ADDON_ALREADY_TAKEN`, `RETRY_REFUSED`, `RETRY_NOT_REPLAYED`) | A paid charge sent again with its key was refused or charged again instead of replayed: the 2026-12-17 incident. A double tap can make the cashier collect twice: treat as an incident. Check `src/lib/commander/tournamentChargeReplay.js` reads the note with `noteBody`. |
| `rebuy_confirm`, `addon_confirm` (`CHARGE_WRONG`) | The charge did not leave exactly one live cash row of the right amount, tagged to the member and naming the entry, or the entry's rebuy count or add-on flag, or the drawer net, is wrong. |
| `rebuy_seat` (`REBUY_NOT_SEATED`) | The probe tournament has tables and the rebuy left its entry without a seat at one. Check `commander_claim_open_seat` and the tables' `tournament_id`. |
| `rebuy_undo`, `rebuy_undo_confirm`, `addon_undo`, `addon_undo_confirm` | The charge could not be voided or the books did not come back; the next run voids what is left (its key `cashier-probe:<id>:rebuy` or `:addon` marks it as the probe's). |
| `rebuy`, `addon` (skipped, `STOPPED`) | Not started: the registration or the books before it were wrong, the rebuy was charged twice, or the rebuy that puts the entry in play did not land. See the failing step. |
| `drawer_open`, `drawer_open_retry`, `drawer_second_open` | A drawer cannot be opened; a repeated press made a second one; one person could hold two. |
| `drawer_buy_in_confirm`, `drawer_buy_in_undo_confirm` | A sale did not join the open drawer of the person who took it, or its void did not come back out of it. A cashier's count would be wrong: treat as an incident. Check the two triggers on `commander_cash_transactions` (migration 20261218191243). |
| `drawer_add`, `drawer_add_retry`, `drawer_drop`, `drawer_moves_confirm` | Cash to or from the bank is refused, counted twice or wrong. |
| `drawer_close`, `drawer_close_confirm` (`DRAWER_CLOSE_WRONG`) | The close was refused, or an exact count came out over or short. |
| `fill_ticket`, `fill_ticket_confirm`, `fill_ticket_undo`, `fill_ticket_undo_confirm` | Chip runner tickets cannot be created, listed or cancelled. No money is involved. |
| `opening_bank_check` (`OPENING_BANK_SET_FAILED`, `OPENING_BANK_READ_FAILED`, `OPENING_BANK_WRONG`) | Saving `set_opening_bank` failed, `GET /api/commander/cashier` `summary.opening_bank` did not reflect it, or restoring the prior opening bank state did not complete. |
| `chip_preorder_check` (`PREORDER_CREATE_FAILED`, `PREORDER_LIST_FAILED`, `PREORDER_WRONG`, `PREORDER_CANCEL_FAILED`) | Creating, listing, cancelling or cleaning up a sandbox chip pre-order failed. |
| `player_box_check` (`PLAYER_BOX_DEPOSIT_FAILED`, `PLAYER_BOX_REPLAY_FAILED`, `PLAYER_BOX_REPLAY_WRONG`, `PLAYER_BOX_WITHDRAW_FAILED`, `PLAYER_BOX_WRONG`, `PLAYER_BOX_LIST_FAILED`) | Depositing into `PROBE-BOX-1`, replaying the same idempotency key without double-crediting, withdrawing back to zero or cleaning up `PROBE-BOX-1` failed. |
| `<operation>_confirm` (`LEDGER_ROW_COUNT`, `OPERATION_WRONG`) | The route said yes but the ledger, the drawer net or the member is not what it should be. Money-affecting: treat as an incident. |
| `<operation>_undo`, `<operation>_undo_confirm` | The void was refused, or did not put the ledger, drawer, card minutes or membership back. Later operations are skipped as `STOPPED`, and the next run cleans up first. |
| `books_after_registration` | The registration's undo left money live; the cage operations were not started. |
| `time_budget`, `drawer_time_budget` (`TIME_BUDGET`) | The run reached its limit (38 seconds, 22 for starting the drawer); the detail names the operations not checked. The cage or the database is slow. |

The probe sandbox must be its own venue: the floor sandbox probe refuses any
venue with money or tournaments in it. A venue with real history cannot be
turned into a sandbox (database trigger), so create the cashier sandbox fresh
with `scripts/sandbox/provision-cashier-sandbox.sql`, which prints the four env
values.

Between probe runs, System Info, Venue Scanner & Station Health, Cashier
Failures lists every cage request the server turned away, by code.

## 3. The nightly cage reconciliation

`GET https://smarter.poker/api/commander/internal/cage-reconciliation`, daily
05:10 America/Chicago. Logged as `/commander/internal/cage-reconciliation`.

For each venue with cage rows in its previous business day it computes the
expected drawer four ways: `cashier_summary` (`summarizeCashierDay` exported from
`pages/api/cashier.js`), `close_day` (Close Day), `z_report` (Shift Handoff / Z
tape) and `raw_ledger` (a direct sum). More than one cent apart is a finding:
`venue_id`, `business_date`, `figures`, `disagreeing` (legs away from the
majority), `reference`, `spread`. It also runs `auditDeskCustodyInvariants`
(`src/lib/commander/cageReconciliationCheck.js`) over each checked venue's
`desk_customization` to verify non-negative Cage Vault balances (`cage_vault`),
valid active Player Marker bounds (`player_markers`), and non-negative Player
Safe-Deposit Chip Box balances matching their complete signed history within one
cent (`player_chip_boxes`). A venue that cannot be read is in `errors`.
Either fails the run.

Title 31 by member (2026-12-22). For the same venue-day every member's Title 31
cash in and cash out is computed twice: with the cashier's own Title 31 member
code (`pages/api/cashier/title31.js`: `resolveLinkedMembers`, the member's
settlement history, `title31OwnerOf`, `aggregateAsOnePlayer`, the same code
`GET /api/commander/cashier/title31?member_id=` runs) and as a raw sum of the
day's live cash rows whose note carries `[MEMBER:<member id>]`. The members
compared are everyone a row is tagged to or tied to by a table session;
`title31_members_compared` says how many. A side more than one cent apart is a
finding with `check: title31_by_member`, `member_id`, `figures`
(`title31_cash_in`, `raw_cash_in`, `title31_cash_out`, `raw_cash_out`),
`disagreeing`, `direction` (`title31_higher` or `raw_higher` per side) and
`spread`; the 500 answers `TITLE31_BY_MEMBER_DISAGREE` when it is the first
finding. `title31_higher`: member cash with no tag (a writer that did not tag
the row, or a sale settled for the member without one): find the row's writer
and make it tag, as `src/lib/commander/cashMemberTag.js` requires. `raw_higher`:
the Title 31 code left out cash tagged to the member (its classifier or
ownership rule): fix that code. Never edit the rows.

What a finding means: two screens are telling the cage different numbers for
the same day. The raw ledger is the arithmetic truth over the rows; a screen
that disagrees with it has a defect in its own computation (the 2026-12-17
cashier bar that left out the opening bank is the example). Fix the screen's
function, never the rows. Nothing is changed by the check.

**Daily analytics (2026-12-25).** The same run stores each real room's finished
business days in `commander_analytics_daily` (`analytics_rollup` on the run
record). An error that starts `Daily Analytics:` names the venue and the date
that could not be stored; the reports for that day are missing until a later
run stores it. Nothing to do by hand: the next night looks back 30 days. A
manager can store one day at once with Refresh on Daily Analytics.

## 4. Undoing mistakes with the existing UI

**A duplicate charge** (the same buy-in recorded twice): Cashier page,
transaction list, choose the duplicate, Void (within 15 minutes) or Refund,
enter the reason. Above the Dual Custody Threshold a manager or owner PIN is
required. The original row is marked voided and a matching void audit row and
receipt are written. Day closed already: the void is refused (`DAY_CLOSED`);
record a manager adjustment on the open day instead.

**A wrong registration** (wrong player or wrong event): Cashier page, More
Cashier Tools, Cancel A Registration. Pick the event and the player, choose the
reason, Cancel Registration. Before the start every cage payment for THAT entry
(buy-in and add-ons, matched by the entry, never by name) is voided and the
message says how much to hand back. Above the Dual Custody Threshold it asks for
a manager or owner PIN. Then register the right player as a new registration.

| Answer | Meaning | What to do |
|---|---|---|
| `DAY_CLOSED` | The buy-in is on a closed business day. | Reopen that day with the Owner PIN, or Cancel Without A Refund and record the payout on the open day. |
| `REFUND_NOT_LINKED` | A live buy-in under this name does not say which entry it paid for (recorded before 2026-12-17). Nothing was changed. | Find it on the Transaction Log, void it if it is this player's, then Cancel Without A Refund. |
| `ENTRY_NOT_LIVE` | The entry is busted, paid or won. That is a result, not a registration. | Use the Tournament Director pages. |
| `ENTRY_CHANGED` | Another screen changed the entry first. | Refresh and check it. |
| No answer, or a 500 | The request may have stopped half way. | Press Cancel Registration again. It finishes what is left and never refunds twice. |

After the event has started the seat is freed but the buy-in is NOT refunded;
void it on the Transaction Log if money goes back.

## Cashier drawers (2026-12-18)

- A cashier opens their own drawer with the Drawers key on the Daily Cage Drawer.
  Rows join it by the PIN that took the money. No drawer: the main bank.
- **Close Day says a drawer is not closed:** press Drawers on the Daily Cage Drawer, then Count
  And Close. A manager's PIN can close anyone's drawer.
- **A drawer says Being Counted:** a close was started and not finished. Count And
  Close finishes it; Keep Open puts it back to work. Sales meanwhile go to the
  main bank.
- **Main Bank says Close The Earlier Day's Drawer First:** a drawer was left open
  overnight. Close it; its difference belongs to the day it was opened.
- **The nightly check names "<cashier> drawer":** the recorded expected cash no
  longer follows from its rows. A row was changed outside the cage's routes.
  Compare the drawer's `expected_cash` with its rows (`drawer_id`,
  `void_drawer_id`) and moves. Never edit the closed drawer.

## Station Check (2026-12-18)

- More Cashier Tools, Station Check: one minute on each device that takes money.
  Ask for it first when a room says a printer, scanner, drawer or PIN pad "does
  not work": the answer names the part and the device.
- Results are `commander_activity_log` rows, event type `station_check`
  (`metadata.station`, `device`, `results`). No card number or PIN is kept.
- Opening the drawer needs a staff PIN and is logged as No Sale, as always.

## When The Cage Goes Down (2026-12-22)

Commander has no offline mode. When the room's internet drops, the cage keeps
working on paper and the paper is entered afterwards, row by row, into the
same ledger.

**Before it happens.** Print a stack of blank slips and keep them at the
window: `/commander/cashier/cage-down-slip?count=10` (also Print Blank Slips on
the entry screen). Each sheet has its own serial (`CD-YYMMDD-XXXX`), 15
numbered rows (time, member card number or name, type, amount, cash or other,
cashier initials, notes) and the venue name. The page needs no network once
open, so it can be printed from a device that is already on it.

**While the cage is down.** One transaction per row. Type is `BI` Buy-In, `AO`
Add-On, `CO` Cash Out, `TP` Time Purchase. Chip fills, table credits,
memberships, prepaid card time and voids are not taken on paper. Keep the cash
from paper rows together; it is reconciled against the main bank.

**When it is back.** A manager (owner, manager or admin) opens Cashier, More
Cashier Tools, Cage Down Slips (`/commander/cashier/cage-down`), types the
serial and presses Open Slip, then enters each row: row number, the time it
happened, the member (scan the card or search) or the name on the slip, type,
amount, tender and initials. Record Row sends it to
`POST /api/commander/cashier/cage-down`, which runs the cashier POST itself
(`pages/api/cashier.js`, `handlePost` with operation `cage_down`). Each row
gets:

- the member tag (`[MEMBER:<uuid>]`, `src/lib/commander/cashMemberTag.js`), so
  Title 31 totals and Player History count it for that member;
- the marker `[CAGE DOWN <serial>#<row>]` right after the member tag, followed
  by `Slip Initials <XX>.` and `Entered <date time> UTC.`, so anyone reading the
  ledger can see the row was recorded after the fact and find the paper
  (`parseCageDownMarker` in `src/lib/commander/cashier/cageDownSlip.js`);
- `created_at` set to the time it happened, so it lands in the right business
  day, Z-report and Title 31 window. `processed_by` is the manager who entered
  it;
- the idempotency key `cashier:<venue>:cage-down:<serial>:<row>`. Entering the
  same row again changes nothing (the screen says it was already recorded); the
  same row number with different details is refused with
  `IDEMPOTENCY_KEY_REUSED`. Check the paper, then void and re-enter if the
  first entry was wrong.

The summary under the form (`GET /api/commander/cashier/cage-down?serial=`)
lists the slip's rows with totals by type and by tender. Compare it with the
paper before filing the slip.

**Refusals.**

| Code | Meaning | Fix |
| --- | --- | --- |
| `DAY_CLOSED` | The business day the slip time falls in has a filed close (an earlier day always counts as closed; today counts unless the owner reopened the room). | Reopen that day with the Owner PIN, then enter the row. |
| `CAGE_DOWN_DAY_CHECK_UNAVAILABLE` | The close state of that day could not be read. Nothing was written. | Try again. |
| `CAGE_DOWN_DRAWER_OPEN` | The manager entering slips has an open cash drawer. The database puts every new row in the open drawer of the person who records it, so the paper cash would land in that drawer. | Close the drawer, or enter from a manager session without one. Rows then land in the main bank. |
| `CAGE_DOWN_DRAWER_CHECK_UNAVAILABLE` | The drawer state could not be read. Nothing was written. | Try again. |
| `CAGE_DOWN_BAD_SERIAL`, `CAGE_DOWN_BAD_ROW`, `CAGE_DOWN_BAD_TIME`, `CAGE_DOWN_FUTURE_TIME`, `CAGE_DOWN_TOO_OLD` | Serial not as printed, row outside 1 to 50, time missing, in the future, or more than 7 days old. | Correct the entry. |
| `CAGE_DOWN_BAD_TYPE`, `CAGE_DOWN_BAD_METHOD`, `CAGE_DOWN_UNSUPPORTED` | Not a Buy-In, Add-On, Cash Out or Time Purchase; comp, credit or marker tender; or a session, split tender or prepaid card. | These go through their own cage screens once the cage is back. |

Every other cage rule applies exactly as at the window: amount limits, the
member must belong to this room, responsible gaming (self-exclusion and daily
limit) for member inflows, and the high-dollar cash-out second approval.

## Expired ID stop for Title 31 cash (2026-12-22)

One rule, `src/lib/commander/expiredIdStop.js` (`checkExpiredIdStop`), called
by every route that writes a Title 31 counting row (cash `buy_in`, `add_on`,
`time_purchase`, `membership`, `cash_out`, `payout`) before any write:
`/api/commander/cashier` (and `/api/commander/cashier/membership`,
`/api/commander/cashier/prepaid`), `POST /api/commander/tournaments/<id>/register`,
`/api/commander/tournaments/<id>/entries/<entryId>/rebuy`, `.../addon`,
`.../pay`, `/api/commander/time-billing/sessions/<id>/payment` and league dues
(`/api/commander/leagues/<id>/season`). The expiry is the member record's
`id_expiry` judged by the venue's calendar day on the server; a walk-up with no
member, card or comp tender, and chip fills are not affected.

| Code | Meaning | What to do |
|---|---|---|
| `ID_EXPIRED_UPDATE_REQUIRED` (409) | The member's ID has expired. Nothing was written. | The ID Expired dialog: Capture Updated ID (saves through `PUT /api/commander/members/<id>`; Try Again then records it), or Manager Override. |
| `ID_EXPIRED_OVERRIDE_REASON_REQUIRED` (400) | An override was sent with a reason under 3 characters. | Enter a reason. |
| `MANAGER_APPROVAL_REQUIRED` (403) | An override was sent by someone who is not an owner, manager or admin. | Manager or owner PIN. |
| `ID_EXPIRY_CHECK_UNAVAILABLE` (503) | The member record could not be read. Fail-closed, nothing written. | Retry. |
| `ID_EXPIRED_OVERRIDE_NOT_RECORDED` (503) | The override could not be written to the audit log, so the transaction was refused. | Retry; if it persists the audit log is failing. |

- **Finding an override:** audit log action `id_expired_override` (category
  `cashier`), target the member, metadata `member_id`, `amount`, `type`,
  `reason`, `manager_id`, `operation_key`, `route`. Cash rows written by a route
  also carry `[ID EXPIRED OVERRIDE]` in their note. Membership and prepaid card
  sales, rebuys, add-ons and registrations that convert an online entry are
  written by database functions that build their own note: for those the audit
  row (with its `operation_key`) is the record.
- **An override is for one transaction.** Nothing is stored on the member; the
  next cash transaction is stopped again until the ID is updated.
- **Not covered yet:** promotion prize payouts (high hands, promotion awards).
  `tests/unit/expiredIdStop.law.test.js` lists them as exempt pending an owner
  decision.
