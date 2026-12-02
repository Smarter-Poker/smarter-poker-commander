# Club Commander Wave C — TD Multi-Flight & Satellites, Jackpot Pool Ledger, Accounting Exports & AI Retention

**Date:** 2026-12-02  
**Scope:** Multi-flight Day 2 merge & satellite ticket vouchers, Tournament Director Hendon Mob export & public live clock polish, audited promotional jackpot pool ledger, double-entry QuickBooks / Xero GL exports, Executive EOD Digest SMS/audit dispatch, and AI Player Insights + 1-tap Come-Back Offers.

## Summary Of Changes

### 1. Tournament Director Multi-Flight Merge, Satellites & Public Clock Polish
- **Day 2 Flight Merge API (`pages/api/tournaments/[id]/merge-flights.js`):** Manager-guarded (`guardManager`, `denyCrossVenue`, `LIMITS.write`, `Cache-Control: private, no-store`) endpoint supporting `best_stack` (Best Stack Forward with surrendered-bag accounting) and `cumulative` merge modes, cryptographically shuffled (`crypto.randomInt`) balanced seat redraw, idempotent duplicate skip, and `commander_activity_log` audit entry.
- **Satellite Ticket Vouchers API (`pages/api/tournaments/[id]/satellite-tickets.js`):** Staff-read / manager-write endpoint generating unique `SAT-XXXXXX` seat vouchers with optional idempotent auto-registration into target Main Events and full activity logging.
- **TD Flight Merge Modal (`src/components/commander/td/FlightMergeModal.jsx`) & Tables Integration (`pages/commander/td/[tournamentId]/tables.js`):** Lazy-loaded (`next/dynamic(..., { ssr: false })`) `#SMARTERDESIGN` modal wired into the TD Tables console.
- **TD Results Hendon Mob Export (`pages/commander/td/[tournamentId]/results.js`):** Direct 1-click Hendon Mob export wiring via `/api/commander/exports/hendon-mob`.
- **Public Live Tournament View (`pages/commander/tournaments/[id]/public.js`):** Added live Average Stack in Big Blinds (BB) calculation and Hand-For-Hand / On The Bubble badge.

### 2. Promotional Drop & Audited Jackpot Pool Ledger
- **Jackpot Pool Ledger API (`pages/api/promotions/jackpot-ledger.js`):** Staff-read (`guardStaff`) and manager-write (`guardManager`, `denyCrossVenue`, `LIMITS.write`, `Cache-Control: private, no-store`) ledger tracking `primary_bbj`, `backup_bbj`, `high_hand_pool`, and `splash_pot_pool` with `drop`, `seed`, `payout`, and atomic `transfer` operations, overdraft protection, and immutable audit trail in `commander_activity_log`.
- **Jackpot Pool Ledger Panel (`src/components/commander/promotions/JackpotPoolLedgerPanel.jsx`) & High Hands Integration (`pages/commander/high-hands.js`):** Lazy-loaded (`next/dynamic(..., { ssr: false })`) panel with pure `applyJackpotLedgerEntry` state engine, live Total Promo Reserves header, quick ledger action form, audit log table, and CSV export.

### 3. Double-Entry Accounting Exports & Executive EOD Digest
- **Zero-Dependency Accounting Export Utility (`src/lib/commander/accountingExport.js`):**
  - `buildAccountingJournalLines`: converts Close Day / Daily Summary figures into balanced double-entry general ledger journal lines (`sum(debits) === sum(credits)` to the exact cent).
  - `buildQuickBooksJournalCsv` & `buildXeroJournalCsv`: RFC-4180 and formula-injection-safe (`=`, `+`, `-`, `@`, `\t`, `\r` escaped) exports for QuickBooks Online Journal Entry and Xero Manual Journal imports.
- **Executive EOD Digest API (`pages/api/notifications/eod-digest.js`):** Manager-guarded (`guardManager`, `denyCrossVenue`, `LIMITS.write`, `Cache-Control: private, no-store`) endpoint formatting venue business-date EOD digests, dispatching SMS via Twilio when configured, and logging immutable audit records.
- **Close Day & Exports Hub (`pages/commander/close-day.js`, `pages/commander/exports.js`):** Added QuickBooks CSV, Xero CSV, and Executive EOD Digest controls with `#SMARTERDESIGN` compliance and strict Title Case labels.

### 4. AI Player Insights & 1-Tap Churn Come-Back Offers
- **AI Player Insights Card (`src/components/commander/members/PlayerAiInsightsCard.jsx`):** Lazy-loaded (`next/dynamic(..., { ssr: false })`) `#SMARTERDESIGN` card mounted inside the Member Profile Overview tab (`pages/commander/members/[id].js`).
  - Fetches `/api/commander/ai/recommendations/[playerId]?venue_id=[venueId]` via `commanderFetchJSON` + `apiData` + `asArray` with graceful empty/404 handling.
  - Displays Favorite Game & Stakes, Preferred Visit Window, Engagement / Churn Risk badge (`Low Risk` `#10B981`, `Watch` `#22D3EE`, `At Risk` `#EF4444`), and Recommended Games & Promos.
  - Includes a 1-tap **"Send Come-Back Offer"** inline drawer (`$10`, `$25`, `$50` Free Time / Comps + optional SMS note) wired to `POST /api/commander/comps/transactions` and optional `POST /api/commander/notifications/send`, with `"Offer Sent"` badge feedback.
- **Churn Prediction 1-Tap Come-Back Offer (`pages/commander/churn-prediction.js`):** Enhanced at-risk player rows with a 1-tap **"Send Come-Back Offer"** button and drawer/modal allowing floor managers to issue quick `$15` / `$25` / `$50` come-back comp credits (`POST /api/commander/comps/transactions`) plus personalized SMS invitations (`POST /api/commander/notifications/send`), displaying an immediate success toast and visual `"Offer Sent"` badge while preserving all existing Win-Back Outreach and regression contracts.

### 5. Regression & Contract Test Suite
- Added `tests/unit/wave-c-td-promo-accounting-ai.test.js` covering:
  - Double-entry balance (`totalDebits === totalCredits`), QuickBooks/Xero headers, and CSV formula-injection escaping in `accountingExport.js`.
  - `applyJackpotLedgerEntry` for `drop`, `seed`, `payout`, `transfer`, and overdraft rejection in `JackpotPoolLedgerPanel.jsx`.
  - Security & multi-tenant invariants (`guardManager`/`guardStaff`, `denyCrossVenue`, `Cache-Control: private, no-store`, `LIMITS.write`) across `merge-flights.js`, `satellite-tickets.js`, `jackpot-ledger.js`, and `eod-digest.js`.
  - UI integration & lazy-loading assertions across TD Tables, TD Results, Public Tournament View, High Hands, Close Day, Exports, Churn Prediction, and Member Profile.
