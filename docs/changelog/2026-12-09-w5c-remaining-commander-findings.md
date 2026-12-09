# Security wave 5: the remaining Commander findings (2026-12-09)

Branch `security/w5c-remaining-commander-findings-2026-12-09`, fixer W5C, from
`origin/main` b11e79d. It closes items 1, 3, 5 and 6 of "Open, not fixed" in
`2026-12-08-wave-2-remaining-routes.md`, the bounds on vault markers, the
vendored anon fallback listed there as upstream debt, and the notification
unread family.

Every fix has a handler test that runs the real route over the in-memory
database (`tests/unit/helpers/w2cHarness.js`). Each test file takes an env
variable naming a copy of the `origin/main` file, so the restricted cases were
run against the code before the fix and seen to fail.

## 1. Clock chip board (`GET /api/tournaments/[id]/clock?include=chips`)

**Cause.** The public clock gave every caller each entrant's full name with
table, seat and stack; the entries list and chip history give a stranger the
"First L." alias.

**Fix.** Full names only for a staff session or paired floor device
(`resolveFloorCaller`) of the tournament's own room; everyone else, including
another room's staff and a credential that does not verify, gets
`publicAlias`. The stream overlay now fetches the clock with `commanderFetch`,
so a signed-in production box keeps full names.

**What a room will notice.** The unauthenticated wall TV fallback, an overlay
with no session and the World Hub clock page show "First L.", as the entries
list on the same screens already did. Payouts and chip counts are unchanged.

**Test.** `w5c-clock-chip-names.test.js` (6; 3 failed before).

## 2 and 5. Cashier writes (`POST /api/cashier`)

**Cause.** No idempotency key: a double tap, network retry or offline-queue
replay recorded two buy-ins. `session_id` was stored as sent.

**Fix.** A client key is required (`X-Idempotency-Key`, which `resilientWrite`
and the offline queue already send, or `idempotency_key` in the body; 8 to 200
characters of `[A-Za-z0-9_.:-]`). It is stored as `cashier:<room>:<key>` in
`commander_cash_transactions.idempotency_key`, whose partial unique index
already exists (World Hub migration `20260728180053_commander_money_idempotency_keys`),
so the database refuses the second row atomically. A repeat with the same
transaction returns the original row (200, `replayed: true`); the same key for
a different transaction is 409. No money rule changed. `session_id` must be a
UUID naming a `commander_table_sessions` row of the room (the table
`session-totals` reads it against); a lookup error is 503.

The cashier page's direct writes (cage operations, time and membership
records) now send a fresh key per operation, and the void audit row a
deterministic `void_audit_<tx id>` key, so one void writes one audit row.

**What a room will notice.** Nothing on current pages. A tab still running the
previous bundle gets "Idempotency Key Is Required" on a cage operation until
it reloads. No page sends `session_id` today.

**Tests.** `w5c-cashier-idempotency-and-session.test.js` (9; 7 failed before;
one of those, "two different buy-ins", failed only because the harness's
unique-index emulation treats two missing keys as equal, not a behaviour).
`wave2-cashier.test.js` chip-fill case now sends a key.

## 3. Vault markers (`POST /api/cashier/vault-markers`)

**Cause.** Marker amount and credit limit of any size; drop figures of any
size; the ledger was cut to its newest 500 entries, so the 501st marker erased
the oldest one, paid or not.

**Fix.** A marker may not exceed 1,000,000 (the cashier per-transaction
ceiling); the credit limit and every drop figure must be finite, non-negative
and within the existing room maximum (50,000,000); a room with 500 open
markers is refused (409 `OPEN_MARKER_LIMIT`); trimming only ever drops settled
markers.

**Test.** `w5c-vault-marker-bounds.test.js` (7; 5 failed before).

## 4. Shift handoff (`/api/shift-handoff`)

**Cause.** POST stored any `incoming_staff_id`; PATCH without a PIN recorded
the id and name the request sent.

**Fix.** The incoming id must be an active staff row of the handoff's room
(name from the row; lookup error 503). Without a PIN the acknowledger is the
session's own staff member; naming someone else needs their PIN (403
`PIN_REQUIRED`). The page already acknowledges with a PIN and picks the
incoming person from the room roster, so it is unaffected.

**Test.** `w5c-shift-handoff-incoming-staff.test.js` (7; 5 failed before).

## 6. Vendored anon fallback

**Cause.** `vendor/commander-shared/src/lib/` still had
`SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY` in
`supabaseServerClient.js`, `commander/audit.js`, `commander/tournamentAutoBreak.js`,
`home-games/rpcBridge.js` and `commander/auth.js`. The first four are live
through `src/lib` shims; the vendored `commander/auth.js` is imported by
nothing in this app (`src/lib/commander/auth.js` is local).
`commander/errorMonitoring.js` uses the service key alone, with no anon
fallback.

**Fix, without touching vendor/.** The four shims refuse before the vendored
code can build an anon client: `createClient` with no key and `bridgeRequest`
throw `ServiceRoleKeyMissingError`; `logAudit`/`logAction` return null and
`checkAndExecuteAutoBreak` returns null, each module's own failure contract.
Named keys and `getUserScopedClient` (the caller's token, so `auth.uid()`
resolves) are unchanged. The divergence ratchet is untouched.

**Upstream.** `docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch`
removes the fallback in all five files of `Smarter-Poker/commander-shared`
(`git apply --check` passes against the vendored copy). Once it merges
upstream, sync with `scripts/sync-vendor-from-upstream.sh` and drop the five
names from `KNOWN_VENDOR_DEBT` in `w2c-no-anon-fallback.law.test.js`.

**Test.** `w5c-vendor-anon-fallback-closed.test.js` (6; 4 failed with the old
plain re-exports, `W5C_PREFIX=1`).

## 7. Notification unread family

**Cause.** The room view of `/api/notifications/my` counted as unread every
room row addressed to one player or account (waitlist calls, dealer booking
requests, composer messages); `mark-all-read` cleared those people's unread
badges; staff could mark a player's message read via `/api/notifications/[id]`.
Room scoping itself (`venue_id` from the session) was already correct.

**Fix.** The room's unread count, unread filter and mark-all-read cover only
room-addressed rows (`player_id` null); only the addressee marks a
person-addressed row read. The room still lists and may retract (DELETE) what
it sent. A failed count query is an error, not zero. The notifications page
no longer offers mark-read on person-addressed rows in the room view.

**Tests.** `w5c-notification-unread-scope.test.js` (9; 4 failed before).
`wave4-comms-streaming.test.js`: the "owner marks venue notification read" case
used a row addressed to another player; it now uses a room-addressed row.

## 8. Notification read_at (follow-up)

`PATCH /api/notifications/[id]` stored the caller's `read_at` as sent. The
server now sets it: now() to mark read, null to mark unread (`read: false` or
an explicit `read_at: null`). Addressee-only rule unchanged. Two more cases in
`w5c-notification-unread-scope.test.js` (both failed on the 471b68e code).

## Verified

`npm test` (lint:undef, 176 vitest files / 1,978 tests, test:auth,
test:security-floor): all pass. Not run: `next build` (container rule),
`scripts/check-vendor-upstream-sync.mjs` (vendor/ not touched; it needs an
upstream clone). Nothing was sent to production.

## Left

- Upstream PR for the patch above (needs push access to commander-shared).
- A marker's credit limit still comes from the request (now bounded); a stored
  per-member limit needs a column and a product rule (wave 2 open item 2).
- A cashier may void their own transaction (wave 2 open item 4, product rule).
