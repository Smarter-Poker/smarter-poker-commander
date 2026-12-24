# Bad beat jackpot: one cage row per recipient, members linked (2026-12-23)

A bad beat jackpot left the cage as one untagged cash row for the whole payout,
and the payout screen sent the loser and winner by name only. The cash paid to
each person reached nobody's Title 31 cash out. The expired-ID stop (#850) had
no member to judge. The W-2G drafts, which already read the member, were never
sent one. Not a regression: the 2026-12-07 cage row predates member tags.

## What changed

- `pages/api/promotions/index.js`: the payout writes one `cash_out` row per
  share through `recordPromoPayout` (the loser's and the winner's tagged to their
  members, plus the table share), keyed `promo-payout:bbj:<jackpot>:<time>:loser|winner|table`
  (`splitPayoutKey`, new pure module `src/lib/commander/splitPayoutKey.js`).
  The table share is what is left after the other two, so the rows always sum
  to the payout. `cage_recorded` is true only when every share is in the cage
  (a retry's duplicate counts).
- `promotionsLedger.js`: a progressive payout is counted from its cage rows
  (one, or one per recipient: `splitPayoutBase`), and any part with no cage
  row from its own ledger amount. That is the old one-row rule generalised.
  With only the exact-key match, the split rows would have been counted twice.
- Screen: the BBJ table-share scanner now hands the form the scanned loser's
  and winner's member ids, not just names, and each name shows whether it is
  linked ("Linked To Their Member Card" / "Scan Their Card To Link The
  Member"). Typing a name clears that name's link. After a payout the form
  clears the people too. It used to clear only the photo, so names would
  have carried into the next jackpot, and links with them.

## Tests

- `tests/unit/promoPayoutIdStop.test.js`:
  - the real route writes loser, winner and table rows summing to the payout, with only the linked loser tagged;
  - the loser's W-2G draft names the loser's account;
  - a law holds that every jackpot cage row is keyed per recipient;
  - the key helpers are covered.
- `tests/unit/progressive-jackpot-ledger.test.js`: a split payout counts once, and a missing share counts from the ledger.
- `cmdb-jackpot-payout-pool.test.js` and `promotions-operations-routes.test.js` now expect the per-recipient rows.
- `tests/e2e/promotions-operations.spec.ts`: two scanned cards link the loser and winner, a typed name unlinks, and the payout sends the loser's member id and no winner id.
