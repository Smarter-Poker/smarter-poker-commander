# Cashier: Tournament Registration and scanner repair (2026-12-17)

Owner report: the Tournament Registration tile opened a "Seat In Cash Game"
dialog, and scanning from inside it threw the cashier out of the dialog and
back to Add Time. Owner order: go through the whole Cashier, fix what is
broken, make the scanner behave.

## The two reported defects

**Tournament Registration opened cash seating.** `CashierSeatAndTournamentModal`
switched itself to cash seating whenever the open-tournament list was empty,
and offered cash seating as a tab. The dialog is now single purpose: it opens
as Tournament Registration or as Seat In Cash Game (More Cashier Tools) and
stays that. With no open tournament it says so and links to Tournament
Controls.

**The list was often empty when it should not have been.** The dialog asked
`/api/commander/tournaments` with no filter. That route returns 50 rows ordered
by start time ascending, so a room with more than 50 tournaments in its history
received its 50 oldest and never saw today's event. The dialog now asks for
`status=scheduled,registration,running&limit=500`, treats a refused or failed
load as an error with a retry (it used to read as "no tournaments"), and lists
events taking entries first.

**A scan left the dialog.** "Open Camera QR Scanner" closed the dialog and
started the page camera. The result was then routed by `pendingModalRef`, a
"return to this flow" target that was only ever cleared on a successful
selection. Open Add Time, press Find Player, close the search, and the target
stayed `addtime` forever; the next card read anywhere opened Add Time. Now:

- The camera renders inside the dialog, and a USB or Bluetooth scanner read is
  handled by the dialog (also when a player is already selected, where it used
  to be ignored). The dialog never closes to scan.
- On the page, the return target is written only by `openPlayerSearch` and
  consumed only by `resumePendingFlow`. Every way a lookup can end (selection,
  closing the search, Escape, Stop Scanning, a refused or failed card) goes
  through those two, returns to the flow it came from, and clears the target.
- Tournament Registration and Seat In Cash Game are valid return targets, so
  "Find By Name" from the dialog comes back to the dialog.

## Found by the audit and repaired in the same change

- Cashier messages were an in-flow strip underneath the full-screen dialogs, so
  every refusal raised while a dialog was open (day closed, manager approval
  required, banned card) was invisible. The message is now fixed above them.
- Tournament Cash Out never matched a walk-in member: the member's card id is
  stored in `metadata.member_id`, the reader looked for a `member_id` column
  that does not exist. Same fix on the TD payouts page.
- The signed verification link was never attached to buy-in and cash-out
  receipts: the client read `data.verification_url`, the signer returns
  `data.url`.
- A table linked to a tournament by `tournament_id` was offered for cash
  seating (the server treats it as a tournament table).
- Rebuy and add-on showed no amount on the customer display (`addon_cost` /
  `rebuy_cost` are not columns; `addon_amount` / `rebuy_amount` are).
- Cash Out "Change Player" threw away the entered amount, table and notes. The
  dialog now stays mounted during the lookup.
- Add Time reopened with the previous package still selected.
- The global search "Cashier" link (`?member_id=` with no action) was ignored;
  it now selects that player. A failed deep-link load says so.
- The Cage Tools & Title 31 drawer refetched and flashed spinners on every
  page render (unstable callback in its loader's dependencies).
- The blind count's expected amount left out the opening bank, so a correct
  count showed a variance against the Daily Cage Drawer figure.
- NFC Tap routed its read with the state captured when the button was pressed.
- Player History and the Chip Pre-Order queue showed "nothing found" when the
  load had failed.
- The Transaction Log said "200 Transactions Today" once the day passed 200;
  it now says how many of the total are shown.
- Letter shortcuts (B, O, T, /) no longer open a dialog underneath the camera,
  a confirmation, the void reason, or the Chip Fills and Vault drawers. Escape
  cancels an active camera scan.

## Not changed

- The Station QR Scan Default still starts as Tournament Registration (a card
  read on the main page with no action open goes there, as the scanner specs
  pin). With the cash-seating flip gone it now opens what it says. A station
  that prefers the player to land on the cage strip sets "Pull Account Only"
  under More Cashier Tools.
- League Escrow "Collect Dues / Pay" links to `/commander/leagues?league_id=`,
  which the leagues page does not read. That belongs to the leagues page.
- The Transaction Log still loads the latest 200 rows.

## Protection

`tests/unit/cashierTournamentRegistrationScan.test.js` (render and source
contract) and two cases in `tests/e2e/cobalt-cashier.spec.ts`.
