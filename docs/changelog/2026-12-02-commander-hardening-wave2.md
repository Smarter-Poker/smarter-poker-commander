# Commander Hardening Wave 2 — Zero Swallowed DB Errors, RPC & Dynamic Schema Laws, Schema-Aware Mock, Live Write/Isolation/Heartbeat Probe, API Hygiene & Version-Skew Recovery (2026-12-02)

## Summary
- **Swallowed Supabase errors driven to 0 (`288 -> 0` across all 125 Commander API routes):** Fixed every remaining unchecked Supabase query across tournaments, floor ops, financial/comps/time-billing, home games, squads, and reports; locked `scripts/ci/swallowed-supabase-error-ratchet.json` to `totalMax: 0`.
- **Deepened live-PostgreSQL schema contract law (`tests/unit/commanderSchema.law.test.js`):**
  - Added dynamic write-object tracking (`const updates = { ... }; updates.col = ...; .update(updates)`), catching and fixing 5 additional phantom-column issues (`pages/api/admin/pilots.js`, `pages/api/open-day.js`, `pages/api/tournaments/templates/[id].js`).
  - Added verified SQL RPC signature validation (35 RPCs in `scripts/ci/commander-schema-manifest.json`).
  - Added `scripts/ci/check-schema-manifest-freshness.mjs`.
- **Schema-aware Vitest Supabase mock harness (`tests/helpers/schemaAwareSupabaseMock.js`):** Validates runtime `.from(table)` selects/filters/orders/writes and `.rpc()` calls against `commander-schema-manifest.json`, throwing PostgreSQL `42703` on dynamic phantom columns.
- **Expand-and-contract migration column-safety gate (`scripts/ci/check-migration-column-safety.mjs` + `tests/unit/migrationColumnSafety.law.test.js`):** Blocks destructive `DROP COLUMN` / `RENAME COLUMN` migrations that break active Commander routes.
- **API hygiene law (`scripts/scan-api-hygiene.mjs` + `tests/unit/apiHygiene.law.test.js`):** Zero-tolerance on critical routes and monotonic ratchet across all API routes for `Cache-Control: private, no-store`, raw `500` `error.message` leaks, and soft `200 { success: false }` responses.
- **Supercharged live probe & parallelized workflow (`src/lib/probe/loginBridgeProbe.mjs`, `pages/api/internal/login-bridge-probe.js`, `.github/workflows/login-bridge-probe.yml`):**
  - Added per-check latency metrics (`check_latencies_ms`), structured `failure_codes`, and `x-request-id` + `x-commander-version` propagation.
  - Added idempotent live `PUT /api/commander/settings` write-path round-trip canary + oversized venue-hours `400` check.
  - Added lockout-safe `admin/pin-verify` checks (`401` unauthenticated, `400` malformed PIN), live cross-venue `403` tenant isolation check (`/api/commander/tables/venue/:other`), and a parallel 6-route core floor-ops read-API heartbeat.
  - Added ancestor-aware deploy-settle polling (`git merge-base --is-ancestor`), per-job concurrency groups (so slow browser sweeps never block/cancel fast HTTP probes), and parallelized `e2e` (bridge & staff) + `e2e_player` (player pages & business date).
  - Added optional `RESILIENCE_PRIORITY_ROUTES` / `RESILIENCE_FAIL_FAST` ordering in `scripts/check-api-resilience.mjs`.
- **Health & version-skew recovery (`pages/api/health.js`, `next.config.js`, `src/lib/commander/versionSkew.js`, `pages/_app.js`):**
  - Added boolean-only `supabase_jwt_secret` and `supabase_url` checks + `x-request-id` / `x-commander-version` headers in `/api/health` and `next.config.js`.
  - Wired cooldown-guarded stale-chunk and version-skew recovery in `pages/_app.js`.
