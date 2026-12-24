# The Tournament Director seats alternates

Owner ruling, 2026-12-23: alternates are seated by the Tournament Director. They
see the list in order, click a player and seat them. The player then appears on
the table tablet, and the dealer verifies them when they sit down.

## The flow now

1. A buy-in that has no chair joins **Alternates In Order**.
2. The list is on the Control Center, Players and Tables. The Director clicks
   Seat, picks the chair (the emptiest table, or the chair a bust just opened,
   is offered first) and confirms.
3. The player is `seated`, not verified, and that table's tablet is told at once.
4. The dealer verifies the receipt or ID. The player becomes `active`.

## What was wrong, why, and what stops it coming back

| What happened | Why | Now | Guard |
|---|---|---|---|
| A bust or a cancellation seated the next alternate by itself | `promoteNextAlternate` ran inside eliminate and cancel | Removed. Both only say who is waiting | `alternates-director-seats.law.test.js`: a bust seats no one; no server file may do it |
| Seat Alternate gave the Director no choice of chair, and three screens had three different buttons | Each page grew its own | One component, `AlternatesDesk`, on all three | `alternates-in-order.spec.ts` in a browser on all three pages |
| Any staff session, a dealer included, could seat an alternate | The route never asked for the role | Director roles only | Law test |
| An unpaid online alternate could be seated. The tablet hides unpaid players, so the chair looked empty with someone in it | The route assumed every alternate had paid | Refused, and the list says Not Paid | Law test |
| A new buy-in could take a chair ahead of the people waiting | Registration only compared the field with the entry cap | Anyone waiting is ahead of a new buy-in, at the cage and online | Law test |
| With no entry cap, the player after the last chair was `registered` with no seat, on no list | Alternates existed only for events with a cap. Club JAQK's events have none | A paid player a full, running floor has no chair for joins the alternates | Law test |
| Paying at the cage cost an online alternate their place in line | The paid entry was a new row with a new time | The first sign-up time is kept | register.js |
| Two more panels showed an alternates queue that was always empty or out of date | One read a list nothing wrote; one kept a copy in settings that was never cleared | Both removed, with the copy. The entries are the list | Wave 8 law test |
| A chair owed to a registered player could be given away | Only occupied chairs were counted | Refused: Seats Held | Law test |
| Move Player and Change Seat could also seat an alternate, with none of these checks | Each accepted the status | One door: `entries/[entryId]/promote` | Law test |
| Undo Bust put the player in any open chair | The chair was not remembered | It is, and it is offered back first | restore.js, `seat_at_bust` |
| A tap on Verify at the old table verified a player who had been moved away | The server ignored which chair was tapped | Refused with where they are now | Law test |
| Day 2 players brought over by a flight merge were called unpaid on the tablets (new on 2026-12-23, #846) | The paid check knew one of the two merge routes | Both, and online flights | Law test |
| The dealer page could flash an unpaid player | It alone did not filter them | It does | |
| A tournament table with nobody seated yet read Could Not Load on Table Tablets | A table with no players is left out of the floor view, and that was read as a failure | It is an empty table | |
| A tablet sometimes learned of a change only at its next poll | The message was started just before the answer, and the host may stop work after answering | `afterResponse` hands it to the host to finish | Law test |
