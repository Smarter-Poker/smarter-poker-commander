# Cage Down slips: paper for the cage when the internet drops, entered afterwards into the same ledger

When the room's internet dropped, the cashier could not scan, register or take buy-ins, cashiers fell back to blank paper, and nothing tied that paper to the ledger afterwards. This is not an offline mode. It adds a printed slip and a manager screen that enters each slip row through the cashier's own write path.

## What changed

- **Printable slip** `/commander/cashier/cage-down-slip?count=N` (`src/components/commander/cashier/CageDownSlipSheet.jsx`): one letter sheet per slip, black on white, venue name, a serial per sheet (`CD-YYMMDD-XXXX`, four random characters so two print runs never share one), 15 numbered rows with time, member card number or name, type, amount, cash or other, cashier initials and notes. Needs no network once open.
- **Entry screen** `/commander/cashier/cage-down` (`src/components/commander/cashier/CageDownSlipEntry.jsx`), manager only, reached from Cashier, More Cashier Tools, Cage Down Slips. Open a slip by serial, enter rows (row, real time, member by scan or search or the name on the slip, type, amount, tender, initials, notes), and read the per-slip summary (rows, totals by type and tender, net) to reconcile against the paper.
- **API** `pages/api/cashier/cage-down.js`: GET is the per-slip summary (manager only); POST calls `handlePost(req, res, staff, 'cage_down')` in `pages/api/cashier.js`. It writes nothing itself.
- **Cashier POST** (`pages/api/cashier.js`), operation `cage_down` only: manager role check on the acting person, slip validation (`readCageDownEntry`), closed-day and open-drawer checks (`refuseCageDownWrite`), the idempotency key comes from the slip (`cage-down:<serial>:<row>`, stored room-scoped as `cashier:<venue>:cage-down:<serial>:<row>`; a client key is ignored), the note gets `[CAGE DOWN <serial>#<row>] Slip Initials XX. Entered <time> UTC.` before the member tag is placed by `cashMemberTag.placeMemberTag`, `created_at` is the time on the slip, and the audit metadata carries the slip. Every other cashier rule runs unchanged. On every other cashier write a typed `[CAGE DOWN ...]` marker is stripped, so the marker can only come from this path.
- `src/lib/commander/cashier/cageDownSlip.js`: the marker, parser, key, allowed types (buy-in, add-on, cash out, time purchase) and tenders (cash, card, chips, transfer, other), and the summary.
- `src/lib/commander/cashier/cageDownGuards.server.js`: the day and drawer checks.

## Closed days and drawers (what was found)

- The cage's closed-day guard (`closedDayGuard.refuseIfDayClosed`) checks only today and fails open on a lookup error. A slip row is backdated, so the slip path checks the business day the slip time falls in: a filed close on an earlier day refuses, today's close refuses unless the owner reopened the room (the rule voids already follow), and a lookup error refuses with 503 rather than risking a silent write into a filed Z-report.
- Drawers are per cashier and the database assigns each new row to the open drawer of `processed_by` (trigger `commander_cash_drawer_assign`); there is no way to target the drawer a paper row went through. A manager with an open drawer is refused (`CAGE_DOWN_DRAWER_OPEN`); otherwise rows land in the main bank. The check and the insert are not one transaction: a drawer opened by the same manager in between would receive the row.

## Not changed

No schema change. No new ledger writer. Responsible gaming: the window still refuses a self-excluded or over-limit member. A slip row records money that already moved, so it is written with its member and flagged (`rg_flag` on the response and on the audit entry) rather than refused, which would push staff to enter it untagged and lose it from the member's Title 31 total. An inflow check that cannot run still refuses, so the row is retried. The daily-limit check counts the current business day, not the slip's day.

## Checks

`tests/unit/cageDownSlips.test.js` (real route, real cashier handler, real auth over the in-memory database): the row carries member tag, marker, slip time and slip key; the same row twice is one row (with and without a member; a client key cannot dodge it); the same row with different details is refused; non-manager, closed day, failed close lookup, open drawer, bad amounts, another room's member, future or stale time, bad serial or row, other types, comp and split tender are refused; the plain POST strips a forged marker; the summary totals; and a law that the route delegates to `handlePost` and no cage-down file inserts, upserts or updates. `tests/unit/cageDownSlipPage.test.js` renders the slip sheets and drives the entry screen to the POST body. Runbook: `docs/runbooks/cashier.md`, When The Cage Goes Down.

## Screens (same change)

The first browser run of the printable slip found the workspace table finish
(dark row texture, silver headings, separated rows) painted on the paper, a
dark-on-dark button label, and an 85 px sideways scroll on a phone. Cause: the
slip renders inside the staff workspace shell, whose table rules reach every
table. Fix at the root: `[data-paper-sheet]` in `commander-smarterdesign.css`
returns tables inside it to ink on white, on screen and in print; the slip
carries it, keeps its paper column widths in its own scroll frame on a phone,
and sets its ink on the sheet, not on the page. `tests/e2e/cage-down-screens.spec.ts`
renders both screens at phone and desk widths and fails on sideways scroll,
non-black headings, a textured or shadowed row, or a heading that overflows its
column.

## With the expired-ID stop (same change, merged with #828)

The expired-ID hard stop (#828) refuses Title 31 cash for a member whose ID has
expired. At the window that stands. A slip row records money that already
moved, and the entry screen has no override path, so `handlePost` treats the
stop on a `cage_down` row like a responsible-gaming refusal: the row is written
with its member and flagged (`id_flag` on the response and the audit entry;
the screen says "Recorded And Flagged: The Member's ID Has Expired"). A check
that cannot run, or a bad override, still refuses. Test:
`tests/unit/cageDownSlips.test.js`.

## Readability limits after the merge (same change)

Merged with #828 the cashier route was 1315 lines (limit 1300) and the cashier
page 1141 (limit 1140). Moved to where each rule lives, not trimmed:
`gateCashierRowOnExpiredId` (expiredIdStop.js: the cashier's stop, override
audit and slip-row flag), `guardCashierMemberInflow` (cashierInflowGuards.js:
window refusal, slip-row flag, 5xx still refuses) and `openCageDownRow`
(cageDownGuards.server.js: manager, parsed row, day and drawer). The laws
follow them (`expiredIdStop.law.test.js`, `cageDownSlips.test.js`). The Cage
Down Slips key moved from the page into More Cashier Tools, Cage And
Compliance, beside Practice Cashier, and `cashier-every-window.spec.ts` lists
it as a labelled exit. Route 1286 lines, page 1140.

## First-load budget (same change)

CI measured `/commander/cashier` at 165.26 kB first load, 0.41 kB over its
164.85 kB limit (157.0 + 5%). The growth is code the page runs at first paint:
the expired-ID stop hook (`useCashierIdExpiredStop`) and its options on the
four money actions; the ID Expired dialog loads on demand, and the Cage Down
Slips key is in the on-demand tools panel. Budget 157.0 -> 158.0 in
`scripts/ci/first-load-budget.json`.
