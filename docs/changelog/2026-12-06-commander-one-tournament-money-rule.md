# One rule for tournament money

Close Day, the Reports summary, the Daily Summary and the Revenue Report each
calculated tournament money themselves and could disagree for the same day:

- Close Day chose events by the day they were created; the reports by the day
  they were scheduled. An event set up the day before was missing from its own
  night's Close Day.
- The Daily Summary ignored rebuys.
- Close Day priced a rebuy at the buy-in; Revenue at the rebuy price.
- None excluded cancelled events or cancelled (refunded) entries.

All four now use `src/lib/commander/tournamentMoney.js`: an event belongs to
the day it is scheduled; cancelled events and entries carry no money; the fee
is per bullet; the pool is buy-ins plus rebuys at the rebuy price plus add-ons.
`tests/unit/tournamentMoney.law.test.js` pins the rule and its four users.

## Correction after a reconciled test day (same date)

The shared rule first kept the reports' old convention of charging the house
fee on every rebuy. A reconciled day on the review room showed that no player
pays that: a rebuy is charged the rebuy price only (rebuy RPC, entry
`total_invested`, and the per-event reconciliation all agree). Reports showed
$80 of fees against $60 collected. The rule now is: fee once per entry; rebuys
and add-ons at their own price.
