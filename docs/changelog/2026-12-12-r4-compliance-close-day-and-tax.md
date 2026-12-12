# Round 4 Compliance, Close Day Reconciliation/Lock, Audit Witness, Export RBAC & IRS W-2G E-File

Date: 2026-12-12
Branch: `codex/r4-pr-c`

## Summary

Permanent hard-coded source implementations for Round 4 Items #6, #7, #8, #9, #10, and #11 using existing verified production tables/columns and zero external third-party services:

1. **Item #6 — CTR Deadline Escalation & FinCEN BSA E-Filing Batch Export**
   - Added `src/lib/commander/fincenExport.js` with `classifyCtrDeadline` (`filed` / `on_track` / `warning_day_12` / `overdue_day_15`), `validateCtrBatchFilings`, formula-safe `buildFincenCtrCsv`, and XML-escaped `buildFincenCtrXml`.
   - Enhanced `pages/api/reports/ctr-filings.js` to return `escalation_status`, `days_until_due`, `warning_count`, and `overdue_count`, serve `?format=fincen-csv` and `?format=fincen-xml` batch exports with RBAC & audit logging, and support idempotent `POST` `action: 'escalate_overdue'` alerts in `commander_incidents` (tagged per filing ID + escalation level).
   - Wired Day 12 Warning / Day 15 Overdue badges, FinCEN CSV/XML export `<SatinButton>` controls, and Escalation logging into `src/components/commander/reports/CurrencyReportsPanel.jsx` (shared by Close Day and Daily Summary) with full Spanish dictionary coverage in `src/lib/commander/i18n/staff-es.json`.

2. **Item #7 — Expected vs. Counted Cage Reconciliation on Close Day**
   - Added `src/lib/commander/accountingPeriodLock.js` with `computeCageReconciliation`, `isBusinessDateLocked`, `assertBusinessDateUnlocked`, and `validateAdjustingEntry`.
   - Enhanced `pages/api/close-day.js` to return `reconciliation_preview` on GET and compute server-side reconciliation on POST, refusing HTTP `400 VARIANCE_REASON_REQUIRED` whenever `|variance| > threshold` without a written reason, and persisting `totals.reconciliation` + `totals.period_locked = true` alongside chained audit logs.
   - Wired Starting Cage Bank input, live expected-vs-counted variance display, and mandatory variance reason gate into `pages/commander/close-day.js`.

3. **Item #8 — Immutable Accounting Lock Periods & Manager Adjusting Entries**
   - Enforced `assertBusinessDateUnlocked` in `pages/api/close-day.js` so duplicate or backdated close-day rewrites return HTTP `409 PERIOD_LOCKED` without mutating historical closes.
   - Added `POST /api/close-day` `action: 'record_adjustment'` (manager/owner guarded, reason >= 10 chars) appending immutable adjustment entries to `commander_day_closes.totals.adjustments` and logging to `commander_audit_logs`.
   - Wired the locked-period banner, recorded adjustments display, and inline Manager Adjusting Entry form (using `<SatinButton>`, zero raw `<button>` or `role="dialog"` additions) into `pages/commander/close-day.js`.

4. **Item #9 — Audit Retention Policy, Lawful-Erasure Tombstones & Daily Chain Witness**
   - Added `src/lib/commander/auditWitness.js` defining `AUDIT_RETENTION_POLICY`, `isLawfulErasureTombstone`, `summarizeErasureTombstones`, deterministic SHA-256 Merkle/chain digest computation over `commander_audit_chain_anchors`, and fail-closed HMAC-SHA256 `buildAuditChainWitness` / `verifyAuditChainWitness` using server signing secrets (`COMMANDER_PIN_SESSION_SECRET` / `SUPABASE_JWT_SECRET`).
   - Created `pages/api/reports/audit-witness.js` (manager/owner guarded, fail-closed HTTP 503 if signing secret unconfigured, audit logged, downloadable verifiable JSON receipt).
   - Embedded `retention_policy`, explicit `erasure_tombstones` classification, and `chain_witness` into `pages/api/reports/regulatory-audit-pack.js` and `pages/api/exports/regulatory-packet.js`.

5. **Item #10 — Role-Scoped Export Permissions & Chained Download Audit Log**
   - Added `src/lib/commander/exportPermissions.js` with `EXPORT_ROLE_POLICY`, `assertExportPermission`, `denyExportPermission`, and `logExportAudit`.
   - Wired permission enforcement and audit logging into `pages/api/reports/export.js`, `pages/api/exports/regulatory-packet.js`, `pages/api/reports/regulatory-audit-pack.js`, `pages/api/exports/hendon-mob.js`, `pages/api/reports/audit-witness.js`, `pages/api/reports/ctr-filings.js`, and `pages/api/tax/w2g.js`.

6. **Item #11 — IRS IRIS CSV / FIRE 750-Char W-2G Batch Export & Delivery Receipt Tracking**
   - Added `src/lib/commander/irsEfileExport.js` with formula-safe `buildIrsIrisW2gCsv`, exact 750-character IRS Pub 1220 FIRE T/A/B/C/F generator `buildIrsFireW2gText`, and `parseW2gDeliveryReceipt` / `stampW2gDeliveryNotes`.
   - Enhanced `pages/api/tax/w2g.js` with `?format=iris-csv` and `?format=fire-txt` batch downloads (RBAC + audit logged) and `POST action: 'record_delivery'` / `PATCH delivery_method` tracking `player_acknowledged`, `acknowledged_at`, delivery method, and delivering staff in `commander_tax_events` + `commander_audit_logs`.
   - Wired IRS IRIS CSV, IRS FIRE (.txt), Signed Chain Witness, and W-2G Player Receipt / Delivery `<SatinButton>` controls into `pages/commander/reports/tax-compliance.js`.

## Verification

- `tests/unit/r4ComplianceCloseDayTax.test.js`
- `node scripts/staff-spanish-coverage.mjs` (0 missing strings)
- Full `npm test && npm run test:global-header`
