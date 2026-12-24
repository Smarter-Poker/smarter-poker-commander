# Every seat move reaches the tablet, unverified

The owner's flow: the Tournament Director seats and moves players, they appear on that table's tablet at once, and the dealer verifies them when they sit down.

New shared modules, each the only owner of its rule:

| Module | Rule |
| --- | --- |
| `src/lib/commander/seatMovePatch.js` | What changes on an entry that gets another chair |
| `src/lib/commander/seatTableSync.js` | Which tablets are told |
| `src/lib/commander/executeSeatMoves.js` | A batch of moves that never leaves a live player standing |
| `src/lib/commander/tournamentBuyInSettlement.js` | What a registration costs and how it was paid |
| `src/lib/commander/crossVenueVouchers.js` | Reading, claiming and returning a seat voucher |

## A. Moved players still read "Verified"

- **Broke:** balance, manual and automatic table breaks, the final table, Seat Change, Undo Bust, Resume Day, Seat Conflicts, Seat Draw and the clock screen's redraw left `status: active` and `verified_at` in place.
- **Why:** the reset was written inside `move-player.js`. Every other route had its own update.
- **Fix:** `seatMovePatch` is used by all of them. Another table (or no table before) clears the dealer check and absence and records `incoming_move`. Another chair at the same table keeps the check. Undo Bust keeps it only in the chair the player busted from.
- **Automatic break:** the shared `commander-shared` module does the move. It is vendored, so the consumer wrapper `src/lib/commander/tournamentAutoBreak.js` marks the arrivals as soon as it returns, and leaves alone a player the new dealer verified first. Moving this upstream later only makes the wrapper's step a no-op.
- **Guard:** `seat-moves-unverified.test.js`, `seat-moves-reach-the-tablet.law.test.js`.

## B. Tablets were not told

- **Broke:** eleven routes changed chairs or table assignments with no broadcast. The law test found one more, the milestone seat claim in `payout.js`.
- **Why:** each route had to remember on its own.
- **Fix:** `notifySeatTables` after the writes, for every table left, joined, assigned or released. More than eight tables go out as one room-wide message.
- **Guard:** the law test fails for any tournament route that changes a chair without notifying.

## C. Resume failed after the bubble auto-pause

- **Broke:** `eliminate.js` stored `pre_break_status: 'hand_for_hand'`. Resume wrote it to `status`, which `commander_tournaments_status_check` rejects, every time.
- **Why:** hand-for-hand is a flag on the clock, not a status.
- **Fix:** the real status is stored. Resume, End Break and Break only write `RESUMABLE_STATUSES`, so an event already stuck recovers on the next press. The hand-for-hand flag stays on.
- **Guard:** `tournament-clock-is-never-overwritten.test.js`, against a double that enforces the constraint.

## D. A double Resume printed wrong seat cards

- **Broke:** `resume-day.js` and `bag-and-tag.js` counted an update that matched no row as a success.
- **Fix:** the saved row is read back. A player another request handled is reported, gets no card, tag or chip count, and a request that did nothing answers 409 without advancing the day.
- **Guard:** "two presses, one result" in `seat-moves-unverified.test.js`.

## E. Hand-for-hand undid a pause

- **Broke:** each press wrote back the whole settings object it had read, including `clock_state`.
- **Fix:** the clock goes through `commander_record_clock_correction` and re-reads when it moved. The hand-for-hand record goes through `applyTournamentSettingsPatch`, worked out from the fresh row, so two tables finishing together both count and two presses of Next Hand call one hand.
- **Guard:** `tournament-clock-is-never-overwritten.test.js`.

## F. A failed balance left players without a chair

- **Broke:** contested chairs were emptied first, and nothing gave them back.
- **Fix:** players move straight into chairs as they open. Only a true swap makes one player stand, and that player goes back to their old chair, or any open one, or is named in `players_left_unseated`. Every write matches the row as it was read. The final table and the clock screen's redraw use the same code.
- **Guard:** "a balance never leaves a live player standing".

## G. A re-entry could be drawn back to the table it busted from

- **Broke:** the check read `table_number`, which a bust always clears.
- **Fix:** it reads `metadata.seat_at_bust`.

## H. Undo Bust kept the knockout

- **Broke:** events that pay no bounties add to `bounties_collected` on a bust and never took it back.
- **Fix:** one compare-and-set function, `adjustKnockoutCount`, does both. Mystery bounty events are left to the pick.

## I. The ledger did not hold what was collected

- **Broke:** every registration was filed as one row at full price under one method. A dealer bonus was never filed, a split payment was filed under one method, and discounts and vouchers were filed as money.
- **Fix:** one settlement per registration. Each payment is a row (`tournament_register:<entry>`, then `:2`, `:3`), written in one insert. The replay, the refund, the reprint, the printed receipt and the money report read the same settlement. A plain buy-in is the same single row as before.
- **Database:** `20261223133345_commander_prereg_records_buyin_legs.sql` lets a converted pre-registration file the same rows in its own transaction. Additive: without `legs` the function behaves as before. Apply it before this code is published.
- **Guard:** `tournament-buyin-settlement.test.js`, and `scripts/ci/test-prereg-buyin-legs.sh` on real PostgreSQL.

## J. Invented seat vouchers were accepted

- **Broke:** any code of the right shape was redeemed at a value named in the request, and redeeming wrote back the whole settings object.
- **Fix:** the issuing club's own record decides whether a voucher exists and what it is worth. It is claimed for the entry before the entry is written, through the settings patch, and returned if the entry is not made or is cancelled before the start. A voucher that could not be recorded is not handed out.
- **Guard:** "a seat voucher" in `tournament-buyin-settlement.test.js`.

## K. An online sign-up took a chair without paying

- **Broke:** during a running event it was inserted `active` and seated, and the cage could then not take the money.
- **Fix:** it stays `registered` with no chair and no chips, or joins the alternates. Paying at the cage seats the player. A player the staff enters is `seated` for the dealer to check, not `active`.

## L. A dealer's scan chose a chair

- **Broke:** `player-scan-in.js` seated a paid player who had no seat.
- **Fix:** a scan only verifies. With no seat the answer is "Send Them To The Tournament Director".
- **Guard:** `tournament-ticket-qr.law.test.js`, `table-tablet-qr-and-tournament-verify.test.js`.

## M. An unused door to the payout ledger

- **Broke:** `resolve_h4h_busts` in `eliminate.js` had no caller, no director check, and sent payouts from the request to the payout ledger. The ledger refused them, because it does not accept the status the action sent, so it never worked either.
- **Fix:** removed. The Director screen keeps its on-screen calculation.
