# 2026-12-13 — Club Commander Tournament Operations & Template Suite (Wave 3)

## Summary
Completes all 20 Wave 3 tournament operations, financial, multi-flight, table-tablet, display, public player hub, print, and streaming capabilities synced with `@smarter-poker/commander-shared` (`82dabcda`, PR #191):

- **Satellite Seat + Odd-Chip Math & Milestone Auto-Claim:** `calculateSatellitePayouts`, `detectMilestoneQualifiers`, `claim_milestone_seat` auto-registration & 80mm QR Satellite Seat Voucher (`payout.js`, `payouts.js`, `players.js`, `chips.js`, `print-station.js`).
- **Multi-Flight Series Command Center & Best-Stack-Forward:** Collapsible series rollup cards on `/commander/tournaments`, duplicate-bag detection & `surrendered_bag` + Double-Bag Bonus reconciliation (`merge-flights.js`, `FlightMergeModal.jsx`).
- **Hand-for-Hand Bubble Matrix & TDA Rule #17 Tie-Breaker:** Table-tablet 1-tap `Hand Complete` toggle synced to TD Bubble Matrix, simultaneous multi-table bust resolution, and 1-tap `Deal Next Hand` room broadcast (`hand-for-hand.js`, `eliminate.js`, `clock.js`, `TabletFleetPanels.jsx`, `dealer/[tableNumber].js`).
- **Mystery Bounty Live Vault, Pull EV & Activation Gate:** Remaining envelope inventory, live Pull EV, ITM/Day 2/Level activation lock, earned-token queue (`mystery-bounty.js`, `clock.js`, `clock-display.js`, `public.js`, `TournamentOverlayFeedPanel.jsx`).
- **TD Fleet Table-Tablet Shot Clock Controls:** Room-wide shot-clock activation and global `+N` Time-Bank chip refills strictly targeting table tablets (never live timers on wall TVs).
- **Pre-Launch Financial Pro-Forma, Structure Importer, Multi-Venue Group Sync & Template Performance Analytics:** Interactive simulator, CSV/Excel/JSON parser + preflight check, group-scoped sync, and historical runtime/fee/overlay metrics (`templates.js`, `tournament-settings.js`).
- **Final Table Blind Rollback, Heads-Up Level Halving, Live Late-Reg BB & Exact Wall-Clock Cutoff, Projected Event Finish Time, Keep-Apart Seating Constraints, Break-End All-Tables-Ready Roll-Call Gate, Real-Time Floor-vs-Cage Exception Radar, TDA Rule #24 Color-Up Race-Off Assistant, Preset Floor PA Announcement Deck, Master Vault Bag Manifest + Day 2 Unbagging Seal Checklist, Dynamic WSOP/GPI/CardPlayer POY Points, QuickBooks/Xero Balanced Accounting GL Journal CSV, Final Table Media/Commentator Sheet, Winner Social Card SVG.**

## Deferred
- Public player alert sign-up and self-service pre-registration QR were removed before release: nothing delivered the alerts, the cashier scanner did not recognize the codes, and the route wrote tournament settings without sign-in. They need a dedicated table, cashier scan-in support and SMS/email delivery.

## Fixes before release
- Day 2 flight merge keeps the tested matching rules (account, member ID, then name + phone) and the all-or-nothing seating commit; the optional Double-Bag Bonus is applied on top, and the merge preview groups players the same way.
- Live clock feed and the Floor-vs-Cage radar read real payout columns (`payout_status`, `paid_at`) so paid winners are never flagged; the clock no longer selects a column that does not exist.
- Vault Bag Manifest prints real bag seal numbers and chip counts, and the print-station form no longer opens pre-filled with sample players.
- `CreateTournamentModal`, `tournamentAnalytics` and `tournamentOperationsWave3` are re-export shims of the shared package again (no duplicated copies). Shared text fixes shipped in commander-shared #195.
- Spanish for every new label, house Title Case, no em dashes or emoji on staff screens.
