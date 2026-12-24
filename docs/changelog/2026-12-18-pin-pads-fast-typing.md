# Every PIN pad keeps a PIN typed quickly

Date: 2026-12-18. Follows `2026-12-18-cashier-every-window.md`, item 4.

## What was seen
A PIN typed on a keyboard at number-pad speed lost digits 2 to 4 on five pads: the
shared staff PIN window (Time Billing, Freerolls, Member Card, Bulk Time Credit,
Cancel A Registration), Close Day sign-off, Shift Handoff counter-sign, Time
Clock, and the Dealer Tablet lock, pair and audit pad.

## Why
Keys under 180 ms apart are marked as a hardware scan. Each pad had its own copy
of a keydown listener that returned while that mark was active. The Cashier's copy
was fixed first; the copies were the cause of the others staying broken.

Found beside it:
- Enter pressed whichever pad key had focus. The shared window opened with focus
  on its Close key, so Enter closed it; after a tap on a digit, Enter typed that
  digit again. The Quick-PIN sign-in and Admin PIN keypads did the same.
- The Dealer Tablet pad heard the keyboard only while one of its own keys had focus.
- A scan whose first character is a letter and the rest digits (M1010) would have
  counted as a PIN, in the Cashier too: the scan mark starts at the second key.

## The fix
- `src/lib/commander/usePinPadKeys.js`: one listener for every pad, built on
  `pinBurst.js`. Digits count until the burst proves to be a scan, then they are
  taken back. A pad that submits on the last digit (Time Clock) waits 260 ms, as
  long as a scan's next key can take, so a longer numeric scan never submits its
  first four digits. Enter submits at once.
- Enter on a digit key submits a complete PIN and otherwise does nothing. Cancel,
  Close and Confirm keep their own Enter. Pads open with focus on the sheet.
- `pinBurst.js` remembers a first key that is not a digit.

## Checked and not affected
PINs typed in an ordinary input are not read through the window listener: Kiosk
exit, Comps and Promo second-staff (`data-wedge-allow-badge`: only a badge's first
letter is captured, never a digit), Close Day reopen and variance co-sign, Staff
PIN setup, Security gate, Quick-PIN sign-in, Admin PIN, Settings, Leagues, Payouts,
Cage drawers and Two-Factor. The Table Tablet pads are touch only. Tournament
registration reads Enter and Escape only; it has no PIN pad.

## Guards
- `tests/unit/pinPads.law.test.js`: fails when a handler that reads digits returns on
  `isHardwareWedgeBurstActive()`, or reads digit keys without the shared helper.
- `tests/unit/pinPads.test.js`: the hook against the real scan detector.
- `tests/e2e/pin-pads-fast-typing.spec.ts`: the shared window, the Time Clock and the
  Dealer Tablet in a real browser, 90 ms between keys.
