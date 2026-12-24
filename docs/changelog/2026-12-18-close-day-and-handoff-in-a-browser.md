# Close Day and Shift Handoff: proven in a browser, lost answers settled

Date: 2026-12-18. Follows `2026-12-18-cashier-every-window.md` and
`2026-12-18-cashier-player-card-and-drawers.md`.

## What was seen
Both pages were walked end to end in Chrome and in Safari's engine, at 390 and
1280 px, for the first time.

1. **A close whose answer was lost locked out the person who filed it.** The
   screen said "Could Not Save The Day Close", the day was in fact locked, and the
   next press was refused ("Business Day Already Closed"), or asked a manager for
   an Owner PIN to amend their own close. With an Owner PIN it wrote an amendment.
2. **A handoff whose answer was lost was filed twice.** Nothing tied the second
   press to the first.
3. **A sign-off whose answer was lost answered "Handoff Already Acknowledged"**,
   without saying by whom.
4. **An adjusting entry whose answer was lost was posted twice.** It is money.
5. **Two devices closing at once: the second overwrote the first**, count, name
   and all, and both were told it worked.
6. **Two refusals could not be answered.** "Enter A Variance Reason" arrived on
   the PIN step while the reason box only shows when the screen itself sees a
   variance. A typed Starting Cage Bank made that certain: the server ignores it
   when Open Day recorded one.
7. **The incoming shift never saw the cashier drawers.** They were saved with the
   handoff and shown only to the person writing it: not in History, not in print.
8. **A cage tape of a drawer nobody counted printed the expected amount as
   "Actual Counted" and "+$0.00" over or short.**
9. Handoff keys were 28 to 40 px high on a phone; its fields had no names for a
   screen reader; a blocked pop-up made Print Handoff do nothing, silently.
10. **PIN digits typed in a window over the sign-off pad reached the pad behind
    it**, and Enter there signed the close: typed in the help window, 1234 and Enter
   sent the PIN check and the close.
11. Enter after the Owner PIN in Reopen Locked Business Day did nothing.

## Why
- 1 to 4: these writes carried no key. The cashier got one this morning
  (`moneyAttempt.js`); Close Day and the handoff were written separately and were
  not looked at with it.
- 5: the route read "is the day closed?" and then wrote with an upsert that
  replaces. Between the two, another close fits.
- 6: the screen worked out its own variance and treated the server's answer as
  text to print, not as something to act on.
- 7, 8: the drawer list and the tape were each checked on the screen that writes
  them, not on what the next person reads.
- 10: the pad listens on the window and did not ask whether another window is open.

## The fix
- One key per press, kept until its answer is known. No migration:
  - a close keeps it in `totals.close_attempt_key`. A repeat is answered with the
    close that is there. If the first stopped before the room was closed, the
    repeat finishes it; a room an owner reopened since is left open and the screen
    says so;
  - a handoff's key is the row's own id, so the primary key refuses a second one
    even when both requests run at once;
  - an adjusting entry's key is the entry's id;
  - a sign-off needs none: the person who signed is told it is signed, anybody
    else is told who signed. The PIN is checked first, on the same guess budget.
- The first close of a day stands. The second is told the day is locked.
- Both routes answer `?attempt_key=`: was it recorded? The pages ask by
  themselves after a lost answer (`shared/LostAnswer.jsx`) and finish, or say that
  the same entry can be confirmed again.
- A refusal goes to the step that can answer it, stays on screen, and the typed
  count stays. The recorded opening bank is shown read-only.
- Drawers are in History and on paper. An open drawer says only what it opened
  with. An uncounted tape says Not Counted.
- The reopen window is a form, so Enter submits it. Its Cancel keeps its own Enter.
- The sign-off pad is busy while any window has the keyboard.

## Brought up to today's main (2026-12-24)
Main had since split the handoff page into parts, rebuilt both pages in satin and changed what a
retry means. Its way is kept; the fix was moved into its parts. Read again end to end, four more
faults were found:

1. **A refused retry ended the key of a send that was never answered.** Lost, then refused (a
   session that ran out, a room not clear), then pressed again: the third press carried a new key,
   so a handoff or an adjusting entry was recorded twice. Why: main taught `moneyAttempt.js` on
   2026-12-23 to keep such a key, but only when the page says the send got no answer, and these
   pages did not say it. Each now does, by the key itself.
2. **An owner's amendment whose answer was lost could not be sent again.** The retry left the owner
   PIN out, because a repeat was always taken for a first close. The page now remembers what the
   press was when first sent. A lost first close is still never turned into an amendment of the
   close another device filed: it is told the day is locked, and amending is a new press.
3. **A failure after the close was written escaped the route's own error answer** (`return` without
   `await` inside its `try`). It now answers a readable 500, and the retry finishes the close. Open
   player visits end before the room is marked closed, so a retry finishes those too.
4. **The blind count was not blind.** The cage banner added to Close Day on main showed the net drop
   and the expected cash while the count was being taken. Both read Hidden until it is submitted.

A close's key now includes the business day, so the same count tomorrow is tomorrow's close. A
handoff's unanswered key is kept four hours: long enough for any retry, gone by the next shift.

## The guard
- `tests/unit/closeDayAndHandoffLostAnswer.test.js`: real routes. 10 of its 12
  tests failed on the old routes. Two more hold the failed room close and the amendment.
- `tests/unit/dayAdjustmentOneKey.test.js`: lost, refused, accepted is one entry.
- `tests/e2e/close-day-and-handoff.spec.ts`: Chrome in the browser shards, Safari's
  engine next to the Cashier in the device job. It also holds the lost amendment, the other
  device's close, the refused handoff retry and the hidden banner.

## Known
The Time Clock and the Dealer Tablet also have a pad on the page itself, and the
shared hook still hears keys typed in a window over them. That belongs in
commander-shared (`usePinPadKeys`), upstream first.

The whole cage's expected cash is still shown to supervisors on both pages, as
before. Only a drawer's own figure is held back until it is counted.
