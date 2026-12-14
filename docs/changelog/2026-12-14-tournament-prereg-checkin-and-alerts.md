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
  online entry is released only at the moment the paid entry is written:
  - the release is conditional on the online entry still being unpaid, so two
    cashiers can't both win, and the loser gets "Already Registered";
  - if writing the paid entry fails, the online entry is restored;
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
- **Never twice:** each reminder is recorded in `commander_notifications`
  before it is sent.
- **Schedule:** every 5 minutes, from the World Hub's Open Claw dispatcher,
  through `pages/api/internal/tournament-alerts.js` (signed relay ticket, same
  shape as the tournament watch).

No new database tables are needed.
