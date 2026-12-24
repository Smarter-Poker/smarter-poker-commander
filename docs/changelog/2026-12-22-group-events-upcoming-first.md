# 2026-12-22: a group's games are listed upcoming first

**What was wrong.** `GET home-games/events?group_id=` read one ascending page of
50, so a group with 50 finished games lost every upcoming one, and `limit` was
ignored. The caller's own reply came back as one word. An RSVP that did not
send guests, guest names or a note erased them.

**Fix.** Games on now or coming (in the game's own time zone) are read apart
from past ones: soonest first, then up to 20 past, newest first; `limit` is
honoured and `total` is the count before it. `my_rsvp` on a group read is the
caller's whole reply or null; the all-groups list keeps the plain answer its
reader compares. An RSVP update keeps every field that was not sent.

**Guard.** `tests/unit/homeGamesHostAudit.test.js`.
