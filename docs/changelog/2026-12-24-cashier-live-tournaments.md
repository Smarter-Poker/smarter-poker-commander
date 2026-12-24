# Cashier: live tournaments first, and a registration window that only registers

Owner request, 2026-12-24: live tournaments at the top of the Cashier with
Register, Rebuy and Cash Out; a Register key after a card is scanned; a
Tournament Registration window with nothing else in it; no unneeded or misplaced
keys.

## What changed

- **Live Tournaments board** above Scan Player Card: every event in play, starting
  on the room's business day, or finished with a prize still owed. Each shows only
  what it can do now. Nothing live, no board. A failed read says so.
- **Scanned player**: one Register key per open live event, Rebuy / Add-On where
  they are already in. No Register key while their entries could not be checked.
  The station scan default is now Show The Player (was: open Tournament
  Registration). A preference saved on a station is kept.
- **Tournament Registration** lists live events only. Gone: Past Start, Rapid Reg,
  the Auto-Print toggle (the room's Auto-Print Seat Ticket setting decides), time
  and comp balances, Full Registration, Open Tournament Controls. Payment methods
  show once there is somebody to charge. After an entry: Next Player, Print Seat
  Ticket, Done.
- **Rebuy Or Add-On** opened from the board also lists the event's players, so a
  walk-up with no card can rebuy or re-enter.
- **Cash Out** from the board opens on that event. The Tournament Cash Out list no
  longer offers events that have not started.
- **Removed keys**: Seat In Cash Game (Tables and the Waitlist Desk seat players),
  Print Card and Switch Player on the player strip (Print New Card in More Cashier
  Tools, and the scan key, do the same), Cashier Drawers in More Cashier Tools
  (the Drawers key on the cage drawer opens it).

## Defects found and fixed on the way

- A rebuy or add-on made a new idempotency key on every press, so pressing again
  after a lost answer could charge twice. One key is kept until the server answers.
- `/player-entries?open=1` left out paused events, so a player in one looked
  unregistered.
- The window offered registration for running events whose late registration was over.

## Where the rule lives

`src/lib/commander/liveTournaments.js`, answered by
`GET /api/commander/tournaments/live-today`. An event left open from an earlier day
is never live. Registration for a later day is the Tournament Director's register page.

## Cash or chips (owner, 2026-12-24: "players never buy in with a card")

Every buy-in is cash, chips, or some of each: cash game buy-ins, tournament
entries and re-entries, rebuys, add-ons, cage-down slips, a tournament entry sold
with a membership, and the practice cashier. Card, credit, transfer, marker, comp
and other are gone from those screens. The server refuses them with
`INVALID_PAYMENT_METHOD`, except comp: the cashier route still redeems a member's
own comp balance on a buy-in when asked, but no screen offers it. Memberships,
table time, cash outs and payouts keep the full list. Old card rows stay readable.

The list is `BUY_IN_PAYMENT_METHODS` in `src/lib/commander/paymentMethods.js`.

## No camera on the cashier (owner, 2026-12-24: "the cashier will be a computer")

Scan With Camera, the QR camera key in Find Player and the page's own camera view
are gone, with their code. The first key now says Find Player. A handheld reader
still works at any moment, in any window. NFC Tap shows only on a device that can
read a tap, which a computer cannot. Kiosks, tablets and ID capture keep their cameras.
`cobaltCashier.test.js` fails if a camera comes back to a cashier file.

## Why each one broke, and what stops it now

| What was wrong | Why | What stops it |
| --- | --- | --- |
| A rebuy or add-on paid in chips was recorded as cash, so the drawer came up short by that amount | `commander_txn_tournament_rebuy` and `_addon` had `'cash'` written into them | They take `p_payment_method` and refuse anything but cash or chips; `scripts/ci/test-cash-rows-carry-member.sh` proves it on real PostgreSQL |
| A rebuy could be charged twice after a lost answer: cashier, Tournament Director scan bar, table tablet, dealer tablet | Each screen made its own retry key, or sent none | `tournamentChargeKey.js` makes the key from the entry and its rebuy count, so a reload or a second desk sends the same key; `cashOrChips.law.test.js` fails a caller that builds its own |
| A buy-in could be filed as card, or an unknown split type as "other" | One list served every kind of sale, and unknown types had a fallback | One buy-in list, asked by every server door, and no fallback |
| The tournament list in Add Member would have crashed | It imported three helpers this change removed; the build only warned | It reads the Cashier's live list, and an import that does not exist now fails the build (`next.config.js`, `exportsPresence`) |
| Players in a paused event looked unregistered; closed events were offered | Each window had its own idea of an open event | One rule, `liveTournaments.js`, answered by one route |

Migration: `20261224200813_commander_rebuy_paid_in_chips`, installed and verified in
production on 2026-12-24. Additive for callers: without the new
argument both functions answer as before.
