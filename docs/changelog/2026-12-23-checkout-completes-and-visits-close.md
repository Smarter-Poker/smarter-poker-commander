# Checking a player out works, and a visit ends when the player leaves (2026-12-23)

## What broke, and how

Completing a room visit (`commander_player_sessions`) fired `session_comps_trigger`, whose
function called `calculate_session_comps(uuid)`. That function was dropped on 2026-05-13 by
`20260513134044_drop_zombie_functions` as unused; its only caller was the trigger. PostgreSQL
does not record calls made inside a PL/pgSQL body, so the drop was accepted, and from then on
every checkout ended in 42883 and was rolled back. Nobody saw it because no screen calls
checkout: production had never completed one visit, and 46 were open on 2026-12-23.

The dropped function could not have worked either: it read `check_in_time`, a column that is
named `check_in_at`.

## What changed

- The dead comps step is removed, not restored. Comps for play are paid when the seat clock
  stops (`compRateEarning.js`, since 2026-12-11), once per seat session. Paying again at
  checkout would pay the same hours twice, on the older profile ledger.
- A visit closes itself, in the same transaction, when the player's last seat in the room ends
  (seat clock stopped and seat emptied, in either order). It stays open through a table move, while
  the player is on a waitlist, and while they are seated in a running tournament. It ends at
  the moment the last seat clock stopped. If closing it fails, the seat stop still stands
  and the database logs a warning.
- Close Day and Force Close close whatever is left. A player who never sat down gets no hours.
- A visit left open on an earlier business day is closed by the next check-in or seat, instead
  of refusing the check-in or swallowing the new day's hours.
- Checkout and abandon are refused while the player's seat clock runs ("Stop The Player's Seat
  Time First"): they freed the seat and left the clock charging. Each happens once.
- Visit statistics count a visit once; a later correction moves the difference. An abandoned
  visit stays abandoned (it was rewritten to completed).
- One open visit per player per room, enforced by the database.

## What a completed visit would have broken

- The hours leaderboard compared a clock's card id with a visit's account id, so a linked
  player's hours would have counted twice. The Daily Summary and daily analytics used only
  visits when there were any, so a day with one open visit showed zero hours. All three now
  use every seat clock plus the visits of players with no clock (`visitsWithoutSeatClock.js`).

## Guards

- `scripts/ci/test-commander-visits.sh` (required `postgres` job): shows the checkout refused on
  the old functions, then proves every rule above on the migration.
- `tests/unit/commanderVisits.test.js`: the routes and the helpers.
- SQL law 6 (`dropped-function-callers-unchecked`, `check-sql-migration-laws.mjs`): a migration
  that drops a function must ask the live catalog whether any body still calls it, and stop if
  one does. World Hub, where the 2026-05-13 drop came from, gets the same rule in
  `check-dropped-function-callers.mjs`, and Club Arena's rehearsal re-checks the callers of a
  dropped function. Each ships in its own repository.

Restoring a room after a mistaken Force Close puts the clocks back but not the visits: the hours
up to the close are kept, and the next seat opens a new visit.
