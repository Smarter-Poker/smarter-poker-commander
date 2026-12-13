# 2026-12-13 — Club Commander Tournament Suite End-to-End Enhancements

## Summary
- **Shared Analytics & Structure Intelligence (`@smarter-poker/commander-shared`, PRs #181 & #182):**
  - Added `tournamentAnalytics.js`: Duration & Stack-Depth Simulator (`simulateTournamentRun`), Starting Stack Chipset & Cage Inventory Calculator (`calculateChipsetBreakdown`), Cardroom Economics & Guarantee Break-Even Calculator (`calculateTournamentEconomics`), Constraint-Driven Reverse Structure Builder (`generateReverseStructure`), TTD / CSV / Text / JSON Structure Importer (`parseImportedStructure`), 8 Industry Payout Curve Presets (`computePayoutPreset`), Multi-Currency Formatting (`USD`, `EUR`, `GBP`, `CAD`, `AUD`), Mixed-Game Rotation helpers (`H.O.R.S.E.`, `Mixed NLH/PLO`), Mystery Bounty Envelope Pool presets, TDA 2024 rules / table-max / redraw defaults, and Room PA Milestone Cues.
  - Extended `structureValidation.js` for optional Limit/Stud fields (`small_bet`, `big_bet`, `bring_in`).
  - Enriched all 50 templates with `table_max`, `redraw_levels`, `payout_preset`, `currency`, `tda_rules`, `fee_breakdown`, `dealer_bonus`, and authentic Limit/Stud betting limits on `wsop-limit-holdem` and `wsop-horse-championship`.
  - Upgraded `BlindStructureEditor.jsx` (Simulator & Chips, Reverse Auto-Build, TTD/CSV/JSON Import & Export, Limit/Stud columns) and `CreateTournamentModal.jsx` (Table Max, Currency, Payout Preset, Staff/Promo %, Dealer Bonus Add-On, Shot Clock, Guarantee Break-Even, and 1-Click Linked Multi-Flight Series creation).
- **Backend APIs & Live Runtime Wiring (`smarter-poker-commander`):**
  - Added `POST /api/commander/tournaments/multi-flight` (1-click linked Day 1A–1D + Day 2 series creator).
  - Added `POST /api/commander/tournaments/[id]/combine-flights` (Best Stack Forward Day 1 -> Day 2 bag merger with prize pool & entry rollup).
  - Extended `POST /api/commander/tournaments` (`index.js`) to auto-seed `payout_structure` from `payout_preset` and persist `game_variant` / `schedule_group_id`.
  - Upgraded `balance-suggest.js` to cap table balancing at `settings.table_max` (`6/7/8/9-max`) and emit `redraw_alert` at `redraw_levels`.
  - Upgraded `clock.js` with `meta` (`game_variant`, `flight_label`, `table_max`, `currency`, `shot_clock`, `mixed_game`, `mystery_bounty_summary`, `milestone_cue`, `bag_and_tag_alert`) and `isDinnerBreak` / `isDayBreak` / `smallBet` / `bigBet` / `bringIn` row fields.
  - Extended `notify.js` with schedule milestone alerts (`late_reg_closing`, `dinner_break`, `dinner_break_ending`, `bag_and_tag`, `day2_seat_draw`).
  - Upgraded `templates.js` & `templates/[id].js` with Favorite pinning, Manager/Owner Role Locking, automatic `template_version` bumping, and Actual-vs-Projected Runtime Calibration (`?include_stats=1`).
  - Upgraded `hendon-mob.js` CSV/JSON exports with `Game Variant`, `Currency`, `Flight`, and `Table Max`.
- **Displays, Print & Staff UI:**
  - Upgraded TV `structure-display.js` & `clock-display.js` with Game Variant, Flight Label, Table Max, Active Mixed Game Rotation, Shot Clock, Top Mystery Bounty Remaining, Dinner Break & Bag & Tag banners, Limit/Stud stakes, `?print=1` support, and PA Voice milestone cues via `announceCustom`.
  - Added `src/lib/commander/printStructureSheet.js` (CSP-compliant, XSS-escaped official printable structure sheet with chipset barrels, max-late-reg BB, redraws, TDA 2024 rules, and payout curve) wired into `/commander/tournament-settings` and `/commander/tournaments/[id]/public`.
  - Fixed all 5 `mystery_bounty` bounty checks in `pages/commander/tournaments/[id]/settings.js` and `public.js`.
  - Added unit/contract law tests (`tests/unit/tournamentSuiteEnhancements.law.test.js`) and extended Playwright E2E coverage (`tests/e2e/tournament-setup.spec.ts`).
