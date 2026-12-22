# Public routes fit a shared room (LOAD-MODEL-CARD-ROOM-1), 2026-12-21

Commander port of World Hub LOAD-MODEL-MANY-PLAYERS-1. A request cap is now
proven with a card room full of screens and players, never with one caller
(`tests/unit/aCardRoomFullOfScreensIsNeverRefused.law.test.js`).

## What people saw

- A TV waiting to be paired took up to a minute to wake after staff claimed it,
  and a room powering on several TVs at once saw them sit on the code screen.
- In a big room, wall screens and dealer tablets went blank ("Too Many
  Requests") while each screen was inside its own pace.
- TVs showing the waiting list and players reading it on the house Wi-Fi were
  refused together; the sixth member checking in on the house Wi-Fi was refused.

## Cause, and how it got in

`src/lib/apiRateLimit.js` counts a caller that proves nothing by network
address, at the route's cap, and every one of these caps was sized for ONE
caller. A card room is one address for every screen and guest. Every cap was
chosen, and every test proved it, with one simulated caller.

1. Paired screens (TVs, table tablets, kiosks) carry a signed
   `x-device-credential`, but the limiter never looked at it, so all of a
   room's screens shared one address allowance.
2. The TV pairing poll (`/api/displays/pair`, every 3 s) was capped at
   LIMITS.auth (10 a minute) on GET and LIMITS.read on POST, per address: one
   waiting TV makes 21 polls a minute.
3. `/api/waitlist/venue/[venueId]` and `/api/public/embed-feed` are read
   without credentials by every waitlist and embed screen and by players; one
   caller's cap per address.
4. `/api/checkin/self` allowed 15 a minute per address for everybody,
   the door kiosk included.
5. `/api/home-games/join/[code]` counted every relayed signed-out lookup on
   smarter.poker's own address in its in-memory cap.

## Fix

- The limiter counts a credential this server signed (and not expired) by its
  pairing id alone; `provenCallerKey(req)` names any proven caller.
- `src/lib/requestPace/sharedAddressRoom.mjs` states the rooms
  (`SIGNED_OUT_ROOM_PEOPLE` 10, as on World Hub; `CARD_ROOM_SCREENS` 40) and
  `countedCaller` (a proven caller at one caller's cap; anyone else by address
  at the room cap, with an unproven Authorization ignored so a made-up token
  cannot open extra counters).
- `src/lib/requestPace/publicRoomBudget.mjs` holds each page's timer and the
  caps computed from it; the pages import the timers and the routes the caps:
  pairing poll 21 per TV, 840 per address; public waiting list 120 per
  reader, 1320 per address; room feed 120 per reader, 1360 per address;
  check-in 15 per caller, 150 per address.
- Relayed join-code lookups are counted on the address the relay vouches for
  (`requestAsRelayedClient`). Wrong join codes and wrong card codes are still
  counted per caller / per room in Postgres, unchanged.
