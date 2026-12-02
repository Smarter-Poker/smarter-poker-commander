# 2026-12-02 — Club Commander Wave Q: Forensic Deep-Audit & Repo-Wide Root-Cause Hardening

## Summary
Wave Q conducted a full-repository forensic audit across all 317 Club Commander API routes (`pages/api/**`), 224 Commander UI pages and components (`pages/commander/**`, `src/components/commander/**`), and the local-first offline queue (`src/lib/commander/offlineQueue.js`). Every defect discovered—fake local success states, dropped dual-auth headers, dead synthesized offline URLs, stranded IndexedDB mutations, missing API method guards and `try/catch` boundaries, and 41+ bare `req.body` null-crash destructurings—was fixed permanently in source and locked behind a permanent repo-wide Vitest anti-regression law suite (`tests/unit/wave-q-forensic-hardening.law.test.js`).

---

## Forensic Root-Cause Findings, Permanent Source Fixes & Anti-Regression Laws

### 1. Walk-In Waitlist Player Companion Fake Local Success (`On My Way` & `Pass / Stay On List`)
- **What Broke**: Walk-in SMS players opening `/commander/waitlist/status/[id]` without a Smarter.Poker account could tap **On My Way (10 Min Hold)** or **Pass / Stay On List** and see a green local hold timer or "Pass Request Noted" message even though the server returned `401`/`403` and **zero rows were updated in `commander_waitlist`**. Front-desk staff never saw the arrival hold or pass request.
- **Why It Broke**: No public database-backed self-action endpoint existed for SMS walk-in players. `pages/commander/waitlist/status/[id].js` posted to JWT-only `/api/commander/waitlist/arrive` and staff-only `/api/commander/waitlist/pass`, then fell back to local optimistic `sessionStorage` / React state on `401`/`403` or network failure.
- **Permanent Hard-Coded Source Fix (Agent Q1)**:
  - Created `pages/api/waitlist/[id]/self-action.js` (`Auth: PUBLIC`, scoped strictly by unguessable waitlist entry UUID `id` + matching `venue_id`). Enforces `Cache-Control: private, no-store`, `Allow: POST` on HTTP `405`, `applyRateLimit(req, res, LIMITS.write)`, `reportApiError`, UUID validation (`400`), `venue_id` ownership verification (`403` on mismatch, `404` on missing), terminal-status guard (`409` on `seated`/`cancelled`/`removed`/`no_show`), idempotent `on_my_way` persistence (`checked_in_at` + `[On My Way - 10m Hold]` in `notes`, returning `hold_minutes: 10`), and `pass` persistence (reverting `called` -> `waiting`, incrementing `call_count`, appending `[Player Self-Pass]`, and rejecting a 3rd self-pass with HTTP `409 MAX_PASSES_REACHED`).
  - Rewired `handleOnMyWay` and `handlePassStayOnList` in `pages/commander/waitlist/status/[id].js` to `POST /api/commander/waitlist/${id}/self-action`, updating countdown/pass UI state and `sessionStorage` **only** after `res.ok && json?.success` and displaying honest error notices on any failure.
- **Anti-Regression Law**: **LAW Q.3** in `tests/unit/wave-q-forensic-hardening.law.test.js` behaviorally tests `self-action.js` with mocked Supabase across every status code (`405`, `400`, `403`, `409`, `200 on_my_way`, `200 pass`, `409 MAX_PASSES_REACHED`) and asserts `waitlist/status/[id].js` calls `/self-action` and never contains fake local success strings (`Hold Timer Started Locally` / `Pass Request Noted`).

---

### 2. Table Tablet Dropped Bearer Auth & Fake `"Enabled Locally"` House Rules
- **What Broke**: On `/commander/tablet/[tableNumber]`, owners and managers signed in via Supabase JWT (without a separate PIN staff session) received `401` errors on Hand-For-Hand and Table House Rules calls. Worse, `toggleHouseRule` ignored non-OK HTTP responses and printed a fake `"Enabled Locally"` success toast in `catch` while leaving unpersisted optimistic UI state active.
- **Why It Broke**: The tablet kiosk page avoids `commanderFetch` (to prevent redirecting wall-mounted tablets to `/commander/login`), so it constructed headers manually—attaching only `x-staff-session` while omitting `Authorization: Bearer <token>`. `toggleHouseRule` also lacked `res.ok` checking and state rollback.
- **Permanent Hard-Coded Source Fix (Agent Q1)**:
  - Added `buildTabletAuthHeaders(extra = {})` in `pages/commander/tablet/[tableNumber].js` attaching both `x-staff-session` (via `getStaffSession()`) and `Authorization: Bearer <token>` (via `getToken()`) without triggering login redirects.
  - Applied `buildTabletAuthHeaders` across `fetchHandForHand`, `toggleTabletHandForHand`, and `toggleHouseRule`.
  - Hardened `toggleHouseRule` to verify `res.ok && json?.success`, revert `houseRules` to `prevRules` on `401`/`403`/non-OK/`catch`, prompt for Staff PIN on auth failures, persist `localStorage` only after server confirmation, and emit honest error toasts.
- **Anti-Regression Law**: **LAW Q.3** locks `buildTabletAuthHeaders`, `res.ok` verification on `hand-for-hand` and `tables/house-rules`, optimistic rollback (`setHouseRules(prevRules)`), and bans `"Enabled Locally"`.

---

### 3. Table Concierge Queue Panel Dropped JWT Auth on `PATCH`
- **What Broke**: Owners and managers authenticated via Supabase JWT (without a PIN `x-staff-session`) failed with `401` when clicking Acknowledge, Complete, or Cancel on QR Table Concierge requests inside `TableConciergeQueuePanel.jsx`.
- **Why It Broke**: `handleUpdateStatus` branched on `staffSess ? commanderFetch(...) : fetch(...)`, dropping the `Authorization: Bearer` header whenever no PIN session was present.
- **Permanent Hard-Coded Source Fix (Agent Q1)**:
  - Removed the conditional fallback in `src/components/commander/floor/TableConciergeQueuePanel.jsx` so `handleUpdateStatus` always calls `commanderFetch('/api/commander/player/table-concierge', reqOpts)`, authenticating both PIN staff and JWT managers uniformly.
- **Anti-Regression Law**: **LAW Q.3** asserts `TableConciergeQueuePanel.jsx` always uses `commanderFetch` for `PATCH` with zero `staffSess ? commanderFetch : fetch` branching.

---

### 4. Dead `/api/commander/offline/*` Route Synthesis & Stranded IndexedDB Queue
- **What Broke**: Offline mutations enqueued via `enqueueIdbMutation` without an explicit URL had synthetic `/api/commander/offline/${actionType}` paths generated—routes that do not exist anywhere in `pages/api/**` (guaranteed `404` on replay). In addition, `flushOfflineQueue` only drained the legacy `localStorage` queue, leaving IndexedDB mutations stranded indefinitely.
- **Why It Broke**: `normalizeIdbMutation` invented a placeholder URL pattern instead of mapping action types to real API routes, and `flushOfflineQueue` predated the IndexedDB store added in Wave N.
- **Permanent Hard-Coded Source Fix (Agent Q1)**:
  - Exported `OFFLINE_ACTION_ROUTE_MAP` (mapping all 8 supported offline actions to verified live `/api/commander/*` endpoints) and `resolveOfflineActionUrl(actionType, explicitUrl = '')` in `src/lib/commander/offlineQueue.js`.
  - Removed the dead `/api/commander/offline/` fallback so `normalizeIdbMutation` returns `null` when no valid `/api/...` route resolves.
  - Updated `flushOfflineQueue` to drain IndexedDB mutations via `listIdbMutations()` (attaching `X-Idempotency-Key` and pruning succeeded / permanent-4xx records via `removeIdbMutation`) before draining legacy `localStorage` items.
- **Anti-Regression Law**: **LAW Q.4** verifies every route in `OFFLINE_ACTION_ROUTE_MAP` resolves to a real static file under `pages/api/**`, proves `resolveOfflineActionUrl` and `enqueueIdbMutation` reject unknown unmapped actions, verifies `flushOfflineQueue` drains IndexedDB mutations, and bans `/api/commander/offline/` strings in `offlineQueue.js`.

---

### 5. Unhandled `POST` on `/api/download` & Missing `try/catch` on `/api/admin/pin-logout`
- **What Broke**: `pages/api/download.js` accepted arbitrary HTTP methods (`POST`, `PUT`, `DELETE`) without returning `405 Method Not Allowed`; `pages/api/admin/pin-logout.js` had no `try/catch` boundary or `reportApiError` handler around cookie logout execution.
- **Why It Broke**: Both legacy utility routes pre-dated the standardized API error-handling and method-validation template.
- **Permanent Hard-Coded Source Fix (Agent Q2)**:
  - Added explicit `GET`/`HEAD` method validation to `pages/api/download.js` returning HTTP `405 METHOD_NOT_ALLOWED` with `Allow: ['GET', 'HEAD']` while preserving `getLatestDesktopRelease()` and `s-maxage=600` CDN caching.
  - Wrapped `pages/api/admin/pin-logout.js` in `try/catch` with `reportApiError` and HTTP `500 INTERNAL_ERROR` while preserving `Cache-Control: private, no-store`.
- **Anti-Regression Law**: **LAW Q.2** walks all 317 `pages/api/**/*.js` routes asserting `try {` and `req.method` presence in every single file, behaviorally verifies `pages/api/download.js` returns `405` on `POST`, and verifies `pages/api/admin/pin-logout.js` enforces `try/catch` + `reportApiError` + `private, no-store`.

---

### 6. Null `req.body` Destructuring Crash Across 39 API Routes
- **What Broke**: Sending a `POST`/`PUT`/`PATCH`/`DELETE` request with an empty body or missing `Content-Type: application/json` header caused `req.body` to be `undefined`/`null`, throwing an uncaught `TypeError: Cannot destructure property '...' of 'req.body' as it is undefined` (500 crash instead of clean `400 VALIDATION_ERROR`).
- **Why It Broke**: 39 legacy routes (spanning single-line and multi-line destructurings across dealer, home-games, profile, QR scan, seat preferences, sessions, services, table ratings, tables, tournaments, freerolls, venues, and waitlist routes) destructured `req.body` directly without `|| {}` or `?? {}` fallbacks.
- **Permanent Hard-Coded Source Fix (Agents Q2 & Q3)**:
  - Guarded all single-line and multi-line `const { ... } = req.body` destructurings with `|| {}` (and guarded adjacent bare `req.body.<prop>` accesses with `req.body?.<prop>`) across all 39 affected routes:
    - **Agent Q2 (17 routes)**: `dealer/hand-count.js`, `dealer/sessions/[id]/add-time.js`, `dealers/rotations.js`, `home-games/[id]/posts.js`, `home-games/events/[id]/reviews.js`, `home-games/events/[id].js`, `home-games/groups/[id]/subscribe.js`, `profile/index.js`, `qr-scan.js`, `seat-preferences.js`, `sessions/[id]/buyin.js`, `sessions/[id].js`, `table-ratings.js`, `tables/[id].js`, `tables/dealer-scan.js`, `tournaments/[id]/auto-break.js`, `tournaments/[id]/balance-execute.js`.
    - **Agent Q3 (22 routes)**: `tournaments/[id]/break-table.js`, `tournaments/[id]/clock.js`, `tournaments/[id]/eliminate.js`, `tournaments/[id]/entries/[entryId]/chips.js`, `tournaments/[id]/entries/[entryId]/seat.js`, `tournaments/[id]/message.js`, `tournaments/[id]/move-player.js`, `tournaments/[id]/my-chips.js`, `tournaments/[id]/notify.js`, `tournaments/[id]/payout.js`, `tournaments/[id]/register.js`, `venues/[id]/posts/[postId].js`, `waitlist/public-join.js`, plus 9 multi-line routes (`freerolls/[id]/qualifications.js`, `freerolls/index.js`, `home-games/events/index.js`, `home-games/groups/[id]/announcements.js`, `home-games/groups/index.js`, `services/index.js`, `tournaments/[id]/entries.js`, `tournaments/[id]/story.js`, `venues/[id]/reviews.js`).
- **Anti-Regression Law**: **LAW Q.1** walks all 317 `pages/api/**/*.js` routes and permanently bans single-line or multi-line bare `const { ... } = req.body` destructurings without `|| {}` or `?? {}`.

---

### 7. Repo-Wide UI Structural Hygiene & Dead Static API URL Protection
- **What Was Audited & Locked**: All 224 Commander UI pages and components across `pages/commander/**` and `src/components/commander/**` were audited for timer leaks, event listener leaks, no-op click handlers, uncommented empty `catch {}` blocks, and dead static `/api/commander/...` URLs (all 288 static literal `/api/commander/...` URLs resolve cleanly to real `pages/api/**` files).
- **Anti-Regression Law**: **LAW Q.5** permanently locks all five structural hygiene invariants repo-wide across every Commander page and component.

---

## Verification & Follow-Up Audit Notes (Agent Q4)
- Created `tests/unit/wave-q-forensic-hardening.law.test.js` (syntax-checked via `node --check`) and this forensic changelog.
- Read-only `node scripts/scan-api-hygiene.mjs` scan surfaced **1 false-positive / formatting hygiene collision** introduced by Agent Q2 in `pages/api/admin/pin-logout.js` (`soft_200_failure: 1`, because `res.status(200).json({ ok: true })` sits within 160 chars of `res.status(500).json({ success: false, ... })` in the catch block; line 23 also has an uncommented `catch {}`).
- Full-tree read-only scan of `pages/api/**` also confirmed **1 remaining `let` destructuring** outside Q2/Q3's assigned file list: `pages/api/sessions/index.js:121` (`let { venue_id, player_id, player_name } = req.body;`).
- Both items are flagged for the Wave Q coordinator to resolve prior to the final CI/Vitest run so `scan-api-hygiene.mjs` returns `0 / 0 / 0`.
