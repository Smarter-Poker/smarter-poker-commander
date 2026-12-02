# 2026-12-02: Full Commander Live-Schema Contract Law, Swallowed-Error Ratchet, Auth-Only Probe Isolation & 33 Live Phantom-Column Fixes

Follow-up systemic hardening after incident `62d6926b-59c3-4dda-abe1-45414a53a7a5` (PR `#199`).

## 1. Shared `poker_venues` Schema Contract (`Smarter-Poker/commander-shared#100`)

- Exported `src/lib/commander/pokerVenuesSchema.js` from `@smarter-poker/commander-shared` (PR `#100`, merged `85d15dab`) and synced it cleanly into `vendor/commander-shared/src/lib/commander/pokerVenuesSchema.js`.
- Single canonical source of truth across World Hub and Club Commander for installed `public.poker_venues` columns, `VENUE_PROFILE_SELECT`, `ALLOWED_VENUE_PROFILE_FIELDS`, operating-hours length validators (`hours <= 80`, `hours_weekday/hours_weekend <= 50` matching DB `VARCHAR(50)`), `normalizeVenueProfilePatch`, and `formatVenueProfile`.
- Wired `pages/api/settings.js` to validate operating-hours lengths (returning clean HTTP `400` instead of Postgres `22001` `500`s).

## 2. Full 103-Table PostgreSQL Schema Manifest & 33 Live Phantom-Column Fixes

- Generated `scripts/ci/commander-schema-manifest.json` (103 tables) directly from live production PostgreSQL metadata via `scripts/generate-commander-schema-manifest.mjs`.
- Added blocking law `tests/unit/commanderSchema.law.test.js` scanning every `.from('<table>')` select, filter, `.order()`, `.or()`, embedded join, and literal `.insert()`/`.update()`/`.upsert()` across `pages/` and `src/`.
- The law immediately surfaced and drove permanent root-cause fixes for **33 real live phantom-column bugs across 22 Commander API routes**:
  - `commander_members.user_id` (nonexistent on `commander_members`) in `members/checkin.js`, `members/search.js`, `time-billing/sessions/index.js`, `reputation.js`, `responsible-gaming/check/[playerId].js`, `responsible-gaming/exclusion.js`, `responsible-gaming/limits.js`, `notifications/send.js`, and `ai/churn-prediction.js`.
  - `commander_print_jobs.updated_at` -> `printed_at` in `system-info.js`.
  - `commander_cash_transactions.player_id` -> `session_id` in `cashier/title31.js`.
  - `commander_table_seats.id` -> `seat_number` in `waitlist/seat.js` and `waitlist/[id]/seat.js`.
  - `commander_waitlist.updated_at` removed in `close-day.js` and `reports/waitlist-metrics.js`.
  - `commander_time_clock` (`break_start`/`break_minutes`/`notes` nonexistent) fixed in `close-day.js`.
  - `commander_high_hands.paid_at` (nonexistent) replaced with NULL-safe optimistic `notes` transition in `high-hands/[id].js`.
  - `commander_dealer_marketplace` (`experience_years`/`available_days`/`contact_email`/`contact_phone` nonexistent) fixed in `marketplace/dealers.js`.
  - `commander_promotions.prize_amount` -> `prize_value` in `shift-handoff.js`.
  - `commander_tournaments.game_type` -> `tournament_type, variant` in `table-assignments.js` and `tables/by-number.js`.
  - `commander_dealers.status` -> `current_status` and `commander_player_sessions.game_type` -> `games_played` in `ai/game-start.js`, `analytics/daily.js`, and `leaderboards/[id]/entries.js`.

## 3. Probe Isolation, Self-Diagnosing OpenClaw 500 Payload & Auto-Trigger Coverage

- Added minimal guarded route `pages/api/staff-session/verify.js` (zero business-table queries) and wired it + read-only `/api/commander/system-info` (`health.database.status === 'healthy'`) into `src/lib/probe/loginBridgeProbe.mjs` so future alerts immediately separate **auth/HMAC failures** from **settings/system-info DB failures**.
- Placed `failed_checks` right after `ok`/`failed` in `pages/api/internal/login-bridge-probe.js` `500` JSON responses so OpenClaw's ~120-character SMS/inbox snippet immediately names the exact failing check(s).
- Expanded `.github/workflows/login-bridge-probe.yml` `on.push.paths` to auto-probe merges touching `pages/api/settings.js`, `pages/api/system-info.js`, `pages/api/staff-session/**`, `pages/api/internal/login-bridge-probe.js`, `pages/commander/admin/pin-entry.tsx`, `src/lib/commander/auth.js`, `src/lib/probe/**`, and `tests/e2e/login-bridge.spec.ts`.

## 4. Blocking Swallowed-Error Ratchet & E2E Copy/Selector Contract Pins

- Added `scripts/scan-swallowed-supabase-errors.mjs`, `scripts/ci/swallowed-supabase-error-ratchet.json`, and `tests/unit/noSwallowedSupabaseError.law.test.js` enforcing zero swallowed Supabase errors in critical auth/settings/system-info/probe routes (fixing `pages/api/admin/pin-verify.js` and `pages/api/check-subscription.js`) and locking a strict non-increasing ratchet across all of `pages/api/**`.
- Extended `tests/unit/staffHeadersCensus.law.test.js` to pin `login-bridge.spec.ts` UI copy contracts and `login-bridge-probe.yml` push trigger paths in PR CI.
