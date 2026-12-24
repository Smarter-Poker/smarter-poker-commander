# 2026-12-17 Cashier: four gaps between the member-identity pieces

Follows `2026-12-17-cashier-member-identity.md` (server) and
`2026-12-17-cashier-client-identity-contracts.md` (client). Each closed part of
"a name is not an identity"; four gaps were left between them.

## 1. Tournament buy-ins were not tied to the member

`recordBuyInCharge` in `pages/api/tournaments/[id]/register.js` wrote the
`commander_cash_transactions` row with a name and no member link, so a member's
tournament buy-ins were missing from the by-member Title 31 total and from
Player History.

- `buyInChargeNotes()` writes the ledger's own `[MEMBER:<id>]` tag using
  `memberTagFor` / `normalizeMemberId` imported from
  `pages/api/cashier/title31.js` (the helper the cashier POST uses).
- Only the member the route verified against the venue reaches it
  (`venueMemberId`), never `body.member_id`. The replay that completes a
  missing buy-in row uses the member stored on the entry by the first attempt
  (`entry.metadata.member_id`).
- The tag LEADS the note. Two readers anchor on the end of this note:
  `directorDesk.originalBuyIn` (regex ending `$`) and
  `entries/[entryId]/receipt.js` (`like '% (ID: <entry>)'`). A trailing tag
  would have broken tournament receipts.

Not changed here (outside this change's files, or written inside SQL):
see "Still not tied to a member" below.

## 2. Title 31 must never under-count

Rows written before item 1, and plain buy-ins written before the member tag
existed, carry no member link. A by-member total alone can be LOWER than the
truth, and for a cash-reporting alert under-alerting is the dangerous
direction.

- Server: `include_name_matches=1` no longer needs `player_name`. The name is
  the verified member record's own first and last name
  (`memberNamesToMatch`), compared trimmed, single spaced and case blind
  (`ledgerNameKey`). Same in `GET /cashier` and `GET /cashier/chip-preorder`.
  `player_name` is still accepted as one more name for older clients.
  A member that is not this room's is a 404 on all three.
- Client: the dialog asks `member_id` + `include_name_matches=1` with no name
  in the address, and the alert tier is `data.combined` (the member's linked
  rows plus same-name rows linked to NO member), falling back to `data.member`.
  When unlinked rows are in the figures the alert says
  "Includes $X Of Same-Name Activity Not Linked To A Card - Verify ID".
  Rows linked to a different member are excluded by the server
  (`resolveLinkedMembers`) and nothing on the client adds them.

This REPLACES the earlier rule "same-name cash never raises the alert". The
tests that pinned it were rewritten to the new rule, not deleted.

## 3. No names in request addresses, without losing the feature

Player History and the pre-order pickup lookup now send `member_id` +
`include_name_matches=1` and no name. A waitlist-only (`wl-`) player has no
member record to read a name from, so that one case is unchanged: history by
`player_name`, pickup matched in the browser against the room queue.

## 4. player-entries cap

The route accepted 100 tournament ids; the dialog lists up to 500. The cap is
500 and every read is chunked by 100 (500 uuids in one PostgREST `in` list is
an 18 KB address). The dialog asks in batches of 100 and merges; a failed
batch fails the whole lookup, never a partial answer.

## Still not tied to a member

Plain inserts with a member available, in files this change does not own:

- `pages/api/tournaments/[id]/entries/[entryId]/pay.js` (payout, `cash_out`):
  `entry.metadata.member_id` is available. A leading tag is safe for
  `reconciliation.js` (`ENTRY_ID_IN_NOTES` is not anchored).
- `pages/api/leagues/[id]/season.js` `collectDuesFor`: has `player_key` only.

Written inside SQL functions (a migration would be needed):

- `commander_txn_tournament_rebuy`, `commander_txn_tournament_addon`,
  `commander_convert_tournament_preregistration`,
  `fn_commander_record_tournament_payouts`, `fn_commander_promo_payout_atomic`.

Until those carry a link, the combined total in item 2 is what keeps their
cash in the member's Title 31 alert, by name.

## Tests

`tests/unit/tournamentBuyInMemberLink.test.js` (new),
`cashierMemberIdentity.test.js`, `cashierClientContracts.test.js`,
`tournamentPlayerEntries.route.test.js`. 25 of them fail without the source
changes.
