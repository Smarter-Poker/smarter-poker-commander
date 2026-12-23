# HANDOFF: lane "floor" (2026-12-22)

Branch `agent/waitlist-followup-floor`, pushed, one commit `4c485076` on top of `f592b439` (PR #831 head); the remote
head was checked with `git ls-remote` and matches. Worktree `/home/claude/wt-floor`.
`pages/commander/waitlist/desk.js` is not touched. Nothing was written to production, no pull request was opened.
Production was read only (function definitions, grants, one count).

Screens of the new dialogs (static harness with the repo's CSS, not the live desk):
`/home/claude/briefs/screens-floor/split.png`, `break.png`, `order.png`.

## Migrations to install, in this order (NOT installed)

1. `supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql`
   New: `commander_waitlist_rename_game`, `commander_waitlist_split_table`, helper `commander_waitlist_game_spelling`.
2. `supabase/migrations/20261223102345_commander_feeder_order_and_feeder_break.sql`
   New: `commander_seat_time_after_move`. Replaces five installed functions: `commander_floor_move`,
   `commander_floor_table_change_seat`, `commander_tablet_move_untimed_seat`, `commander_seat_waitlist_atomic`,
   `commander_floor_break`. Their bodies are production's `pg_get_functiondef` (read 2026-12-22; I verified all five
   are identical to this repo's latest definitions) with only the changes listed in section 3 and 4.

**Install before the merge reaches a production build.** `scripts/ci/commander-schema-manifest.json` now lists the two
new RPCs (rpcCount 147 to 149) and `scripts/check-production-rpcs.mjs` fails the production build while they are
missing. Do not ship the Break Feeder wiring before migration 2 is installed: `order:'feeder'` sent to the old
`commander_floor_break` is ignored and would preview and confirm a PLAIN break.

Both files: `-- @live-proof` first line, `begin; set local lock_timeout='2s'; set local statement_timeout='10s'; ... commit;`,
`create or replace`, revoke from public/anon/authenticated, grant to service_role, no 40001.
`node scripts/ci/check-sql-migration-laws.mjs`: 0 findings.

## 1. Rename a running game

- What was broken: Edit Game renamed only waiting entries (the incident); PR #831 then locked a running game's name,
  so a game in play could not be renamed at all.
- Fix: `commander_waitlist_rename_game(p_venue,p_key,p_signer,p_type,p_stakes,p_new_type,p_new_stakes,p_new_label)`
  renames every active cash game of the key, their tables, every waiting/called cash entry and the board label in one
  transaction, with the merge function's patterns (both game locks in sorted order, tables then games `for update`,
  signer check, `commander_floor_begin` replay, audit row `waitlist_game_renamed`).
  - P0409 `GAME_NAME_IN_USE` "That game is already on the board. Merge the two games instead." when the new key is on
    the board, in play, on a table or has waiting players.
  - 23514 from the catalog trigger for a type the room cannot deal (only when a game is in play; an interest list
    takes any typed name, as before).
  - P0404 when nothing of the old name is left; P0400 for an empty name; P0403 for a bad signer.
  - Same key, new spelling ("2/5" to "$2/$5") is allowed and is a respelling.
  - A game in play is stored under the room's own catalog spelling (`commander_waitlist_game_spelling`), else the
    lower-case underscore form the desk has always stored, so a room code of two words is not refused.
  - Closed list: I delete both names from `commander_waitlist_closed_games` (as merge does) instead of moving a marker;
    a marker under the new name would make the closed-game trigger refuse the waiting rows being renamed.
  - Tournament games, tables and entries are left alone.
- API `pages/api/waitlist/rename-game.js`: POST `{ venue_id?, game_type, stakes, new_game_type, new_stakes, staff_pin, request_id }`.
  `guardWriteStaff`, `WAITLIST_FLOOR_KEYS`, `denyCrossVenue`, `isFloorRequestId`, `requireDeskGameSigner`, signer must
  be in `SUPERVISOR_ROLES`, `floorTransaction`. 200 data:
  `{ game_types, game_type, stakes, label, renamed_waiting, renamed_tables, signed_by, signed_by_name }` (+ `replayed:true` on a retry).
- Pinned by `tests/fixtures/waitlist-game-rename-split-proof.sql` and `tests/unit/waitlistRenameSplit.test.js`.

### Desk wiring for Edit Game (lead)

Edit Game has no PIN field today; the rename needs one (a Staff PIN `SatinInput` like MergeGameDialog's).
```js
import { renamePlan } from '../../../src/lib/commander/waitlistRename';
// columns = every desk column: allGames.map(([label]) => ({ label }))
const plan = renamePlan(editGame.oldLabel, editGame.gameType, editGame.stakes, columns);
// plan.action: 'invalid' | 'none' (close the sheet) | 'merge' (plan.label is the other column: openMergeGame(oldLabel))
//              | 'rename' (plan.body = { game_type, stakes, new_game_type, new_stakes }, plan.label = the new label)
const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
const response = await commanderFetch('/api/commander/waitlist/rename-game', { method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ venue_id: venueId, ...plan.body, staff_pin: pin,
    request_id: floorOperationKey(venueId, 'waitlist-rename', plan.body) }) });
// on success: finishFloorOperation(venueId, 'waitlist-rename'); setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
// ['waitlist','tables','games','settings'].forEach(broadcastChange); await fetchData();
// banner: `Renamed ${old} To ${result.label.replace('::',' ')}`
```
Then remove the running-game lock: the `getTableNums(oldLabel).length > 0` refusal in `handleRenameGame`,
`readOnly={editGame.running}` and `disabled={busy || editGame.running}` in `WaitlistSecondaryModals.jsx`, and the
per-entry PATCH loop plus the `saveInterestGames` step (the function does both).
NOTE: `tests/unit/waitlistGameMerge.test.js` ("a game in play cannot be renamed away from its own table") asserts those
exact strings in desk.js and WaitlistSecondaryModals.jsx. It must be rewritten to assert the rename call when the lock
is removed. I did not touch it (it passes today because the lock is still there).
Refusals arrive as `{ success:false, error:{ code, message } }` with Title Case messages (409 `GAME_NAME_IN_USE`,
400 `VALIDATION_ERROR` for the catalog, 404).

## 2. Split a table out

- `commander_waitlist_split_table(p_venue,p_key,p_signer,p_table,p_new_type,p_new_stakes,p_new_label)`.
  The table's one active cash game takes the new name (catalog trigger applies), `is_must_move=false`, no parent;
  games that fed it take its parent (`is_must_move` false when it had none, same as DELETE `/games/:id/must-move`);
  waiting entries keep the original name, and a waiting entry whose `game_id` was the split game is repointed to the
  original game's main or oldest table; the new label is appended to the board (unless it already holds 60).
  Refusals: P0404 table not in room; P0409 `SPLIT_TABLE_CHANGED` (no single running cash game there, tournament
  table, breaking); P0409 `SPLIT_NEEDS_TWO_TABLES`; P0409 `GAME_NAME_IN_USE`; P0409 `SPLIT_TABLE_HAS_CALLS` (a player
  is called to that table. My decision: a call holds a seat for the game the player asked for); P0400 same name;
  23514 catalog. Audit `waitlist_table_split`.
- API `pages/api/waitlist/split-table.js`: POST `{ venue_id?, table_number (integer), new_game_type, new_stakes, staff_pin, request_id }`,
  same guards, supervisor signer. 200 data: `{ game_types, game_type, stakes, label, table_number, game_id,
  from_game_type, from_stakes, remaining_tables, relinked_tables, main_table, feeder_tables, waiting_kept, signed_by, signed_by_name }`.
  `main_table` is null when the split table was the main game (its feeders are then unlinked: offer Set Main Game).
- Dialog `src/components/commander/waitlist/SplitTableDialog.jsx`, SatinDialog id `waitlist-split-table`, registered in
  `staffRouteRegistry.js`. Props `{ game: { label, title, tables, mainTable? }, venueGameTypes, takenLabels?, onDismiss,
  onSubmit({ table, gameType, stakes, pin }) }`. `takenLabels` (every desk label) and `game.mainTable` are optional
  additions to the props in the brief: with `takenLabels` the dialog hides games already on the board and blocks a typed
  name in use before the server does. `onSubmit` must throw an `Error` with the message to show, like `submitMergeGame`.

### Desk wiring (lead)
```js
const SplitTableDialog = dynamic(() => import('../../../src/components/commander/waitlist/SplitTableDialog'), { ssr: false });
import { splitBody } from '../../../src/lib/commander/waitlistRename';
const submitSplitTable = async ({ table, gameType, stakes, pin }) => {
  if (!club.current()) throw new Error(CLUB_CHANGED);
  const intent = splitBody({ table, gameType, stakes });   // { table_number, new_game_type, new_stakes }
  const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
  const response = await commanderFetch('/api/commander/waitlist/split-table', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ venue_id: venueId, ...intent, staff_pin: pin, request_id: floorOperationKey(venueId, 'waitlist-split', intent) }) });
  const json = await readJson(response);
  if (!response.ok || !json?.success) throw new Error(extractApiError(json, 'Could Not Split The Table. Please Try Again.'));
  finishFloorOperation(venueId, 'waitlist-split');
  const result = apiData(json);
  if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
  setSplitGame(null); ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange); await fetchData();
  showBanner('sent', `T${result.table_number} Is Now ${String(result.label).replace('::', ' ')}`);
};
// <SplitTableDialog game={{ label, title: gameTitles.get(label), tables: getTableNums(label), mainTable }}
//   venueGameTypes={venueGameTypes} takenLabels={allGames.map(([l]) => l)} onDismiss={() => setSplitGame(null)} onSubmit={submitSplitTable} />
```
Offer it where "Set Main Game" is offered (a game with two or more tables). The banner string and the fallback error
are new desk strings: they need `staff-es.json` entries (desk.js is a covered file).

## 3. Feeder order

What happens to `commander_seats.seated_at`, established from the code and from production's function bodies:

| Case | Path | Before | After |
| --- | --- | --- | --- |
| (a) seat change, same table | tablet, untimed seat: `commander_tablet_move_untimed_seat` | reset to now (game seat and table seat) | kept, both modes |
| (a) seat change, same table | tablet, timed session: `pages/api/dealer/session-action.js` `move` via `tableSeatMirror` | reset | kept, both modes |
| (b) away and back | `session-action` pause / meal break / resume / missed blinds (`away_status`, `away_since` only); must-move decline policy `away` (`status='away'`, `away_since`); seat hold extend | never touched `seated_at` | unchanged |
| (b) | must-move decline with room policy `back_of_queue` (`must-move-decline.js`) | sets `seated_at` to now on purpose | unchanged |
| (c) feeder to feeder / table change | `commander_floor_move` (must-move transfer, also feeder 2 to feeder 1) | reset | rule |
| (c) | `commander_floor_table_change_seat` (floor table change, `/api/floor/table-changes`) | reset | rule |
| (c) | `commander_tablet_move_untimed_seat` to another table | reset | rule |
| (c) | `commander_seat_waitlist_atomic` with `p_move_table` (a seated player seated from a waitlist entry) | reset | rule |
| (c) | `session-action.js` move to another table; `player-scan-in.js` move (member scans in at a new seat) | reset | rule |
| (c) | `commander_floor_break` | already kept (`coalesce(gs.seated_at, ps.seated_at, tick)`) | unchanged, both modes |

While away, a player is off the feeder list (the status read lists `status='occupied'` seats with a consistent
physical seat) and returns at their original time.

The rule, `commander_seat_time_after_move(p_venue, p_from_game, p_to_game, p_seated_at, p_now)`:
no usable time or a time in the future: now. No game at either seat: now. Same game (a seat change): kept.
Room `desk_customization.feederOrder = 'reseat'`: now. Otherwise kept when both games have the same
`commander_waitlist_game_key` in this venue, else now. Default (setting absent) is `original`.
The game seat and the table seat are written with the same value (the reward-interval trigger matches them by time).

Changes inside each replaced body (everything else is production's text):
- `commander_floor_move`: `seat_time` declared and set once after the player is validated; the `tick` values written
  to `seated_at` (commander_seats and commander_table_seats, insert and on-conflict) are `seat_time`.
- `commander_floor_table_change_seat`: the same four places.
- `commander_tablet_move_untimed_seat`: `seat_time` (same table: the old time; other table: the rule) replaces `stamp` in the two inserts.
- `commander_seat_waitlist_atomic`: reads the game seat it is about to release (`old_game`, `old_time`); `seat_time` replaces
  `stamp` in the two seat inserts. The returned `seated_at` and the waitlist entry's `seated_at` are still the moment of seating.
- JS: `src/lib/commander/feederOrderServer.js` `movedSeatTime` (never throws; any read failure means "now", the old
  behaviour); `tableSeatMirror.js` `releaseGameSeatForTableSeat` now returns `seated_at` and `game_id` in `previous`,
  `occupyGameSeatForTableSeat` takes an optional `seatedAt`.

Setting: `desk_customization.feederOrder`, `'original'` (default) or `'reseat'`. `pages/api/settings.js` refuses any
other value. Pure helpers in `src/lib/commander/feederOrder.js` (`readFeederOrder`, `isFeederOrder`, `FEEDER_ORDER_CHOICES`,
`seatTimeAfterMove`). Control: `src/components/commander/waitlist/FeederOrderSetting.jsx`
`{ value, onChange('original'|'reseat'), disabled }` (two raised keys). Desk wiring (lead), in the desk customization sheet:
```jsx
<FeederOrderSetting value={custom.feederOrder} onChange={value => saveCustomization({ ...custom, feederOrder: value }, { feederOrder: value })} />
```
Production today: 0 rooms have `feederOrder` set, so every room gets `original` when migration 2 is installed.
That is a behaviour change for every room on install (times stop restarting); it is the default the brief asked for.

Pinned by `tests/fixtures/feeder-order-proof.sql` (I confirmed it fails when the old bodies are reinstalled:
"a move between feeder tables restarted the time", "a seat change at the same table restarted the game seat time")
and `tests/unit/feederOrderAndBreak.test.js`.

NOT done / judgment calls, stated plainly:
- "Original" holds while a player keeps a seat. A player who is unseated (cash out, tablet unseat, seat hold pickup)
  and sits down again later starts a new time in both modes. Carrying a time across an unseat would need a per-player
  per-game-per-day record; I did not build that.
- `reseat` applies to voluntary moves. A table break keeps the time in both modes, as it always did.
- `scripts/ci/test-waitlist-deadlines.mjs` (a different harness) still installs and exercises the 2026-12-10 body of
  `commander_seat_waitlist_atomic`; the new body is proved only in `feeder-order-proof.sql` (same game keeps, other
  game restarts, a new player starts now). I did not extend that harness (its fixture has no game type or stakes).
- A player with a table seat but no mirrored game seat starts a new time when moved to another table; such a player is
  not on the feeder list (it reads game seats).

## 4. Break a short feeder into the main game

The existing endpoint could not express it: `commander_floor_break` takes only `{ game_id, expected }`, decides its own
plan, fills the table with the MOST open seats among every table of the game (a lower or sibling feeder included) and
walks players by seat number, so with too few seats the wrong players went to the list. I did not add an endpoint; the
same function and route take `order: 'feeder'`:
- players longest seated first (`seated_at`, then seat number; unknown time last);
- destinations only up the chain: the table the feeder feeds, then that table's target, and so on;
- players without a seat go to the head of the waitlist in that order (existing refusals stand: a timed session
  without a seat, or a recorded buy-in without a seat);
- games that fed the broken feeder get its parent; the feeder closes (existing `commander_floor_close_cash`);
- the preview hash is salted with the order and the chain, so a plain preview cannot confirm a feeder break;
- each move and waitlist row also carries `seated_at`; the answer carries `order:'feeder'` and `target_game_id`;
- P0409 "The feeder chain changed. Review the tables again." when the game is not a live feeder.
Without `order` the function behaves as before (the existing break proofs are rerun on the new body in CI and a plain
dry run is asserted in my proof).
`pages/api/games/[id]/break.js` accepts `order: 'feeder'` (anything else 400) and passes it in the plan. It still needs
a supervisor ROLE on the staff session (no PIN), exactly as before: a brush terminal gets 403.

- Planner `src/lib/commander/feederBreak.js`: `planFeederBreak(group, feederGameId)` (group = one entry of
  `must_move_groups` from GET `/games/must-move-status`, or its `chain`) returns
  `{ ok, reason?, feeder, target, chain, moves:[{ seat_id, player_name, player_id, seated_at, from_table, from_seat, to_game_id, to_table, to_seat }],
  unplaced:[...], relinked_tables, request:{ path, preview_body } }`; `feederBreakPath(id)`, `feederBreakPreviewBody()`
  = `{ dry_run:true, order:'feeder' }`, `feederBreakConfirmBody(expected, requestId)` = `{ expected, request_id, order:'feeder' }`.
  The planner is the instant preview; the server's dry run is the authority (the status read omits away or held
  players, the server does not), and the dialog confirms only the server's plan.
- Dialog `src/components/commander/waitlist/BreakFeederDialog.jsx`, SatinDialog id `waitlist-break-feeder`, registered.
  Props `{ group, feederGameId, onDismiss, onPreview(), onSubmit({ expected }) }`. It shows the local plan, calls
  `onPreview`, shows the server plan, confirms with its hash; a refused confirm or review shows the message and a
  Review Again key.

### Wiring (lead)
```js
const BreakFeederDialog = dynamic(() => import('../../../src/components/commander/waitlist/BreakFeederDialog'), { ssr: false });
import { feederBreakPath, feederBreakPreviewBody, feederBreakConfirmBody } from '../../../src/lib/commander/feederBreak';
// breakFeeder = { group, feederGameId }  (group from mustMoveData.must_move_groups)
const post = async body => {
  const response = await commanderFetch(feederBreakPath(breakFeeder.feederGameId), { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await readJson(response);
  if (!response.ok || !json?.success) throw new Error(extractApiError(json, 'Could Not Break The Table. Please Try Again.'));
  return apiData(json);
};
const previewFeederBreak = () => post(feederBreakPreviewBody());   // resolves { moves, waitlist, blocked, preview, order, ... }
const submitFeederBreak = async ({ expected }) => {
  const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
  const result = await post(feederBreakConfirmBody(expected, floorOperationKey(venueId, 'waitlist-break-feeder', { game: breakFeeder.feederGameId, expected })));
  finishFloorOperation(venueId, 'waitlist-break-feeder');
  setBreakFeeder(null); ['waitlist', 'tables', 'games'].forEach(broadcastChange); await fetchData();
  showBanner('sent', `Table Broken: ${result.moved} Moved, ${result.listed} On The Waitlist`);
};
```
Offer "Break Feeder" on a feeder row of `WaitlistMustMoveColumns.jsx` (and/or the Must Move page). The break route's
error shape is `{ error: { message } }` with no `code`; check that `extractApiError` reads it.

Observation, NOT changed: a PLAIN break of a feeder that has feeders of its own still leaves them pointing at the
closed game (the status read shows them unlinked). Only `order:'feeder'` re-stitches them.

## Files

New: the two migrations; `pages/api/waitlist/rename-game.js`, `split-table.js`; `src/lib/commander/waitlistRename.js`,
`feederOrder.js`, `feederOrderServer.js`, `feederBreak.js`; `src/components/commander/waitlist/SplitTableDialog.jsx`,
`BreakFeederDialog.jsx`, `FeederOrderSetting.jsx`; `tests/fixtures/waitlist-game-rename-split-proof.sql`,
`feeder-order-proof.sql`; `tests/unit/waitlistRenameSplit.test.js`, `feederOrderAndBreak.test.js`,
`waitlistFloorDialogs.render.test.js`; `docs/changelog/2026-12-22-waitlist-rename-split-feeder-order-and-feeder-break.md`.

Edited (expect merge conflicts with other lanes on the shared append-only files, all trivial):
`src/lib/commander/floorErrorMessage.js` (+7 messages), `tests/unit/floor-mustmove-closeout.test.js` (EXPECTED +7),
`scripts/ci/commander-schema-manifest.json` (+2 rpcs, rpcCount 149), `src/lib/commander/i18n/staff-es.json` (+16 at the end),
`src/components/commander/shared/staffRouteRegistry.js` (+2 dialog ids), `scripts/ci/test-floor-operations.sh`,
`pages/api/games/[id]/break.js`, `pages/api/settings.js`, `pages/api/dealer/session-action.js`,
`pages/api/dealer/player-scan-in.js`, `src/lib/commander/tableSeatMirror.js`, `tests/fixtures/tablet-untimed-move-proof.sql`
(grants the test service role SELECT on `commander_venue_settings`; production's service role already has it, verified).

Deviation from the brief: the rename/split proof is right after the merge proof block as asked. The feeder-order
migration is installed LATER in `test-floor-operations.sh` (after `20261214202500`), because it replaces functions that
those later migrations define (installed earlier it would be overwritten), and the proofs of the replaced functions are
rerun after it. Also two migration files instead of one, for that reason.

## Tests run (all on the pushed commit)

- `scripts/ci/test-floor-operations.sh` on a private PostgreSQL 16 as `nobody`: EXIT 0, every proof and all race scripts
  passed, both migrations installed twice, both `@live-proof` lines true.
- vitest, targeted: my three new files (52 tests) pass; `floor-mustmove-closeout`, `waitlistGameMerge`,
  `tableSeatMirror.law`, `staffRouteRegistry.law`, `staffSpanishCoverage.law`, `titleCase.law`, `commanderSchema.law`,
  `migrationColumnSafety.law` pass. Wider groups I ran because I edited shared files: 56 files that reference the edited
  API routes (994 tests) pass; 47 files that reference the waitlist routes and 55 law files that scan components or API
  routes pass except one test.
- The one failure: `tests/unit/w2c-no-anon-fallback.law.test.js` ("no client this repository builds has a missing key",
  names `../smarter-poker-commander/vendor/commander-shared/.../errorMonitoring.js`). It fails identically with my
  changes stashed: it comes from the symlinked `node_modules` of a worktree, not from this lane.
- `npm run lint:undef`: exit 0. `node scripts/ci/check-schema-manifest-freshness.mjs`: PASSED (155 tables, 149 RPCs).
  `node scripts/ci/check-sql-migration-laws.mjs`: 0 findings. `node scripts/staff-spanish-coverage.mjs`: 0 missing
  (also 0 for my new component files); `node scripts/title-case-scan.mjs` on the new files: 0.
- NOT run: the whole vitest suite (per the brief), `next build`, Playwright, anything against production.

## Not verified

- No end-to-end run on the live desk: the dialogs are not wired (lead's file) and the migrations are not installed.
  The dialogs were rendered and driven in jsdom (render test) and screenshotted in headless Chrome from a static
  harness with the repo CSS (Tailwind base not applied there), not inside the running app.
- The new and replaced functions have run only on the CI fixture schema, never on production's schema. Against
  production I checked only that the five replaced bodies match, that `commander_game_types` has `short_code` and
  `is_active`, that `commander_waitlist_game_key` exists, and that the service role reads `commander_venue_settings`.
- The two new routes and the break route's `order` were tested with mocked auth, signer and database, not over HTTP.
