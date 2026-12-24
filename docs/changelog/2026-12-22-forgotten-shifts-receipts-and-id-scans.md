# Forgotten shifts, receipts at the desk, ID scans, and one name per person

Follow-up to `2026-12-22-dealer-badge-scan.md`, from the same Club JAQK report.

## Forgotten shifts

An employee who never clocked out stayed on shift for ever. The next punch or Close Day closed the old shift and recorded every hour since as paid time.

- A shift open for more than 20 hours is forgotten. It does not count as on shift and does not stop a new clock-in.
- A punch, Force Clock Out and Close Day all leave it alone. None of them can guess when the person left.
- Managers see Forgotten Shifts on Clock-In / Out and enter the time the person left.

## A tournament receipt finds its player

- The cage, the tournament desk and check-in recognise the seat QR on a receipt. A route has to ask for this with `accept_ticket`; the kiosk never does, and everywhere else a receipt is refused as not a card.
- Table break, player move and resume day cards carry the same seat QR. A test prints the card and decodes the code back.

## ID scans

- Pictures from a flatbed scan follow the person into Add Member.
- The server applies the expired and under-age rules when a member is edited. Before, only the screen did.
- A scan that arrives while a window is busy says so instead of being dropped.

## One name per person

Some screens used the registered name and others the profile name of the linked account, so one entry could show two names. `entryPlayerName()` picks the registered name everywhere, payouts and tax forms included. Staff badges print the employee's name, never the linked profile's.

## Tests

The + on an open seat is covered in a real browser on the table list, the dealer tablet and the locked table tablet: wrong table refused with a reason, then the scan seats the player.
