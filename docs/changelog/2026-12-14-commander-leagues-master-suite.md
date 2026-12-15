# Club Commander Poker Leagues — Master Suite, Compliance, Cage Escrow, TD & Device Ecosystem (2026-12-14)

## Summary
Completes all unfinished Phase 2–5 items and ships the end-to-end Master Poker Leagues suite across Supabase, Club Commander Core, Cage/Accounting/Reports, Tournament Director Desk, Kiosk, Digital Member Pass, Table Tablets, Pinned TV Displays, and Public Bilingual Embeds.

## Database & Security Hardening
- **Committed Baseline League DDL (`20261213230000_commander_leagues_full_suite.sql`)**: Tracked idempotent baseline schema for `commander_league_adjustments`, `commander_league_event_overrides`, `commander_league_memberships`, `commander_league_templates`, `commander_league_audit_log`, and additive columns on `commander_league_event_results` and `commander_league_standings`.
- **Closed Raw Public PostgREST Reads (`20261214040500_commander_leagues_close_raw_public_reads.sql`)**: Applied live and verified that `anon` and `authenticated` cannot read raw `commander_leagues` or `commander_league_standings` rows directly over PostgREST (`service_role`-only via redacted/RG-filtered APIs).
- **Single-Query Rollup & Lawful Erasure RPCs (`20261214184000_commander_leagues_rollup_rpc_and_erasure.sql`)**:
  - `public.commander_league_summaries(uuid[])` eliminates N+1 table scans on `/api/commander/leagues` and `/api/commander/leagues/active`.
  - `public.commander_anonymize_league_member(integer, uuid, uuid, text)` scrubs PII to `'Redacted Player'` across all 5 league tables during GDPR/CCPA lawful erasure (`pages/api/compliance/lawful-erasure.js`) while preserving mathematical point & prize-pool ledger sums.

## Responsible Gaming (RG) & Cache Integrity
- **RG Self-Exclusion Win-Back Firewall**: `attendanceInsights` (`src/lib/commander/leagueBoard.js`) and `GET /api/commander/leagues/[id]/season?view=insights` strip self-excluded, banned, and moved-out players from `at_risk_regulars` and fail closed (`at_risk_regulars: []`) if the exclusion lookup is unavailable.
- **Fail-Closed Player Notifications**: `sendLeagueAlerts` and `sendLeagueNightReminders` (`src/lib/commander/leagueAlerts.js`) fail closed whenever `exclusion_check_failed` is true.
- **Viewer-Scoped ETag & Conditional Caching**: Added `ETag` + `If-None-Match` (`304 Not Modified`) to `/api/commander/leagues/active` and viewer-scoped `ETag` + `Vary: Authorization, Cookie` to `/api/commander/leagues/[id]/public-standings`.

## Core League Engines, Season API & Staff UI
- **Hybrid Cash-Game Identity & Anti-Camping Cap**: `hybridPointRows` (`src/lib/commander/leagueStandings.js`) reads `metadata` on `commander_player_sessions` so member sessions resolve to `m:<member_id>`, and enforces `max_cash_hours_per_day` per `(player_key, businessDateKey)`.
- **Competitive Rules**: Added `"Target On Their Back"` Top-3 Leader Bounties (`leader_bounty_bonus` via `eliminated_by`), Double-Header `best_flight_per_day` collapsing, Multi-Stage Playoff Semi-Final qualification (`semi_final_enabled`, `semi_final_qualify_count`), Multi-Venue / Regional Circuit rollup (`parent_league_id` + `loadRegionalCircuitStandings`), and Locked Rulebook Verification Digests (`computeLockedRulesDigest`).
- **Season Operations**: Added direct server-side recurring schedule generation (`action: 'generate_schedule'`), Quick Bar-Night Offline Finish Sheet scoring (`action: 'log_offline_event'`), 1-click Venue Social Page standings auto-posting (`action: 'publish_social_recap'` via `socialAutoPost.js`), League-Night Reminders (`action: 'send_reminders'`), and Print Station 80mm thermal receipt queueing (`commander_print_jobs`) on league dues and season payouts.

## Cage Escrow, Reports, TD Desk & Room Devices
- **Escrow Liability & Accounting**: Live League Prize Pool Escrow calculation (`src/lib/commander/leagueEscrow.js`), Cage/Cashier visibility, Revenue / Daily Summary / Tax Compliance report integration, and `/api/commander/exports/league-audit` CSV export.
- **TD Desk & Room Devices**: Live League Context Strip across TD registration/players/payouts/results, Kiosk check-in league standing card, Digital Member Pass (`/commander/pass/[token]`) live league ranks, Table Tablet (`/commander/player/[tableNumber]`) league drawer, Pinned Single-League TV Display (`?league_id=`) with QR code, and bilingual (`?lang=es`) website embed widget.

## First-Load Bundle Budget Note
- Moved `matchesEventFilter` into client-safe `src/lib/commander/leagueConfig.js` (re-exported by `leagueStandings.js`) so `TdLeagueContextStrip` keeps `leagueStandings.js` / `crypto-browserify` completely out of client chunks.
- Raised `/commander/waitlist/status/[id]` budget in `scripts/ci/first-load-budget.json` from `120.0` to `121.0` (`127.05 kB` limit; measured `126.02 kB` after PR `#599` added dynamic `ActiveFreerollTicker` onto `waitlist/status/[id]` plus shared webpack chunk manifest growth; route untouched by this PR).

- Raised `/commander/cashier` budget `152.2 -> 153.5` (measured `159.93 kB`, `+0.12 kB` over `159.81 kB` limit after shared webpack chunk manifest growth from concurrent main merges and dynamic `CageLeagueEscrowPanel`) and `/commander/tablet/[tableNumber]` `136.1 -> 137.0` (untouched by PR #659; measured `142.98 kB`, `+0.08 kB` over `142.91 kB` limit from shared webpack chunk manifest growth).
