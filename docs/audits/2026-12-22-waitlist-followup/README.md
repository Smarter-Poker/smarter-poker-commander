# Waitlist desk follow-up, 2026-12-22: what broke, why, and what now pins it

Dan's order after the Club JAQK incident: build every follow-up item, then go back through each fix, find why it
broke, and harden it so it cannot regress. One file per build lane sits beside this one (`lane-server.md`,
`lane-floor.md`, `lane-displays.md`, `lane-e2e.md`), each with its own "what was broken, why, fix, pinning test".
This page is the index of root causes.

| What broke | Why | Fix at the root | What pins it |
| --- | --- | --- | --- |
| A running game and its waiting players on two columns (four lists at Club JAQK) | Edit Game renamed waiting entries one at a time and never the game in play; audit rows show the renames at 02:04 UTC 12-23 | A rename is one transaction for the whole game (`commander_waitlist_rename_game`); the database trigger `ab_waitlist_game_name_lock` refuses any writer that would leave a waiting entry on a different name from the game in play; `PATCH /waitlist/:id` answers 409 | `waitlist-name-lock-and-merge-undo-proof.sql`, `waitlist-game-rename-split-proof.sql`, `tests/unit/waitlistGameMerge.test.js` (no per-entry PATCH in the rename), `tests/e2e/waitlist-merge.spec.ts` |
| A running column that could not be closed or joined to its twin | Close refuses a game in play and no merge existed | Merge Game, with Undo for ten minutes, and a "Same Game? Merge" prompt on the card | `waitlist-game-merge-proof.sql`, undo proof, `waitlistGameMerge.test.js`, browser spec |
| Lists made under names the room does not have | Add Game was free typing only, and the desk showed catalog codes ("PLO2510 2/5"), inviting a retitle | Add Game offers the room's games first and names a second spelling; every surface shows the room's own game name through one rule (`gameChoiceTitles`, `roomGameNames.js`) | `waitlistGameMatch` tests, `waitlistFollowupDisplays.test.js` |
| Two feeders of one main game: two lists, two "next" players for one seat, the whole-chain preview emptying one feeder first | Each feeder was read on its own | One feeder line per main table by time seated on the desk, TV, tablets, preview and alerts (`feederList`, `nextFeederMoves`, `planMustMoveChain`) | `waitlistGameMerge.test.js`, `waitlistFollowupDisplays.test.js`, `floor-mustmove-closeout.test.js` |
| A player's place in the feeder line restarting | Six move paths wrote "now" into `seated_at` on a seat change or table change inside one game | One rule, `commander_seat_time_after_move`, used by all six; room setting `feederOrder` | `feeder-order-proof.sql` (fails when the old bodies are reinstalled) |
| Breaking a short feeder sent the wrong players to the list | The break filled the table with the most open seats, walking players by seat number | `order: 'feeder'`: longest seated first, up the chain only | `feeder-order-proof.sql`, `feederOrderAndBreak.test.js` |
| A merged list losing its wait estimate | Pace was read by exact game name | Merges still in force name the games that are one game (`waitlistMergedNames.js`) | server lane unit tests |
| Merge Game unreadable in the light theme, keys under 44px on a phone | Hard-coded dark colours; inline heights | Theme variables; phone heights | browser spec (light theme contrast, 390 x 844 boxes) |

Still open, stated plainly, is at the end of each lane file under "Not finished or not verified".
