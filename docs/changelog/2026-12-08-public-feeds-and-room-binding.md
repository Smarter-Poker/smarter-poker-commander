# Table tablet feeds, self check-in and session routes are bound to a room (2026-12-08)

Security wave, fixer C2. Findings F1.1, F1.2 (exposure inventory) and F3.2,
F3.4, F3.5, F3.6, F3.8, F3.10 (Commander tenant isolation).

## Cause

A staff session proves one room. It does not scope a request, and the floor
feeds had no session at all:

- `GET /api/dealer/tablet-data` and `GET /api/dealer/current` said "No auth
  required" and took the room from the query string. Anyone could read, for any
  room and table, full player names, member ids, member numbers, tiers, dealer
  names, employee ids and skill ratings. tablet-data also upserted a
  `commander_table_displays` row for whatever room was named, on a GET.
- `POST /api/checkin/self` looked a member up by QR code, then member number,
  then phone number, for any caller, and answered with balances and a signed
  waitlist capability per entry.
- `sessions/[id]/buyin` and `checkout` never compared the session's room with
  the caller's. Four sibling routes compared by hand in a form that skipped the
  check when a venue was missing.
- `tables/dealer-scan` took the room from the request body.
- `DELETE /api/waitlist/[id]` with `self_leave` needed only the entry id.

## Fix

### Floor device credential (new)

`src/lib/commander/deviceCredential.js`. A signed token bound to a room and,
for a table tablet, to one table number.

- Minted only by `POST /api/dealer/device-token`, which requires a verified
  staff session and takes the room from that session.
- Signed with a key derived from the one staff-session secret
  (`deriveSessionSubkey` in `auth.js`). There is no second secret.
- Revocable by the room: each token carries the room's credential version,
  stored at `commander_venue_settings.desk_customization.tc_config.device_credential_version`
  (the document the device registry already uses, so no schema change).
  `DELETE /api/dealer/device-token` (owner or manager) raises it and every
  older token is refused. Table Tablets has an Unpair All Tablets button.
- Expires 180 days after issue.
- A token that cannot be verified, or whose room version cannot be read, is
  refused. A refused token is answered 401 (or 503), never served as a stranger.

### The feeds

- `tablet-data`: a paired device or a staff session gets the table view for
  its own room and table. Nobody else gets more than the minimized view: names
  as "First L.", no row ids, no tier, dealer as "First L.", and nothing is
  written. `member_number`, the dealer employee id and skill rating are in no
  response; `member_id` goes to staff sessions only. The response carries
  `access: 'public' | 'device' | 'staff'`.
  Also removed: a fallback that re-read the newest open dealer rotation with no
  room or table filter, and an unscoped session read when no room resolved.
- `dealer/current`: staff session or paired device of the same room. Its one
  caller (the dealer tablet) always holds a staff session.
- `checkin/self`: a staff session or paired device looks up a member of its own
  room by card QR, member number or phone. The member signed in to the linked
  account gets the full answer. The card QR alone gets the status view only
  (no balances, no waitlist ids, no capabilities). Anything else is 401 and is
  not looked up. Card lookups are bound to the room in the card code; wrong
  codes are counted per room with `fn_rate_limit_hit`, and an unreadable
  limiter refuses.

### Room binding

- `sessions/[id]/buyin`, `sessions/[id]/checkout`: `denyCrossVenue` before any
  write.
- `dealer/sessions/[id]/add-time`, `dealer/sessions/[id]/end`, `sessions/[id]`,
  `sessions/venue/[venueId]`: the hand-written comparison is replaced with the
  fail-closed helper (F3.10).
- `POST /api/sessions`: a staff session creates sessions in its own room only
  (found while reading the directory).
- `tables/dealer-scan`: the room is the caller's; a tablet assigns at its own
  table only; the linked-staff fallback is scoped to the room.
- `DELETE /api/waitlist/[id]` `self_leave`: requires the `k` capability from the
  holder's link. The status page sends it.

## What a room must do after this ships

Nothing breaks on day one: an unpaired tablet keeps running on the minimized
view (shortened names, no tier badge) and shows a Pair Tablet button.

To get full names back on a tablet, pair it once, either way:

1. Enter any staff PIN on the tablet (Pair Tablet, or the existing Dealer
   button), or
2. open the tablet's link in a browser that is signed in to Commander for that
   room (Table Tablets, Preview In New Tab).

Until a tablet is paired it also stops reporting itself online in Table
Tablets, because an unauthenticated request no longer writes its heartbeat.

Players who open their card link without being signed in to Smarter.Poker see
their status and seat but not their balances or waitlist links; signing in, or
the kiosk, shows them.

## Routes in these directories that stay public, and why

- `waitlist/venue/[venueId]`: the public waiting list. Aliases ("First L."),
  hashed entry keys, no phone or account id, listed rooms only, 24 hour window.
- `waitlist/[id]/self-action`, `waitlist/checkin`: capability token from the
  holder's link, plus a room match.
- `waitlist/[id]` GET: limited fields to a stranger; the full row to same-room
  staff or the entry's own account.
- `waitlist/public-join`, `waitlist/arrive`, `waitlist/my`, `sessions/current`:
  the caller's own account from a verified token.

## Verified

Handlers executed against a Supabase mock with the real `auth.js`:

- `tests/unit/c2-floor-device-credential.test.js` (19 cases)
- `tests/unit/c2-self-checkin-credential.test.js` (10 cases)
- `tests/unit/c2-room-binding.test.js` (14 cases)
- `tests/unit/c2-waitlist-self-leave.test.js` (4 cases)

Each restricted case was run against the pre-fix route file and failed there.
Two cases in `tests/unit/wave4-kiosk-tablets.test.js` pinned the old anonymous
answers (dealer/current, checkin/self balances); they now present a staff
session.

Not verified: nothing was run against a real database, a browser or a tablet.

## Left

- The credential version lives in a JSON document other routes rewrite
  (read, merge, write). The unpair call reads its write back and retries, but a
  request already in flight can still overwrite it within that instant. A
  dedicated column would close this; it needs a migration.
- `commander_txn_session_buyin` still takes no room. The route check is the
  control; adding `p_venue_id` to the function is a database change.
- `sessions/[id]/checkout` frees the player's occupied game seats by player id
  without a room filter (unchanged).
- `displays/[deviceId]/content` and the heartbeat routes still accept the
  guessable `tablet-<room>-table-<n>` device id (another owner's files).
- The per-IP limit on `checkin/self` is per server instance.
- The kiosk page still works on its staff session; it does not yet mint a
  kiosk credential of its own.
