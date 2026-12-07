# The notification center's push channel uses the room's web push (2026-12-07)

A push sent from the notification center stayed "pending" forever, because
that route only knew OneSignal and no OneSignal account is connected. Seat
calls were unaffected: they already used the room's own web push.

`pages/api/notifications/send.js` now sends through the same web push when
OneSignal is not connected. A player with no device signed up gets a plain
"Player Has Not Turned On Notifications On Any Device" instead of pending.

Texts still need a Twilio account. Until then, push is the way a player
without the room in front of them hears about a seat.
