# Forensic Hardening: PIN Auth, Member Card Time, Reports & 5xx Canaries

## Summary

This release closes every root-cause defect, wiring gap, and regression blind spot discovered during the full forensic audit across PIN verification, Badge QR sign-in, lockout management, Member Card Time adjustments, Cashier flows, Manual Time Adjustments reporting, 5xx monitoring canaries, and static Supabase builder guards.

## Permanent Root-Cause Fixes & Regression Guards

1. **PIN Auth, Badge QR, Lockouts & Role Parity**
   - Unified 4-6 digit PIN support across `StaffPinModal`, `CashierPinKeypad`, `CageComplianceDrawer`, `TabletActionModals`, `time-billing`, `dealer/[tableNumber]`, `tablet/[tableNumber]`, and `player/[tableNumber]` so legacy 5-6 digit staff PINs are never truncated or auto-submitted at digit 4.
   - Guarded `StaffPinModal` window keyboard listeners against hijacking `Enter` on focused buttons or active form inputs.
   - Hardened `pages/api/staff/verify-pin.js` to return HTTP 503 on database/RPC faults without burning PIN failure budgets, record `requested_by_staff_id` only for real staff sessions (never device tokens), and preserve valid device cookies.
   - Hardened `pages/api/staff/pin-lockouts.js` with strict UUID validation (400 instead of Postgres `22P02` 500), DB-level `is_blocked` and venue `.or(...)` filtering, chunked deletion, `tier_label` metadata, and active-row validation on single clear.
   - Fixed three broken Badge QR callers (`floor-calls.js`, `useHighHandQrScan.js`, `CageComplianceDrawer.jsx`) that omitted `venue_id` or tripped 403 cross-venue checks, plus `displays/tables.js` checking `valid` before role checks.
   - Preserved short-lived `purpose: 'override'` kiosk PIN isolation on shared poker-table tablets (`player/[tableNumber].js`, `tablet/[tableNumber].js`, `dealer/[tableNumber].js`), fixed `effectivePurpose` unlock branching in `dealer/[tableNumber].js`, attached `x-staff-session` on `CommanderLayout.jsx` PIN gate verification, and swept `cmd_verified_pin_` / `commander.card_adj.` on override end and expiry.
   - Unified `admin` role parity across `fills.js`, `shift-handoff.js`, `cashier.js`, `CageComplianceDrawer.jsx`, `game-types.js`, `poker-room.js`, `room-presets.js`, `settings.js`, `verify-receipt.js`, and `StaffTwoFactorPrompt.jsx`, and preserved owner `display_name` in `auth.js` Path 2, `my-commander-accounts.js`, and `check-subscription.js`.

2. **Member Card Time, Rotate QR, Seated Sync, Slip Printing & Cashier**
   - Upgraded `commander_adjust_card_minutes` (`20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql`) to return an authoritative boolean `replayed` flag and include `user_id` in the `p_updates` allowlist; verified against PostgreSQL 17 qualification tests.
   - Unified Rotate QR behind PIN-gated server rotation (`rotate-qr.js` and `card-actions.js`) writing `[REVOKED_QR:]`, `previous_qr_codes`, and `card_version`, blocking `self_excluded` passes in `member-pass.js`, and removing the un-PIN-gated duplicate rotation path in `pages/commander/members/[id].js`.
   - Wired real `time_balance_minutes` through `loyalty-sync.js` and `LoyaltyWalletPassCard.jsx`, returned and displayed `member_time_balance_minutes` on dealer tablets (`dealer/tablet-data.js` and `dealer/[tableNumber].js`), made `broadcastTableSync` awaitable (bounded 800ms) in `pages/api/members/[id].js` and `pages/api/cashier.js`, and added `'members'` sync to `time-billing.js` and `daily-summary.js`.
   - Eliminated walk-away manager PIN caching in `pages/commander/cashier.js`, added `wasReplayed` guards to skip duplicate thermal prints/sounds/confetti, added a UUIDv4 fallback, and hardened `cardTimeSlip.js` to await logo decode, guard `frameWin.print`, and clean up timers on `pagehide`.

3. **Venue-Wide Manual Time Adjustments Report & CSV Export**
   - Pushed `kind` filtering to the DB, ordered receipt reads deterministically (`created_at desc, id desc`), reconciled `summary` totals with `by_staff` across composite `actor_id` keys, exposed `available_staff`, supported full `export=1` / `format=csv` streaming without 500-row truncation, and hardened `escapeCsvCell` against whitespace-prefixed formulas.
   - Eliminated full spinner flicker on live sync refreshes in `CardTimeAdjustmentsSection.jsx`, fixed `?section=card-time` scroll settling, added range switching and kind badges, and fixed `reports/index.js` query-parameter joining and dynamic report counting.

4. **5xx Canaries, Scope-Aware AST Law Test & Faithful Mocks**
   - Expanded `.github/workflows/login-bridge-probe.yml` push triggers to cover `pages/api/staff/**`, `pages/api/cashier.js`, `pages/api/cashier/**`, `pages/api/members/**`, `pages/api/reports/card-time-adjustments.js`, and `pages/api/time-billing/**`.
   - Expanded `src/lib/probe/loginBridgeProbe.mjs` with `pin-lockouts` and `card-time-adjustments` structural canaries, 429 `warnOnly` handling, and 4 signed-in DB-exercising heartbeats.
   - Replaced regex scanning in `tests/unit/noSupabaseBuilderCatch.law.test.js` with a scope-aware, flow-sensitive Babel AST analyzer covering `pages/`, `src/`, `vendor/`, `scripts/`, and `middleware.ts`, hardened `memoryDb.js` and 10 inline test mocks to strict `PromiseLike`, and synced upstream `MemberDetailPanel.jsx` and `withPgrstRetry`.
