# Voids undo the seat, the room printer says if it is on, and the Cashier sees the floor

Owner, 2026-12-24: build everything on the list, fix it at the cause, then harden it.

## What broke, why, and what stops it now

| What was wrong | Why it happened | What stops it now |
|---|---|---|
| Voiding a rebuy returned the money and left the player in the event with the chips. Voiding an add-on left the add-on taken, so it could not be sold again. | A void only knew the cash ledger. Nothing on the row said it had also changed an entry. | `commander_void_tournament_charge` voids the money and puts back the status, seat, chips, count and finishing place in one transaction. The Cashier's void routes every rebuy and add-on row to it. Proof: `scripts/ci/test-tournament-charge-undo.sh`. The hourly probe compares the entry before and after each undo. |
| A dealer was told "Receipt Sent" with no printer there to print it. | "Sent" meant queued. Nothing recorded whether a station was running. | Each station's poll is recorded in `commander_print_stations`. The queue's answers carry `room_printer_online`; one shared text (`addonReceiptNotice`) tells the dealer, and the Cashier shows slips that are waiting. An unknown state is never reported as off. |
| An add-on voided and sold again printed nothing. | The receipt was keyed by entry, not by sale. | It is keyed by the sale's transaction. |
| A station opened after days away could print old slips. | A queued job never expired. | Jobs over six hours old never print by themselves, at the Print Station or by CloudPRNT. Close Old Slips clears them; any one can still be printed by hand. |
| A second rebuy receipt looked like the first. | Print Again called the same path as the first print. | `isReprint` marks it REPRINT, numbers it and writes it to the audit log. |
| A slip with no table never reached a station that prints for some tables only. | `Number(null)` is 0, and table 0 matched nobody. | No table stays null. Route test. |
| Seating an alternate printed nothing. | The seat slip was written for table breaks and moves only. | The promote route queues the same slip. |
| "Unverified Player" fired the moment a rebuy or an alternate was seated. | The timer ran from the first buy-in. | It runs from the latest time they were given a seat. |
| Each computer had its own number of receipt copies. | The choice lived in that browser. | One choice per room, stored with the room's print settings. |
| Quick Re-Enter recorded cash without asking. | It skipped the confirm sheet. | It opens the sheet and sends what was chosen. Law test. |
| Add-on cash counted as in the drawer while a dealer still held it. | The ledger row is written at the table. | `commander_receive_table_cash` moves it to the cashier's open drawer, once. Until then it is left out of Expected Cash for today. |

## Also new

- Just Busted keys, how long rebuys stay open, and last call, on the Cashier's live tournaments.
- A money check in Cash Out, from the same figures as the Results page. It warns and never blocks a payout.
- A manager alert when one person reprints five receipts in a day. The repeated-void alert already existed.
- An add-on list by table for the Director; the rebuy setup says in words what a busted player will pay.
- A rebuy or an alternate's seat is pushed and texted to the player when we hold their account or phone.
- The hourly probe has two tables of its own and fails if a rebuy is not given a seat.
- `docs/runbooks/tournament-money-practice-run.md`.

## Checked and left alone

- The nine slips waiting in the queue belong to an internal test room (3707), not a real one.
- The three results with a wrong-looking winner are February demo events: first place and prizes are right.
