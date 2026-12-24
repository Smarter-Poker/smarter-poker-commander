# Cashier: lost answers, the player card, grouped tools, a drawer per cashier (2026-12-18)

## A lost connection no longer sends the cashier to the log
- Seen: when the answer to a sale never arrived, the window said to check the
  Transaction Log and left the cashier to decide.
- Cause: nothing could answer "was this key recorded?", so the screen could not.
- Now: `GET /api/commander/cashier?attempt_key=` answers it. The page looks the
  sale up, closes the window when it was recorded, and otherwise keeps a notice
  on the page (it survives a reload) until the cashier settles it. The same key
  is sent on the next press, so a retry cannot record twice.
- Guard: `cashierMoneyAttempt`, `cashierPlayerCard`, and lost answers in
  `cashier-every-window.spec.ts` for every money action.

## Cancel Registration is on the player's card
- A selected player's live registrations are listed on the card, read by member
  id only. Cancel Registration opens the cancel window on that exact entry.
- `R` opens Tournament Registration. More Cashier Tools is in four groups.

## Each cashier can have their own drawer
- Before: one opening bank and one expected total for the room. With two
  cashiers working, a shortage belonged to nobody.
- Now: Cashier Drawers opens a drawer in the name of the PIN. Cash rows are tied
  to the open drawer of the person who took the money, by the table itself
  (migration 20261218191243, installed and read back at 1:12 PM Central), so none of the writers can forget.
  Cash can be added from or dropped to the bank. Closing is a blind count: the
  expected figure is not shown to the cashier, and a difference above the room's
  threshold needs a note.
- A sale cannot land in a drawer being counted: the drawer is first set to
  `counting`, and each row holds a share lock on the drawer it joins.
- A refund after a drawer closed comes out of the drawer (or bank) that paid it.
- Close Day is refused while a drawer is open, on the server and on the
  checklist; the shift handoff lists each drawer; the nightly check recomputes
  every closed drawer from its rows.
- A room that opens no drawers works exactly as before.
- Guard: `scripts/ci/test-cashier-drawers.sh` (PostgreSQL), `cashierDrawers`
  (every dollar is in exactly one drawer or the main bank, over random days),
  `closeDayRoomClear.law`, and the browser test.
