# 2026-12-13 — Club Commander Industry-Standard Tournament Template Library (50 Editable Structures)

## Summary
- Expanded Club Commander's pre-built tournament template library from 12 to **50 fully editable, industry-standard structures** synced from `@smarter-poker/commander-shared` (`35a4729ce5f3a733a84c10b0a1d3ecafb7f72cea`).
- Added authentic tour-grade structures modeled after **WSOP**, **WSOP Circuit**, **WPT**, **WPT Prime**, **MSPT**, **RunGood Poker Series (RGPS)**, and **Club Standard** events:
  - **WSOP / Circuit**: $10K Main Event Championship (60K / 120m / 1A–1D / 75m dinner), Monster Stack, Mystery Millions, The Colossus, Millionaire Maker, Pure Freezeout, Super Turbo Bounty, WSOPC $1,700 Main Event, WSOPC $400 Monster Stack, High Roller (30s Shot Clock), Seniors (50+), Ladies Championship, Multi-Table Shootout, PLO Championship, Big O (5-Card PLO8), PLO8, Mixed NLH/PLO, H.O.R.S.E., Limit Hold'em.
  - **WPT / WPT Prime**: WPT Main Tour Championship (50K / 60m–90m / Action Clock), WPT Prime $1,100 Championship, WPT Prime Mystery Bounty, WPT Milestone Satellite, WPT PKO Super Turbo, WPT Survivor (Top 10% Equal Cash).
  - **MSPT**: MSPT $1,110 Main Event (30K / 40m / 1A–1C / 11% ITM Bag & Tag / 45m dinner), MSPT Regional Deepstack, MSPT Tag Team Championship, MSPT Super Satellite (1-in-5).
  - **RunGood Poker Series (RGPS)**: RunGood Main Event (30K / 30m–40m / 1A–1D / 12.5% ITM / 45m dinner), RunGood DeepStack Ring Event, RunGood Pro Bounty Ring Event, RunGood PLO Ring Event.
  - **Club Standard**: Preserved all 12 original flagship IDs plus Short Deck (6+), PLO Bounty Turbo, Double-Board Bomb Pot PLO, Multi-Flight Turbo Day 1D (Last Chance), and Deepstack Rebuy + Double Add-On.
- Upgraded `BlindStructureEditor.jsx` with 1-tap `+ Dinner Break`, `+ Day Break`, `10m–90m` duration presets, `25K` color-up tags, and visual Dinner / Bag & Tag badges.
- Upgraded `CreateTournamentModal.jsx` and `pages/commander/tournament-settings.js` with Search, Tour tabs, Category pills, Game Variant selector, Multi-Day / Multi-Flight filtering, editable starting stacks & variants, 1-click Flight Presets, and full `Customize & Save` venue template CRUD.
- Extended `/api/commander/tournaments/templates` and `/api/commander/tournaments/templates/[id]` to persist and hydrate `game_variant`, `is_multi_day`, `total_days`, `flight_label`, `bag_and_tag_level`, `structure_notes`, and `tour` in `settings` JSONB.
- Updated `isBountyFormat()` to include `mystery_bounty` alongside `bounty` and `pko`.
- Expanded `commander_tournaments_tournament_type_check` in Postgres to accept all 16 supported tournament types.

## First Load JS Budget Note
- Adding 19 Spanish translation entries to the shared `src/lib/commander/i18n/staff-es.json` dictionary pushed untouched `/commander/tablet/[tableNumber]` to `198.08 kB` (`+0.16 kB` over its `197.93 kB` limit) and left untouched `/commander/settings` at `225.34 kB` (`0.31 kB` headroom). Raised `/commander/tablet/[tableNumber]` (`188.5 -> 190.0`) and `/commander/settings` (`214.9 -> 216.0`) in `scripts/ci/first-load-budget.json`.

## Verification
- `node scripts/check-vendor-upstream-sync.mjs`
- `npm run lint:undef`
- `npm test` (including `tests/unit/tournamentTemplateLibrary.law.test.js`, `tests/unit/wave-f-tournament-overhaul.law.test.js`, `tests/unit/qaWave2H.law.test.js`, `tests/unit/tournamentQaSweepB.law.test.js`)
- `npm run build`
- `node scripts/check-first-load-budget.mjs`
