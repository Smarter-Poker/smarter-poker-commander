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
| `INVALID_PAYMENT_METHOD`, `INVALID_IDEMPOTENCY_KEY`, `INVALID_TICKET`, `MISSING_FIELDS` | A malformed request (a client bug, not a cashier error). | Report it. |
| `CROSS_EVENT_CONFLICT`, `FREEROLL_HOURS_SHORTFALL`, `UNBALANCED_SPLIT_TENDER`, voucher codes | Event rules refused the entry. | Floor decision. |
| `SERVER_ERROR` (500) | Unexpected. Server log line `[tournaments/register]` has the cause. | Retry the SAME attempt (the screen keeps its key, so it cannot double-charge), then check the roster. |

### Cashier ledger (`/api/commander/cashier`, `/api/commander/cashier/*`)

| Code | Meaning | What to do |
|---|---|---|
| `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_CONFLICT` | Every cage write carries a one-use key; a repeat returns the original row, a key reused for something else is refused. | A reuse means a client bug or a manual replay; review the original row. |
| `VOID_REASON_REQUIRED` | A void or refund needs a reason. | Enter one. |
| `DAY_CLOSED` | The transaction's business day is closed. | Correct it with a manager adjustment on the open day instead. |
| `MANAGER_APPROVAL_REQUIRED`, `DUAL_CUSTODY_CHECK_UNAVAILABLE` | Above the room's Dual Custody Threshold a manager or owner must approve. | Manager PIN. |
| `SECOND_FACTOR_REQUIRED` | The room's policy requires an authenticator code for cage money. | Sign in with the linked account and code. |
| `MEMBER_NOT_FOUND`, `INVALID_MEMBER`, `MEMBER_CHECK_UNAVAILABLE` | The member id on the transaction could not be verified. | Reselect the member. |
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
entry with the staff unregister and checks both took. It calls the real route
handlers in-process with a staff session for `CASHIER_PROBE_STAFF_ID`.

Reading the answer: `steps[]` has `name`, `ok`, `ms`, `detail`, `code`.
`failure_code` and `failed_steps` lead the 500 body.

| Failing step | Likely cause |
|---|---|
| `config` (`PROBE_NOT_CONFIGURED`) | One of the four env vars is missing on the Vercel project. |
| `sandbox_guard` (`SANDBOX_REFUSED`) | Refused before any write. The detail says why: venue not flagged sandbox, it is the floor sandbox venue, the tournament started or has no buy-in, member linked to an account, staff row inactive or without a cage role. Fix the sandbox setup, never the guard. |
| `no_leftover_entry` (`LEFTOVER_ENTRY`) | An earlier run did not undo itself. This run undid it; look at that earlier run's failure. |
| `scan_member` | The cashier scan is broken (or the probe card changed). |
| `register` | Registration is broken; `code` is the route's own code (table above). |
| `confirm_entry`, `confirm_buy_in_row` | Registration answered 201 but did not write what the cage relies on (entry, member link, tagged buy-in row). Money-affecting: treat as an incident. |
| `undo_void_cash_row` | The Cashier void is broken, or the room's dual custody / second factor now refuses the probe's role (make the probe staff a manager, keep the buy-in under the threshold). |
| `undo_cancel_entry`, `confirm_undo` | The unregister did not cancel the entry or the buy-in stayed live. |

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
expected drawer four ways: `cashier_summary` (Cashier page), `close_day`
(Close Day), `z_report` (Shift Handoff / Z tape) and `raw_ledger` (a direct
sum). More than one cent apart is a finding: `venue_id`, `business_date`,
`figures`, `disagreeing` (legs away from the majority), `reference`,
`spread`. A venue that cannot be read is in `errors`. Either fails the run.

`legs_unavailable.cashier_summary` means the Cashier page's summary builder is
not exported from `pages/api/cashier.js`, so that leg is not compared yet; the
other three still are.

What a finding means: two screens are telling the cage different numbers for
the same day. The raw ledger is the arithmetic truth over the rows; a screen
that disagrees with it has a defect in its own computation (the 2026-12-17
cashier bar that left out the opening bank is the example). Fix the screen's
function, never the rows. Nothing is changed by the check.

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

- A cashier opens their own drawer under More Cashier Tools, Cashier Drawers.
  Rows join it by the PIN that took the money. No drawer: the main bank.
- **Close Day says a drawer is not closed:** open Cashier Drawers and press Count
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
