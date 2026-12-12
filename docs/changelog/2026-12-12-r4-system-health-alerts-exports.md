# 2026-12-12 — R4 Hardening: Live Operations Health, Anomaly Alerts & Async Chunked Exports

## Summary

Permanent hard-coded source implementations for Round 4 Hardening Items #12, #13, and #14 (zero external services, zero mocks-as-features, 100% fail-closed):

### 1. Live Operations & Compliance Health Panel + Missed-Heartbeat Monitoring (Item #12)
- Added pure deterministic evaluators in `src/lib/commander/systemHealthOps.js`:
  - `evaluateCronHeartbeats`: monitors `/commander/db/purge-expired-exports` (expected hourly, warn >90m, critical >150m), `/commander/internal/purge-expired-export-files` when present, nightly audit hash-chain anchor freshness (`commander_audit_chain_anchors` >26h warning, >50h critical), and any failed `cron_execution_log` rows.
  - `summarizeAuditChainHealth`: per-venue latest `chain_seq`, last verified timestamp, anchor age, and `broken` / `unverified` flags.
  - `summarizeCtrHealth`: open CTR count, Day-12 warning count, and Day-15 overdue count against the venue's business day (`fetchVenueBusinessContext` + `rolloverHour`).
  - `summarizeExportStorage`: active jobs, total stored bytes (excluding purged artifacts), failed jobs, and oldest unpurged expired export job.
  - `summarizeAccountingHealth`: active QuickBooks Online / Xero connections (without ever reading encrypted token fields), unresolved journal post failures, ambiguous posts, and expired provider tokens.
  - `evaluateSystemHealthOps`: aggregates overall `healthy | degraded | critical` status and structured missed-heartbeat alerts.
- Added `pages/api/reports/system-health-ops.js`: guarded with `guardManager`, `applyRateLimit`, `denyCrossVenue`, `requireServiceRoleKey`, `Cache-Control: private, no-store`, keyset pagination via `readAllPages` (zero `.limit(>1000)`), and fail-closed `503` responses if any critical compliance/audit source fails.
- Added `src/components/commander/system/SystemHealthOpsPanel.jsx` (using `<SatinButton>`, zero raw `<button>`, zero raw `role="dialog"`) and mounted it lazily in `pages/commander/system-info.js`.

### 2. Real-Time Shrinkage & High-Severity Anomaly Alerts in Needs Attention (Item #13)
- Added `src/lib/commander/anomalyAlerts.js` (`extractHighSeverityAnomalies`, `formatMissedHeartbeatAttentionRows`, `canViewAnomalyAlerts`) detecting real-time void/refund spikes, manual time-billing overrides, unusual comp grant bursts, repeated failed PIN attempts / security lockouts, and large rapid cash-outs.
- Wired high-severity anomaly alerts (linking to `/commander/reports?panel=anomaly-radar`) and critical missed-heartbeat / audit-chain alerts (linking to `/commander/system-info`) into `src/lib/commander/floorAttentionServer.js`, `pages/api/floor/attention.js`, and `src/components/commander/floor/FloorAttention.jsx` exclusively for manager / GM / owner / admin roles without modifying the five existing floor feeds.

### 3. Async Chunked Export Runner, Live Progress & Role-Scoped Permissions (Item #14)
- Added `src/lib/commander/asyncExportRunner.js`:
  - Streams bounded keyset pages (`<= 1,000` rows per page up to `EXPORT_ROW_LIMIT`) across explicit stages (`initializing` 10% -> `fetching` 25%–70% -> `formatting` 85% -> `uploading` 95% -> `completed` 100%) updating `commander_export_jobs` live as chunks complete, and failing closed (`status: 'failed'`, `completed_at`, `error_message`) on any error.
  - Enforces role-scoped export permissions (`canRoleExportType`, `evaluateExportPermission`) blocking non-privileged roles (`dealer`, `brush`, `staff`, etc.) from sensitive `tax_w2g` / `tax_events` / `audit_logs` / `cashier_ledger` / `cash_transactions` exports while preserving `manager` / `owner` / `gm` / `admin` access, and writes audit records to `commander_audit_logs`.
- Enhanced `pages/api/exports/index.js` with `GET /api/exports?job_id=<id>` live progress polling (venue-scoped, omitting `file_url` / `storage_path`) and chunked runner integration on `POST /api/exports`.
- Enhanced `pages/commander/exports.js` with accessible live progress bars (`role="progressbar"`, `aria-valuenow`, stage labels), clean interval polling until terminal state, and role-permission denial banners, plus matching Spanish translations in `src/lib/commander/i18n/staff-es.json`.

## Verification
- Unit & integration coverage added in `tests/unit/r4SystemHealthAlertsExports.test.js`.
- Verified `node scripts/staff-spanish-coverage.mjs` exits `0` (0 missing strings).
- Verified `npm test && npm run test:global-header` exits `0`.
