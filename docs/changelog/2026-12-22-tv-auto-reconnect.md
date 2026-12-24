# Paired TVs reconnect by themselves

## What was reported

In Club JAQK the Waiting List TV and the tournament clock TV both showed an error page with "Unpaired TV" in the corner. The hub listed the Waiting List TV as offline since December 16. Connect, Reconnect Help and Force Reload did nothing, and said nothing.

## What was wrong

A wall TV kept its only proof of pairing in one browser storage entry: a credential signed with a key derived from the staff-session secret. Any event that lost or invalidated that entry (browser storage reset, a refusal that cleared it, the same pages opened on the other origin, a rotated signing secret) left the stick with no way back except a person pairing it again. Until that happened the stick stayed on an error page.

Every hub control for a TV is delivered when that TV next checks in. A TV that is not checking in receives nothing. Force Reload and Identify reported "Sent" anyway. Reconnect Help opened diagnostics; it did not reconnect.

The clock TV's page said "Session Expired - Please Sign In Again". That is the answer a staff sign-in gets, not a paired TV: the clock was running on a staff session, which lasts 24 hours and cannot renew itself on a TV. The shared TV fetch wrapper also skipped a stored TV credential whenever any staff session was present, so a stick carrying an expired one was refused even when paired. No clock TV is registered in the room.

The stored state of the two Club JAQK sticks cannot be read from the server. The row for the Waiting List TV was never revoked; its last check-in was 2026-12-16 23:11 UTC. Which of the listed events emptied its storage is not established.

## What changed

- `src/lib/commander/tvReconnect.js`: each paired TV now also holds a random reconnect key in a long-lived HttpOnly cookie shared by the direct origin and the World Hub proxy. Only its SHA-256 is stored, inside the display row's telemetry, written by the same atomic heartbeat update. It is not derived from any signing secret.
- Both heartbeat routes issue the key when the request does not already carry the one the row stores.
- `POST /api/commander/displays/reconnect`: a TV with no usable credential presents the key and receives a fresh credential for the same registered display. Refused when the row is gone, when the room's credential version moved, or when this device was revoked at or after the key was issued (Unpair Stick, Replace Stick, Remove TV).
- `useDisplayHeartbeat`, the shared TV fetch wrapper and `/tv` try that recovery before treating a screen as unpaired, and when a stored credential is refused.
- On a wall TV (the kiosk app or a Fire TV browser) a stored TV credential is sent even when a staff session is present, so an expired staff session no longer shadows a valid pairing.
- A wall TV whose screen is refused with no credential recovers its saved pairing and reopens its assigned screen. One that has nothing to recover opens its own pairing code after 90 seconds instead of staying on an error page. Staff browsers, previews and framed boards are left alone.
- Hub: an offline TV card has a Reconnect box. Typing the code on the TV rebinds the stick to the existing record through the existing replacement claim, keeping its name, screen and settings. Reload Screen and Identify state plainly that nothing was sent when the TV is not connected.

## Limits

- The key lives in the stick's app data. Clearing the Commander TV app's data or factory-resetting the stick removes it; the stick then shows a pairing code and needs one Reconnect from the hub.
- A stick that was already unpaired before this change holds no key. It needs that one Reconnect.
- A Fire Stick powered from the TV's USB port loses power when the TV is switched off, and Fire OS 8 can block Commander TV from starting by itself after a restart (see `apps/firetv-kiosk/README.md`). Software cannot change either.

## Checks

`tests/unit/tv-reconnect-key.test.js` runs both real heartbeat routes and the real reconnect route. `tests/unit/tv-reconnect-hook.test.js` runs the real heartbeat hook. Fire OS behavior on the physical sticks is release evidence, separate from these.
