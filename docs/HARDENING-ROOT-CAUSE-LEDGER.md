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


---

## Phase-3 Forensic Root-Cause Analysis & Permanent Dominance Hardening (`RC-18` - `RC-25`)

### RC-18: Unscheduled Ephemeral Log Growth (`34 MB` / `113k` Rows), `149` Unindexed Foreign Keys & Missing Pre-Friday Sandbox Canary (`P3-01`, `P3-02`, `P3-05`)
- **Why & How It Broke**:
  1. `/api/internal/telemetry-retention` and `/api/internal/credential-expiry-watch` existed on Commander without corresponding Open Claw `X-Probe-Ticket` relay endpoints in World Hub or daily entries in `scripts/openclaw-cron-dispatcher.py`, while `commander_prune_ephemeral_telemetry` omitted `commander_system_log` (`113,065` rows / `34 MB`) and `commander_floor_operation_receipts`.
  2. PostgreSQL does not auto-create B-tree indexes on referencing foreign-key columns (unlike primary/unique keys), leaving `149` single-column foreign keys (`146` distinct table-column pairs) across `commander_*` tables exposed to sequential parent-delete/update lock amplification under peak Friday concurrency.
  3. Operators lacked an automated weekly pre-Friday non-destructive lifecycle canary verifying waitlist hazard math, jurisdiction presets, payout conservation, AES-256-GCM W-2G TIN encryption, rolling-24h Title 31 RPC execution, and Close-Day SHA-256 root hashing before weekend peak volume.
- **Authoritative Source Fix**:
  - Installed live migrations `20261227182640_commander_phase3_fk_indexes_and_tables.sql` (`remaining_unindexed_fks = 0`) and `20261227182729_commander_phase3_telemetry_webhook_and_title31_rpcs.sql` (`commander_prune_ephemeral_telemetry` extended to `commander_system_log` >30d, `commander_floor_operation_receipts` >30d, and `commander_webhook_claims` >7d); built `pages/api/internal/sandbox-lifecycle-canary.js`; and wired World Hub relays `commander-telemetry-retention.js`, `commander-credential-expiry-watch.js`, and `commander-sandbox-canary.js` into `openclaw-cron-dispatcher.py`.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC18`) + World Hub `__tests__/world-hub-commander-phase3-dominance.law.test.mjs` (`LAW-RC25`).

### RC-19: Cross-Device `30s` Polling Lag From Zero `pg_publication_tables` Row Streaming & Residual `vendor/commander-shared` Divergence (`P3-03`, `P3-08`)
- **Why & How It Broke**:
  1. Production `supabase_realtime` (`pg_publication_tables`) intentionally excludes `commander_*` tables to prevent row-level PII leakage over WebSockets. Because `useCommanderSync` relied exclusively on `postgres_changes` for cross-device invalidation (using `BroadcastChannel` only across same-browser tabs), separate devices (Front Desk to Wall TVs, Dealer Tablet to Brush iPad) never incremented `lastEventAt` and fell back to `30s` HTTP polling.
  2. Five files remained in `scripts/ci/vendor-upstream-divergence.json` (`club-buttons/*`, `CommanderLayout.jsx`, `supabaseServerClient.js`) and `useClubBranding.js` remained a forked override in `scripts/ci/vendor-local-overrides.json`.
- **Authoritative Source Fix**:
  - Shipped `venueRealtimePulse.js` (`commander-venue-pulse:<venueId>`, strict PII-stripping `normalizePulsePayload`, and `emitServerVenuePulse` REST broadcast) upstream in `Smarter-Poker/commander-shared#237` (`3ad3138f`) & `#239` (`42dbf8cb`), wired `.on('broadcast', { event: 'entity_pulse' })` and follower-to-leader outbound pulse relay in `useCommanderSync.js` + `realtimeTabMultiplexer.js`, upstreamed `useClubBranding.js` (`vendor-local-overrides.json` `13 -> 12`), and synced all 5 upstream files so `vendor-upstream-divergence.json` reached **`0` allowed divergences**.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC19`).

### RC-20: `1.43 MB` Monolithic Spanish Client Dictionary, Heavy Secondary Overlays, Non-Strict Financial TypeScript & `10m` Single-File TV Soak Bottleneck (`P3-06`, `P3-07`, `P3-09`, `P3-10`)
- **Why & How It Broke**:
  1. `StaffLanguageBridge.jsx` dynamically imported the entire `1.43 MB` (`19,748`-key) `staff-es.json` monolith onto every Spanish tablet regardless of whether the device only rendered dealer, cashier, or TD screens.
  2. Secondary below-the-fold modals and drawers on `/tv`, `/commander/kiosk`, `/commander/dealer/[tableNumber]`, `/commander/td/[tournamentId]/clock`, and `/commander/tournaments/[id]/clock-display` loaded eagerly in the initial route chunk.
  3. Root `tsconfig.json` kept `strict: false` for legacy JS gradual migration, allowing nullable/implicit-any financial contracts unless checked by a dedicated strict config, while `tests/e2e/tv-soak.spec.ts` packed all 8 24-hour TV screen simulations into a single Playwright file assigned to one CI shard (`~10.0m`).
- **Authoritative Source Fix**:
  - Built `scripts/split-staff-spanish-chunks.mjs` partitioning `staff-es.json` into 5 route-scoped chunks (`common` `107 KB`, `dealer` `268 KB`, `cashier` `200 KB`, `td` `211 KB`, `reports` `877 KB`) loaded by route prefix in `StaffLanguageBridge.jsx`; extracted heavy secondary drawers/modals via `next/dynamic(..., { ssr: false })`; enforced `tsconfig.strict.json` (`strict: true`, `strictNullChecks: true`, `noImplicitAny: true`) inside `npm run typecheck` with `strictFinancialContracts.ts`; and sharded `tv-soak` across 4 balanced 2-screen specs (`tv-soak.spec.ts`, `tv-soak-b.spec.ts`, `tv-soak-c.spec.ts`, `tv-soak-d.spec.ts`).
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC20`).

### RC-21: Wi-Fi Router Reboot White-Screens, Unpruned `404`/`410` Web-Push Subscriptions, Manual `:18100` Print-Bridge Boot, Focus-Loss Wedge Scans & 16-Hour Rail Tablet Drain (`P3-11`, `P3-12`, `P3-13`, `P3-29`)
- **Why & How It Broke**:
  1. During venue Wi-Fi router reboots, reloading `/commander/floor` or `/commander/dealer/[tableNumber]` failed before IndexedDB outbox recovery could mount, while expired browser Web Push endpoints (`404`/`410`) accumulated without auto-pruning.
  2. Operators had to manually start `commander-lan-print-bridge.mjs` after cage reboots and type printer IPs manually; keyboard-wedge USB scanners lost characters if staff clicked an unrelated input; and empty overnight rail tablets ran full brightness/timer ticks on 5W USB hubs.
- **Authoritative Source Fix**:
  - Hardened `public/sw.js` with zero-PII static shell caching (`isZeroPiiStaticShellPath` + `isResponseSafeForStaticCache` blocking `Set-Cookie`, `no-store`, `/api/*`, and JSON) + `webPushPruner.js` wired into `webPushSender.js`; added `--install-service` (`LaunchAgent` / Windows Task Scheduler) and `:9100` `GET /printers/discover` to `commander-lan-print-bridge.mjs`; added `connectDirectHardwareScanner` (WebSerial + WebHID) in `hardwareWedge.js`; and wired `tabletPowerGovernor.js` into `pages/commander/tablet/[tableNumber].js`.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC21`).

### RC-22: Non-Durable Twilio `MessageSid` Replay Window, Binary Seat-Call Replies, Unsigned Day-2 Chip Bags & Static Table QR Spoofing (`P3-14`, `P3-26`, `P3-27`, `P3-28`)
- **Why & How It Broke**:
  1. Twilio retries inbound SMS webhooks whenever an upstream carrier or serverless cold start exceeds 15s; without an atomic PostgreSQL claim keyed by `MessageSid`, a retry could double-mutate a patron's waitlist state, and players paged for a seat lacked a conversational `2 = Push Back 2 Spots` option.
  2. Multi-day flight bag slips lacked a cryptographic HMAC seal binding `tournament_id + entry_id + chip_count + bag_serial`, and static table QR stickers allowed off-premise patrons with old photos to spoof at-seat transfer/service calls.
- **Authoritative Source Fix**:
  - Installed `commander_webhook_claims` + `commander_claim_webhook_event` / `commander_complete_webhook_event` and wired `twilio_inbound:<MessageSid>` atomic deduplication + conversational `1` (10m hold), `2` (+2 push-back), `9` (release) replies + `emitServerVenuePulse` into `pages/api/webhooks/twilio/inbound.js`; wired `BAG1` HMAC-SHA256 tokens (`physicalPresenceCrypto.js`) across `bag-and-tag.js` and `resume-day.js` (`409 BAG_SEAL_TAMPER_DETECTED`); and shipped rotating 5-minute `TBLPRES1` Table-Presence HMAC QR minting (`pages/api/tables/[id]/presence-token.js` + `TablePresenceQrBadge.jsx`) verified on `pages/api/waitlist/table-transfer.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC22`).

### RC-23: Unstructured Multi-Table Must-Move Chains, Soft Bubble Hand-for-Hand Unlocks, Missing PKO 50/50 Odd-Chip Math, Chrome-Cluttered Stream Views & Unweighted Dealer Strings (`P3-15`, `P3-16`, `P3-17`, `P3-18`, `P3-19`)
- **Why & How It Broke**:
  1. Multi-table feeder games lacked a strict monotonic `must_move_order` queue ledger, and tournament bubble Hand-for-Hand play lacked an atomic server barrier holding faster tables until every active table finished its hand and burned the 2-minute TDA clock deduction.
  2. `eliminate.js` supported fixed/mystery knockouts without first-class 50/50 Progressive Knockout (PKO) head-bounty progression and TDA Rule 62 odd-chip rounding; OBS/vMix producers and booth commentators needed zero-chrome transparent `1920x1080` GFX and delay-locked `T - 15m` booth consoles bound strictly to `commander_stream_hand_buffer`; and dealer rotation strings did not weight high-action VIP/PLO tables against dead-spread/tournament downs.
- **Authoritative Source Fix**:
  - Shipped `commander_must_move_queue` + `pages/api/floor/must-move-queue.js` + collapsed `MustMoveChainPanel.jsx`; `handForHandBarrier.js` + `pages/api/tournaments/[id]/hand-for-hand.js` + `HandForHandBarrierCard.jsx`; `pkoBountyEngine.js` wired into `pages/api/tournaments/[id]/eliminate.js`; delay-locked `pages/commander/streaming/[tableId]/obs-gfx.js` and `commentator.js` reading exclusively `/api/commander/public/stream-table`; and `dealerStringEquity.js` + `pages/api/dealers/push-string.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC23`).

### RC-24: Single-Business-Day Title 31 Window Missing Midnight-Spanning Rolling-24h Cash Structuring, Fragmented Chargeback Evidence, Manual Regulator Binders & Single-Venue Executive Silos (`P3-20`, `P3-21`, `P3-25`, `P3-30`)
- **Why & How It Broke**:
  1. Aggregating cash-in and cash-out solely within a single venue business-day key allowed patrons transacting `$6,000` at `03:30` before Close-Day and `$6,000` at `05:30` after Close-Day (`$12,000` within 2 hours) to cross `$10,000` within a rolling 24-hour window without triggering an `$8,000+` pre-threshold alert or `>$10,000` rolling-24h ID/TIN verification stop.
  2. Defending patron payment disputes/chargebacks or answering state gaming / charity poker inspections required manually stitching AAMVA ID proofs, e-signature digests, dual-custody logs, NVR `T - 30s` camera links, Close-Day SHA-256 roots, and prize-pool conservation checks, while multi-club directors had to switch venues one by one.
- **Authoritative Source Fix**:
  - Installed `commander_rolling_24h_cash_aggregation` and wired `rolling24hTitle31.js` into `pages/api/cashier/title31.js` and `pages/api/cashier.js` (`$8,000+` alert, `>$10,000` `422 TITLE31_ROLLING_24H_VERIFICATION_REQUIRED` stop); built HMAC-signed `pages/api/cashier/dispute-evidence-packet.js` (`surveillanceBookmark.js`, zero raw ID/TIN leakage) and `pages/api/compliance/regulator-audit-binder.js` + `pages/commander/exports.js` card (zero raw TIN/SAR narrative leakage); and built multi-tenant authorized `pages/api/reports/corporate-wallboard.js` + `pages/commander/corporate-wallboard.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC24`).

### RC-25: Missing At-Seat Mobile Transfer/Runner Tracker, Unindexed Live Club Microsites & Disconnected Online-To-Live VIP Loyalty Progression (`P3-22`, `P3-23`, `P3-24`)
- **Why & How It Broke**:
  1. Seated players on World Hub (`/hub/commander/venues/[id]`, `/hub/commander/services`) could not scan a rotating `TBLPRES1` table-presence QR to queue a table/stakes transfer or track live `Queued -> Dispatched -> Delivered` runner progress.
  2. `next.config.js`'s legacy `/clubs/:slug*` catch-all redirect prevented public SSR SEO-indexed live club microsites at `smarter.poker/clubs/[slug]` with Schema.org `LocalBusiness` + `Event` JSON-LD, and online Club Arena play vs. live Club Commander table hours were not unified into a ring-fenced VIP loyalty tier flywheel.
- **Authoritative Source Fix**:
  - Shipped `InSeatServiceAndTransferPanel.jsx` + `inSeatPresenceClient.js` wired into World Hub venue & services pages; narrowed `next.config.js` legacy redirect to `/clubs/:slug/:subpath+` and built SSR `pages/clubs/[slug].js` (`s-maxage=30`, `\u003c`-escaped `LocalBusiness` + `Event` JSON-LD, live snapshot + P50-P80 waits); and shipped `/api/loyalty/arena-flywheel` + World Hub `rewards/index.js` flywheel card enforcing `real_money_ring_fenced: true`.
- **Permanent Hardening Guard**: World Hub `__tests__/world-hub-commander-phase3-dominance.law.test.mjs` (`LAW-RC25`) + Commander `tests/integrity/phase3-dominance-hardening-laws.test.mjs` (`LAW-RC24`).

---

## Phase-4 Perfection, Live Relay Alignment & Full-Floor Automation Ledger (`RC-26` – `RC-33`)

### RC-26: `X-Probe-Ticket` Relay Auth Mismatch on Internal Scheduled Jobs, Missing `cron_execution_log` Receipts & 30-Day Ephemeral Heartbeat Bloat (`P4-01`, `P4-06`)
- **Why & How It Broke**:
  1. World Hub's Open Claw relay (`src/lib/commanderCashierJobRelay.js`) authenticates cross-origin calls to Commander using an HMAC-SHA256 `x-probe-ticket` signed with `SUPABASE_JWT_SECRET` (avoiding drifted `CRON_SECRET` copies across Vercel projects). Phase-2's `pages/api/internal/telemetry-retention.js` and `pages/api/internal/credential-expiry-watch.js` checked only `Authorization: Bearer <CRON_SECRET>` and omitted `cron_execution_log` writes, which would reject Hub-relayed cron triggers with `HTTP 401`.
  2. `commander_system_log` retained routine non-error heartbeats for 30 days (`117,751` rows / `37 MB`), while open tables left unclosed past 4:00 AM created `>18h` orphaned `'seated'` seats and active `commander_time_sessions` ("ghost seats") that skewed P50-P80 wait-time hazard estimates and time billing.
- **Authoritative Source Fix**:
  - Wired `verifyProbeTicket` (`src/lib/probe/ticket.js`) + `cron_execution_log` inserts into `pages/api/internal/telemetry-retention.js` and `pages/api/internal/credential-expiry-watch.js`; tightened routine `commander_system_log` pruning in `commander_prune_ephemeral_telemetry` to `p_heartbeat_days` (`7d`, preserving error/alert/critical rows `30d`); and installed `commander_quarantine_stale_sessions` + `pages/api/floor/stale-session-quarantine.js` + Close-Day quarantine card.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC26`).

### RC-27: Last Remaining Raw `@supabase/supabase-js` Timeout Bypass (`sso-exchange.js`) & Un-Rate-Limited Public Mutation Endpoints (`P4-02`, `P4-03`, `P4-04`)
- **Why & How It Broke**:
  1. `640` of `641` Commander API routes migrated to `src/lib/supabaseServerClient` (`withSupabaseFetchTimeout`), leaving `pages/api/auth/sso-exchange.js` importing raw `@supabase/supabase-js` without bounded socket timeouts on the critical SSO bridge.
  2. `pages/api/checkin/self.js` and `pages/api/webhooks/twilio/status.js` lacked `applyRateLimit()` guards, while live `pg_stat_user_tables` telemetry revealed `261,110` sequential scans on `commander_home_games`, `24,013` sequential scans on `commander_home_rsvps`, and `42,322` sequential scans on `commander_members` due to missing composite B-tree and `pg_trgm` GIN trigram indexes.
- **Authoritative Source Fix**:
  - Migrated `pages/api/auth/sso-exchange.js` to `src/lib/supabaseServerClient` (`641/641` routes covered); added `applyRateLimit()` to `pages/api/checkin/self.js` and `pages/api/webhooks/twilio/status.js`; and installed `11` composite B-tree and `pg_trgm` GIN member search indexes in `20261228142554_commander_phase4_indexes_quarantine_and_extensions.sql`.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC27`).

### RC-28: Server-Origin Mutation Blind Spot on Realtime Broadcast Pulses & Redundant Tight Client Polling (`P4-05`)
- **Why & How It Broke**:
  - Client-side `broadcastChange()` only notifies other devices when a staff browser initiates the write. Mutations arriving from a patron's mobile browser (`waitlist/public-join`, `waitlist/checkin`, `waitlist/[id]/self-action`, `checkin/self`, `dinner-preorders`) or table hardware (`public/rfid-hand-ingest`) bypassed browser channels, forcing screens to keep tight `setInterval` HTTP polling loops.
- **Authoritative Source Fix**:
  - Upstreamed multi-entity `emitServerVenuePulses` and `fireServerVenuePulse` (`@smarter-poker/commander-shared@0.1.10`, `commander-shared#242`), wired server-side pulse fanout across player/kiosk/RFID/floor/cage/KDS mutation routes, and added `pulsePollBackoff.js` adaptive poll interval scaling when Realtime pulse transport is healthy.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC28`).

### RC-29: Symbolic `.ts`-Only `tsconfig.strict.json` Excluding `.js` Production Modules, Monolith First-Load Weight & Residual `ScanMemberModal` Override (`P4-07`, `P4-08`, `P4-09`, `P4-10`)
- **Why & How It Broke**:
  1. `tsconfig.strict.json` originally set `"allowJs": false`, checking only `4` `.ts`/`.d.ts` files while leaving actual `.js` financial, security, and tournament modules outside `strictNullChecks: true`.
  2. Cold modal/editor imports inflated First-Load JS on `/commander/td/[tournamentId]/clock`, `/commander/tournaments/[id]/clock-display`, `/commander/dealer/[tableNumber]`, and `/commander/kiosk`; `ScanMemberModal.jsx` remained a local override solely for low-light camera torch & PII-free URL fixes; and Phase 2-4 enterprise pages lacked dedicated Playwright E2E browser specs.
- **Authoritative Source Fix**:
  - Enabled `"allowJs": true, "checkJs": true` in `tsconfig.strict.json` across `16+` production `.js`/`.ts` modules; dynamically split cold modals/panels across the 4 hardware/clock monoliths; upstreamed `cameraTorch.js` + `ScanMemberModal.jsx` in `commander-shared#242` (`vendor-local-overrides.json` shrunk `12 -> 11`); and added `tests/e2e/phase4-enterprise-surfaces.spec.ts` to `scripts/ci/browser-specs.txt`.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC29`).

### RC-30: Unintercepted Open House Markers on Chip Cash-Out, Non-Blind Drawer Shift Counts, Tournament-Only Annual Tax Statements & Offline Desk/Cage Fragility (`P4-11`, `P4-12`, `P4-14`, `P4-15`, `P4-16`)
- **Why & How It Broke**:
  1. Cage chip cash-outs (`pages/api/cashier/index.js`) did not cross-check `player_markers`, allowing a patron carrying an unpaid house marker to redeem chips for cash without an offset prompt or Manager override.
  2. Incoming cashiers could view expected drawer balances before entering physical shift counts; `buildAnnualPlayerWinLossStatement` omitted tracked `[member:<uuid>]` cash-game sessions and W-2G summaries; dealer tip acknowledgments were not aggregated into payroll; and brush/cage terminals lacked an encrypted hash-chained degraded-mode outbox during ISP drops.
- **Authoritative Source Fix**:
  - Shipped `markerCashoutIntercept.js` + `409 OPEN_MARKER_INTERCEPT` guard on `pages/api/cashier/index.js`; `commander_shift_blind_counts` + `pages/api/cashier/blind-shift-count.js` enforcing separation of duties and blind entry prior to expected-balance reveal; unified cash + tournament + W-2G `pages/api/members/[id]/win-loss-statement.js` (zero raw TIN exposure); `acknowledge_dealer_tips` + payroll toke aggregation; and `offlineDeskCageOutbox.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC30`).

### RC-31: Unchopped W-2G Ladder Drift After Final-Table Deals, Duplicate Multi-Flight Day-2 Bags & Position-Unfair Manual Table Breaks (`P4-13`, `P4-17`, `P4-18`)
- **Why & How It Broke**:
  1. Final-table ICM/chip-chop deals altered actual player payouts while W-2G `>$5,000` net-winnings flags remained anchored to the unchopped payout ladder, risking under- or over-reporting to the IRS.
  2. Multi-flight qualifiers bagging twice could advance duplicate entries into Day-2 seat draws without automated Best-Stack-Forward secondary-bag min-cash retirement, and manual table breaks failed to minimize Big-Blind distance penalties or reroute active at-seat service orders.
- **Authoritative Source Fix**:
  - Shipped `chopDealW2gEngine.js` wired into `pages/api/tournaments/[id]/chop-agreement.js` enforcing 100% finalist consent + pool conservation + per-finalist W-2G net recalculation; `bestStackForward.js` wired into flight combination; and `tableBreakSolver.js` + `pages/api/floor/table-break-solver.js` with automatic `commander_service_requests` table/seat rerouting.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC31`).

### RC-32: Missing Bump-Screen Runner KDS with Seat-Move Rerouting, Dead-Seat Waitlist Gaps, Single-Verifier Jackpot Approvals & Siloed Sister-Club Trespass BOLOs (`P4-19`, `P4-20`, `P4-21`, `P4-22`, `P4-23`, `P4-24`)
- **Why & How It Broke**:
  1. At-seat F&B and chip-runner orders lacked a dedicated bump-screen KDS (`/commander/kds`) that dynamically tracks patrons moved between tables before delivery.
  2. Expired/released seat calls waited on manual brush clicks instead of auto-cascading; full interest lists required one-by-one paging; low prepaid Texas table time lacked 15-minute warnings; high-hand/BBJ payouts lacked dual-custody NVR/W-2G/TV celebration verification; and sister properties under one corporate group did not block check-in on group-wide BOLO trespass incidents.
- **Authoritative Source Fix**:
  - Shipped `pages/api/services/kds.js` + `pages/commander/kds.js` with live `commander_table_seats` rerouting; `waitlistCascadeEngine.js` + `cascade-pager.js` + `launch-interest-list.js`; `prepaidTimeAlerts.js`; `pages/api/high-hands/[id]/verify-jackpot.js` + lazy `/tv` celebration banner; and `corporateBoloGuard.js` + `pages/api/incidents/bolo-check.js` wired into `pages/api/members/checkin.js`.
- **Permanent Hardening Guard**: `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC32`).

### RC-33: Unindexed `/clubs/[slug]` Sitemap Discovery, Missing Express Tournament Cage QR & Zero-Signal Indoor Casino Member-Pass Failures (`P4-25`, `P4-26`, `P4-27`)
- **Why & How It Broke**:
  1. Phase-3 SSR club microsites (`/clubs/[slug]`) were live but omitted from World Hub's `/sitemap-venues.xml` and lacked dynamic live-room OpenGraph preview cards (`/api/og/club/[slug]`).
  2. Tournament players had to wait in long cage lines without an HMAC-signed `EXPR1` mobile pre-registration QR, and concrete casino floors with zero indoor cellular signal prevented `/hub/commander/player-card` from rendering a player's Club Member QR pass.
- **Authoritative Source Fix**:
  - Shipped `buildClubMicrositeUrls.mjs` wired into `pages/sitemap-venues.xml.js` + XML-escaped `pages/api/og/club/[slug].js` wired into `pages/clubs/[slug].js`; `expressPayQr.js` + World Hub `/api/commander-express-register` + Commander `/api/tournaments/[id]/express-redeem` + Live Mystery-Bounty Reveal UI; and user-isolated `offlineMemberPassCache.js` wired into `player-card.js` and `check-in/[venueId].js`.
- **Permanent Hardening Guard**: World Hub `__tests__/world-hub-commander-phase4-perfection.law.test.mjs` (`LAW-RC33`) + Commander `tests/integrity/phase4-perfection-hardening-laws.test.mjs` (`LAW-RC30`).

