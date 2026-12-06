# 2026-12-06 Venue push: live updates that actually arrive (Phase 3, part 1)

## What was wrong
`useCommanderSync` subscribed to Supabase `postgres_changes` on Commander
tables. None of those tables was ever in the `supabase_realtime` publication,
and PIN terminals (no Supabase login) could not have received row events
through row-level security anyway. No event was ever delivered. A change made
on one device reached another only on its 30-second polling fallback, while
the product described those screens as realtime.

## What changed
- `src/lib/commander/venuePush.js`: after a successful mutating request the
  server sends one Supabase Realtime broadcast on `venue-push-<venueId>` naming
  the entities that changed. No row data is sent. It is attached in
  `applyRateLimit`, the one gate every mutating route passes, and the response
  is held (max 600 ms) until the send settles so a frozen serverless function
  cannot drop it.
- `src/components/commander/shared/VenuePushBridge.jsx`, mounted from `_app` on
  every Commander screen that knows its venue (desk, tablets, TVs, kiosk):
  relays each message into the `commander-sync` BroadcastChannel the existing
  hooks already listen on. No screen and no vendored file changed.
- Polling remains the fallback.

## Verified
Broadcast round trip measured against production before building (accepted in
~100 ms, received by a subscriber). `tests/unit/venuePush.law.test.js` pins the
route-to-entity map (every announced entity must be one a screen subscribes
to), the data-free payload, the response hold, and the wiring.

## Also in this change
- `supabase/migrations/20261206_commander_seats_read_is_not_public.sql`
  (installed and read back): seat rows are no longer readable by every
  signed-in account or by anon.
- Orleans Casino and Aria Casino had `commander_enabled = true` with no staff
  and no tables; switched off so real casinos are not shown as Commander rooms.
