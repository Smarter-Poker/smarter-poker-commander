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

## The guard
- `tests/unit/closeDayAndHandoffLostAnswer.test.js`: real routes. 10 of its 12
  tests fail on the old routes.
- `tests/e2e/close-day-and-handoff.spec.ts`: Chrome in the browser shards, Safari's
  engine next to the Cashier in the device job.

## Known
The Time Clock and the Dealer Tablet also have a pad on the page itself, and the
shared hook still hears keys typed in a window over them. That belongs in
commander-shared (`usePinPadKeys`), upstream first.

The whole cage's expected cash is still shown to supervisors on both pages, as
before. Only a drawer's own figure is held back until it is counted.
