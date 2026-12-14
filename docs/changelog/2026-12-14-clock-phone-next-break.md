# Tournament Clock Phone View And Overlay: Next Break

Found while checking the Phase 5 phone view on a live production event: a room that places the Next Break tile saw "--:--" on the phone and on the clock tiles overlay, because the public view never worked out the time to the next break (the TV computes it from the blind schedule itself).

- The phone view and the overlay now count to the next scheduled break from the clock's remaining time and the blind schedule, the same way the TV does (MM:SS, refreshed on every read).
- With no break ahead, the tile is left out. More generally, a tile whose only value is the TV's waiting placeholder ("--:--", "--") is not drawn on a phone or a stream.

Tests: `tests/unit/clockPublicViews.test.js` (next break counted across a following level; no break ahead leaves the tile out). No migration, dependency or vendored file changed.
