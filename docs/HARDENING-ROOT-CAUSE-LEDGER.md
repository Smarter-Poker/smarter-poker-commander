# Club Commander — Forensic Root-Cause Ledger & Permanent Regression Laws (2026-12-26)

Every pre-launch security, financial-integrity, Responsible Gaming, multi-tenant isolation, and privacy defect discovered in the 100% line-by-line Club Commander audit (137 Commander UI pages, 573 Commander API routes, 37 World Hub `/hub/commander/*` pages, 21 Hub Commander proxy/API routes, `commander-shared`, and 149+ Supabase SQL migrations) was traced back to its exact architectural root cause ("why it broke and how"), fixed in authoritative source with zero runtime patches, and locked behind permanent blocking CI law suites so the bug class cannot re-enter the codebase.

---

## 1. Root-Cause Taxonomy ("Why It Broke & How")

### RC-01: Badge-Only / Member-Number Fallback & Temporary-Override Privilege Escalation (`C-01`, `M-01`, `L-03`)
- **Why & How It Broke**:
  1. `POST /api/staff/verify-pin` added badge-only QR convenience (`qr_code` with no `pin_code`) for `purpose: 'override'` and `'unlock_tablet'`.
  2. `resolveStaffByQrScan` delegated to `lookupVenueMemberByScan` with default `allowMemberNumber = true`, allowing sequential guessable member numbers (`CLUB-00001`) to resolve an Owner's member row, map to their `commander_staff` row, and mint a server-signed `role: 'owner'` `x-staff-session` with zero PIN knowledge.
  3. `/api/staff*` accepted `staff.override === true` sessions identically to primary logins, allowing a temporary floor override to permanently create/promote `owner` staff rows, rotate QRs, or mint claim codes; roster `GET` routes also returned plaintext `qr_code` across all staff.
- **Authoritative Source Fix**:
  - `staffQrResolver.js` and `verify-pin.js` enforce `allowMemberNumber: false` on all staff lookups and refuse PIN-less `override` or elevated (`owner`/`manager`/`admin`) badge scans (`403 PIN_REQUIRED_FOR_OVERRIDE` / `PIN_REQUIRED_FOR_ELEVATED_ROLE`).
  - `auth.js` propagates `staff.override = true` from signed PIN claims, and `pages/api/staff/{index,[id],generate-claim}.js` reject `staff.override === true` mutations and manager-on-owner tampering while redacting `qr_code` from roster list responses.
  - `shift-handoff.js` requires an active supervisor role (and distinct incoming supervisor in multi-supervisor rooms) on PIN counter-signatures; `custody/sign-ticket.js` verifies `CASHIER_VIEW_ROLES` and real active badge ownership.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneA.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC01`).

### RC-02: Unbound Admin Cookie Identity, Fast Unsalted PIN Hashes & Legacy Shared-Secret Fallbacks (`C-02`, `H-01`, `H-03`, `A2`, `A3`)
- **Why & How It Broke**:
  1. `middleware.ts` verified that `commander_admin_session` was a valid HMAC cookie, but `resolveAdminScope` in `adminAuth.js` never read `commander_admin_session` to verify `pinSession.userId === callerUserId` and permitted `manager` roles into `/api/admin/*`.
  2. `commander_admin_pins` retained `SELECT` table grants to `anon`/`authenticated` and hashed PINs with single-pass `SHA-256`.
  3. `auth.js` and `pinSession.js` retained legacy migration fallbacks to `SUPABASE_JWT_SECRET` / `SUPABASE_SERVICE_ROLE_KEY`, `.github/workflows/manual-deploy.yml` referenced the retired `VERCEL_DEPLOY_HOOK`, and QuickBooks/Xero OAuth `state` lacked a browser-bound `HttpOnly` nonce cookie and key-versioned token ciphertexts.
- **Authoritative Source Fix**:
  - Migration `20261226002738` revoked all `PUBLIC, anon, authenticated` privileges on `commander_admin_pins` and pinned `search_path = pg_catalog, public, pg_temp`.
  - `pin-setup.js` and `pin-verify.js` derive PIN hashes via memory-hard `crypto.scryptSync(pin, userId + ':' + serverPepper, 32)` with constant-time legacy `SHA-256` auto-upgrade.
  - `resolveAdminScope` enforces `commander_admin_session` cookie user-ID binding and `owner`-only venue scope.
  - Dedicated `COMMANDER_PIN_SESSION_SECRET` and `ACCOUNTING_TOKEN_KEY` secrets were provisioned in Vercel Production/Preview/Development; `auth.js` and `pinSession.js` reject `SUPABASE_JWT_SECRET`/`SUPABASE_SERVICE_ROLE_KEY` fallbacks when `VERCEL_ENV === 'production'`; `.github/workflows/manual-deploy.yml` is deleted; `accountingTokens.js` tags ciphertexts `v1:` with key-ring rotation support; `accounting/{connect,callback}.js` enforce an `HttpOnly` nonce cookie and `owner`-only overwrite.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneA.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC02`).

### RC-03: Missing Cross-Venue Shared-Operator Proofs (`C-03`, `C-15`, `M-03`, `M-04`, `M-05`, `A5`, `A6`)
- **Why & How It Broke**:
  1. Cross-venue features (`crossVenueVouchers.js`, `templates.js`, `satellite-voucher.js`, `leagueBoard.js`, `leagues/[id]/{index,season}.js`) accepted arbitrary `target_venue_id` / `parent_league_id` UUIDs without proving both venues belonged to the same active subscribed operator (`sameOperatorVenueIds`), enabling free-trial Venue A to forge \$5,000 tournament vouchers for Venue B or hijack Venue B's regional league standings.
  2. `satellite-voucher.js` allowed `allow_retarget` without asserting `ticket.buyin_value >= target.buyin_amount + target.buyin_fee`.
  3. `webhooks/twilio/inbound.js` scanned `.limit(500)` rows in JS memory and, when `resolvedVenueId` was null, fell back to joining active games across unrelated venues.
- **Authoritative Source Fix**:
  - `verifySharedVenueOperator` / `sameOperatorVenueIds` enforced across cross-venue voucher issuance/redemption, regional league linkage/rule-push/standings, and `groupScope.js` / `multi-venue-rollup.js` (requiring active `owner` staff + active/trialing subscription).
  - `satellite-voucher.js` enforces `buyin_value >= buyin_amount + buyin_fee` and `checkPlayerSelfExclusion`; `satellite-tickets.js` restricts `GET` to cashier/TD roles and redacts bearer tokens on list reads.
  - `webhooks/twilio/inbound.js` verifies `X-Twilio-Signature` before per-`From` rate limiting, queries the indexed `commander_lookup_phone_last10` RPC, resolves `To` deterministically, and prompts for `@ClubCode` whenever a phone spans multiple venues instead of leaking or mutating across tenants.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneC.security.law.test.js` + `tests/unit/prelaunchLaneE.security.law.test.js` + repo-wide cross-tenant route isolation audit in `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC03`).

### RC-04: Client-Trusted Authoritative Tournament & Financial Fields (`C-04`, `C-05`, `H-30`, `H-31`, `M-21`, `L-06`, `L-08`)
- **Why & How It Broke**:
  - `my-chips.js` wrote unverified player integers directly into `commander_tournament_entries.current_chips` (consumed by ICM/Chip-Chop deals, Day-2 bag merges, and milestone payouts); `bag-and-tag.js` trusted `req.body.dual_pin_verified: true`; `entries.js` / `register.js` / `addon.js` / `rebuy.js` / `eliminate.js` lacked table-staff role blocks (`entries.js` also minted real comp dollars on unpaid registrations); `clock.js` let `from_level` advance levels before server timer expiry; `mystery-bounty.js` accepted raw `tier_id` on legacy draws; and `combine-flights.js` merged same-name unlinked walk-ins and dropped cumulative Day-1 prize pools.
- **Authoritative Source Fix**:
  - `my-chips.js` isolates player reports strictly in `metadata.self_reported_chips`; `bag-and-tag.js` enforces `denyTableStaff` and computes `dual_pin_verified` server-side from a distinct verified staff PIN; `entries.js`/`register.js`/`addon.js`/`rebuy.js`/`eliminate.js` enforce cashier/TD role guards and block comp minting on unpaid entries; `clock.js` enforces `serverAdvanceDue`; `payout.js` derives milestone seat values server-side; `mystery-bounty.js` requires signed `BOUNTY1.` envelopes or dual-PIN manager override; `combine-flights.js` keys by `pid:`/`mid:`/`eid:` and preserves cumulative prize pools; `tournamentBounty.js` uses 8-attempt optimistic CAS retries.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneC.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC04`).

### RC-05: Single-Actor "Dual Custody" Early Return, Pre-Override 2FA Check & Self-Dealing (`C-06`, `H-09`, `H-10`, `H-13`..`H-16`)
- **Why & How It Broke**:
  - `dualCustody.js` returned `false` immediately whenever `actorStaff` held `MANAGER_ROLES`, allowing a single manager to self-approve \$1M cash-outs, fills, vault overwrites, and voids of their own transactions, or set `dual_custody_promo_threshold: 0`.
  - `cashier.js` and sibling cage routes checked `guardCageSecondFactor` on the terminal's `floor` session *before* PIN override resolved `actorStaff`, exempting PIN-overriding cashiers/managers from 2FA.
  - Comp and promotion payout routes lacked self-dealing checks, closed-day Z-report locks (`refuseIfDayClosed`), and CAS status guards on time-billing sessions.
- **Authoritative Source Fix**:
  - `dualCustody.js` requires two distinct human staff identities (`approver.id !== actor.id` and distinct `user_id`) above threshold and on all self-voids, with a narrow audited Solo-Owner exception strictly when `actorStaff.role === 'owner'` and the venue has `<= 1` active owner/manager.
  - `guardCageSecondFactor` runs on effective `actorStaff` across `cashier.js`, `drawers.js`, `vault-markers.js`, `player-boxes.js`, `prepaid.js`, `time-billing/sessions/[id]/payment.js`, and promo/high-hand cage payouts; `refuseIfDayClosed` and self-dealing prohibitions are enforced across comps, jackpot ledger, high hands, promotions, toke pool, and dealer add-time.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneB.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC05`).

### RC-06: Public Kiosk, Unpaired Realtime Mirrors, Unwired Device Kill-Switch & Floor Privacy Leaks (`C-07`..`C-10`, `H-19`, `H-25`..`H-28`, `H-35`)
- **Why & How It Broke**:
  - `/commander/kiosk` kept a full `commander_staff` session in `localStorage` while `CommanderLayout.jsx` never read `commander_kiosk_locked`, and `KioskCompRedemptionPanel.jsx` called `/api/commander/members/scan` (`allowMemberNumber: true`), exposing all members' PII, `qr_code`, 2-year `digital_pass_url`, and 24h Title 31 totals.
  - `useCustomerDisplayMirror.js` broadcast live cage payouts and `digitalPassUrl` over predictable `commander-cashier-mirror-${venueId}`.
  - `POST /api/devices/revoke` wrote only to `tc_config.device_registry` while `checkDeviceCredential()` read `tc_config.revoked_device_ids`.
  - `memberRowFor()` left PII/`qr_code` visible to `dealer`/`brush`/`security`; `tablet-data.js` exposed seated cash stacks publicly; `hands/[handId]/*` authorized by current seat instead of historical `hand.player_seat_map` and leaked mucked cards; `rotate_table_qr` crashed on null PIN destructure and minted pre-revoked timestamps; `/tv` pairing lacked a `poll_secret` and `displays/[deviceId]/config.js` accepted raw `telemetry.reconnect` `2099` backdoors.
- **Authoritative Source Fix**:
  - Global `commander_kiosk_locked === '1'` confinement in `CommanderLayout.jsx` + dedicated `kind: 'kiosk'` `x-device-credential` + minimal `/api/kiosk/comp-lookup` without member-number/name enumeration; 6-digit paired HMAC topic + signed envelopes + stripped `digitalPassUrl` on `cashier-customer.js`; `devices/revoke.js` wired directly into `revoked_device_ids` + `revoked_table_versions` + cache flush; strict `memberRowFor` redaction, `VIEW_PUBLIC` stack scrubbing, `hand.player_seat_map` + mucked-card scrubbing, working `rotate_table_qr`, rotating HMAC waitlist check-in QR, `/tv` `poll_secret`, and `reconnect` timestamp bounds.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneA.security.law.test.js`, `prelaunchLaneB.security.law.test.js`, `prelaunchLaneE.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC06`).

### RC-07: Stateless OTP Brute-Force / Replay & PostgREST `.ilike` / `.or` Injection (`C-11`, `H-36`, `M-07`, `M-24`, `M-26`)
- **Why & How It Broke**:
  - `verify-sms.js` enforced durable Postgres rate limits on `send` but relied on per-instance memory buckets on `verify` with no single-use digest burn; `squads/join/[code].js` matched invite codes with `.ilike()` (allowing `%` wildcard joins of private squads); `.or()` search strings left `.` and `"` unstripped.
- **Authoritative Source Fix**:
  - `verify-sms.js` enforces fail-closed Postgres `fn_rate_limit_hit` budgets on phone and token digest (5/10m) plus atomic single-use `consumed` burn (1/15m); `squads/join/[code].js` enforces `/^[A-Z0-9-]{4,16}$/` + `.eq()` + durable guess budget + private squad `GET` auth; `.or()` sanitizers strip `.` and `"` across comps and freerolls.
- **Permanent Hardening Guard**: `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC07`).

### RC-08: Split `user.id` vs `member.id` Identity & Incomplete Responsible Gaming / Tombstone Gates (`C-12`..`C-14`, `H-11`, `H-12`, `H-17`, `H-18`, `H-20`, `H-21`, `H-29`, `L-09`)
- **Why & How It Broke**:
  - Desk staff wrote `commander_spending_limits` under `member.id` while World Hub self-service queried only `user.id` (bypassing 24h cooling-off and dropping `session_duration_limit`); `exclusion.js` rejected `duration_days: null` on permanent exclusions (swallowed silently in World Hub UI!), returned `401` on player `GET`, and allowed 7-day player `DELETE` lifts of permanent/multi-year exclusions; churn prediction/outreach, comps, gift passes, CSV imports, duplicate merges, mobile checkout, and floor check-in/waitlist omitted full RG exclusion / tombstone checks.
- **Authoritative Source Fix**:
  - `exclusion.js` + World Hub RG UI support permanent `duration_days: null`, player Bearer `GET`, permanent/unexpired lift refusal, and mandatory `commander_audit_logs`; `limits.js`, `check/[playerId].js`, and `cashierInflowGuards.js` unify `[user.id, ...linkedMemberIds]` with 24h cooling-off and `Math.min` across all 6 limit dimensions; SQL RPCs (`fn_commander_member_is_self_excluded` in `commander_redeem_membership_gift_pass`, `commander_purchase_membership`, `commander_merge_duplicate_members`) and all API consumers (`churn-prediction`, `churn-outreach`, `comps/*`, `gift-passes`, `members/import`, `members/merge` with Storage ID cleanup, `mobile-checkout`, `sessions`, `waitlist`, `seat-hold-action`, `freerolls`, `leagues`) enforce fail-closed RG & tombstone blocking.
- **Permanent Hardening Guard**: `tests/unit/prelaunchLaneB.security.law.test.js` + `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC08`).

### RC-09: Database RLS / `SECURITY DEFINER` Grants, Vercel Rewrite Shadowing, JSON-LD `<script>` Breakout & Header/Storage Hygiene (`H-04`..`H-08`, `H-22`..`H-24`, `H-32`, `H-34`, `M-06`, `M-27`..`M-30`, `L-01`, `L-10`..`L-13`)
- **Why & How It Broke**:
  - Supabase tables/functions (`commander_clock_write`, `fn_bump_home_group_activity`, `commander_freerolls`, `commander_freeroll_qualifications`, `commander_high_hands`, `commander_home_join_attempts`, `club-logos`, `commander-assets`) retained legacy client grants or `USING (true)` / permissive policies.
  - World Hub `vercel.json`'s `/api/commander/:path*` external catch-all shadowed 4 local hardened proxy routes (`home-games/join/[code]`, `tournaments/[[...path]]`, `home-games/[id]/posts`, `home-games/groups/[id]`).
  - `next.config.js` scoped strict CSP headers only to `/commander/:path*`, missing `/auth/*` and `/tv`; `<script type="application/ld+json">` omitted `\u003c` escaping; `errorMonitoring.js`, `offlineQueue.js`, `tax-compliance.js`, and `CommanderLayout.jsx` logged/persisted sensitive state; `homeGameLocation.js` revealed street addresses to unconfirmed `'yes'` RSVPs; and CSV exporters missed leading-whitespace formula payloads.
- **Authoritative Source Fix**:
  - Wave 1 migration `20261226002738` + `#890` `20261226052810` sealed all database/storage grants & policies (verified live `live_proof_passed: true`, `policy_grant_gaps: null`).
  - Upstream `commander-shared#227` (`c84c9204`) + Commander & World Hub PRs sealed `serializeJsonLd`, `/auth/*` & `/tv` CSP headers, World Hub non-identity proxy carve-outs, scannable `commander-cards.js` QR lookup, `sanitizeErrorRequestContext`, `offlineQueue` scrubbing, full Sign Out purge, `homeGameLocation` `is_confirmed === true` shield, and leading-whitespace CSV formula neutralization.
- **Permanent Hardening Guard**: `tests/integrity/prelaunch-forensic-hardening-laws.test.mjs` (`LAW-RC09`) + World Hub `__tests__/world-hub-commander-companion-seal.law.test.mjs`.


---

## 2. Phase-2 Operational Security, Scale, Continuity & Ecosystem Root-Cause Ledger (`P2-01`–`P2-32`, 2026-12-27)

### RC-10: `typescript.ignoreBuildErrors: true` Masking Real Broken Imports & Unsynced `vendor-local-overrides.json` Drift (`P2-05`)
- **Why & How It Broke**:
  1. `next.config.js` carried `typescript: { ignoreBuildErrors: true }` to avoid failed Vercel build minutes, turning TypeScript into a non-blocking check (`CLAUDE.md` Law 3.1 violation: "An advisory check is not a check"). That directly hid a real broken import in `pages/commander/admin/pin-entry.tsx` (`submitOnPadEnter` did not exist in `src/lib/commander/usePinPadKeys.js`) plus 8 drifted Playwright `.spec.ts` type contracts.
  2. 19 files in `src/` had diverged as full local copies in `scripts/ci/vendor-local-overrides.json` instead of landing upstream in `Smarter-Poker/commander-shared` and re-exporting via 1-line shims.
- **Authoritative Source Fix**:
  - Fixed `pages/commander/admin/pin-entry.tsx` and all 8 `.spec.ts` files, flipped `typescript: { ignoreBuildErrors: false }` in `next.config.js`, and added `"typecheck": "tsc --noEmit"`.
  - Upstreamed shared implementations and Title Case alignment in `Smarter-Poker/commander-shared#232` (`1b887d25`) and `#234` (`54844235`), synced `vendor/commander-shared`, converted `icm-utils.js`, `apiErrorHandler.js`, `logRedaction.js`, `parseBlindStructure.js`, `versionSkew.js`, `supabaseKeys.js`, and `audit.js` into pure 1-line re-export shims, shrank `vendor-local-overrides.json` (`19 -> 13`), and shrank `vendor-upstream-divergence.json` (`6 -> 5`).
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC10`).

### RC-11: `service_role`-Only RPC Omission From PostgREST Type Dumps, Unpruned Telemetry Tables & JS-Loop Rollups (`P2-06`, `P2-07`, `P2-31`)
- **Why & How It Broke**:
  1. `supabase gen types typescript` introspects via PostgREST's public role, omitting `SECURITY DEFINER` RPCs where `EXECUTE` is revoked from `PUBLIC, anon, authenticated` and granted solely to `service_role` — causing `commander-schema-manifest.json` regeneration to miss `service_role`-only RPCs.
  2. High-frequency operational tables (`commander_system_health`, completed `commander_print_jobs`, expired `commander_rate_limits`, and >90-day `commander_audit_logs`) lacked automated hot-to-cold archival/pruning, while analytics and wait-time estimators scanned raw rows in JS memory and public feeds lacked edge `s-maxage` caching.
- **Authoritative Source Fix**:
  - Upgraded `scripts/generate-commander-schema-manifest.mjs` (`parseServiceRoleMigrationRpcs`) to auto-discover `service_role`-granted SQL RPCs directly from `supabase/migrations/*.sql`.
  - Installed migrations `20261227021657_commander_phase2_schema_and_tables.sql` and `20261227021824_commander_phase2_operational_and_rollup_rpcs.sql` (`commander_audit_logs_archive`, `commander_prune_ephemeral_telemetry`, `commander_analytics_venue_rollup`, `commander_estimate_wait_time_hazard`), wired `/api/internal/telemetry-retention`, `/api/analytics/{daily,room-intelligence}`, `/api/ai/wait-time/[venueId]`, and applied `Cache-Control: public, s-maxage=15, stale-while-revalidate=30` strictly on unauthenticated public `GET` feeds.
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC11`).

### RC-12: 5-Minute RFID Broadcast Delay Floor & Single-Manager `holeCardSecurityLock` Override (`P2-11`)
- **Why & How It Broke**:
  1. `pages/api/public/rfid-hand-ingest.js` commented a 15-minute broadcast embargo but hardcoded `const MIN_STREAM_DELAY_MINUTES = 5;`.
  2. `pages/api/streaming/[tableId]/config.js` allowed a single manager session (`hasRole(_staff, MANAGER_ROLES)`) to disable `holeCardSecurityLock` without two-person `verifyDualCustody`, and live RFID hole cards lacked a PostgreSQL-enforced time-lock release buffer.
- **Authoritative Source Fix**:
  - Raised `MIN_STREAM_DELAY_MINUTES = 15` in `rfid-hand-ingest.js`, created `commander_stream_hand_buffer` with PostgreSQL `CHECK (release_not_before >= hand_completed_at + interval '15 minutes')` and `CHECK (delay_minutes >= 15 AND delay_minutes <= 120)`, restricted `pages/api/public/stream-table.js` to read released hands strictly via `commander_read_released_stream_hands`, and required two-person `verifyDualCustody` in `streaming/[tableId]/config.js` whenever `holeCardSecurityLock` is set to `false`.
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC12`).

### RC-13: Single-PIN Coercion Risk, Unchecked High-Denom Street Float, Unenforced Financial Holds & Rathole Evasion (`P2-08`, `P2-09`, `P2-10`, `P2-12`)
- **Why & How It Broke**:
  1. Staff terminals had only one PIN per employee — refusing a PIN under armed duress endangered staff, while entering the primary PIN gave zero silent alarm to owners or surveillance.
  2. Cashier transactions tracked aggregate USD totals without denomination-level `street_float` tracking, leaving cages blind when presented `$500`/`$1,000` chips exceeded active chips issued to the floor.
  3. `commander_members.payment_hold` was informational and did not gate waitlist check-in, tournament registration, or comp redemption; cash-out transactions wrote no timed `min_return_buyin` rathole lock.
- **Authoritative Source Fix**:
  - `duressPin.js` + `verify-pin.js` (`scrypt$v1$` `duress_pin_hash`, zero-tell identical HTTP 200 session payload + silent `commander_duress_alerts` + `T - 30s` NVR bookmark + owner notification); `commander_chip_inventory_ledger` + `commander_check_chip_float_redemption` (`409 CHIP_FLOAT_ANOMALY` without dual-custody override); `commander_financial_holds` + `financialHolds.js` enforced across `waitlist/checkin.js`, `tournaments/[id]/register.js`, and `comps/redeem.js`; and `commander_rathole_locks` + `ratholeGuard.js` enforced on `cashier.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC13`).

### RC-14: Plaintext Tax ID Exposure Risk, Advisory Jurisdiction Toggles, Cross-Alias Ban Evasion & Unlinked Surveillance (`P2-13`, `P2-14`, `P2-15`, `P2-20`, `P2-24`, `P2-25`, `P2-30`)
- **Why & How It Broke**:
  1. Paper W-9/W-2G workflows lacked venue-bound HKDF+AES-256-GCM `v1:` TIN encryption (`commander_tax_events` has zero plaintext TIN column by design) and dual-custody IRS Pub 1220 750-byte FIRE batch export.
  2. State regulatory models (`texas_social_club`, `california_cardroom`, `charity_poker`, `title31_casino`) were advisory UI flags rather than server-enforced `422` game/settings validators; Close-Day lacked a deterministic SHA-256 `commander_audit_chain_anchors` root hash receipt.
  3. Self-excluded patrons changing phone/email bypassed exact contact checks without `DOB + Normalized Name` cross-alias matching and AAMVA barcode checksum/expiry/age-gate validation; voids and co-seating anomalies lacked `T - 30s` NVR deep-links and sub-threshold structuring cluster detection.
- **Authoritative Source Fix**:
  - `tinCrypto.js` (`v1:` ciphertext + `tin_last4` + response stripping) + `irsFireGenerator.js` + dual-custody `tax/fire-export.js`; `jurisdictionRules.js` enforced on `settings.js`, `games/index.js`, and `cashier.js` + Close-Day SHA-256 root hash anchor; `idCompliance.mjs` enforced on `kiosk/member-signup.js` and `members/index.js`; `nvrDeepLink.js`, `reports/collusion-graph.js`, `exports/payroll.js`, `cashier/terminal-intent.js` (fail-closed `503`), and `anomalyAlerts.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC14`).

### RC-15: Browser Raw-Socket `:9100` Isolation, Split Offline Queues, Unverified Post-Outage Room State & Uncertified New-Hire PINs (`P2-02`, `P2-03`, `P2-16`, `P2-17`, `P2-18`, `P2-19`, `P2-29`)
- **Why & How It Broke**:
  1. Browsers cannot open raw TCP `:9100` sockets to Ethernet thermal printers or RJ11 kick drawers, while unauthenticated localhost print bridges invite cross-origin LAN SSRF.
  2. Desk, dealer tablet, and TD offline queues used separate storage schemas without unified `409` conflict capture or a rolling 60-second printable emergency paper floor packet.
  3. Supervisors lacked a single atomic RPC cross-checking occupied seats vs. open time-billing sessions, live MTT active chips vs. issued supply, and open cashier drawers vs. ledger transactions; new staff PINs could execute live mutations before passing role drills.
- **Authoritative Source Fix**:
  - `public/downloads/commander-lan-print-bridge.mjs` (`127.0.0.1:18100` only, strict CORS Origin allowlist, timing-safe `X-Bridge-Token`, RFC1918 `:9100` IPv4 guard, RJ11 `ESC p` kick) + `lanPrintClient.js`; `unifiedOfflineOutbox.js` + `EmergencyFloorPacketModal.jsx`; `commander_verify_room_integrity` + `floor/integrity-audit.js`; `admin/venue-snapshots.js` (SHA-256 + dual-custody restore), `internal/credential-expiry-watch.js` (X.509 `validTo` <= 30d check, boolean-only secret diagnostics), and `scripts/load/peak-friday-write-cert.mjs`; `trainingCertificationGate.js` + `staff/training-certification.js` (5 role drills required to clear `training_only`); and `migrationParsers.js` (Bravo/PokerAtlas/`.tdt` dry-run reconciliation).
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC15`).

### RC-16: Monolith First-Load Weight, Unbudgeted Live Routes, Harsh-Lighting Tablet/TV Ergonomics & English-Only Kiosk (`P2-04`, `P2-21`, `P2-22`, `P2-23`, `P2-26`, `P2-27`, `P2-28`)
- **Why & How It Broke**:
  1. `pages/commander/dealer/[tableNumber].js` statically imported `src/lib/supabase` (~58 kB gzip) and `MysteryKnockoutPicker` at top level, 6 monoliths exceeded 4,400–7,200 lines, and 5 mission-critical live screens (`/commander/dealer/[tableNumber]`, `/commander/td/[tournamentId]/clock`, `/commander/tournaments/[id]/clock-display`, `/commander/kiosk`, `/tv`) were omitted from `scripts/ci/first-load-budget.json`.
  2. Dealer tablets lacked 56px+ one-handed thumb targets, glare-proof spotlight contrast, and 320ms palm/felt touch debounce; 24/7 wall TVs needed continuous pixel-orbit/after-hours dim & 1080p/4K/Portrait Playwright layout gates; `/commander/kiosk` and `waitlist/call.js` lacked `EN/ES/ZH/VI/PT` localization; and short-handed auto-discounts, smartwatch push actions, and dinner-break wave pre-orders were unwired.
- **Authoritative Source Fix**:
  - Split all 6 monoliths (lazy `import('../../../src/lib/supabase')` + `next/dynamic` on `dealer/[tableNumber].js`) and expanded `scripts/ci/first-load-budget.json` to 15 routes; added `dealerErgonomics.js`, `tvBurnInShield.js` + `tv-phase2-burnin-4k-portrait.spec.ts`, `kioskI18n.js` (`EN/ES/ZH/VI/PT`) + WCAG Title III checks, `shorthandedRules.js`, wearable `public/sw.js` floor-call actions, and `tournaments/[id]/dinner-preorders.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase2-operational-hardening-laws.test.mjs` (`LAW-RC16`).

### RC-17: Disconnected World Hub Notification Silo, Rewrite-Shadowed Companion Routes & Unverified Social Shares (`P2-32`)
- **Why & How It Broke**:
  1. `/hub/commander/notifications` queried only `/api/commander/notifications/my`, leaving players in an isolated notification silo disconnected from `/api/notifications/feed`.
  2. Any World Hub local endpoint placed under `pages/api/commander/*` is shadowed in production by `vercel.json`'s `/api/commander/:path* -> https://commander.smarter.poker/api/:path*` proxy rule unless explicitly carved out or placed at `/api/commander-*`.
  3. Completed Commander sessions lacked 1-tap idempotent import into World Hub Bankroll Tracker and tamper-proof HMAC-SHA256 social Brag Cards.
- **Authoritative Source Fix**:
  - Unified `/hub/commander/notifications` across `/api/commander/notifications/my` and `/api/notifications/feed`; built unshadowed `pages/api/commander-brag-card.js` + `BragCardModal.jsx` verifying Supabase `player_id === user.id` before minting `v1.` HMAC-SHA256 tokens via `bragCardContract.js`; wired 1-tap `/api/bankroll/import-commander-session` (`category: 'poker_cash'`) sync, masked `tin_last4` W-2G Tax Center badges, calibrated P50-P80 wait-time ranges, and tournament dinner pre-orders.
- **Permanent Hardening Guard**: World Hub `__tests__/world-hub-commander-phase2-ecosystem.law.test.mjs` (`LAW-RC17`).
