# Club Commander Member Import Wave 3 (2026-12-28)

## Summary
Completes all 14 Wave 3 enhancements for `/commander/member-import` and `/commander/members`:
1. **Multi-File Join Wizard** (`src/lib/commander/memberImportJoin.js`, `ImportWave3Panels.jsx`): combine secondary comp, ban, or status files in-browser on Member Number, Email, or Phone before preview.
2. **Side-By-Side Update Diff Preview** (`pages/api/members/import.js`, `UpdateDiffPanel`): shows Before/After field changes and preserved payment holds before commit.
3. **1-Click Merge Into Existing Member** (`ImportReviewPanels.jsx`, `pages/api/members/import.js`): routes selected near-duplicate rows directly into an explicit non-destructive update on the matched `member_id`.
4. **ID-Scanner Presets & Expired-ID / Underage Pre-Flight Gate** (`sandboxMode.js`, `memberImportFields.js`, `CompliancePreFlightPanel`): adds `IDScan.net / VeriScan` and `PatronScan` presets plus expired-ID auto-suspend and underage callouts.
5. **Diacritic-Folded Exact Duplicate Matching & International E.164 Phones** (`memberImportFields.js`, `memberNearDuplicates.js`, `pages/api/members/import.js`): NFD diacritic folding for exact matches (`Jose Pena` matches `José Peña`) and preserved E.164 international phone keys.
6. **Opt-In Dual-Custody Roster Sync** (`pages/api/members/import.js` `action: 'expire_missing'`, `RosterSyncPanel`): previews active players missing from a master roster and marks them expired only with dual-custody PIN approval.
7. **Audit-Ready Opening Balance Transfer Certificate** (`src/lib/commander/memberImportExports.js`, `ImportLaunchpad.jsx`): 1-click printable sign-off receipt with source SHA-256, totals, and approver record.
8. **Shareable Pre-Flight Dry-Run Summary Export** (`buildPreFlightSummaryCsv`): formula-safe CSV summary before commit.
9. **Post-Import Front-Desk Cleanup Filters** (`pages/api/members/index.js`, `pages/commander/members.js`): `From Last Import`, `Needs Waiver`, `Needs Or Expired ID`, and `Unclaimed Digital Card`.
10. **Printable Multi-Up QR Badge Sheet & Paced Claim-Invite Queue** (`openQrBadgeSheetWindow`, `ImportLaunchpad.jsx`): 2x4 printable QR welcome badges and pause/resume/retry claim-invite runner.
11. **OCR Image Pre-Processing & Side-By-Side Photo Review** (`rosterPhotoOcr.js`, `pages/commander/member-import.js`): canvas grayscale + contrast stretch before Tesseract OCR with side-by-side photo/text review.
12. **50-Row Sub-Batch Bulk Fallback & Cross-Device Staged Owner Approvals** (`pages/api/members/import.js`, `pages/api/members/import-jobs.js`, `StagedJobsPanel`): isolates single collisions without degrading clean rows, and lets owners approve staged opening balances from any device via `fn_commander_desk_patch`.
13. **Formula-Injection Hardening (`csvSafe.js`)**: routes all member exports, error reports, and pre-flight summaries through `src/lib/commander/csvSafe.js`.
14. **File-Size/Row Guardrail, Live Chunk ETA, 32-Assertion PG17 Proof & Wave 3 Playwright E2E** (`tests/unit/memberImportWave3.law.test.js`, `tests/e2e/member-import-wave3.spec.ts`, `scripts/ci/test-member-import-database.sh`).
