# Phase 4: Strict 4-Digit PIN Security, NAT-Safe Lockouts, Bulk Card Time & Financial Reconciliation

## Summary

This release enforces strictly 4-digit staff PINs across all Commander screens and APIs, adds weak-PIN rejection and immediate PIN-reset token revocation, prevents shared-Wi-Fi NAT lockouts on busy nights, adds self-service PIN rotation and Staff Badge QR rotation, introduces configurable high-value manual time manager guardrails, idempotent bulk seated-player time credits, linked-player notifications, verify-receipt card-time lookups, Shift Handoff & Close Day reconciliation, cross-tab auth sync, and `/commander/waitlist/desk` First-Load JS optimization.

## Key Hardening Changes

1. **Strictly 4-Digit PINs, Weak-PIN Rejection, NAT-Safe Burst Limiting & Token Revocation**
   - Enforced strict 4-digit PIN format (`^\d{4}$`, `maxLength={4}`, 4 dots) across `staffPinRules.js`, `verify-pin.js`, `StaffPinModal.jsx`, `CashierPinKeypad`, `MemberDetailPanel.jsx`, `CommanderLayout.jsx`, `TabletActionModals.jsx`, `dealer/[tableNumber].js`, `tablet/[tableNumber].js`, `player/[tableNumber].js`, `displays/tables.js`, `time-billing.js`, `CageComplianceDrawer.jsx`, and `staff.js`.
   - Blocked weak repeated/sequential PINs on staff creation, reset, and self-service change (`validateNewStaffPin`) while preserving entry of existing legacy 4-digit PINs.
   - Added `commander_staff.pin_updated_at` and immediate server-side revocation in `src/lib/commander/auth.js` for both regular and override tokens minted before a PIN reset/change.
   - Scoped `pages/api/staff/verify-pin.js` burst limiting per enrolled terminal / signed staff session (`15/min` + `60/min` room NAT ceiling) while keeping strict `5/min` IP+venue throttling for unknown callers; logged Tier 2/3 lockouts and lockout clears in `commander_audit_logs` and added bounded `commander_prune_expired_rate_limits` pruning.
   - Added self-service `POST /api/staff/change-pin`, manager-only Staff Badge QR rotation (`action: 'rotate_badge_qr'`), and live manager PIN lockout alerts (`PinLockoutBanner.jsx` + `PinLockoutHeaderPill.jsx`).

2. **High-Value Manual Time Guardrails, Bulk Seated Credit, Verify-Receipt & Zero Unregistered Modals**
   - Added configurable `manual_time_manager_threshold_minutes` (15..14400, default 240) in venue settings and enforced `MANAGER_ROLES` escalation in `PUT /api/members/[id]` and `pages/commander/members/[id].js`, plus linked-player `commander_notifications` on fresh adjustments, explicit unconfirmed-key timeout recovery banner, `?expand=card-time&receipt=` deep-linking, and zero remaining unregistered modal backdrops across `pages/commander/**`.
   - Added idempotent manager-only `POST /api/members/bulk-time-credit` with deterministic per-member operation IDs, bounded `broadcastTableSync`, and lazy-loaded `BulkTimeCreditModal.jsx` on `/commander/tables`.
   - Added authenticated same-venue `card_time_receipt_id` verification to `/api/public/verify-receipt` and `/commander/verify-receipt` showing reversal status.

3. **Dollar-Value Reports, Printable Shift Packet, Shift Handoff & Close Day Reconciliation**
   - Added venue `time_billing_rate` dollar-value impact calculations and high-value anomaly flags to `GET /api/reports/card-time-adjustments`, CSV exports, zero-popup hidden-iframe `Print Report` shift packets (`reportExport.js`), one-tap member/receipt drill-down links, and Shift Handoff / Close Day (`CloseDayCardTimeCard.jsx`) reconciliation cards.

4. **Cross-Tab Auth Sync, Waitlist Desk Bundle Budget & Live DB Indexes**
   - Added `src/lib/commander/crossTabAuthSync.js` (`BroadcastChannel` + `localStorage` fallback) wired into `CommanderLayout.jsx` so logout and override end immediately propagate across all open tabs on shared workstations.
   - Reduced `/commander/waitlist/desk` First-Load JS by over 4.5 kB (`waitEstimateClient.js`, `WaitlistDeskBanners.jsx`, `WaitlistMustMoveColumns.jsx`, lazy `PageHelp`) to restore >5 kB budget headroom.
   - Added migration `20261213200000_commander_phase4_pin_cardtime_hardening.sql` with 4 measured production indexes on `commander_card_time_receipts`, `commander_rate_limits`, and `commander_table_sessions`, `pin_updated_at`, `manual_time_manager_threshold_minutes`, and `commander_prune_expired_rate_limits`.
