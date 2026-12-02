# 2026-12-01 — Club Commander Round 2A: Deep Red-Team Hardening, Zero-Stub Eradication & Permanent Anti-Regression Laws

## Summary
Following a 6-agent adversarial red-team audit of the live `d41a2a92` codebase, Round 2A permanently hard-codes root-cause fixes for **158 remaining bugs, regressions, security vulnerabilities, schema mismatches, and half-wired stubs** across all 10 Root-Cause Classes, syncs all 8 hardened upstream shared primitives from `Smarter-Poker/commander-shared#97` (`37f36d3`), publishes the full forensic ledger (`docs/HARDENING-ROOT-CAUSE-LEDGER.md`), and installs permanent structural law tests (`tests/unit/hardening-security-and-contracts.law.test.js`) so none of these defect classes can regress.

## Key Source Fixes & Hardening
- **Shared Upstream Primitives (`vendor/commander-shared/` from `commander-shared#97`)**:
  - `ConfirmModal.jsx`: Dual callback + Promise/object API with `toSafeText()` coercion eliminating React Error #31 crashes everywhere.
  - `MemberCard.jsx`: HTML-escaped `document.write()` print template (eliminates Stored XSS), popup-blocker null guard, no premature `close()`, non-UUID QR fallback.
  - `staffSession.js`, `clientAuth.js`, `commanderFetch.js`, `CreateTournamentModal.jsx`, `MemberDetailPanel.jsx`, `ScanMemberModal.jsx`: Preserved non-owner permissions/display_name/Remember Me, removed empty `'Bearer '` on PIN terminals, fixed `FormData`/`DELETE`/case-insensitive headers, moved `Field` outside render, normalized `/check-in/` scan URLs, prevented double visit-count increments.
- **Security, Multi-Tenant Isolation & Auth Primitives**:
  - Closed Admin PIN overwrite & 15-min lockout bypass in `pages/api/admin/pin-setup.js`; allowed `role === 'admin'` in `guardManager` (`src/lib/commander/auth.js`); unified all 7 `/api/admin/*` routes on single canonical `src/lib/commander/adminAuth.js`.
  - Eliminated unauthenticated PostgREST `.or()` filter injection in `pages/api/checkin/self.js` and `pages/api/dealer/scan.js`.
  - Locked down `dealer/sessions-batch`, `dealer/sessions`, `dealer/session-action`, `dealer/player-unseat`, `displays/status`, `services/[id]`, `sync-tournament-to-club`, `freerolls/[id]/qualifications`, `tournaments/[id]/entries`, `members/seed-member-data` (blocked in prod), and `responsible-gaming/{exclusion,limits}` (network exclusions restricted to platform super-admins).
  - Hardened `verify-sms.js` (`crypto.randomInt`, 10m HMAC expiry, `timingSafeEqual`, no `bypassed: true`), `sso-exchange.js` (atomic `.eq('used', false)` + email-first lookup), `apiRateLimit.js` (no unverified JWT `sub` trust + bounded Map LRU), `stripe/events.js` & `twilio/status.js` webhooks, all 4 player home-game escrow routes (`guardUser`, authoritative DB amount, real `stripe.refunds.create()`), and deleted leftover `pages/api/debug-redirect.js` & unused `src/lib/auth/pinSession.ts`.
  - Fixed PIN-only Dashboard logout loop (`dashboard.js` + `LoginAuthModals.jsx`), `close-day.js` untrusted `closed_by_role` bypass, `staff` manager-to-owner privilege escalation, and `settings.js` plaintext `kiosk_exit_pin` leak.
- **Schema Accuracy, Financial Integrity & Live Wiring**:
  - Fixed every hallucinated DB column (`commander_staff.display_name`, `commander_player_sessions.total_time_minutes`, `commander_time_clock.hours_worked`, `commander_venue_settings.call_timeout_minutes`, `commander_table_sessions.started_at`, `commander_print_jobs` real statuses/columns, `commander_table_displays` real columns).
  - Eliminated 200% `free_time` comp double-grant & infinite free-time void loop; fixed `time_balance` Postgres 23514 CHECK constraint violation; fixed `arena-ledger.js` `[CHIP FILL]`/`[TABLE CREDIT]` decoding; computed full-day cashier summary before `.limit()`; fixed `displays/combined.js` `+`/space split; wired `useDisplayHeartbeat.js` into all TV displays; wired `settings.break_order` into `auto-break.js` & `balance-suggest.js`; wired OBS overlay query params into `displays/tables.js`; persisted `table-vibes.js` TV toggle to DB; removed 7 duplicate-header routes from `pages/_app.js`; fixed `apiError()` structured object unwrapping in `src/lib/commander/apiShape.js`; wired unified `reportExport.csvCell` across all CSV exports; fixed `/api/commander/` proxy prefixes on `admin/pin-entry.tsx` and `check-in/[code].js`.

## Permanent Anti-Regression Protection
- `docs/HARDENING-ROOT-CAUSE-LEDGER.md`
- `tests/unit/hardening-security-and-contracts.law.test.js`
