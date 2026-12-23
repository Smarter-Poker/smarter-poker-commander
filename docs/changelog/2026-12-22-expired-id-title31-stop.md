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
