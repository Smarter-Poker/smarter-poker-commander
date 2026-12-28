# Phase-4 Perfection: Live Relay Alignment, 100% API Guard Closure, Cage/Tax Custody, Bump-Screen KDS & -111.8 kB First-Load Budget Ratchet (2026-12-28)

## Summary
- **P4-01 (`X-Probe-Ticket` & `cron_execution_log` Alignment)**: Wired `verifyProbeTicket` (`SUPABASE_JWT_SECRET` HMAC) and `cron_execution_log` telemetry into `pages/api/internal/telemetry-retention.js` and `pages/api/internal/credential-expiry-watch.js`, and tightened routine `commander_system_log` pruning in `commander_prune_ephemeral_telemetry` to 7 days (retaining error/alert/critical rows 30 days).
- **P4-02 & P4-03 (`641/641` API Guard Closure)**: Migrated `pages/api/auth/sso-exchange.js` to `src/lib/supabaseServerClient` (`0` direct `@supabase/supabase-js` imports across `pages/api/**`) and wired `applyRateLimit()` on `pages/api/checkin/self.js` and `pages/api/webhooks/twilio/status.js`.
- **P4-04 & P4-06 (Database Scale & Ghost-Seat Quarantine)**: Installed migrations `20261228142554` and `20261228153933` (`11` composite B-tree and `pg_trgm` GIN member search indexes, `commander_shift_blind_counts`, `commander_tournament_express_reservations`, `commander_quarantine_stale_sessions`, and live column alignment on `commander_must_move_queue` / `commander_table_transfer_requests`).
- **P4-05 (Server-Side Realtime Broadcast Pulses & Poll Backoff)**: Synced `@smarter-poker/commander-shared@0.1.10` (`commander-shared#242`, `673f910b`) with multi-entity `emitServerVenuePulses` / `fireServerVenuePulse`, wired server-origin pulses across player/kiosk/RFID/cage/floor/KDS mutations, and added `pulsePollBackoff.js`.
- **P4-07, P4-08, P4-09 & P4-10 (Strict `.js` TypeScript, `-111.8 kB` Budget Ratchet, Override Shrink & E2E)**:
  - Enabled `"allowJs": true, "checkJs": true` in `tsconfig.strict.json` across 18+ production `.js`/`.ts` modules.
  - Converted `ScanMemberModal.jsx` to a pure re-export shim (`vendor-local-overrides.json` shrunk `12 -> 11`).
  - Lazy-split `receiptTemplates` (`179 KB`) and `escposPrinter` (`145 KB`) + secondary panels out of `kiosk.js`, `td/[tournamentId]/clock.js`, `tournaments/[id]/clock-display.js`, and `dealer/[tableNumber].js`, lowering `first-load-budget.json` by `-111.8 kB` (`/commander/kiosk` `247.5 -> 175.0`, `/commander/td/[tournamentId]/clock` `328.8 -> 293.5`, `/commander/tournaments/[id]/clock-display` `305.0 -> 301.0`) with zero route budgets raised.
  - Added `tests/e2e/phase4-enterprise-surfaces.spec.ts` to `scripts/ci/browser-specs.txt`.
- **P4-11 through P4-26 (Cage, Tax, Tournament, KDS & Corporate Security)**:
  - `markerCashoutIntercept.js` (`409 OPEN_MARKER_INTERCEPT` on chip cash-outs with open house markers),
  - `pages/api/cashier/blind-shift-count.js` (`commander_shift_blind_counts` blind drawer counts + corporate wallboard variance feed),
  - `chopDealW2gEngine.js` (final-table chop 100% finalist consent + W-2G net-winnings recalculation),
  - `pages/api/members/[id]/win-loss-statement.js` (unified carded cash + tournament + W-2G annual CPA statement with zero raw TIN exposure),
  - `acknowledge_dealer_tips` + payroll toke aggregation (`toke-settlement.js`, `payroll.js`),
  - `offlineDeskCageOutbox.js` (FIPS-180-4 SHA-256 hash-chained offline desk/cage outbox),
  - `tableBreakSolver.js` + `pages/api/floor/table-break-solver.js` (Big-Blind-fair table-break solver + automatic `commander_service_requests` rerouting),
  - `bestStackForward.js` (multi-flight secondary-bag min-cash retirement),
  - `pages/api/high-hands/[id]/verify-jackpot.js` + lazy `/tv` celebration banner,
  - `pages/api/services/kds.js` + `pages/commander/kds.js` (bump-screen Kitchen/Bar/Runner KDS with live seat-move auto-rerouting),
  - `waitlistCascadeEngine.js` + `cascade-pager.js` + `launch-interest-list.js`,
  - `prepaidTimeAlerts.js` (`<= 15m` Texas prepaid time warnings),
  - `corporateBoloGuard.js` + `bolo-check.js` (`403 CORPORATE_BOLO_ALERT` sister-club check-in gate), and
  - `expressPayQr.js` + `pages/api/tournaments/[id]/express-redeem.js` (`EXPR1` fast-lane cage tournament QR redemption).
- **Forensic Hardening (`RC-26`..`RC-33` / `LAW-RC26`..`LAW-RC32`)**: Documented in `docs/HARDENING-ROOT-CAUSE-LEDGER.md` and enforced in `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`test:security-floor` `51/51`).
