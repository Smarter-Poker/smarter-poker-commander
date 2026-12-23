# Waitlist desk follow-up (server): name lock, split scan, merge undo, pace across a merge, desk history, who may merge

2026-12-22. Follow-up to `2026-12-22-waitlist-merge-games-and-feeder-list.md` (PR #831).

## Cause, confirmed in production records

A read of production on 2026-12-23 found four lists at one room still split from their running tables
(`nlh 1/2` beside `nlh12 1/2`, `nlh 2/5` beside `nlh25 2/5`, `plo 1/2/5` beside `plo125 1/2`, `pl 2/5/10` beside
`plo2510 2/5`; 14 waiting entries). Every one of those entries has an audit row of a game name change at
02:04 UTC: Edit Game renamed the waiting entries one by one through `PATCH /api/commander/waitlist/:id`, and nothing
on the server stopped it. PR #831 locked the desk; the server and the database were still open.

## What changed

- **Name lock, server and database.** A waiting or called cash entry keeps the name of a game that is in play;
  an entry tied to a game in play carries that game's name. `PATCH /waitlist/:id` answers 409 `GAME_IN_PLAY` for a
  rename off a running list, and an interest entry renamed onto a running game is tied to it (or to none).
  Trigger `ab_waitlist_game_name_lock` on `commander_waitlist` holds the same rule for every writer. Entries split
  before the guard keep working (a write that leaves name and game alone is never refused); a new or restored entry
  tied to a game in play takes that game's name.
- **Split scan.** `GET /api/commander/waitlist/split-lists?venue_id=` lists entries tied to a game in play under
  another name, grouped (`src/lib/commander/waitlistSplits.js`).
- **Undo a merge.** `commander_waitlist_merge_games` (same signature) records what it changed in
  `commander_waitlist_merge_undo` and answers with `request_id` and `undo_until`.
  `commander_waitlist_undo_merge` and `POST /api/commander/waitlist/undo-merge` put everything back within ten
  minutes, once, and only while every row the merge changed is still as the merge left it.
- **Pace across a merge.** The pace of a list was read from seatings filed under its game type, so a merged list
  lost the seatings filed under the name that went away. Merges still in force now say which names are one game
  (`src/lib/commander/waitlistMergedNames.js`); `venueMinutesPerPosition` and the wait-time predictions follow them.
- **Desk history.** Waitlist History shows lists merged, a merge undone, a main game named or cleared and a seated
  player moved by hand, each with its signer (`game_events` on `GET /waitlist/audit-trail`).
- **Who may merge.** `desk_customization.mergeRoles` (Desk Customization, Merge Games tab). Supervisor roles by
  default; owner, manager and admin always. Read by merge-game, main-game and undo-merge.

## Files

`supabase/migrations/20261223033117_commander_waitlist_name_lock_and_merge_undo.sql`,
`pages/api/waitlist/[id].js`, `split-lists.js`, `undo-merge.js`, `merge-game.js`, `main-game.js`, `audit-trail.js`,
`pages/api/ai/wait-time/[venueId].js`, `pages/api/settings.js`,
`src/lib/commander/waitlistNameLock.js`, `waitlistSplits.js`, `waitlistMergeRoles.js`, `waitlistMergedNames.js`,
`waitlistDeskHistory.js`, `waitEstimate.js`, `floorErrorMessage.js`,
`src/components/commander/waitlist/WaitlistHistoryDrawer.jsx`, `WaitlistSecondaryModals.jsx`.

## Proof

`tests/fixtures/waitlist-name-lock-and-merge-undo-proof.sql` (in `scripts/ci/test-floor-operations.sh`, which also
runs the merge and close proofs again under the new guard), `tests/unit/waitlistNameLock.test.js`,
`waitlistSplits.test.js`, `waitlistMergeUndo.test.js`, `waitlistMergedHistory.test.js`,
`waitlistFollowupScreens.test.js`.

## Not changed

The four lists already split in production are not repaired by this change: Merge Game on the desk is the remedy.
The migration is not installed by this change.
