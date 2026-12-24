# Practice Cashier: every cage window works on the imaginary room

**Seen.** In practice, Title 31, the vault, markers, chip fills, chip boxes, leagues, Seat In Cash Game, vouchers, pre-orders, receipt signing and card replacement all answered "Not Available In Practice". Those are the windows a new cashier meets least often and needs to practise most.

**Why.** The first version simulated the ledger, the drawers and the tournaments only. Anything else was refused, which is right for safety and useless for learning.

## What changed

Every window the practice cashier can open now works to the end, with the real server's refusals in the real server's words: a marker of $2,500 asks for a manager, a fill of $1,000 needs a second signature, a box with a name only waits for an identity check, a table nobody has dealt cannot post a credit, a replaced card is refused at once. Vouchers `SAT-PRACTICE1` (good) and `SAT-USED1` (already redeemed) are in the room, and the Tasks list has 16 short lines in four groups.

Printing stays off. The window finishes as if it had printed, and the practice bar says Printing Is Off In Practice.

**One copy of the rules.** The pure rules of the real cage moved, unchanged, out of the server files into `cageTitle31.js`, `markerRules.js`, `chipFillRules.js`, `chipPreorderRules.js`, `expiredIdRules.js` and `cashier/cashierSaleRules.js`. The server files import and re-export them, and the practice room uses the same ones. The room itself is split by area in `src/lib/commander/practice/` (one file per area), loaded only with the practice page.

**Money.** As in the real cage, only a ledger row moves the drawer. A marker moves the vault's receivables, a box its own balance, a ticket or a voucher nothing.

**Brought up to the cage of 2026-12-24.** The real cage gained rules while this waited, and practice now teaches them:

- Title 31 cash for a member whose ID has expired stops (Oldie Expired-Card). Capture Updated ID clears it, and a manager may override one sale with a reason. A picture taken in practice is dropped, never kept.
- Split tender writes both rows or none, comps leave the balance, and a void gives them back.
- A cash-out of $5,000 or more needs a manager. A banned member cannot buy in or pre-order chips.
- A marker, a repayment and a drop count carry one key per press, so a repeat gets the first answer back.
- A closed chip box opens again for the player named in the deposit, never for its last holder.
- The opening bank and the four Bonus Compliance Drills stay as they were, beside the 16 tasks.

## Faults found on the way

- **A way out of practice into the real room.** Close Day, Shift Handoff, W-2G Tax Console, Full Registration, Tournament Controls, Season Console, Verify Receipt and Collect Dues opened the real screen from inside practice. They stay put now, and the bar says That Opens The Real Room. Leave Practice First. The ordinary menu and Leave Practice still leave.
- **A report printed from practice.** Print Custody Receipt opens a window of its own, which prints with its own `print()`, outside the wall. Reports and any other new window are now held.
- **A prize voided twice.** A payout voided from the Transaction Log and then from the payout window was voided a second time in the practice room. Found by the random test. The practice room now counts a live payment only, as the server does.
- **A time sale already played could be refunded** in practice, once a seat takes the card's time. It is refused, as on the server.
- **A reissued card showed and printed the revoked code (real cage too).** Print New Card, Revoke Lost & Reissue: the window then put the member details it had loaded earlier back over the new ones, the old QR code included. The replacement card came out with a code that no longer scans. The earlier details are now dropped on reissue. The window also fell back to the old code if the server sent the new code without the member, because it read a field the server does not send. It reads `new_qr` now, and never keeps the old one.
- **Tournament Cash-Out opened a live connection from practice**, listening for a tournament that exists in the tab only. Practice subscribes to nothing now, and a background beacon is held like any other request.
- **The Cancel key of the fill sign-off was cut off on a phone (real cage too).** PIN, Confirm Sign and Cancel sat on one line wider than the window. The line wraps now.
- **`POST /custody/sign-ticket`** refused another room's `venue_id` already, but let `0`, `''` and `false` through as if none had been sent. Any value present must now be the session's own room. Left out, the session's room is used. Its one caller always sends the room.

## Guards

- `tests/unit/reissuedCardCode.test.js`: opens the card window, prints, reissues, prints again, and requires the new code on the second card.
- `tests/unit/practiceWindows.test.js`: each window and its refusals, then 400 random operations for each of six seeds. After every one, the ledger, the drawers together, the vault, every marker, every box and card time must agree with figures worked out separately. Also a law that the server's functions are the very ones practice uses, a law that every refusal sentence exists in the real route, and a law that every address a cashier file asks for is answered by the room (three exceptions it names, none asked in practice: `print-jobs`, `cage-down`, `session-totals`).
- `tests/unit/custodyVenueScope.test.js`: the custody route and its venue.
- `tests/e2e/cashier-practice.spec.ts`: every window opened and finished at 390 and 1280 wide, and a walk that presses every tool key it finds on the page, with and without a player. Both fail on any Not Available In Practice, even one shown for a moment, and on any request, print or window that leaves the tab.
