# Cashier: flow module, messages that stay, in-dialog search, walk-ups, retry keys (2026-12-17)

Follow-up to `cashier-tournament-registration-and-scan-repair.md`. That change
repaired the two owner-reported defects; this one removes the conditions that
let them happen and closes the gaps the audit listed as still open.

## 1. Flow routing lives in one pure module

Both defects came from flow state open-coded across a 2,400 line page.
`src/lib/commander/cashierFlow.js` (no React, no DOM) now owns the set of
flows and which need club features, the pending-lookup state machine
(`startLookup` / `settleLookup`; every outcome except "card not found" returns
the idle state), where an unprompted card read goes (`unpromptedScanFlow`), and
the deep link (`parseCashierDeepLink`). `pages/commander/cashier.js` asks the
module; it never assigns a flow name to the return target itself.
`tests/unit/cashierFlow.test.js` pins every transition, including the abandoned
lookup (start from Add Time, cancel, then an unrelated selection does not
resume Add Time).

## 2. Errors stay

A message cleared itself after five seconds and the next message replaced it,
so a refusal could vanish unread or be wiped by "Selected: ...". Errors and
warnings now stay until dismissed; a success still clears itself and never
removes an error. Newest first, at most three (the oldest success goes before
any error). The stack does not take the pointer; only Dismiss does.

## 3. Find By Name inside the dialog

"Find By Name" closed Tournament Registration for the page search and reopened
it, losing the payment method and Rapid Reg. It is now a search box in the
dialog (same endpoint, 300 ms pause, up to eight results with card number). A
banned, suspended or self-excluded member is listed and cannot be picked, the
same refusal a card read gets. `onRequestSearch` is gone on both sides.

## 4. Register Walk-Up

The page said "Walk-Up Mode Available" and the dialog could not register anyone
without a member. With no member selected it now takes a name (required) and a
phone (optional) and registers by name only: no member id, account id or card
code is sent. A refusal from the server is shown as given. A waitlist-only
search result (`wl-...`) registers by name and phone as well, instead of
sending an id the register route rejects.

## 5. One retry key per registration attempt

The register request carries `idempotency_key` (a v4 UUID): made once per
tournament, entrant and re-entry, reused when the cashier presses again after a
network error, a timeout or any non-success answer, and replaced only after a
confirmed success or when the tournament or entrant changes. A second press
before the first answer sends nothing. An answer marked `replayed` reads
"Already Registered - Entry Confirmed" and prints no second buy-in receipt or
seat card. The server half (honouring the key) is a separate change to
`pages/api/tournaments/[id]/register.js`.

## 6. One lookup instead of one per tournament

The dialog called `floor-view` once per open tournament and searched each
field in the browser, falling back to matching by name. New read-only route
`GET /api/commander/tournaments/player-entries` (staff session, own venue,
`venue_id`, `member_id` and/or `player_id`, `tournament_ids`) answers in one
request, matching `player_id` or `metadata.member_id` only. Two people with one
name are two people.

## 7. Unprompted scan on a day with no tournament

The station scan default stays Tournament Registration. When the dialog was
opened by a card read nobody asked for and a successful load finds no open
tournament, it closes and the page says "No Open Tournaments - Player Pulled
Up". The tile, a deep link, a voucher and a failed load are unchanged.

## 8. No name in the address

Links into the Cashier carried `&member=<full name>` (browser history, server
logs). Every sender in `pages/` and `src/` now sends `member_id` only and the
receiver no longer reads a name. Still sending a name, not changed here:
`vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx`
(2210, 2228) and the vendored `ScanMemberModal.jsx` (557, shadowed by the
`src/` override); they go upstream first (CLAUDE.md 3.5).

## Protection

`tests/unit/cashierFlow.test.js`, `cashierMessageStack.test.js`,
`cashierDialogRegistration.test.js`, `tournamentPlayerEntries.route.test.js`,
the updated pins in `cashierTournamentRegistrationScan.test.js` and
`member-id-security-frontend.test.js` (which now scans every cashier link in
`pages/` and `src/` for a name), and two cases in
`tests/e2e/cobalt-cashier.spec.ts` (in-dialog name search, in-dialog camera).
