# Cashier: a retry is one entry, a void gives back what was taken, and prepaid time is not billed again

2026-12-23. Found by an audit of the cashier, Time Billing, vault and comps code.

Database: `supabase/migrations/20261224033946_commander_session_time_and_payment_settlement.sql` was installed on production on 2026-12-24 (UTC), before this code was
published. +1 Hr and voiding a Time Billing payment depend on it.

## What broke, why, and what holds it now

1. **Retry Same Attempt could record twice, or for the wrong player.** The button ran the whole action again from the
   live form, and took a new key once the first had been let go. The request (address, headers, body, key) is now
   frozen when it is first sent and only that object is resent (`cashierMoneyRequest.js`). A refused retry asks the
   server whether the first one landed. The offer goes away when the entry is recorded, refused or dismissed.
   Test: `cashierRetryFrozen.test.js`.
2. **A prepaid session was billed again and its unused minutes were kept.** Four routes each had their own arithmetic and
   Stop had none. `prepaidSession.js` and `sessionSettlement.js` hold the rule once, for Stop, Close Day, the tablet
   unseat, the dealer session end and a must-move cash out: funded minutes cost $0, time past them is not charged
   (Close Day's rule), and whoever ends the session returns the unused part, once. A return that fails is recorded for
   a supervisor and said on screen. Tests: `prepaidSessionSettlement.test.js`, `floor-closeout-hardening-1211.test.js`.
3. **Voiding a Time Billing payment gave nothing back.** The void marked the ledger row only.
   `commander_void_session_payment` voids the row, lowers the session's amount paid and returns the comps or minutes in
   one transaction. The payment row now names the minutes it took. Tests: `prepaidSessionSettlement.test.js`,
   `scripts/ci/test-session-settlement.sh`.
4. **Markers, repayments, drop counts and player boxes were recorded twice on a second press.** The vault route had no key;
   the box drawer made one from the clock on every press. The key now belongs to the entry and is stored on the record it
   made (`vaultRequestKeys.js`). Test: `cageOneKeyPerPress.test.js`.
5. **+1 Hr and Start Session took the minutes twice on a retry, and Collect Payment made a new key each time it opened.**
   Each press carries one id until its answer is known. +1 Hr is one database call; a started session's id is the
   press's id. Tests: `prepaidSessionSettlement.test.js`, `scripts/ci/test-session-settlement.sh`.
6. **A split sale's receipt printed the whole total under the first payment.** Both payments print with their own amounts
   and receipt numbers, under SPLIT TENDER. Test: `cageOneKeyPerPress.test.js`.
7. **A comp return that failed was answered as a successful void**, and the fields the screen reads for the new balance
   were never sent. The comps go back first, under their own key; if they cannot, nothing is voided.
   Test: `cashierCompLedger.test.js`.
8. **Comps spent at the cashier never reached the comp ledger.** The route wrote the balance directly. It now redeems
   through `commander_txn_award_comp`, and a void is the paired entry (`cashierCompLedger.js`). A sale from before today
   returns its balance with a $0 line, because its redemption was never on the ledger. Test: `cashierCompLedger.test.js`.
9. **A comp saved offline and pressed again was posted twice.** The key was made per PIN window. It now belongs to the comp;
   a press that matches a queued comp sends the queued key (`compRequest.js`: Comps page, Quick Redeem, table-side spend).
   Test: `compRequestKey.test.js`.
10. **A deposit into a closed box credited its last holder.** A closed box opens for the player named in the deposit.
    Test: `cageOneKeyPerPress.test.js`.
11. **An unrelated sale deleted a pending membership key.** Settling an entry clears that entry's key and notice only, and
    one operation no longer pushes out another's key. Tests: `cashierRetryFrozen.test.js`, `cageOneKeyPerPress.test.js`.
12. **A refused membership sale blocked every other choice.** The server marks a refusal given before the sale was sent to
    the database (`not_posted: true`) and the screen frees the choice on that alone. If the same sale was sent before, the
    ledger is asked too. Tests: `cashierRetryFrozen.test.js`, `cageOneKeyPerPress.test.js`.

## Rules worth knowing

- A guest's time limit is not prepaid: no card paid for it, so the session is billed by the clock. Close Day used to
  close such a session at $0; it now follows Stop.
- +1 Hr on a member with no prepaid time moves the time limit only, and that session is still billed.
- Pages left open from before this release are asked to refresh before they start a session, add time or record a vault entry.

## Page size

The retry work put the Cashier page 1.42 kB over its first load limit. The limit was not raised. Code that nothing needs
at first paint moved out: the retry itself (`cashierMoneyRequest.js`, fetched as soon as the page is up, because the
network may be gone by the time it is pressed), sending and looking up an attempt (`moneyAttemptSend.js`), and the deep
link and message expiry (`cashierFlowDeferred.js`). A retry that cannot load keeps its key and can be pressed again.
Test: `cashierRetryFrozen.test.js`.
