# Club Commander vs Table Captain: parity status (2026-12-08)

This updates the August master list (`.agent/audits/2026-08-04-tablecaptain-parity-master-list.md`, Part 2) after Table Captain parity waves 1 to 5 (2026-12-01), the QA sweeps and Wave 2 (2026-12-07), and the 2026-12-08 live check. The Table Captain feature list itself is in the August file and is not repeated here.

Status words:
- **Built**: in the product and exercised by a QA tester or a live check.
- **Built, unproven**: the code exists but has never run end to end for a reason outside the code (named in the row).
- **Partial**: some of the Table Captain behavior exists, and the row says what is missing.
- **Not built**.

## Staff side (the cardroom console)

| Table Captain feature | Commander | Notes |
|---|---|---|
| Open, change and close cash games | Built | |
| Waitlists per game; call-in, phone and web holds | Built | Call-in and web holds expire on time (Wave 2 A24). |
| One screen for the whole floor | Built | Dashboard, floor map and tables. |
| Seats, moves and seat locks | Built | One player, one seat enforced (A13); one seat record kept in step. |
| Must-move and feeder games | Built | Decline fixed in Phase 2. |
| Break a cash table and move players | Built | Wave 2 A22. |
| Tournament scheduling | Built | |
| "Copy Days" recurring schedule | Partial | One event can be copied to up to 12 dates or every N days. There is no "copy this whole day's schedule to next week" action. |
| Blind structure builder | Built | |
| Live tournament clock | Built | Moves to the next level on its own, with no lost time. |
| Registration, re-entry, rebuys, add-ons | Built | Re-entry finishing places fixed (Wave 2). |
| Bounties, PKO and mystery bounties | Built | Knockouts paid $0 until Wave 2I. |
| Chip counts | Built | Shown on the public event page. |
| Chip-count "Playback" graph | Not built | |
| Payouts and deals | Built | Day 2 prize pool and deal calculator fixed (Wave 2I). |
| Redraws | Partial | Final-table and flight-merge redraws exist. There is no TV "redraw ceremony" screen. |
| Player database | Built | |
| Digital player card | Partial | A member QR card works. The "wallet pass" downloads a JSON file that no phone wallet accepts, though the screen says "Apple & Google Wallet Format". A real pass needs an Apple Pass Type ID certificate and a Google Wallet issuer account. |
| Loyalty across venues | Built, better | One smarter.poker profile across all rooms. |
| Promotions | Built | |
| Virtual Drawings | Built | Fair, recorded random draw (Wave 2E). |
| High hands and jackpots | Built | |
| Reports and analytics | Built | Cashier, payouts and Close Day agree. |
| Casino patron / POS link (comp dollars) | Not built | Exports and QuickBooks/Xero journals exist; there is no live casino patron-system link. |
| Staff IDs, PINs and roles | Built | Checked role by role, including the manager PIN override. |
| Audit log | Built | Since 2026-12-08, saves that change nothing are no longer logged. |
| Table tablets, dealer buttons, kiosk, TV boards | Built, unproven | Every screen opens and works in a browser; none has been tried on real hardware. |
| Text messages (seat ready, replies) | Built, unproven | No Twilio account or number exists on any project. |
| Time billing (seat rental) | Built, better | Table Captain has nothing public here. |

## Player side (smarter.poker, where PokerAtlas is strongest)

| PokerAtlas feature | smarter.poker | Notes |
|---|---|---|
| Live "games running" per room | Built | Listed rooms, today only. |
| Join a waitlist before arriving | Built, unproven | The signed-in player path has never run: there is no test player account, and the owner's own account is not used. |
| "I have arrived" check-in | Built, unproven | Arrive button on the waitlist status page; same gap as the row above. |
| Seat-ready push alerts | Built, unproven | Sends correctly; never received on a real phone. |
| Public clock, structure, chip counts and payouts | Built | Public tournament page. |
| Waitlist aliases | Built, better | Free (a paid PRO perk on PokerAtlas). |
| Embeddable waitlist widget | Built | |
| Numbered waitlist positions | Built, better | PokerAtlas does not show numbers. |
| Directory data (amenities, rake, comp rate) | Not checked here | Belongs to the Poker Near Me programme. |

## Left, and what each one needs

1. **Text messages**: a Twilio account and number. Only the owner can create one.
2. **Real $1 first-month payment**: one real card checkout.
3. **Signed-in player flows** (remote join, Arrive) and **Promo Codes "Load 25 Pre-Made"**: a dedicated test player account and a test owner account.
4. **Hardware and phone push**: a person with a printer, a card reader, a tablet and a phone (`docs/runbooks/`).
5. **Compliance review**: a gaming attorney or experienced cage manager (`docs/runbooks/`).
6. **Wallet pass**: Apple and Google wallet signing accounts. Until then the screen should not claim Apple/Google format.
7. **Build when wanted**: a "copy this day" schedule action, a chip-count Playback graph, a TV redraw screen, a casino patron/POS link.
