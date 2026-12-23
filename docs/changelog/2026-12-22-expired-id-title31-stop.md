# Expired ID: hard stop for Title 31 cash (2026-12-22)

## What changed

"ID Expired" was only a warning. The owner approved a hard stop: cash that
counts toward Title 31 is refused for a member whose ID has expired until an
updated ID is captured, with a manager override that needs a reason and is
recorded. Everything else stays a warning.

- **One rule:** `src/lib/commander/expiredIdStop.js`. A row counts when its type
  is one `complianceGuard.evaluateTitle31DailyCash` aggregates (cash in
  `buy_in`, `add_on`, `time_purchase`, `membership`; cash out `cash_out`,
  `payout`) and it is paid in cash (split tender: any cash leg). The member's
  `id_expiry` is read fresh from `commander_members` and judged by the venue's
  calendar day (`memberIdExpiry.venueTodayKey` / `isIdExpired`); no client flag
  is consulted. Refusal: 409 `ID_EXPIRED_UPDATE_REQUIRED`. A walk-up with no
  member is unaffected.
- **Override:** the approving staff (manager PIN session via `X-Staff-Override`
  / `override_staff_session`, else the device session; `resolveApprovingStaff`)
  must be owner, manager or admin, and the body carries
  `id_expired_override_reason` (3 to 200 characters). The override is written
  to the audit log (`id_expired_override`: member, amount, type, reason,
  manager, operation key, route) BEFORE the money row; if that audit write fails
  the transaction is refused (503 `ID_EXPIRED_OVERRIDE_NOT_RECORDED`). Rows a
  route writes carry `[ID EXPIRED OVERRIDE]` at the end of the note. Nothing is
  stored on the member.
- **Routes:** cashier POST (single, split tender, membership, prepaid card),
  tournament registration (also used by waitlist conversion), rebuy, add-on,
  tournament payout, time billing payment, league dues.
- **Cashier client:** a refusal opens the ID Expired dialog
  (`CashierIdExpiredStopDialog.jsx`, page wiring in `useCashierIdExpiredStop.jsx`):
  Capture Updated ID opens the existing Scan Or Enter ID window
  (`MemberIdScannerModal`, saved by `memberIdSave.js`) and Try Again sends the
  transaction again; Manager Override takes a reason, then the page's PIN
  keypad asks for a manager or owner PIN and the refused transaction is sent
  once with that session. Buy-in, cash-out / add-on, add time, membership,
  tournament registration and the registration dialog's rebuy / add-on all
  handle it. Spanish entries added.

## Why it could regress, and the guard

- A new money route that writes cash rows without calling the rule:
  `tests/unit/expiredIdStop.law.test.js` scans `pages/api` for cash-row writers
  and fails unless each calls the rule or is in a reasoned exemption list that
  may only shrink.
- A client deciding expiry: the law test pins that the rule reads
  `commander_members.id_expiry` with the venue day and never a request flag.
- Route behavior: `tests/unit/expiredIdStop.test.js` (rule + cashier POST,
  including "updating the ID clears the stop") and
  `tests/unit/expiredIdStopTournaments.test.js` (registration, rebuy, payout)
  prove no row is written on refusal. Both fail on the previous route code
  (13 failures confirmed before the route edits).

## Not done

- Promotion prize payouts (`high-hands/[id]`, `promotions/[id]/awards`,
  `promotions/[id]/awards/[awardId]`, `promotions/index`) are not stopped:
  they are written by `fn_commander_promo_payout_atomic` /
  `cageTags.recordPromoPayout` with no override channel. Listed as exempt.
- Member enrollment (`members/enroll`) is exempt: it captures the ID it would be
  judged by.
- Database functions that build their own note (membership, prepaid card,
  rebuy, add-on, online pre-registration conversion) cannot carry the note
  marker without a database change; the audit row is the record for those.

## Review fixes before merge (same change)

1. **A recorded operation is never refused (would have double-posted).** The
   stop ran before each route's replay lookup. An override send that was
   recorded but whose answer was lost is retried by the cashier without the
   override; the stop refused that retry ("ID Expired"), the manager
   overrode again, and the new attempt key wrote a second row for one
   payment. `checkExpiredIdStop` now takes `recordedKey`, the ledger key the
   route writes, as a REQUIRED parameter (it throws without it): before
   refusing it looks the key up and, when it is on file, steps aside so the
   route's own replay answers ("Already Recorded"). A failed lookup is a 503,
   never a pass. Cashier, register, league dues and time billing pass their
   ledger keys; the tournament charge wrapper passes the charge key; pay.js
   passes null with the reason (it answers ALREADY_PAID before the stop).
   `expiredIdStop.law.test.js` fails any call site without `recordedKey`;
   `expiredIdStop.test.js` replays the lost answer through the real cashier
   handler (one row, 200 replayed) and pins the 503.
2. **Screens.** `tests/e2e/expired-id-stop.spec.ts` (in the required browser
   list) drives a cash buy-in for an expired member: refused, nothing
   recorded, ID Expired window, Manager Override with a reason and PIN, sent
   once more carrying the reason, one row, still on the cashier. Its first run
   found two finish defects, fixed at the shared source:
   `CashierDialogs.module.css` `.footRow` had no gap, so any two-key foot row
   drew its keys touching (now a gap and wrap, all five users); the reason box
   had no padding. Equal choices use the new `.footChoices`. The spec fails on
   touching keys or an unpadded reason box.

## First-load budget (same change)

CI measured `/commander/settings` at 162.98 kB first load, 0.02 kB over its
162.96 kB limit (155.2 + 5%). The page is not changed here; the growth is the
shared staff route registry entry for the ID Expired dialog, which every staff
page carries. Budget 155.2 -> 155.5 in `scripts/ci/first-load-budget.json`.
