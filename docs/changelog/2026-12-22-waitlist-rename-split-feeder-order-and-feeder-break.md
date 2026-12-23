# Waitlist desk follow-up (floor lane): rename a running game, split a table out, feeder order, break a feeder

2026-12-22. Follow-up to `2026-12-22-waitlist-merge-games-and-feeder-list.md` (PR #831). Database functions, API
routes, pure helpers and lazy-loadable dialogs; the desk wiring is the lead's (`pages/commander/waitlist/desk.js`
is not touched here).

## 1. Rename a game everywhere at once

**Was broken:** Edit Game renamed only the waiting entries of a column, so retitling a running column moved its
players onto a new column and left the table behind (the Club JAQK incident). PR #831 locked a running game's
name; that is a guard, the game still could not be renamed.

**Now:** `commander_waitlist_rename_game` renames, in one transaction, every active cash game of the name, their
tables, everyone waiting or called, and the board label; neither name stays on the closed list. A name already on
the board or in play is refused (P0409, "That Game Is Already On The Board. Merge The Two Games Instead."). The
catalog trigger refuses a type the room cannot deal (23514). An interest-only list takes any typed name. A game in
play is stored under the room's own catalog spelling (`commander_waitlist_game_spelling`), so a room code of two
words is not refused. API: `POST /api/commander/waitlist/rename-game` (staff PIN, supervisor).

**Pinned by:** `tests/fixtures/waitlist-game-rename-split-proof.sql`, `tests/unit/waitlistRenameSplit.test.js`.

## 2. Split a table out (reverse of a merge)

`commander_waitlist_split_table`: one table of a game that runs on two or more becomes its own game under a new
catalog-valid name. Its must-move links are removed, the tables that fed it attach to the table it fed (splitting
the main table leaves its feeders unlinked, as removing a link does), and everyone waiting stays with the original
game. Refused while a player is called to that table. API `POST /api/commander/waitlist/split-table`; dialog
`src/components/commander/waitlist/SplitTableDialog.jsx` (`waitlist-split-table`).

## 3. Feeder order

The feeder list orders players by `commander_seats.seated_at`. Six paths restarted that time for a move inside one
game, so a player who changed seats, moved up from a lower feeder or took a table change dropped to the back:

| Path | Before | Now |
| --- | --- | --- |
| Tablet seat move, untimed (`commander_tablet_move_untimed_seat`), same table or another | restart | rule |
| Must-move transfer (`commander_floor_move`) | restart | rule |
| Table change from the floor (`commander_floor_table_change_seat`) | restart | rule |
| A seated player seated from a waitlist entry (`commander_seat_waitlist_atomic`) | restart | rule |
| Tablet move of a timed session (`pages/api/dealer/session-action.js`) | restart | rule |
| Member scans in at a new seat (`pages/api/dealer/player-scan-in.js`) | restart | rule |
| Table break (`commander_floor_break`) | kept | kept |
| Away, paused, meal break, missed blinds, seat hold | never touched the time | unchanged |
| Must-move decline with the room policy Back Of Queue | restart, on purpose | unchanged |

The rule (`commander_seat_time_after_move`, mirrored by `src/lib/commander/feederOrder.js`): a seat change at the
same table keeps the time; a move to another table of the same game keeps it too, unless the room set
`desk_customization.feederOrder` to `reseat` (default `original`); a move to a different game always restarts it.
A player who is unseated and sits down again later starts a new time in both modes.

**Pinned by:** `tests/fixtures/feeder-order-proof.sql` (fails on the old bodies), `tests/unit/feederOrderAndBreak.test.js`.

## 4. Break a short feeder into the main game

The existing break could not express it: it fills the table with the most open seats (a lower or sibling feeder
included) and takes players by seat number, so when seats ran short the wrong players were listed.
`commander_floor_break` now also takes `"order":"feeder"` (same endpoint, `POST /api/commander/games/:id/break`):
longest seated first, into the table the feeder feeds and then up the chain only; the players without a seat are
the ones who sat down last and head the waitlist in that order; the tables that fed the broken feeder feed the
table it fed. Without `order` the break is unchanged, preview hash included. Planner
`planFeederBreak(group, feederGameId)` in `src/lib/commander/feederBreak.js`; dialog
`src/components/commander/waitlist/BreakFeederDialog.jsx` (`waitlist-break-feeder`).

## Migrations (install in this order)

1. `supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql`
2. `supabase/migrations/20261223102345_commander_feeder_order_and_feeder_break.sql`

The second replaces five installed functions with production's own bodies (read 2026-12-22, identical to this
repository's latest definitions) plus the changes above. Neither is installed by this change.

## Not changed

A plain table break of a feeder that has feeders of its own still leaves them pointing at the closed game (the
status read shows them unlinked). Only the feeder order re-stitches them.

## 2026-12-23: game name and stakes are drop-downs

Owner request after the first release locked the name of a running game. Edit Game and Add Game choose the game and
its stakes from two drop-downs, each ending in its own custom entry (`GameNameFields.jsx`, `gameNameOptions.js`). A
choice is stored under the room's own code whenever its game list has the game, and in Edit Game so is a typed name
that is a known game, so neither form can start a second spelling. A new name on a game in play joins the room's
game list first (`customGameName.js`); that list is owner and manager work, so the signing PIN must be one.

`POST /games/:id/break` refuses a feeder break review when the database planned an ordinary break
(`FEEDER_BREAK_UNAVAILABLE`), so the release was safe before `20261223102345` was installed (2026-12-23 04:23 CT, after the schema freeze; every
function body in production matches the file by md5).

First load budget: the feeder panel had put 2.6 kB on the tablet and nine new lazy files had grown the webpack runtime
every page downloads. The panel is now lazy on both tablet pages, the desk's game tools are one lazy file
(`deskGameTools.js`) and the dashboard's help panel is lazy with server rendering kept. No budget was raised.
