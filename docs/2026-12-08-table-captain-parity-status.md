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
| "Copy Days" recurring schedule | Built | "Copy A Day" on the Tournaments screen copies every event of one day to another day, once, daily or weekly (up to 14 days), at the same venue times. Repeats are skipped, never duplicated. Single events can still be copied to up to 12 dates. (2026-12-08) |
| Blind structure builder | Built | |
| Live tournament clock | Built | Moves to the next level on its own, with no lost time. |
| Registration, re-entry, rebuys, add-ons | Built | Re-entry finishing places fixed (Wave 2). |
| Bounties, PKO and mystery bounties | Built | Knockouts paid $0 until Wave 2I. |
| Chip counts | Built | Shown on the public event page. |
| Chip-count "Playback" graph | Built | Every stack change is recorded by the database in the same statement (`commander_tournament_chip_history`, trigger on `current_chips`). The public event page and TD Chips draw one line per player with Play and a scrubber that replays the standings at any moment (`/api/commander/tournaments/[id]/chip-history`, public names redacted like the entries list). (2026-12-08) |
| Payouts and deals | Built | Day 2 prize pool and deal calculator fixed (Wave 2I). |
| Redraws | Built | Final-table and flight-merge redraws, published live on the TV Seating Chart (`/commander/tournaments/[id]/seating-display`) by table and by name. |
| Player database | Built | |
| Digital player card | Partial | The member QR card works (print station and cashier). The wallet section now says "Phone Wallet Signing Not Set Up" and "Issue Pass Record" instead of claiming an Apple/Google format (2026-12-08). A real phone wallet pass needs an Apple Pass Type ID certificate and a Google Wallet issuer account. |
| Loyalty across venues | Built, better | One smarter.poker profile across all rooms. |
| Promotions | Built | |
| Virtual Drawings | Built | Fair, recorded random draw (Wave 2E). |
| High hands and jackpots | Built | |
| Reports and analytics | Built | Cashier, payouts and Close Day agree. |
| Casino patron / POS link (comp dollars) | Not built | Exports and QuickBooks/Xero journals exist; there is no live casino patron-system link. |
| Staff IDs, PINs and roles | Built | Checked role by role, including the manager PIN override. |
| Audit log | Built | Since 2026-12-08, saves that change nothing are no longer logged. |
| Table tablets, dealer buttons, kiosk, TV boards | Built, unproven | Every screen opens and works in a browser; none has been tried on real hardware. |
| Text messages (seat ready, replies) | Built, unproven | Since 2026-12-19 every Commander text, verification codes included, goes through the platform Twilio account via the World Hub relay. |
| Time billing (seat rental) | Built, better | Table Captain has nothing public here. |

## Player side (smarter.poker, where PokerAtlas is strongest)

| PokerAtlas feature | smarter.poker | Notes |
|---|---|---|
| Live "games running" per room | Built | Listed rooms, today only. |
| Join a waitlist before arriving | Built, proven | Run end to end in production on 2026-12-08 with the service identity (`player-flow-smoke.yml`, run 48130978419): sign in, remote join, status page with a live 15-minute wait, leave. |
| "I have arrived" check-in | Built, proven | Same run: I Have Arrived recorded `checked_in_at` on the entry. |
| Seat-ready push alerts | Built, unproven | Sends correctly; never received on a real phone. |
| Public clock, structure, chip counts and payouts | Built | Public tournament page. |
| Waitlist aliases | Built, better | Free (a paid PRO perk on PokerAtlas). |
| Embeddable waitlist widget | Built | |
| Numbered waitlist positions | Built, better | PokerAtlas does not show numbers. |
| Directory data (amenities, rake, comp rate) | Not checked here | Belongs to the Poker Near Me programme. |

## Left, and what each one needs

1. **Text messages**: since 2026-12-19 verification codes, seat-ready and reply texts go through the platform Twilio account via the World Hub relay; a seat-ready text still needs to be received on a real phone. Web push alerts work without it.
2. **Real $1 first-month payment**: one real card checkout.
3. **Promo Codes "Load 25 Pre-Made"**: an owner account signed in on a real room (the route is wired: `/api/promo/*` rewrites to the World Hub and answers 401 without one).
4. **Hardware and phone push**: a person with a printer, a card reader, a tablet and a phone (`docs/runbooks/`).
5. **Compliance review**: a gaming attorney or experienced cage manager (`docs/runbooks/`).
6. **Wallet pass**: Apple and Google wallet signing accounts.
7. **Build when wanted**: a casino patron/POS link (needs a named casino system to connect to).
