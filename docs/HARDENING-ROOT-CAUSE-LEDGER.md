# Club Commander — Permanent Forensic Root-Cause & Hardening Ledger

**Established:** Round 2A Hardening & Permanent Anti-Regression Engineering (2026-12-01)
**Scope:** Cross-cutting security primitives, auth & tenant scoping, financial & webhook invariants, schema contracts, layout/proxy parity, client resilience, and automated CI law enforcement.

Every production defect fixed across Waves 1–5 and every adversarial red-team finding from Round 2 maps into **10 structural Root-Cause Classes**. Patching individual routes without closing the underlying class causes regressions on future edits. This ledger records **WHY** each class broke, **HOW** it broke, the **permanent root-cause source fix**, and the **automated CI law test** that prevents it from ever returning.

---

## Class 1 — Copy-Pasted Auth / Tenant Guards & Role-Matrix Drift

- **Why It Broke:** Individual API routes hand-rolled authentication, super-admin allowlists, `linked_user_id` lookups, and venue ownership checks instead of calling shared canonical guards.
- **How It Broke:**
  1. `verifyManagerSession` (`src/lib/commander/auth.js`) rejected any role outside `['owner', 'manager']` with `403`, making DB-assigned `commander_staff.role = 'admin'` unreachable dead code on `/api/admin/*` routes.
  2. Eight `/api/admin/*` endpoints duplicated `parseAllowlist` / `isPlatformSuperAdmin` / `resolveAdminScope` with divergent DB lookup coverage.
  3. Player-facing home-game escrow endpoints (`pages/api/escrow/*`) and `pages/api/hands/[handId]/analyze.js` mistakenly invoked `guardWriteStaff` / `guardOwnerStaff`, bricking real players with `401/403`.
  4. `pages/api/venues/[id]/photos.js` gated public `GET` behind `guardManager`; `pages/api/venues/[id]/posts.js` re-parsed raw `x-staff-session` headers and compared `staff.venue_id !== parseInt(id)` strictly (breaking string vs numeric venue IDs) while evaluating `?include_unpublished=false` as truthy; `pages/api/venues/[id]/analytics.js` only accepted Bearer JWTs and locked out PIN terminals.
  5. `pages/api/check-access.js` queried only `commander_staff.user_id` and missed `linked_user_id` staff accounts.
- **Permanent Root-Cause Source Fix:**
  - Updated `verifyManagerSession`, `requireManager`, `requireFloor`, and `guardOwnerStaff` in `src/lib/commander/auth.js` to accept `'admin'` alongside `'owner'` and `'manager'`, and automatically emit `Cache-Control: private, no-store` on all guarded responses.
  - Created canonical single-source `src/lib/commander/adminAuth.js` exporting `isPlatformSuperAdmin(user, staff)`, `hasActiveDbPlatformAdminRole(supabase, userId)`, `resolveAdminScope(req, res, supabase)`, and `isVenueAllowedInScope(scope, venueId)`.
  - Switched `pages/api/escrow/*` and `pages/api/hands/[handId]/analyze.js` to `guardUser` with strict player/participant ownership checks.
  - Fixed `pages/api/venues/[id]/{photos,posts,analytics}.js` to use `guardManager`/`guardStaff` + `denyCrossVenue` + public `GET` on photos + strict `include_unpublished === 'true'` + PIN & Bearer dual-support on analytics.
  - Updated `pages/api/check-access.js` to match both `user_id` and `linked_user_id` via parameterized queries.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (asserts `verifyManagerSession`/`guardManager` accepts `'admin'`, canonical `adminAuth.js` exports & behavior, escrow `guardUser` usage, and `check-access.js` `linked_user_id` coverage).

---

## Class 2 — Unsanitized PostgREST `.or()` Filter Interpolation

- **Why It Broke:** PostgREST `.or(...)` accepts a raw filter DSL where commas, dots, and parentheses introduce arbitrary boolean clauses. Interpolating untrusted request input directly into `.or(\`...\`)` enables unauthenticated filter injection.
- **How It Broke:** `pages/api/checkin/self.js` and `pages/api/dealer/scan.js` interpolated `lookupCode` directly into `.or(\`qr_code.eq.${lookupCode},member_number.eq.${lookupCode}\`)`, allowing crafted payloads like `x,id.not.is.null` to match arbitrary cross-venue member rows.
- **Permanent Root-Cause Source Fix:** Eliminated raw template interpolation inside `.or(...)` in `pages/api/checkin/self.js` and `pages/api/dealer/scan.js` (replaced with strict allowlist validation / separate parameterized `.eq()` lookups), and used parallel parameterized `.eq('user_id', ...)` / `.eq('linked_user_id', ...)` queries in `src/lib/commander/adminAuth.js`, `pages/api/admin/pin-setup.js`, `pages/api/check-access.js`, `pages/api/manage-subscription.js`, and `pages/api/hands/[handId]/analyze.js`.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (fails CI if raw template interpolation `${...}` reappears inside `.or(...)` in `pages/api/checkin/self.js` or `pages/api/dealer/scan.js`).

---

## Class 3 — Hallucinated Schema Columns & Silent Error Swallowing

- **Why It Broke:** API routes guessed column names or status enums instead of verifying live Supabase schema definitions, then coerced failed queries via `res.data || []`, returning HTTP `200` with silent empty/zero payloads instead of surfacing Postgres `42703` errors.
- **How It Broke:**
  - `commander_staff.name` (real column: `display_name`) in `venues/[id]/posts.js` and staff queries.
  - `commander_player_sessions.duration_minutes` (real column: `total_time_minutes`).
  - `commander_time_clock.total_hours` (real column: `hours_worked`).
  - `commander_venue_settings.waitlist_call_timeout_minutes` (real column: `call_timeout_minutes`).
  - `commander_table_sessions.created_at` (real column: `started_at`) and `commander_print_jobs.completed_at` (real column: `printed_at`).
- **Permanent Root-Cause Source Fix:** Replaced hallucinated columns with verified live schema columns across fixed API routes, checked `{ error }` on every Supabase call, and removed silent error swallowing in `venues/[id]/analytics.js`, `venues/[id]/posts.js`, `escrow/*`, `webhooks/*`, and `manage-subscription.js`.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (scans `pages/api/` to reject `commander_staff.name`, `commander_player_sessions.duration_minutes`, `commander_venue_settings.waitlist_call_timeout_minutes`, and `commander_time_clock.total_hours` in fixed routes).

---

## Class 4 — Dual-Origin Proxy Path & Layout Registry Drift

- **Why It Broke:** `pages/_app.js` maintained a manual `COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT` Set that drifted when pages were migrated into `<CommanderLayout>`, while some client fetches used bare `/api/*` paths that 404 when accessed through the `smarter.poker/commander/*` World Hub proxy.
- **How It Broke:** Seven live routes (`reports/analytics-daily`, `reports/player-activity`, `reports/table-utilization`, `reports/tax-compliance`, `reports/waitlist-metrics`, `table/[id]`, and `tournaments/[id]/settings`) rendered `<CommanderLayout>` internally while still listed in `COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT`, mounting duplicate `<StandaloneGlobalHeader />` and `<CommanderImageHeader />` bars on screen.
- **Permanent Root-Cause Source Fix:** Removed all 7 `<CommanderLayout>` routes from `COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT` in `pages/_app.js`.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (dynamically inspects every route in `COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT` and asserts zero overlap with pages rendering `<CommanderLayout>`).

---

## Class 5 — Weak / Bypassable Second-Factor, Token, OTP & Rate-Limit Primitives

- **Why It Broke:** Security-critical endpoints implemented ad-hoc crypto, non-atomic state transitions, and unverified identity parsing instead of fail-closed cryptographic primitives.
- **How It Broke:**
  1. `pages/api/admin/pin-setup.js` allowed any caller with only a browser localStorage Bearer JWT to unconditionally overwrite an existing Admin PIN and clear the 15-minute brute-force lockout without proving `current_pin` or holding an active `commander_admin_session` cookie.
  2. `src/lib/apiRateLimit.js` decoded unverified JWT `sub` claims from `Authorization: Bearer` headers (allowing unlimited bucket minting with forged tokens) and kept an uncapped in-memory `Map` susceptible to OOM.
  3. `pages/api/commander/verify-sms.js` used `Math.random()` for 6-digit OTPs, omitted HMAC expiry timestamps, compared digests with `===`, signed directly with `SUPABASE_SERVICE_ROLE_KEY`, failed open with `{ bypassed: true }`, and leaked `error.message`.
  4. `pages/api/auth/sso-exchange.js` updated `used: true` without `.eq('used', false)` (TOCTOU replay race), called `generateLink({ email: uid })` with a UUID on every single login before looking up the real email, and omitted rate limiting + `Cache-Control: private, no-store`.
  5. `src/lib/auth/pinSession.ts` remained as an unused drifted duplicate of `src/lib/auth/pinSession.js`.
- **Permanent Root-Cause Source Fix:**
  - Hardened `pages/api/admin/pin-setup.js` to query `commander_admin_pins` first and reject overwrites when a PIN already exists unless the caller presents a valid HttpOnly `commander_admin_session` cookie for the same `user.id` OR passes `current_pin` verified via `verify_commander_admin_pin` (respecting active lockouts).
  - Hardened `middleware.ts` to attach `Cache-Control: private, no-store` to 401 and redirect responses.
  - Rewrote `src/lib/apiRateLimit.js` to eliminate unverified JWT `sub` parsing completely, hash Bearer tokens with SHA-256 + enforce a secondary per-IP anti-spray ceiling, and cap the in-memory `Map` at `10,000` entries with expired-entry sweeping + LRU eviction.
  - Rewrote `pages/api/commander/verify-sms.js` with `crypto.randomInt(100000, 1000000)`, 10-minute signed expiry timestamps, `crypto.timingSafeEqual`, dedicated domain-separated HMAC key derivation, fail-closed `503` when Twilio is unconfigured, per-phone send throttle, `Cache-Control: private, no-store`, and sanitized 500 errors.
  - Rewrote `pages/api/auth/sso-exchange.js` to fetch email via `getUserById(uid)` before `generateLink`, consume tokens atomically with `.eq('used', false).select('id').maybeSingle()`, apply `LIMITS.auth`, and set `Cache-Control: private, no-store`.
  - Deleted drifted duplicate `src/lib/auth/pinSession.ts`.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` & `tests/unit/apiRateLimit.test.js` (verify zero `Math.random()` in `verify-sms.js`, zero unverified JWT `sub` parsing in `apiRateLimit.js`, bounded LRU map & anti-spray behavior, `pin-setup.js` overwrite guard, atomic `sso-exchange.js` consumption, and deletion of `pinSession.ts`).

---

## Class 6 — Non-Atomic Financial & Webhook Handlers Swallowing Errors

- **Why It Broke:** Webhook and escrow endpoints prioritized "always return 200" or trusted client-supplied payment figures instead of enforcing cryptographic verification first, authoritative server-side pricing, atomic state guards, and real payment-provider refunds.
- **How It Broke:**
  1. `pages/api/webhooks/stripe/events.js` rate-limited before signature verification, swallowed DB errors as HTTP `200`, lacked `event.id` deduplication, restricted subscription updates to active-only rows (breaking reactivation), buffered unbounded request bodies, and instantiated Stripe per request.
  2. `pages/api/webhooks/twilio/status.js` rate-limited before HMAC verification, used brittle proxy header reconstruction, swallowed DB errors as `200`, and overwrote `commander_notifications.metadata` JSONB instead of merging.
  3. `pages/api/escrow/create-payment-intent.js` charged client-supplied `req.body.amount` instead of DB `escrow.amount`; `deposit.js` allowed non-positive amounts when `buyin_min` was null; `release.js` allowed releasing unpaid `'pending'` rows without atomic `.eq('status', 'held')`; `refund.js` flipped DB status to `'refunded'` without invoking `stripe.refunds.create()`.
- **Permanent Root-Cause Source Fix:**
  - Hardened `pages/api/webhooks/stripe/events.js` to verify Stripe signatures first, bound raw body reads to 1 MB, use a module-level Stripe singleton, deduplicate `event.id` after successful execution, throw on every DB error (HTTP `500` so Stripe retries), and allow subscription reactivation across all statuses.
  - Hardened `pages/api/webhooks/twilio/status.js` to verify HMAC-SHA1 first with proxy-safe URL candidates, merge existing `metadata` JSONB, and return HTTP `500` on DB errors.
  - Hardened all 4 `pages/api/escrow/*` routes with `guardUser`, `LIMITS.financial`, strict positive deposit validation, authoritative DB `escrow.amount` enforcement, atomic `.eq('status', 'held')` release guards, and idempotent `stripe.refunds.create()` on Stripe-backed refunds.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (verifies signature-before-mutation, HTTP 500 retry signaling on DB errors, `escrow.amount` authority, atomic `.eq('status', 'held')`, and real `stripe.refunds.create`).

---

## Class 7 — Shared Client Session, Error Envelope & Blocking UI Drift

- **Why It Broke:** Shared client utilities assumed flat string error envelopes and legacy blocking browser dialogs (`window.alert` / `window.confirm` / `window.prompt`), breaking structured `{ error: { code, message } }` server responses and tablet/kiosk UX.
- **How It Broke:** `src/lib/commander/apiShape.js` checked only `typeof json.error === 'string'`, discarding structured `{ error: { code, message } }` errors returned by Commander APIs; several pages used blocking `window.alert`/`confirm`/`prompt` or broken static `/assets/`/`/images/` paths.
- **Permanent Root-Cause Source Fix:**
  - Updated `src/lib/commander/apiShape.js` (`apiError` + `extractErrorMessage`) to unwrap both 2-argument `apiError(json, fallback)` and 3-argument `apiError(res, json, what)` structured `{ error: { code, message } }` payloads cleanly without breaking existing string-error tests.
  - Eliminated blocking `window.alert`/`window.confirm`/`window.prompt` dialogs and missing `/assets/` / `/images/` paths across `pages/commander/` and `src/components/commander/`.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` & `tests/unit/apiShape.law.test.js` (assert `apiError({ error: { code: 'E', message: 'Real Error' } }, 'Fallback') === 'Real Error'`, zero `window.alert`/`confirm`/`prompt`, and zero missing `/assets/`/`/images/` files).

---

## Class 8 — Venue Timezone & Business Date Drift

- **Why It Broke:** Server endpoints computed "today", "week", and "month" boundaries using server-local/UTC `new Date(now.getFullYear(), ...)` and `.toISOString().split('T')[0]`, shifting late-night US poker room sessions into the wrong business day.
- **How It Broke:** `pages/api/venues/[id]/analytics.js` calculated `today`, `week`, and `month` using server local midnight and `.split('T')[0]` instead of the venue's IANA timezone.
- **Permanent Root-Cause Source Fix:** Migrated `pages/api/venues/[id]/analytics.js` to `fetchVenueTimeZone`, `businessDateKey`, `addDaysToKey`, and `businessDayRange`.
- **Permanent Law Guard:** `tests/unit/businessDate.law.test.js` (forbids `.toISOString().slice(0, 10)`, `.toISOString().split('T')[0]`, and bare midnight UTC concatenation across Commander sources).

---

## Class 9 — Missing `Cache-Control: private, no-store` & Raw Error Message Leaks

- **Why It Broke:** Authenticated API routes applied headers and error serialization manually per file, causing dozens of authenticated endpoints to omit `Cache-Control: private, no-store` and return raw `error.message` / `error.type` strings on 500 failures.
- **How It Broke:** `verify-sms.js`, `setup-stripe-products.js`, `escrow/create-payment-intent.js`, `sso-exchange.js`, `check-access.js`, `manage-subscription.js`, `broadcast.js`, `venues/[id]/*`, `hands/[handId]/analyze.js`, and `middleware.ts` lacked `Cache-Control: private, no-store` and/or returned raw internal error strings.
- **Permanent Root-Cause Source Fix:** Added automatic `res.setHeader('Cache-Control', 'private, no-store')` directly inside `guardUser`, `guardStaff`, and `guardManager` (`src/lib/commander/auth.js`), explicitly set it across all owned API handlers and `middleware.ts`, and sanitized every HTTP 500 JSON payload to generic House Title Case messages.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (verifies `Cache-Control: private, no-store` in `middleware.ts` and core auth guards, and zero raw `error.message` leakage in hardened routes).

---

## Class 10 — Open Redirects, Fake Stubs & Leftover Debug Surface Creep

- **Why It Broke:** Unvalidated redirect URLs, unfinished API placeholders, `GET`-triggered Stripe mutations, and leftover debug endpoints remained deployed on production origins.
- **How It Broke:**
  1. `pages/api/debug-redirect.js` remained publicly reachable in production.
  2. `pages/api/manage-subscription.js` passed unvalidated `req.body.returnUrl` to Stripe sessions (open redirect), crashed when `NEXT_PUBLIC_APP_URL` was unset, broke query strings on `?session_id=`, and omitted `.eq('is_active', true)` on staff billing lookups.
  3. `pages/api/home-games/groups/[id]/broadcast.js` accepted protocol-relative `//evil.com` in `link_path`.
  4. `pages/api/setup-stripe-products.js` executed Stripe writes on `GET`, accepted secrets in URL query parameters, and used non-constant-time `!==`.
  5. `pages/api/hands/[handId]/analyze.js` returned a fabricated placeholder `analysis_${handId}_${Date.now()}` without persisting anything or verifying ownership.
- **Permanent Root-Cause Source Fix:**
  - Deleted `pages/api/debug-redirect.js`.
  - Hardened `pages/api/manage-subscription.js` with strict same-origin/allowlisted `sanitizeReturnUrl`, safe `?`/`&` query joining, and `.eq('is_active', true)`.
  - Hardened `pages/api/home-games/groups/[id]/broadcast.js` to reject `//`, backslashes, and CRLF in `link_path`.
  - Hardened `pages/api/setup-stripe-products.js` to require `POST`, header/body secret (never query string), and `crypto.timingSafeEqual`.
  - Replaced the placeholder stub in `pages/api/hands/[handId]/analyze.js` with `guardUser`, real hand participation / venue staff ownership verification, and honest HTTP `501 NOT_CONFIGURED` when AI provider credentials are absent.
- **Permanent Law Guard:** `tests/unit/hardening-security-and-contracts.law.test.js` (asserts zero `pages/api/debug*` routes exist, `setup-stripe-products.js` is POST-only with `timingSafeEqual`, `broadcast.js` rejects `//`, and `manage-subscription.js` validates `returnUrl`).

---

## Class 11 — Writes That Change Nothing Still Count As Activity

- **Why It Broke:** The settings PUT always upserted, wrote an audit entry and sent a venue push, whether or not any value changed. The login-bridge probe's write-path canary signs in as an owner of a real room and saves the value it just read, about three times an hour (Open Claw at :22, plus the GitHub workflow every 30 minutes).
- **How It Broke (found 2026-12-08):** The Felt Society (venue 1996, a real public room) logged 36 owner "settings changed" entries overnight, all `{"room_open": true}` from user agent `node`. Each one also made every screen in that room refetch. Earlier reports read this as the room "being very active setting up". The probe comment said "synthetic probe venue", which was wrong.
- **Permanent Root-Cause Source Fix:** `pages/api/settings.js` compares the save against the stored row (`changedSettingsKeys`, a stable deep compare). When nothing differs it returns the current settings with `unchanged: true`, skips the upsert and the audit entry, and calls `markNoVenueChange(res)`. `src/lib/commander/venuePush.js` sends no broadcast for a response marked that way. Unsure comparisons count as changed, so a real edit is never skipped. Any other route that can receive no-op writes should use the same `markNoVenueChange` hook.
- **Permanent Law Guard:** `tests/unit/noChangeSettingsSave.law.test.js` (an unchanged save writes, logs and pushes nothing; a real change still does all three; the same for extended `tc_config` keys; a marked response sends no push). It fails 3 of 4 on the old code.

---

## Classes 12-22 — Page-By-Page Audit, 2026-12-08

Method, as for every class above: every page was opened in a real browser at 1366px (manager, PIN unlocked) and 390px (floor), each finding traced to its source, fixed there (no patches), then the reason it broke written down and a guard added that fails on the old code. Law test: `tests/unit/pageAudit20261208.law.test.js` unless named otherwise. Changelog: `docs/changelog/2026-12-08-page-audit-fixes.md`.

### Class 12 — Readers Of A Field Nobody Writes (Room Name)
- **Why:** About 40 screens read `staff.venue_name` from the stored staff session, and `useClubBranding` read `json.data.venue_name` from settings. No session mint and no settings response ever carried that field.
- **How:** TVs, the lobby and the waitlist header fell back to the placeholder "Poker Room" in every room.
- **Fix:** `sessionVenueName()` in `src/lib/commander/auth.js`; every `signStaffSession({` site in `pages/api` passes `venue_name` (unsigned, display only; renew stays DB-free per the login-bridge law). `useClubBranding.resolveClubName()` reads `venue_profile.name`, then `commander_venue.name`, and caches `club_name`.
- **Guard:** every mint site carries `venue_name`; `venue_name` is not in the signed claims; `useClubBranding` never reads the nonexistent fields.

### Class 13 — Hand-Joined Table Labels
- **Why:** Five screens each built "Table N · name" themselves; tables named "Table 1" read "Table 1 · Table 1".
- **Fix/Guard:** `tableDisplayName()` in `src/lib/commander/tableLabel.js` drops a name equal to the number; no hand-joined labels remain.

### Class 14 — Dead Counter Columns
- **Why:** `commander_tables.player_count` / `occupied_seats` are never maintained; shift handover and the demand advisor read them as live counts (always 0).
- **Fix:** handover counts occupied rows in `commander_table_seats`; the demand engine uses the game's own counts.
- **Guard:** no `commander_tables` select names either column.

### Class 15 — Audit Rows Without An Actor
- **Why:** `log_audit_event` never fills `actor_name`, so the Activity page showed blank actors.
- **Fix:** migration `20261208170000` (BEFORE INSERT trigger fills it from the staff or profile row, backfills history).
- **Guard:** migration content test; DB trigger makes every future write carry it.

### Class 16 — A Closed Game Keeps Its Table
- **Why:** closing a game and freeing its table were two writes in different routes; when the second was missed the table stayed "in use" forever, and closed games without `closed_at` vanished from hours.
- **Fix:** migration `20261208170100`: AFTER UPDATE trigger releases the table in the same statement; CHECK `commander_games_closed_has_closed_at`.
- **Guard:** the constraint and trigger live in the database; migration content test.

### Class 17 — Three Definitions Of "Players Remaining"
- **Why:** clock, eliminate, register, entries, notify, floor-view and `update_tournament_stats` each listed live entry statuses by hand; some left out `bagged`, so the TV read "Players In 0" with six registered.
- **Fix:** `LIVE_ENTRY_STATUSES` in `src/lib/commander/tournamentEntryStatus.js`; migration `20261208170200` uses the same list.
- **Guard:** the constant equals the migration's lists; no literal list remains in `pages/api`.

### Class 18 — Hours Only From Timed Sessions
- **Why:** table hours and cash players came only from time-billing sessions, so a rake room read 0 hours and 0 players.
- **Fix:** `gamesAsTableIntervals()` in `periodMetrics.js`; desk seatings count as players; used by period metrics, daily analytics and table utilization.
- **Guard:** mocked room with one game and two desk seatings reads 3 table hours and 2 players.

### Class 19 — "Bagged" Meant "Not Seated"
- **Why:** the TD Chips status line labelled every unseated live player "Bagged".
- **Fix:** separate Bagged and Not Seated counts in `pages/commander/td/[tournamentId]/chips.js`.

### Class 20 — Three Wait Estimates For One List
- **Why:** the player page used the room's measured pace, the TV a fixed 12 minutes a player, the desk an AI figure with a 12-minute fallback; one list read ~15, ~36 and ~41 minutes.
- **Fix:** `withLiveWaits()` in `src/lib/commander/waitEstimate.js` stamps `live_wait_minutes` on every waiting row of the list API with the same rule as the player page; TV and desk read it (`groupWaitMinutes`).
- **Guard:** no screen multiplies a waiting count by a fixed figure; the list API stamps live waits.

### Class 21 — Staff Docs Behind A Manager PIN; PIN Gate Swallowing Its Answer
- **Why:** `ROLE_ROUTE_ACCESS` never listed `/commander/docs` or `/commander/downloads` for any non-manager role, so the Staff Guide asked floor staff for a manager PIN. The gate threw on every non-2xx verify-pin answer, so a rate limit read "Verification Failed", and its fallback rendered the `{ code, message }` error object.
- **Fix (upstream first, commander-shared #114, then synced):** Docs for every role, Downloads for dualrate and floor; `pinGateOutcome()` in `lib/commander/pinGateResponse.js` decides granted / wrong PIN / throttled / fault.
- **Guard:** `commander-shared/tests/roleAccessDocs.test.mjs`.

### Class 22 — Em Dashes In Product Copy
- **Why:** owner rule, but nothing checked it; 109 had entered toasts, banners, tickers and titles.
- **Fix:** replaced in `pages/commander`, `src/components/commander` and the staff translation table.
- **Guard:** the law test scans both trees (comments excluded) and `staff-es.json`.
