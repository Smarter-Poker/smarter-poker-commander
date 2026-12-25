# TV clock: chip leaders show the full first and last name

Owner report: the scrolling chip leaders showed "First L." instead of the whole name.

A paired room TV is refused the staff `floor-view` feed, so the clock falls back to the public clock feed. That feed gives full names to staff and paired devices of the event's own room, but the fallback request was a plain `fetch` that left out the TV's pairing credential, so the room's own screen got the alias meant for strangers. It now goes through `commanderFetch`, which attaches the credential.

Unpaired browsers, the phone clock and stream overlays still get the alias.
