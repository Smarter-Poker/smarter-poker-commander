# 2026-12-17 Cashier: root-cause record and class guards

Owner order after the Cashier repair: "go back through each one, figure out
why it broke and how, then harden each and every one so they can't break or
regress again".

## What was added

- `docs/postmortems/2026-12-17-cashier-repair.md`: one entry per defect (37),
  each with what was seen, the old code path, the class of mistake, when it
  was introduced where the shallow history shows it, the fix and its guard.
  Then the classes, the reviewed exceptions, and a table of what each guard
  cannot catch.
- `tests/unit/cashierHardening.law.test.js` (26 tests, source scans):
  1 name used as identity, 2 name in an address, 3 lookup target has one
  writer, 4 the dialog never picks its own job, 5 a failed load is not an
  empty list, 8 messages above dialogs, 9 tablet hold teardown is a layout
  effect, 10 ledger rows carry the member link.
- `tests/unit/cashierHardeningContracts.law.test.js` (25 tests, module level):
  6 truncation is reported by the tournament list and the ledger, 7 the field
  names that were wrong before are read from both sides.

No product source was changed.

## How the guards were shown to fail

Every detector runs first against a hand-written copy of the mistake inside
its own test. In addition, 13 temporary mutations of the real source (one or
more per guard) each turned the matching guard red and were reverted.

## Real defects the guards found and listed, not fixed here

Each is an entry in a reviewed list in the law tests, marked KNOWN DEFECT:

- Find Player on the cashier page and the member search in Print Member Card
  render "No Players Found" when the search request failed.
- A failed membership price quote is stored as no quote, with no error text.
- The cross-venue tournament list (no `venue_id`) applies a limit and sends no
  `truncated`.
- The tournament payout row (`entries/[entryId]/pay.js`) has the member id in
  scope and does not write the link.
- Vault markers and the safe-deposit box match in the cage drawers, and the
  `vault-markers` route, still select by name.
- Five senders outside the cashier still put a name in an address.

## Limits

The scans are line and block based; the postmortem's last table says what each
cannot see. The e2e suite was not run.
