# Waitlist desk: merge two lists that are one game, name a main game, one feeder list by time seated

2026-12-22. Reported by Dan from Club JAQK's desk: T4 ran "PLO2510 2/5" while its three waiting players sat on a
separate "PL 2/5/10" column. The running column could not be closed (the game is in play) and nothing could move
it onto the other list.

## Cause

A desk column is keyed by game type plus stakes. The running table is stored by its catalog code (`plo2510`,
`2/5`); the waiting entries were stored as `pl`, `2/5/10`, although they carry T4's `game_id`. Two keys, two
columns. Edit Game only renames waiting entries, never a game in play, and Close refuses a running game.

## What changed

- **Merge Game** (Edit Game, and the "This Game Is Running" step of Close Game): pick the other column and sign
  with a supervisor PIN. One transaction (`commander_waitlist_merge_games`) brings the games, their tables and
  everyone waiting under one name. A game in play keeps its own name; the merged line is ordered by the time each
  player joined; a player on both lists keeps the earlier place once.
- **Main Game** (the same dialog, and a "Set Main Game" key on any game with two or more tables): the chosen table
  is the main game and every other table of that game becomes its feeder (`commander_waitlist_assign_main_game`).
  "None" clears the links.
- **Feeder List**: one list per main table, every movable player on its feeder tables in the order they sat
  down, with their table and seat. Two feeders of one main game used to show two separate lists and the whole-chain
  preview emptied one feeder before the next; both now follow time seated, and move alerts name that player first.

## Files

`supabase/migrations/20261223023747_commander_waitlist_merge_games.sql`, `pages/api/waitlist/merge-game.js`,
`pages/api/waitlist/main-game.js`, `src/lib/commander/waitlistMerge.js`,
`src/components/commander/waitlist/MergeGameDialog.jsx`, `WaitlistMustMoveColumns.jsx`, `CloseGameDialog.jsx`,
`WaitlistSecondaryModals.jsx`, `pages/commander/waitlist/desk.js`, `src/lib/commander/mustMoveChain.js`,
`pages/api/games/must-move-status.js`.

## Proof

`tests/fixtures/waitlist-game-merge-proof.sql` (in `scripts/ci/test-floor-operations.sh`), `tests/unit/waitlistGameMerge.test.js`.

## Not changed

Whatever wrote the waiting entries as `pl 2/5/10` against a `plo2510 2/5` game is not fixed here; the merge is the
remedy on the floor, the writer still needs finding.

## Follow-up the same evening: how the two lists were made

Dan confirmed the second list came from a title typed by hand. Edit Game's Save renamed only the waiting entries
of a column, never the game in play, so retitling a running column moved its players onto a new column and left
the table behind. Edit Game now locks the name of a game that has a table (fields read-only, Save off, the handler
refuses too) and points to Merge Game. The reason to retitle is also gone: cards, the phone game picker and the
merge dialog show the name the room gave the game in its game list ("PLO 2/5/10"), not its code and blind pair
("PLO2510 2/5").
