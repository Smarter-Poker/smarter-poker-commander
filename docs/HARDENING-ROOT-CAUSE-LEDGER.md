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
