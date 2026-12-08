# Wave 2: the remaining routes (2026-12-08)

Branch `security/w2c-remaining-routes-2026-12-08`, fixer W2C. It finishes the
items the two earlier security merges of the day left open (#274 room ownership
and staff auth, #276 floor device credential) and continues the route audit
that the private review had only classified by pattern. Source and tests only:
no migration, nothing applied to production, nothing pushed.

Every restricted case below was run against the route as it stood on
`origin/main` and failed there, then passed on this branch. All tests are
handler tests over an in-memory database with the real `auth.js`. Nothing was
run against a real database, a browser, a tablet or production.

## Part A: the open items

### 1. Creating a staff member could grant any permission

**Cause.** `POST /api/staff` stored the request's `permissions` object on the new
row. A manager could create a member holding `manage_billing` (or `all`) with a
PIN the manager chose, then sign in as that member.

**Fix.** `pages/api/staff/index.js` applies `permissionChangeRefusal`, the rule
`PATCH /api/staff/[id]` already uses, to the new row (it starts with no
overrides, so every override that is on is a grant). An owner may grant
anything; nobody else may grant what they lack, `manage_billing`, `all` or an
unknown key. Role defaults the staff page resends are not grants.

**Callers traced.** `pages/commander/staff.js` (the only caller).
**Test.** `tests/unit/w2c-staff-create-permissions.test.js` (9 cases; 4 failed before).

### 2. Checking a player out freed their seats in every room

**Cause.** `POST /api/sessions/[id]/checkout` emptied every occupied
`commander_seats` row with the player's id. That table has no room column.

**Fix.** Only seats of the session room's own games are read and emptied. If the
room's games cannot be read, no seat is touched.

**Test.** `tests/unit/w2c-checkout-seat-scope.test.js` (3 cases; 2 failed before).

### 3. Display heartbeat and content trusted a guessable device id

**Cause.** A table tablet's device id is `tablet-<room>-table-<n>`. Both
heartbeat routes accepted it from anyone, and `displays/[deviceId]/content`
served a room's screens to anyone who built the id.

**Fix.**

- `displays/heartbeat` and `displays/[deviceId]/heartbeat`: a staff session or a
  floor device credential is required and the room is the caller's. A table
  tablet reports only its own table. A refused credential is answered as
  refused, never served as a stranger.
- `displays/[deviceId]/content`: same-room staff or device gets the full
  payload; another room's staff or device is refused; a caller with neither
  gets the public lobby view only (names were already "First L."; row ids,
  account ids and photos are now removed) and only for a listed room. A failed
  listing lookup refuses.
- New `src/lib/commander/listedVenue.js` (`readVenueListing`).

**Callers traced.** The TV display pages send the heartbeat through
`src/hooks/useDisplayHeartbeat.js`, which used a plain `fetch` with no session.
It now uses `commanderFetch`, like the config poll in the same hook. That file
is outside `pages/api` and `src/lib/commander`, so it is its own commit
(`15ac01f`). Without it a TV stops showing as online in the Display Hub.
`displays/[deviceId]/content` and `displays/[deviceId]/heartbeat` have no
caller in this repository or in the World Hub.

**What a room will notice.** A TV opened in a browser that is not signed in to
Commander no longer reports itself online.

**Test.** `tests/unit/w2c-display-credential.test.js` (15 cases; 14 failed before).

### 4. Two public reads wrote to the room's waiting list

**Cause.** `GET /api/waitlist/venue/[venueId]` (public) and
`GET /api/waitlist/[id]` (anyone with an entry id) ran the arrival-hold sweep,
which rewrites every overdue entry of the room.

**Fix.** The stored rows are changed only when the reader is the room's own
staff session, its paired device, or (for one entry) that entry's signed-in
holder. Every other reader gets the same answer computed without a write
(`isRemoteHoldOverdue` in `remoteHold.js`): an overdue hold is left out of the
public list and shown as passed on the status page. The desk's own list read
still stores the expiry, as before.

**Callers traced.** World Hub venue pages (public list), the status page, the
desk (`waitlist/index.js`, already staff-only).
**Test.** `tests/unit/w2c-waitlist-read-is-readonly.test.js` (8 cases; 4 failed before).

### 5. Six routes checked a staff PIN with no failure count

**Cause.** `cashier/fills` (co-sign), `cashier/vault-markers` (sign-off),
`time-clock` (punch), `kiosk/buy-time` (approval), `close-day` (owner PIN, two
places) and `shift-handoff` (counter-sign) called the PIN check behind a staff
session with no durable failure count. A signed-in cashier or dealer could walk
all 10,000 PINs to find a manager's or owner's. The time clock's own limiter
failed open.

**Fix.** The budget `verify-pin` introduced is extracted to
`src/lib/commander/pinGuessBudget.js` (`openPinGate`); `verify-pin` imports it
unchanged. Each of the six routes opens the gate before checking and counts a
failure after: more than 8 failures in 10 minutes locks that staff session's
PIN prompts for 10 minutes, more than 60 in a day for 12 hours, shared across
every PIN prompt including verify-pin's. A valid PIN that belongs to somebody
who may not approve counts as a failure. A budget that cannot be read, or a
failure that cannot be counted, is 503. The room in every one of these routes
was already bound to the session (`denyCrossVenue`); that was verified, not
changed.

**What a room will notice.** After nine wrong PINs in ten minutes on one
signed-in terminal, its PIN prompts (time clock included) refuse for ten
minutes. QR punches still work.

**Test.** `tests/unit/w2c-pin-guess-budget.test.js` (20 cases; 12 failed before).

### 6. The service-role key no longer falls back to the anon key

**Cause.** 334 routes built their client with
`SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`. Two more
(`usage.js`, `readiness.js`) handed the shared client a bare key, and that
client substitutes the anon key itself.

**Fix.** All 336 call `requireServiceRoleKey('<route>')` at call time (never at
import). `sync-tournament-to-club.js` checks the service key alone.

**The no-secrets CI steps.** Read `ci.yml`, `scripts/probe-login-bridge.mjs`,
`src/lib/probe/loginBridgeProbe.mjs` (local mode) and
`scripts/check-api-resilience.mjs`. The resilience check replaces every `/api`
answer in the browser, so it reaches no route. The local probe calls
`sso-exchange` (format check before any client), `check-subscription`,
`settings`, `staff-session/verify`, `staff-session/renew` and
`admin/pin-verify`, each of which answers 401 before building a client, and
`health`, which never used the fallback. None of them changes. Not run here:
the build and `next start` themselves (the container rules forbid a build).

**No route was switched to the anon key.** Every public route already ran as
the service role in production; moving one to the anon key would change what it
can read under row-level security, which cannot be checked from here.

**Law test.** `tests/unit/w2c-no-anon-fallback.law.test.js`: a source scan of
`pages/api` and `src/lib`, and an execution sweep that imports every route and
calls it (guards and limiters waved through) with the service key absent. It
fails if any route module throws at import, or builds a client with the anon
key or with no key. Three files build an anon client on purpose, to verify a
caller's own token, and are named in the test.

**Unit tests.** Handler tests mock the client, but the key now has to exist, so
`vitest.config.js` loads `tests/setup/serviceRoleKey.js`, which names one.
Without it 181 existing tests fail for that reason alone.

**Upstream (vendor, not edited).** The same fallback remains in
`vendor/commander-shared/src/lib/`: `supabaseServerClient.js:85`,
`commander/audit.js:14`, `commander/auth.js:16`,
`commander/tournamentAutoBreak.js:22`, `home-games/rpcBridge.js:36`, and
`commander/errorMonitoring.js:31` builds a client with whatever key is there.
They must be fixed in `Smarter-Poker/commander-shared`. The law test lists them
as known debt and fails on a new one.

### 7. A staff session now ends with the sign-in that minted it (F2.8)

**Cause.** A staff session derived from a platform sign-in was checked for
signature, age and staff row, never against the platform session. A copied
`commander_staff` value kept working up to a day after sign-out, password
change or force-logout.

**Fix (`src/lib/commander/auth.js`).**

- The issuers (`check-subscription`, `my-commander-accounts`,
  `staff-session/renew`) put the Supabase `session_id` of the verified token in
  the signed payload as `sid`.
- The canonical string includes `sid` only when present, so a session without
  it signs and verifies exactly as before. Sessions already in circulation stay
  valid to their own expiry, and PIN sessions are untouched. `sid` cannot be
  added to, removed from or swapped in a signed session.
- `verifyStaffSession` asks `public.fn_ca_player_session_live(p_user_id,
  p_session_id)` for a bound session: not live is 401 `SESSION_EXPIRED`,
  "could not tell" is 503 `SESSION_CHECK_UNAVAILABLE`. A live answer is
  remembered for 30 seconds per session in the server instance.
- Renewal binds the renewed session to the platform session that asked.

**Law 3.4.** A 401 from a dead platform session is the case the law reserves
for a real sign-in. While the platform session lives, `commanderFetch`'s silent
re-mint works as before and the new token carries the new `sid` (tested).

**The function.** It is the one the World Hub API asks on every request
(`src/lib/serverAuth.js`) and the Club Arena engine asks per socket, with the
same parameter names and the service role. It was added to
`scripts/ci/commander-schema-manifest.json` from those callers and the Club
Arena migrations that reference `fn_ca_player_session_live(uuid,uuid)`. It was
not read from the live database.

**Limit that matters.** Today that function answers "live" unless the account
has a revocation row (admin force-logout, single-device claim): review finding
F2.6. So force-logout now ends Commander staff sessions, but an ordinary
sign-out or password change will only do so once the database lane makes the
function ask `auth.sessions` unconditionally. No further Commander change is
needed when that lands.

**Tests.** `tests/unit/w2c-staff-session-ends-with-sign-in.test.js` (9 cases; 8
failed before). `tests/unit/loginBridge.law.test.js` pinned
`renewOwnerSession(session, payload.sub)`; it now pins the three-argument call.

**Left.** Renewal re-stamps `session_ts`, so the stated 48 hour renew bound is
not a bound; with the binding this matters less, and it was not changed. A
session issued before this ships is unbound until it expires or is renewed.

## Part B: route audit

### Fixed on the way

| Finding | Route | Fix | Test |
|---|---|---|---|
| Public venue routes returned `select('*')` of `poker_venues`: owner account id (`claimed_by`), primary contact id, retirement notes, scraper state, internal settings. The detail route returned whole game rows (dealer staff id, settings). | `GET /api/venues`, `GET /api/venues/[id]` | Allowlisted projection, `src/lib/commander/publicVenue.js`. Every field the World Hub directory pages read is kept. | `w2c-public-venue-projection.test.js` (5; 2 failed before) |
| The drop tolerance and the marker sign-off threshold came from the request, so a cashier could skip the manager PIN. | `POST /api/cashier/vault-markers` | The room's configured tolerance (Settings, Dual Approval) and the platform marker threshold are ceilings; a request may only lower them. | `w2c-cage-signoff-thresholds.test.js` (6; 3 failed before) |
| A participant who is not the host received every other player's whole escrow row. | `GET /api/escrow` | Own rows in full; others reduced to who paid how much. Host unchanged. | `w2c-escrow-list-scope.test.js` (4; 1 failed before) |
| Anyone with a waitlist entry id could register push endpoints, each call rewriting the room's settings document, until the floor's own alert subscriptions fell off the 500 entry list. | `POST/DELETE /api/notifications/push-subscribe` (scope `waitlist`) | Requires the holder's link capability (`k`) or a sign-in as the entry's account; 3 devices per entry; floor-staff subscriptions are never dropped for players. `webPushClient.js` sends `k` from the status link. | `w2c-push-subscribe-proof.test.js` (6; 3 failed before) |
| A paid text to any number for an anonymous caller, limited only in one instance's memory. | `POST /api/commander/verify-sms` (`send`) | Per number (3 in 10 minutes) and per address (10 an hour) counted in the database; an unreadable limiter refuses. | `w2c-sms-send-limits.test.js` (5; 3 failed before) |

**What a room will notice.** In the cage drawer, typing a larger drop tolerance
than the room's setting no longer avoids the manager PIN: the server asks for
it. A player who opens the waitlist status page from a link with no `k` and is
not signed in gets on-page alerts instead of push.

### Families read, and the verdict

`guard` is the function called; `room` is where the room id comes from.

- **cashier.js, cashier/** (8 files read).** guard: `guardStaff` plus
  `denyUnlessRole` (cashier role sets). room: request value checked with
  `denyCrossVenue` against the session, or the row's own (`receipt.js:71,118`,
  `session-totals.js:61,94`, `cashier.js:231,335,491`). Amounts: finite, not
  negative, capped, above zero for money types (`cashier.js` POST). Void: cage
  roles, one conditional update (`voided_at is null`), refused on a closed day,
  audited. Verdict: room binding good. Findings fixed: the two thresholds above.
  Open: see below.
- **reports/** (12), exports/** (4).** guard: `guardManager`
  (`anomaly-radar`, `tax-packet`: `guardStaff` plus role sets). room: query
  value checked with `denyCrossVenue`, or the session's
  (`exports/regulatory-packet.js:55`). Verdict: good.
- **tournaments/** (49 files).** 45 use `denyCrossVenue`/`isSameVenue` or a
  user guard; the other four bind by hand and correctly (`copy-day.js:72`,
  `index.js:322`, `leaderboards.js:78-113`, `[id]/tables.js:134-141`). Public
  GETs read: `[id].js` (allowlisted columns, aliases), `index.js`,
  `[id]/entries.js` (aliases for non-staff), `[id]/clock.js` (see open items).
  Verdict: room binding good.
- **notifications/** (8).** `send`, `eod-digest`, `test-push`: staff plus
  `denyCrossVenue`. `my`, `mark-all-read`, `[id]`: the session's room or the
  caller's own account. `subscribe`: the caller's own account. Verdict: good
  after the push-subscribe fix.
- **settings.js, settings/** (3).** Every read and write uses
  `staff.venue_id`; the logo upload path is `<room>/logo-...` with a fixed type
  list. Verdict: good.
- **time-clock.js.** guard `guardStaff`; request room checked with
  `denyCrossVenue`. Verdict: good after item 5.
- **escrow/** (5).** Identity from the token; amounts from the stored row;
  conditional updates on status. Verdict: good after the list fix.
- **hands/** (4).** Participant or same-room staff check before any hand is
  returned (`[handId]/index.js:95-119`, `game/[gameId].js:83-102`). Verdict: good.
- **members/** (10), memberships, comps (sampled).** `guardStaff`, room from the
  session or checked against it. Verdict: good on what was read; `members/[id].js`
  body beyond the guard was not read line by line.
- **Dynamic staff routes without the helper (12).** Each binds by hand to the
  session's room; none could be shown to fail, so none was changed.
- **Routes guarded only on writes (67 import `guardWriteStaff`).** Only nine
  serve a GET without a staff guard. Read: `tournaments/[id]`, `tournaments/index`,
  `tournaments/[id]/entries`, `tournaments/[id]/clock`, `waitlist/[id]`,
  `comps/balances`, `comps/transactions`, `freerolls/[id]/qualifications`
  (guards only), `table-ratings` (guards only). Each answers a stranger with a
  reduced or own-account view except the clock chip list, below.
- **Routes with no guard (23).** Webhooks and internal routes are signed.
  `leads` and `onboarding/request` insert a lead under an in-memory limit.
  The public feeds (`games/live`, `leaderboards/active`, `leagues/active`,
  `promotions/active`, `public/embed-feed`, `public/venue-live-snapshot`,
  `ai/wait-time/[venueId]`) select named columns and no player identity beyond
  "First L.". Verdict: good after the venues fix.

### Open, not fixed

1. **Tournament clock chip list gives full names to anyone**
   (`pages/api/tournaments/[id]/clock.js:548-563`, `?include=chips`): full
   `player_name`, table, seat and stack for every entrant, while the two sibling
   public routes give aliases. The in-room clock TV
   (`pages/commander/tournaments/[id]/clock-display.js:469`), the stream overlay
   and the World Hub clock page all read it with no session, so switching
   strangers to aliases would also change the room's own TV. It needs those
   pages to send a session or device credential in the same change.
2. **A marker's credit limit comes from the request**
   (`cashier/vault-markers.js`, `member_limit_usd`): no stored limit exists on
   `commander_members`. It needs a column and a product rule.
3. **Cashier transactions have no idempotency key** (`cashier.js` POST): a
   repeated submit records two buy-ins. It needs a key column with a unique
   constraint.
4. **A cashier may void any transaction of the room, their own included**
   (`cashier.js` PATCH). Whether a void needs a second person is a product rule.
5. **`shift-handoff.js:377`** takes `incoming_staff_id` from the request when no
   PIN is given, so the acknowledging name can be chosen by the caller.
6. **`cashier.js` POST** stores a `session_id` it does not check belongs to the
   room (the totals read is room-filtered, so no other room's money is shown).
7. **`leads`, `onboarding/request`** have per-instance limits only.
8. **`verify-sms` `verify`** has per-instance limits only; its answer has no
   server-side effect today (registration checks no phone token).
9. **Public tournament and venue detail routes answer for an unlisted room.**
10. Not read line by line: `members/[id].js`, `marketplace/**`, `home-games/**`,
    `squads/**`, `streaming/**`, `leagues/**` writes, `floor/**`, `admin/**`
    beyond the earlier review.
