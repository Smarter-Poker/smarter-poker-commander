# The tournament clock advances on its own

Found in the screen-by-screen review: a level ended only when a browser said
so. The TV clock screen or the Tournament Director's clock screen called
`next_level` at 0:00. With neither open (TV asleep, director on the Players
screen) the clock sat at 0:00; the review room's event sat on Level 1 for 22
minutes past its end.

- Any read of the clock (`/tournaments/[id]/clock`, public and staff) and the
  director's floor view now end a running level that has been over for more
  than ten seconds, by running the normal `next_level` action as the system
  (blinds pushed to tables, auto-break check, audit entry).
- The ten seconds leave an open screen the first move, so its sounds and
  animation still lead. `from_level` keeps two advances from stacking.
- A paused clock, a break, and a finished event are never advanced.
- `tests/unit/tournamentClockServerAdvance.law.test.js` pins it.
