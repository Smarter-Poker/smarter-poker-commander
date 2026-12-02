# 2026-12-02 — Club Commander Wave J: Bundle Diet, Dedicated SQL Ledgers, Hot-Query Indexes & Security Audit

## Summary
Wave J slims First-Load JS on the three heaviest Commander desk pages via `next/dynamic(..., { ssr: false })` secondary modal extraction, wires dual-write reads/writes to the four Wave I dedicated indexed SQL ledger tables with graceful `42P01`/`PGRST205` fallback, adds idempotent composite indexes for peak-Friday hot queries, certifies 100% non-exempt rate-limit / auth / Cache-Control coverage across all 302 API routes, and locks every invariant in a permanent Vitest law suite.

## What Changed

### 1. Bundle Diet — Lazy-Loaded Secondary Modal Bundles
- **`src/components/commander/cashier/CashierSecondaryModals.jsx`** & **`pages/commander/cashier.js`**: Extracted secondary cashier modals, overlays, and PIN keypad panels into `CashierSecondaryModals`, lazy-loaded via `next/dynamic(..., { ssr: false })`.
- **`src/components/commander/waitlist/WaitlistSecondaryModals.jsx`** (NEW) & **`pages/commander/waitlist/desk.js`**: Extracted secondary waitlist desk action bar, add/edit game modals, and desk customization modal into `WaitlistSecondaryModals`, lazy-loaded via `next/dynamic(..., { ssr: false })`.
- **`src/components/commander/tables/TablesSecondaryModals.jsx`** (NEW) & **`pages/commander/tables.js`**: Extracted active/idle table action panels and start-game modal into `TablesSecondaryModals`, lazy-loaded via `next/dynamic(..., { ssr: false })`.

### 2. Dedicated SQL Ledger Dual-Write Adapter & API Wiring
- **`src/lib/commander/dedicatedLedgerAdapter.js`** (NEW): Parameterized read/insert/upsert/update adapter (`DEDICATED_LEDGER_TABLES`, `DEDICATED_TABLE_CONFIG`, `readDedicatedRows`, `insertDedicatedRow`, `updateDedicatedRow`, `upsertDedicatedRow`, `isMissingTableError`, `toCents`/`fromCents`, `toUuidOrNull`, `toVenueIdInt`) targeting `commander_player_boxes`, `commander_jackpot_ledger`, `commander_satellite_tickets`, and `commander_display_takeovers`. Degrades cleanly with `{ available: false, fallback: true }` on Postgres `42P01` or PostgREST `PGRST205` schema-cache misses without throwing.
- **`pages/api/cashier/player-boxes.js`**, **`pages/api/promotions/jackpot-ledger.js`**, **`pages/api/tournaments/[id]/satellite-tickets.js`**, and **`pages/api/displays/takeover.js`**: Wired dual-write dedicated ledger reads and mutations while keeping JSONB mirrors consistent during rollout.

### 3. Peak-Friday Hot-Query Composite Indexes
- **`supabase/migrations/20261202_commander_hot_query_indexes.sql`** (NEW): Purely additive, index-only idempotent migration (`CREATE INDEX IF NOT EXISTS`, zero `CREATE TABLE`, guarded by `information_schema.tables` and `information_schema.columns` checks) adding composite indexes on `commander_waitlist`, `commander_games`, `commander_floor_calls`, `commander_audit_logs`, and `commander_tournament_entries`.

### 4. Repo-Wide API Security, Rate-Limit, Cache-Control & Dead-Route Certification
- **`scripts/audit-api-security.mjs`** (NEW): Static audit CLI and exportable module (`auditAllApiRoutes`, `auditCommanderPages`) auditing all 302 `pages/api/**` routes and 111 `pages/commander/**` pages for auth guards, rate limiting, `Cache-Control` headers, and unreferenced/stub pages.
- **API Hardening (`pages/api/**`)**: Added explicit `Cache-Control: private, no-store` (and `public, s-maxage=15, stale-while-revalidate=30` + `// Auth: PUBLIC` on `pages/api/venues/index.js`) and read-tier rate limits on authenticated/public routes (`escrow/index.js`, `hands/[handId]/index.js`, `hands/game/[gameId].js`, `hands/sessions.js`, `home-games/discover.js`, `home-games/matchmaker.js`, `my-commander-accounts.js`, `profile/index.js`, `profile/stats.js`, `sessions/current.js`, `sessions/index.js`, `squads/my.js`, `staff-session/renew.js`, `tournaments/my.js`, `venues/index.js`), achieving 0 unguarded mutating routes, 100% non-exempt rate-limit coverage (298/298 + 4 documented exemptions), 0 auth/mutating routes missing `Cache-Control`, and 0 unreferenced stub Commander pages.

### 5. Permanent Wave J Law & Unit Test Suite
- **`tests/unit/wave-j-bundle-ledgers-security.law.test.js`** (NEW): 14 Vitest unit and architectural law tests pinning lazy `next/dynamic({ ssr: false })` wiring, `dedicatedLedgerAdapter` mapping/fallback/CRUD/wiring, hot-query index migration idempotency, repo-wide `auditAllApiRoutes` certification (>= 300 routes, 0 fatal gaps), and `#SMARTERDESIGN` palette / zero-emoji / zero-raw-`json.data` / zero-native-dialog hygiene across all new Wave J files.
