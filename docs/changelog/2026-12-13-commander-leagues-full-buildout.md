# 2026-12-13 — Poker Leagues Full Buildout & One-Click Editable Templates

## What Changed

1. **Separated Poker Leagues from Free Rolls on `/commander/leagues`**
   - Removed the `[Leagues | Free Rolls]` tab switcher, combined header copy, and Free Rolls fetching from `/commander/leagues`.
   - `/commander/leagues` now renders exclusively Poker Leagues.
   - `/commander/leagues?tab=freerolls` continues serving the dedicated Free Rolls view from the Dashboard's Free Rolls launcher without showing any tab bar.

2. **Industry-Standard Poker League Configuration & Scoring Engine (`src/lib/commander/leagueConfig.js`, `src/lib/commander/leagueStandings.js`)**
   - Added 5 real-world scoring engines stored cleanly inside the existing `commander_leagues.scoring_system` JSONB column (100% backward compatible with legacy strings and place-map objects):
     - Placement Points Table (editable 1st–10th + presets)
     - Field-Size Linear (`(Field - Rank + 1) * Multiplier`)
     - GPI / POY Logarithmic Formula (`scale * sqrt(Field / Rank) * BuyInWeight`)
     - Knockout / Bounty Hybrid (`per_knockout` + optional placement ladder)
     - ITM & Final Table Ladder
   - Added configurable modifiers: Attendance points, Knockout points, Final Table bonus, ITM bonus, Early-Bird bonus, Field-Size scaling, Buy-In weighting, and Qualifying Room Event filters (`all_completed`, `min_buyin`, `matching_game_type`, `min_players_for_points`).
   - Added real Season Rules in `standingsFromResults` and `/api/commander/leagues/[id]/standings`: Best-N Event Cap (GPI style), Drop Lowest Weeks, Minimum Events to Qualify, and customizable Tiebreaker priority order (`wins`, `cashes`, `earnings`, `events_played`, `best_finish`).
   - Added Prize Pool funding source tracking (`withholding`, `house_guaranteed`, `sponsor_bar`, `dues`), editable payout split ladder, and Championship Final / TOC qualification + starting stack conversion (`base_plus_bonus`, `points_to_chips`, `equal_stacks`).

3. **3 Fully Editable One-Click Template Leagues (`src/components/commander/leagues/LeagueTemplatesSection.jsx`, `LeagueBuilderForm.jsx`)**
   - **Card Room Quarterly Championship** (GPI field-scaled, Best 10 of 12, 10% withholding, Top 18 Championship Freeroll with 20,000 + 100 chips/pt).
   - **Bar & Pub Weekly League** (Free-to-play sponsor-funded, Field-Size Linear + 15 attendance + 5 early bird, Drop 3 Lowest Weeks, Weekly Winners + Top 27 TOC).
   - **Knockout Bounty Series** (25 pts/KO + Top-10 placement ladder, Best 6 of 8, 15% withholding, Top 9 Bounty Finale).
   - Every template offers both **One-Click Setup** (instant creation + activation) and **Edit & Customize** (opens the 5-section League Builder with live points simulator), and every created league remains fully editable with automatic standings recalculation.

4. **API & Display Upgrades**
   - `pages/api/leagues/index.js`: accepts & stores `season` and structured `scoring_system`, batches real `events_count` alongside `player_count`.
   - `pages/api/leagues/[id]/index.js`: supports updating `season` and full `scoring_system`, and automatically recalculates finished-event standings when scoring rules or season dates change.
   - `pages/api/leagues/[id]/standings.js`: supports `?recalculate=1` for supervisors, applies custom tiebreakers, and returns `qualified`, `championship_chips`, and summary metadata.
   - `pages/commander/displays/leaderboard.js`: renders clean scoring formula labels via `getScoringLabel`.
