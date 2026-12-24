# A rebuy seats and prints, receipts print two or three copies, add-ons print at the room printer

Owner, 2026-12-24.

| What was wrong | Why | What stops it now |
|---|---|---|
| A rebuy only added chips. A busted player was refused and had to be entered again. | The rebuy function dated from top-ups at the table: it never touched the seat and excluded eliminated entries. | `commander_txn_tournament_rebuy(p_reseat)` seats the entry in one transaction under the tournament lock. PostgreSQL proof `scripts/ci/test-rebuy-takes-a-seat.sh`. |
| A re-entry could land back at the same table. | The avoidance was JavaScript after the seat was claimed, and only with three or more tables. | `commander_claim_open_seat(p_avoid_table)` decides it inside the claim, last choice instead of never. |
| The cashier printed nothing for a rebuy; a replayed answer or a printer that was off printed nothing anywhere. | Printing was written per desk, and only for registrations. | One receipt, `rebuyReceipt.js`, for all three desks, with the room printer as the fallback. Law test. |
| A receipt could print one copy, and each desk had its own default. | Old single and dual copy settings were still consulted. | `receiptCopyPolicy.js` is the only answer: two or three. A saved 1 means 2. |
| Add-ons were sold at the cashier and the Director's desk, and one taken at the table printed nothing. | The tablet took the money without queueing a job. | The add-on route queues the receipt itself, once per entry. Law test: no other desk can send an add-on. |
| A finishing place could be reused or fall out of order when players came back after busts. | Places were counted from the entries left, never renumbered when the field grew. | `commander_claim_finish_position` moves the places already given, in order; a place with a prize never moves. |

Bounty events sell no rebuy: the knockout was paid, so the player comes back as a new entry.
Desks that printed three tournament copies by default now print two until three is chosen.

The hourly cashier probe checks the add-on receipt is queued exactly once.
