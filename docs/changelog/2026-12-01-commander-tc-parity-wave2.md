# 2026-12-01 — Club Commander Table Captain Parity Wave 2 (Cashier, Members, Time Billing, Comps, Responsible Gaming, Arena Ledger, Reputation & Shared Components)

## Summary
Wave 2 resolves all 54 audited P0 defects across Cashier, Members, Member Detail, Member Import, Membership Plans, Time Billing, Comps, Responsible Gaming, Arena Ledger, and Reputation, syncs all 8 upstream-merged `commander-shared` P0 component fixes (PR #96, `ca3259b`), and delivers Table Captain 1:1+ operational upgrades across every screen.

## Key Source Fixes (P0)
- **Upstream `commander-shared` Sync (`vendor/commander-shared/`)**: Synced `DealerTicker.jsx`, `AddMemberModal.jsx`, `ScanMemberModal.jsx`, `MemberDetailPanel.jsx`, `HighHandDisplay.jsx`, `AuditLogViewer.jsx`, `MultiVenueDashboard.jsx`, and `ExportManager.jsx` from `Smarter-Poker/commander-shared#96` (replacing bare `fetch()` calls with `commanderFetch`, wiring all 4 dead `ScanMemberModal` action buttons, sanitizing Postgres DATE empty strings to `null`, fixing `HighHandDisplay` schema/timer bugs, wiring `AuditLogViewer` filters, and restoring `MultiVenueDashboard` KPIs & `ExportManager` types).
- **Cashier (`pages/commander/cashier.js`, `pages/api/cashier*.js`)**: Print New Card now encodes `member.qr_code || member.member_number` (never raw UUID); safe error extraction across all handlers; atomic double-void protection (`PATCH` first with `.is('voided_at', null)`); time pricing failure guard preventing silent `$0` fallback; PIN-terminal `guardStaff` parity and venue scoping on `receipt.js` & `session-totals.js`.
- **Members, Detail, Import & Plans (`pages/commander/members*.js`, `pages/commander/membership-plans.js`, `pages/api/members/**`, `pages/api/membership-plans.js`)**: Locked down `/api/members/search` with `guardStaff` + strict venue scoping and added `user_id` + ban status; preserved DOB/ID fields on read and sanitized empty DATE strings to `null` on update; refused banned/suspended members in `/api/members/scan` and supported `/check-in/` URL QRs; added batch `POST /api/members/import` eliminating 429 rate-limit failures from row 31+ with Skip/Update dedup and `member_number` preservation.
- **Time Billing & Comps (`pages/commander/time-billing.js`, `pages/commander/comps.js`, `pages/api/time-billing/**`, `pages/api/comps/**`)**: Removed redundant Bearer-only lockouts on PIN terminals; added `member_id` filter on `GET /api/time-billing/sessions` preventing cross-member leaks on Member Detail; fixed Stop & Pay cashier reconciliation; fixed Comps Manager PIN override on non-manager terminals and Free Time conversion rate.
- **Responsible Gaming, Arena Ledger & Reputation (`pages/commander/{responsible-gaming,arena-ledger,reputation}.js`, `pages/api/{responsible-gaming/**,arena-ledger.js,reputation.js}`)**: Eliminated fail-open compliance checks (checks both `member_id` and `user_id`, evaluates spending/time limits, queries real exclusion tables); built authenticated venue-scoped `GET /api/arena-ledger` replacing broken client `club_arena_*` queries; broke first-review deadlock and converted Reputation to dark `#SMARTERDESIGN`.

## Table Captain 1:1+ Upgrades (P1)
- Lazy-loaded Cashier `CageOperationModal` (Cash-Out, Chip Fill, Table Credit), `CageReconciliationBar`, `ThermalReceiptModal`, `PrintMemberCardModal`, and `PlayerHistoryModal` keeping `/commander/cashier` within its First-Load JS budget.
- Members quick status filter chips, CSV export, `ScanMemberModal` wired callbacks, Member Detail Transactions/Comps tabs & editable notes, batch CSV Import with drag-and-drop & error-row CSV export, full Membership Plans perks editor.
- Time Billing table/seat & member pickers, Pause/Meal Break/Resume/+1 Hr controls, low-balance alerts & 80mm thermal receipts; Comps Redemption Desk with printable vouchers & Comp Rates CRUD.
- Responsible Gaming Active Venue Exclusions registry + staff-assisted enrollment; Arena Ledger unified financial audit feed + CSV export; Reputation searchable member picker.

## Regression Protection
- `tests/unit/wave2-cashier.test.js`
- `tests/unit/wave2-members.test.js`
- `tests/unit/wave2-timebilling-comps.test.js`
- `tests/unit/wave2-rg-ledger-rep.test.js`
