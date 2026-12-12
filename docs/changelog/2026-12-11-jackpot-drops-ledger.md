# 2026-12-11 Progressive jackpot money rows (lane wt-jackpot)

Branch `claude/jackpot-drops-ledger`. Started on `claude/promotions-operations`
(PR #389 was not merged then); #389 merged during the lane and main was merged
in, so the PR diff is against main only.

## What was wrong or missing

- Add Drop and the quick +$100 / +$250 / +$500 buttons on a progressive
  jackpot card changed `commander_progressive_jackpots.current_amount` and
  wrote no row anywhere. The payout wrote a cage row but no pool row; an amount
  edit and a close wrote nothing. The Promotions Ledger tab could not list any
  of it and the daily report counted drops only inside the amount held.
- The drop route retried its compare-and-set on whatever the pool held, so a
  double-tapped or resent drop was added twice.
- The amount edit and the close had no compare-and-set at all.

## What changed

- `src/lib/commander/progressiveJackpotLedger.js` (new): one
  `commander_jackpot_ledger` row per movement, pool_key
  `progressive:<jackpot id>`, cents, balance after, `created_by` the staff
  display name (the same actor text the reserve pool ledger writes). Entry
  types: `seed` (pool created with money), `drop`, `payout`, `reset`,
  `adjust` (signed new minus old), `close` and `reopen` (zero amount, the
  balance in notes and in balance_after_cents). The table has no CHECK
  constraint on entry_type (catalog fact given to this lane, and the schema
  manifest agrees on the columns).
- `pages/api/promotions/index.js`:
  - `add_drop` takes `expected_amount` (the amount the page showed). With it
    the drop is a single compare-and-set onto that amount: a second tap or a
    resend finds the pool moved and gets 409 `JACKPOT_AMOUNT_CHANGED` with the
    current pool, adding no money and writing no row. Without it (an old open
    tab) the previous retry loop is kept.
  - `update_jackpot` writes only onto the amount and status it read (409
    `JACKPOT_CHANGED` otherwise), then an `adjust` row when the amount changed
    and a `close` / `reopen` row when the status changed. A second close is a
    no-op and writes no second row. Name and seed edits write nothing.
  - `payout_jackpot` writes one `payout` row (total paid, balance after =
    pool minus payout, the split and table in notes, plus `Cage Ref
    bbj:<id>:<ts>` naming the cage row), then a `reset` row when the pool was
    reset to anything other than what was left.
  - `create_jackpot` writes a `seed` row when the pool starts with money.
  - Every one of these responses carries `ledger_recorded` and
    `ledger_warning`. When the row fails after the money changed, the change
    stands, the server logs `[progressiveJackpotLedger] row not recorded`, and
    the page shows the warning in red ("Drop Saved; Ledger Entry Not
    Recorded", "Payout Saved; ...", "Pool Closed; ..."). Nothing retries.
- `pages/commander/promotions.js`: the drop sends `expected_amount`, a ref
  stops a second tap before the busy state renders, the card takes the
  returned pool at once (so the next quick drop uses the new amount), a 409
  refreshes the card, and the ledger warning is shown instead of the success
  toast. Help text updated (Ledger And Daily Report; Progressive BBJ).
- Reserve pools: `readDedicatedRows` takes an `in` filter;
  `pages/api/promotions/jackpot-ledger.js` and the reserve-pool read in
  `pages/api/promotions/ledger.js` read only the four reserve keys (so
  progressive rows neither appear as pools nor crowd the row limit), and
  `JackpotPoolLedgerPanel` filters its entries with `reservePoolEntries`.
- Promotions Ledger (`pages/api/promotions/ledger.js`,
  `src/lib/commander/promotionsLedger.js`, `PromotionsLedgerTab.jsx`): the
  range's progressive rows are listed as Jackpot Drop / Payout / Reset /
  Adjustment / Closed / Reopened / Seed with source `Jackpot: <name>` and the
  notes under it. Report: `jackpot_drops` now includes progressive drops
  (new Jackpot Drops tile), `jackpot_adjustments`, and `jackpot_paid_out`
  adds a progressive payout only when its cage row does not exist (the cage
  row, void-aware, stays the money source; matched by Cage Ref, so a payout is
  never counted twice). `progressive_itemized_since` is the venue business day
  of the first progressive row ever (today when there is none); when the
  chosen range starts before it the report says "Drops Before <Day> Are Not
  Itemized". Older drops are not invented.

## Decisions

- One payout row per payout with the split in notes, not one row per
  recipient: the people are on the cage row and the award; the pool lost one
  amount.
- The reset after a payout is its own `reset` row so the pool's history adds
  up (payout to what was left, then reset to the seed).
- Added `seed` (pool creation) and `reopen` beyond the asked types: both are
  pool state changes the ledger would otherwise not explain.
- Drop order is: guarded jackpot update, then the ledger insert. No RPC or
  transaction without a schema change; failure is reported, not hidden.

## Tests

- `tests/unit/progressive-jackpot-ledger.test.js` (15, real handlers on the
  in-memory database): drop row cents and balance, refused double drop writes
  none, legacy drop, refused drops write none, ledger failure warning, payout
  and reset rows, partial payout, adjust, close once, seed, panel filter,
  jackpot-ledger route ignores progressive rows, ledger route lists them with
  the name and counts the payout once, cage-less payout counted, itemized-since.
- `tests/e2e/promotions-operations.spec.ts`: the Ledger tab shows a
  progressive drop row by name and the Not Itemized line; a double-clicked
  quick drop sends one request with `expected_amount` and shows the warning.

## Not done

- Nothing in scope. Drops made before this ships stay unitemized by design.
