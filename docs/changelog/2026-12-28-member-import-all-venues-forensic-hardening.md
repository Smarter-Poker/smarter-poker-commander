# Member Import All-Venues Audit, Enhancement & Forensic Hardening (2026-12-28)

## Summary

Completed a full-stack forensic audit, UX enhancement, compliance & ledger wiring repair, and permanent law-test hardening of `/commander/member-import` (`https://commander.smarter.poker/commander/member-import`) and `POST /api/commander/members/import` across all four Club Commander operator types: **New Club, Charity, Casino, and Home Game**.

## Root-Cause Postmortem & Permanent Hardening (8 Defects)

1. **RC-01 — Home Game Tier Paywall & Missing Host Navigation**
   - **Why & how it broke**: `tierConfig.js` mapped `'/commander/members'` to `'members_free'` (enabled for `home_game`, `charity`, and `club`), while lumping `'/commander/member-import'` with `'/commander/switchover'` under `'member_import'` (`false` on `home_game`). When page-level tier locks (`D-13`) were enforced in `CommanderLayout.jsx`, every Home Game host opening `/commander/member-import` hit an upgrade paywall. Meanwhile `member-import.js` unconditionally rendered the `1-Click Room Switchover` button (which led Home Game hosts into a locked paywall), and `HOME_HOST_MENU`, `HomeHost.jsx`, `SettingsMorePanel.jsx`, and `register.js` `SETUP_CHECKLIST` omitted `/commander/member-import`.
   - **Permanent source fix & hardening**: Mapped `'/commander/member-import'` to `'members_free'` upstream in `Smarter-Poker/commander-shared` (`v0.1.11`, PR #243) and synced into `vendor/commander-shared`, added `'/commander/members'` and `'/commander/member-import'` to `HOME_HOST_MENU` and `HomeHost.jsx`, guarded the `1-Click Room Switchover` CTA with `canAccessRoute(currentTier, '/commander/switchover')`, added Home Game Group `commander_home_members` (`is_roster_only: true`) roster sync, and pinned all four tiers in `tests/personal-home-menu.test.mjs` and `tests/unit/memberImportForensicHardening.law.test.js`.

2. **RC-02 — Dual-Custody 403 Dead-End When Importing Opening Comp / Time Balances**
   - **Why & how it broke**: Security law `H-18 & M-22` added `refuseWithoutDualCustody(..., { forceDualCustody: true })` to `POST /api/commander/members/import` for non-zero opening balances without surfacing `requires_dual_custody` in `dry_run: true` and without adding a Second Manager/Owner PIN co-sign input on `pages/commander/member-import.js` (and also missed balance-zeroing/reduction updates). Multi-manager Clubs, Charities, and Casinos importing opening balances (including the page's own Sample CSV) hit HTTP 403 with zero UI to enter the co-sign PIN.
   - **Permanent source fix & hardening**: `POST /api/commander/members/import` now evaluates `checkSoloOwnerException` during `dry_run: true`, enforces dual custody on any non-zero opening balance or balance mutation, returns `requires_dual_custody` + totals in `dry_run`, and `pages/commander/member-import.js` renders a dedicated Supervisor Dual-Custody Co-Sign PIN card in Step 3 with clean Step 3 recovery on invalid PINs.

3. **RC-03 — `dualrate` Role Gate Desynchronization**
   - **Why & how it broke**: `roleAccess.js` included `'/commander/member-import'` in `ROLE_ROUTE_ACCESS.dualrate`, bypassing `CommanderLayout`'s Manager Override PIN keypad and dropping `dualrate` supervisors onto a bare `<h2>Access Restricted</h2>` screen because `isManagerRole` and `guardManager` require `owner | manager | admin`.
   - **Permanent source fix & hardening**: Removed `'/commander/member-import'` from `ROLE_ROUTE_ACCESS.dualrate` upstream in `commander-shared` PR #243 so non-manager roles always receive `CommanderLayout`'s Manager Override PIN keypad, and replaced the bare fallback heading with a Satin authority notice.

4. **RC-04 — Responsible Gaming `self_excluded` Patrons Rejected & Dropped**
   - **Why & how it broke**: `VALID_STATUSES` in `pages/api/members/import.js` omitted `'self_excluded'` (despite PostgreSQL `commander_members.membership_status` CHECK constraint explicitly allowing `'self_excluded'`), causing self-excluded patrons in competitor CSV exports to fail validation and be omitted from the database rather than imported locked.
   - **Permanent source fix & hardening**: Added `'self_excluded'` to `VALID_STATUSES`, mapped all self-exclusion/DNP/ban aliases and flags, escalated intra-batch duplicates so a duplicate row can never leave a banned/self-excluded patron `'active'`, attached `[SELF_EXCLUSION:...]` note tags, set `membership_active: false`, and persisted deduplicated carry-over records into `commander_self_exclusions`.

5. **RC-05 — Unlogged Opening Comp Balances in `commander_member_comp_log`**
   - **Why & how it broke**: `pages/api/members/import.js` wrote `commander_members.comp_balance` directly without inserting ledger rows into `commander_member_comp_log`, breaking reconciliation across Member Profile, Comps, Close-Day, and Live Arena Ledger.
   - **Permanent source fix & hardening**: Every imported positive opening comp balance and every updated comp balance delta (`>= $0.01`) now writes an idempotency-keyed `commander_member_comp_log` entry (`comp_category: 'csv_import_opening_balance'`).

6. **RC-06 — UTC-to-Chicago Off-By-One Birthday & Expiry Date Shift**
   - **Why & how it broke**: `normalizeImportDate` fell back to `new Date(s)` + `businessDateKey(parsed)` (America/Chicago), shifting UTC midnight date strings (such as `YYYY/MM/DD`) backward by one full calendar day on UTC servers and misparsing 2-digit years (`M/D/YY`).
   - **Permanent source fix & hardening**: Replaced `new Date(s)` fallback with pure timezone-free calendar parsing (`YYYY-MM-DD`, `YYYY/MM/DD`, `M/D/YYYY`, `M/D/YY`, ISO timestamps, and named month dates) validated strictly via `isDateKey`.

7. **RC-07 — Phone Duplicate Blind Spot & Multi-Chunk Dry-Run Blind Spot**
   - **Why & how it broke**: `pages/api/members/import.js` indexed `byNumber`, `byEmail`, and `byName` while ignoring `byPhone` and `seenBatchPhones`, and multi-chunk (`>250` rows) dry-runs reset seen batch identifiers between chunks.
   - **Permanent source fix & hardening**: Indexed canonical normalized phones (`normalizeMigrationPhone`) in `byPhone` and `seenBatchPhones`, and threaded `prior_seen` across chunks during multi-chunk dry-run previews.

8. **RC-08 — Real-World Spreadsheet, Format & Idempotency Gaps**
   - **Permanent source fix & hardening**: Added TSV (`\t`) and semicolon (`;`) delimiter auto-detection, invisible Unicode scrubbing, direct Excel / Google Sheets paste box, single-column `Full Name` (`"Last, First"` and `"First Middle Last"`) auto-splitting, Government ID column mapping (`id_type`, `id_number`, `id_state`, `id_expiry`), `casino_track` and `home_charity_roster` presets, 1-click `.tdt` Tournament Template saving, batch `Idempotency-Key` replay safety via `commander_system_log`, and 100% Spanish dictionary + chunk coverage.
