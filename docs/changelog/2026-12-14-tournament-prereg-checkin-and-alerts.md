# 2026-12-14 - Online pre-registration check-in and player reminders (Phase 6)

## The gap this closes
A player who registered online on smarter.poker had an unpaid entry. When they
walked up to the cage, registration answered "Already Registered", so the
cashier had no way to take their buy-in.

## Check-in code (`src/lib/commander/checkinCode.js`)
- The player's tournament page on smarter.poker shows a QR: a code signed for
  their own entry. It can't be forged, can't be edited to point at someone
  else, and needs no storage.
  - `GET/PUT /api/commander/tournaments/[id]/my-checkin`, signed-in player only.
- The cage scans it from the TD Registration screen, using the same camera,
  USB scanner or typed field as member cards.
  - `POST .../checkin-lookup`, cashier and floor roles of the event's own room.
  - It fills in the player. If they already paid, it says so, with their seat.
- **Taking the buy-in converts the unpaid online entry** (`register.js`). The
  service-only `commander_convert_tournament_preregistration` function locks
  the original entry and commits its cancellation, replacement paid entry and
  matching cash receipt in one transaction:
  - it rechecks the player, venue, live unpaid stamp and covered-seat markers,
    so competing cashiers cannot both convert the same registration;
  - failure of either the replacement or cash receipt rolls back every write;
  - a network interruption never triggers a compensating cancellation or retry;
  - the field count is unchanged, because it is the same player.

## Reminders (`src/lib/commander/tournamentAlerts.js`)
- **The two reminders:**
  - "Starts In About 30 Minutes" goes to everyone registered.
  - "Late Registration Closes In About 15 Minutes" goes only to online
    registrants who haven't paid. It uses the same countdown as the TV clock.
- **Delivery** goes only to the player's own account:
  - app push;
  - a text to their verified phone (players who replied STOP are refused);
  - an email to their verified address.
  Channels follow the room's existing player notification preferences. Each
  player can switch reminders off per event.
- **Duplicate prevention:** each reminder is claimed in `commander_notifications`
  with a deterministic primary key for the event, player and reminder kind
  before provider calls. Overlapping jobs contend on that same database key.
- **Schedule:** every 5 minutes, from the World Hub's Open Claw dispatcher,
  through `pages/api/internal/tournament-alerts.js` (signed relay ticket, same
  shape as the tournament watch).

No new database tables are needed. The additive function migration must be
installed and its service-only grant verified before the consumer is merged.

## Release hardening and evidence

The review reproduced duplicate reminder claims under overlapping invocations.
It also found a cancellation/insert gap in the original conversion and a stale
metadata write in the reminder toggle. The toggle now compares the exact prior
metadata and live state, returning a conflict instead of overwriting a newer
payment, seat correction or cancellation. Conversion excludes the existing
unpaid entry from the daily-spend subtotal, so the buy-in is counted once.
The original QR follows the transaction's reciprocal entry link after a lost
response, and retrying sees the committed registration without another charge.
Voucher attachment also compares its prior metadata and live status so it
cannot erase that durable link. The staff page refreshes its roster when an
online check-in request fails or returns an ambiguous response.
Late-registration reminders honor an explicit closed-registration flag, and
provider failures are counted without repeating possibly completed sends.

`test-tournament-prereg-atomic.sh` runs real PostgreSQL sessions in the required
CI `postgres` job. It proves cash/entry rollback, venue/player isolation,
covered-seat refusal, competing cashiers, one matching $120 receipt, preserved
reminder preferences and service-only execution. Route tests cover the player
QR, staff lookup, conversion, daily limit, stale preference and transport errors.
Reminder tests reproduce the concurrent claim and exercise channel failures.

Completion ownership: Commander PR #647 is the direct backend dependency of
World Hub #4098. Publication uses the existing protected-main Vercel Git build;
live verification checks direct and proxied guarded routes and the natural cron
record. No synthetic live payments or reminder sends are used as tests.

Policy reading receipt: version 2.9, reread 2026-12-14T16:03:21Z from
`docs/agent-policy/` in the owned checkout; manifest SHA-256
`a659f31c5c1c2b0864889508079a635dd5fe2fc98decfbfc9d3f9c80dd45ec3b`.
The full four policies, `AGENTS.md`, `CLAUDE.md`, `AGENT-PLAYBOOK.md`,
`PUBLISHING.md`, provider configuration and this checkpoint were read.
