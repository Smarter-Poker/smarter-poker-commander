# HANDOFF: lane "server"

Branch `agent/waitlist-followup-server`, one commit `ebfde886` on top of `f592b439` (PR #831 head), pushed.
Worktree `/home/claude/wt-server`. No pull request, nothing installed in production, `desk.js` not touched.

## Read this first

1. **Production still has four split lists** (read only, 2026-12-23 ~03:30 UTC), all at venue 1996, 14 waiting entries:
   `nlh 1/2` (4) tied to `nlh12 1/2` T1; `nlh 2/5` (4) tied to `nlh25 2/5` T2; `plo 1/2/5` (3) tied to `plo125 1/2` T3;
   `pl 2/5/10` (3) tied to `plo2510 2/5` T4. Every one of those 14 entries has a `commander_audit_logs` row
   (`changes ? 'game_type'`) at 2026-12-23 02:04 UTC: Edit Game renamed them one PATCH at a time. That confirms the
   cause and shows the incident was four lists, not one. Nothing in this branch repairs them; Merge Game does.
2. **One migration needs installing**: `supabase/migrations/20261223053130_commander_waitlist_name_lock_and_merge_undo.sql`.
   Until it is installed: the API name lock works (it is JS), `split-lists` works, the history drawer works,
   merge roles work; `undo-merge` fails (function missing) and merges answer without `request_id` / `undo_until`.
3. **Conflicts to expect when you combine lanes**: `src/lib/commander/floorErrorMessage.js`,
   `tests/unit/floor-mustmove-closeout.test.js` (EXPECTED map), `scripts/ci/commander-schema-manifest.json`
   (`rpcCount` 147 to 148, `tableCount` 155 to 156), `scripts/ci/test-floor-operations.sh`,
   `src/lib/commander/i18n/staff-es.json` (30 entries appended at the end).
4. **I changed an existing test**: `tests/unit/waitlistGameMerge.test.js` mocked the database client as `{ rpc }` only.
   merge-game and main-game now read the room's settings row, so the mock gained a `from` for that read. No
   assertion was changed.

## The rule I chose for item 1 (differs slightly from the brief's suggestion)

The brief suggested "game_id follows or is cleared; a change that leaves game_id on a different game is refused".
That alone would still allow the incident: an old desk bundle renaming the waiting players of a running game would
succeed with `game_id` cleared, and the table would again sit on one column with its players on another. Also,
31 of 45 live entries in production have no `game_id` at all (nothing ties an entry to a game that opens later), so
a rule that only looks at `game_id` misses them. The rule is therefore by name first:

- A waiting or called cash entry **cannot change name while a cash game in play has its current name** (tied by
  `game_id` or not). API: 409 `GAME_IN_PLAY`, "This Game Is Running. Its Name Cannot Change While It Is In Play".
  Database: P0409.
- Any other live entry (an interest list, or an entry that is already split) may be renamed; `game_id` then follows
  to the oldest cash game in play under the new name, or is cleared.
- A live entry may never be tied to a game in play under a different name (database P0409 `WAITLIST_GAME_MISMATCH`).
- A new entry, or one restored from removed/passed, that is tied to a game in play under another name **takes that
  game's name** (not refused). This covers a join or a Restore that races a merge.
- Entries that are already split keep working: a write that changes neither name nor `game_id` is never refused.

Consequence to know: there is no way to move one player off a running game's list by PATCH. No screen does that
today (the only caller of PATCH with `game_type` is Edit Game). If you want such a move later, it needs its own
RPC that sets `commander.waitlist_relabel` (see the trigger) or removes and re-adds the player.

Writers reviewed: `[id].js` PATCH (changed), `index.js` and `public-join.js` inserts (tie by matching name; no change),
`games/interest-trigger.js` (ties only entries whose name matches the new game; no change), `checkin.js`,
`sms-reply.js`, `seat.js`, `[id]/seat.js`, `call.js`, `pass.js`, `self-action.js`, `arrive.js`, `webhooks/twilio/inbound.js`,
`squads/[id]/submit.js`, `floor/seat-hold-action.js`, `dealer/player-scan-in.js`, `close-day.js`,
`tournaments/[id]/convert-waitlist.js`, `waitlistTimeout.js`, `remoteHold.js`, `roomSnapshot.js` (none write a name or
`game_id`), `table-changes.js` (does not write `commander_waitlist`), and the RPCs `commander_floor_break` (ties to a
destination with the same name), `commander_floor_open`, `commander_claim_seat_open_call`,
`commander_seat_waitlist_atomic`, `commander_waitlist_reorder`, `commander_close_waitlist_interest` (status/position
only), `commander_waitlist_merge_games` (replaced, see below).

## What was built

| Item | Files |
|---|---|
| 1 Name lock | `src/lib/commander/waitlistNameLock.js`, `pages/api/waitlist/[id].js`, trigger `ab_waitlist_game_name_lock` + `commander_guard_waitlist_game_name()` + `commander_waitlist_active_game(integer,text[])` in the migration |
| 2 Split scan | `src/lib/commander/waitlistSplits.js`, `pages/api/waitlist/split-lists.js` |
| 3 Undo | migration (table `commander_waitlist_merge_undo`, replaced `commander_waitlist_merge_games`, new `commander_waitlist_undo_merge`), `pages/api/waitlist/undo-merge.js` |
| 4 Pace across a merge | `src/lib/commander/waitlistMergedNames.js`, `src/lib/commander/waitEstimate.js`, `pages/api/ai/wait-time/[venueId].js` |
| 5 Desk history | `src/lib/commander/waitlistDeskHistory.js`, `pages/api/waitlist/audit-trail.js`, `src/components/commander/waitlist/WaitlistHistoryDrawer.jsx` |
| 6 Who may merge | `src/lib/commander/waitlistMergeRoles.js`, `merge-game.js`, `main-game.js`, `undo-merge.js`, `pages/api/settings.js` (validation), `WaitlistSecondaryModals.jsx` (control) |
| Shared | `floorErrorMessage.js` (+7 messages), `staff-es.json`, schema manifest, `scripts/ci/test-floor-operations.sh`, `docs/changelog/2026-12-22-waitlist-name-lock-merge-undo-and-history.md` |

## Desk wiring the lead must add (desk.js)

Nothing is required for items 1, 4, 5 and 6: they work with the desk as it is. Three things are yours:

### A. Undo after a merge
The merge answer (`POST /api/commander/waitlist/merge-game`, `data`) now also has
`request_id` (uuid, the merge's own request id) and `undo_until` (ISO timestamp, merge time + 10 minutes).
A replayed merge (`replayed: true`) carries the same two values.

```
POST /api/commander/waitlist/undo-merge
body: { venue_id, request_id: <new uuid for this undo>, merge_request_id: <data.request_id of the merge>, staff_pin }
200:  { success: true, data: { undone: true, merge_request_id, game_types: [...board labels now],
        label, merged_label, restored_waiting, restored_duplicates, restored_tables, signed_by, signed_by_name,
        replayed? } }
409:  { success: false, error: { code: 'MERGE_CHANGED' | 'MERGE_UNDO_EXPIRED' | 'MERGE_ALREADY_UNDONE', message } }
404:  merge not found.  403: role or PIN.  400: bad ids / PIN shape (same shapes as merge-game).
```
On 200 do what the merge success path does: `setCustom(prev => ({ ...prev, gameTypes: data.game_types }))`,
`fetchData()`, `broadcastChange('waitlist')`. Show the Undo key only while `Date.now() < Date.parse(undo_until)`.
Retry an uncertain answer with the same `request_id`. Same PIN dialog and same roles as the merge.

### B. Edit Game: handle the server refusal
`PATCH /api/commander/waitlist/:id` with `game_type`/`stakes` can now answer
`409 { error: { code: 'GAME_IN_PLAY', message: 'This Game Is Running. Its Name Cannot Change While It Is In Play' } }`
(or `WAITLIST_GAME_MISMATCH`). `handleRenameGame` already shows `extractApiError` for a failed rename, so the text
appears as "Failed To Rename N Of M Entries: ...". Optional: show the message on its own and point to Merge Game.

### C. Split scan (optional banner)
```
GET /api/commander/waitlist/split-lists?venue_id=<id>      (desk roles: owner, manager, admin, dualrate, floor, brush)
200: { success: true, splits: [...], data: { venue_id, splits: [...] } }
split: { from: { game_type, stakes, label, waiting }, into: { game_type, stakes, label, game_id, table_numbers: [n] } }
```
`label` is `gameLabelFromParts(...)`, the same label form `mergeChoices` and the merge dialog use. To offer the fix:
open the merge dialog for `into.label` with `from.label` preselected; the merge call is
`{ from_game_type: from.game_type, from_stakes: from.stakes, into_game_type: into.game_type, into_stakes: into.stakes }`.

### D. Desk history (already live in the drawer, for reference)
`GET /api/commander/waitlist/audit-trail?venue_id=` gains
`data.game_events: [{ id, action, title, details: string[], signed_by, created_at, merge_request_id?, undo_until? }]`
(last 7 days, newest first, 50 at most) for `waitlist_games_merged`, `waitlist_merge_undone`,
`waitlist_main_game_set`, `waitlist_manual_seat_move`. The drawer prints them above the removed names; no props changed.
For your move-seat rows it prints "Player Moved: T7 Seat 1 To T4 Seat 3", the player's name (`target_name`, shown only
to desk roles, since audit-trail answers any staff session) and "Signed By <actor_name>". **It reads the signer from
`actor_name`**: if `move-seat` writes only `staff_id`, the line will say "Signed By Floor Staff". I could not check
your route (not in my base).

### E. Who may merge (already live in the settings dialog, for reference)
Desk Customization gains a "Merge Games" tab. It writes `mergeRoles` into the dialog's draft, so your existing
`onSaveSettings -> saveCustomization(newCustom)` sends it in `desk_customization`; `PUT /api/commander/settings`
validates it (list of role names known to `roleGuard.js`, else 400 "Merge Roles Must Be A List Of Staff Roles").
That save is manager-only already, so a brush cannot grant itself the role. Absent setting = supervisor roles;
`[]` = owner/manager/admin only. The signer must still hold a waitlist or games permission (`requireDeskGameSigner`).
If the settings row cannot be read, merge/main-game/undo answer 500 rather than guess.

## Migration to install

`supabase/migrations/20261223053130_commander_waitlist_name_lock_and_merge_undo.sql` (one file, idempotent, has
`-- @live-proof:`). It creates `commander_waitlist_merge_undo`, `commander_waitlist_active_game`,
`commander_guard_waitlist_game_name` + trigger `ab_waitlist_game_name_lock` (BEFORE INSERT OR UPDATE OF game_type,
stakes, game_id, status, venue_id), replaces `commander_waitlist_merge_games` (same signature) and adds
`commander_waitlist_undo_merge(p_venue int, p_key uuid, p_signer uuid, p_merge_request uuid)`.
`CREATE TRIGGER` takes a brief lock on `commander_waitlist` (lock_timeout 2s).

Things the merge now does differently (same answer keys plus two): records a snapshot row; an entry of the dropped
name that was tied to a game in play under a third name is re-tied to the merged game; audit metadata gains
`feeder_tables` and `undo_until`.

What "undo" restores: names of games and tables the merge renamed, each moved player's name / place / `game_id`,
entries removed as duplicates (back to waiting or called), places in line of the kept list, the board
(`gameTypes`, only if the merge changed it), main/feeder links (only if the merge set them), closed-list rows the
merge cleared. It refuses (nothing half done) if any of those rows changed, e.g. a moved player was seated, called
or removed, someone else in the kept list was seated (places renumber), the board was edited, a main game was
changed, a renamed game closed. A player who joined after the merge does not block it and stays on the kept list.

## SQL to list existing splits across all venues (read only)

```sql
select w.venue_id, w.game_type as from_type, w.stakes as from_stakes, count(*) as waiting,
       g.game_type as into_type, g.stakes as into_stakes, g.id as game_id, g.status, t.table_number
from commander_waitlist w
join commander_games g on g.id = w.game_id and g.venue_id = w.venue_id and g.status in ('waiting','running','breaking')
left join commander_tables t on t.id = g.table_id
where w.status in ('waiting','called')
  and commander_waitlist_game_key(w.game_type, w.stakes) <> commander_waitlist_game_key(g.game_type, g.stakes)
group by 1,2,3,5,6,7,8,9
order by 1, 4 desc;
```
This finds entries tied by `game_id`. It cannot find a list whose entries were never tied to a game (no `game_id`)
and were renamed away; those are indistinguishable from an ordinary interest list.

## Each fix: what was broken, why, how fixed, what pins it

1. **Lists split from their tables.** Broken: `PATCH /waitlist/:id` accepted `game_type`/`stakes` for an entry
   waiting on a game in play; the database had no rule either. Fixed: `planEntryGameChange` in the route and trigger
   `ab_waitlist_game_name_lock`. Pinned: `tests/unit/waitlistNameLock.test.js` ("refuses the incident", real handler
   and real auth against the in-memory database) and proof sections 1 to 4 of
   `tests/fixtures/waitlist-name-lock-and-merge-undo-proof.sql`.
2. **A merge could not be taken back.** Fixed as above. Pinned: proof sections 5 to 9 (every waitlist row, game,
   table and the board compared whole before the merge and after the undo; refusals for seated player, newer main
   game, ten minutes, second undo), `tests/unit/waitlistMergeUndo.test.js`.
3. **A merged list lost its pace.** Evidence: `venueMinutesPerPosition` reads `commander_waitlist` rows with
   `status='seated'` filtered by `game_type ILIKE <the list's type>`; the merge renames only waiting/called rows,
   so seatings filed under the dropped type stop counting and the list falls back to the room-wide pace. The
   wait-time predictions (`/api/ai/wait-time`) key `commander_waitlist_history` by exact type and stakes, same
   loss. `commander_wait_time_predictions` is not read or written anywhere in this repo. Fixed without rewriting
   history: merges still in force (last 30 days, not undone) say which names are one game. Pinned:
   `tests/unit/waitlistMergedHistory.test.js` (25 minutes before, 8 after the merge, 25 again once undone).
   Limits: needs the migration (the record table); merges made before it is installed carry no record, so the four
   production lists will not get this for seatings filed under their old names; the pace cache is 10 minutes per
   server instance.
4. **Merges and main game changes were not in the desk history.** Fixed and pinned in
   `waitlistMergedHistory.test.js` and `waitlistFollowupScreens.test.js`.
5. **Merge authority was fixed in code.** Fixed and pinned in `waitlistMergeUndo.test.js` (all three routes follow
   the room) and `waitlistFollowupScreens.test.js` (the control saves through the dialog's Save).

## Tests run, with results

- `PG_BIN=/usr/lib/postgresql/16/bin ... bash scripts/ci/test-floor-operations.sh` as `nobody`: **exit 0**, twice
  (PostgreSQL 16 locally; the script's own comment says CI uses 17). It installs my migration twice, checks the
  `@live-proof` is false before and true after, and reruns the merge proof and the close proof under the new
  trigger; the script's later race tests also ran with the trigger installed.
- `npx vitest run` on my five new files plus `waitlistGameMerge`, `floor-mustmove-closeout`,
  `staffSpanishCoverage.law`, `commanderSchema.law`, `schemaAwareApiRoutes`, `waitlist-remove-is-restorable`:
  **11 files, 129 tests, all pass**.
- A wider targeted run of the 110 existing unit files that mention the files I changed: **109 pass, 1 fails**:
  `tests/unit/w2c-no-anon-fallback.law.test.js` ("no client this repository builds has a missing key"). It fails the
  same way with my tracked changes stashed: the symlinked `node_modules` makes the vendored file resolve as
  `../smarter-poker-commander/vendor/...`, which the test does not recognise as vendor. I believe it is a worktree
  artifact; I did not confirm that in a normal checkout.
- `npm run lint:undef`: exit 0. `node scripts/ci/check-schema-manifest-freshness.mjs`: passed (156 tables, 148 RPCs).
  `node scripts/ci/check-sql-migration-laws.mjs`: 0 findings. `node scripts/staff-spanish-coverage.mjs`: 0 missing.
  `scripts/title-case-scan.mjs` on my files: 0.
- The whole vitest suite was NOT run (per the brief).

## Not finished, or not verified

- **Nothing was run against production.** The SQL is proved only on the local fixture schema. The fixture has no
  `recalculate_waitlist_positions` or `commander_set_waitlist_deadlines` triggers, which production has; I read
  both and expect no conflict (the undo changes none of the columns the deadline trigger guards; a removal after
  a merge renumbers places and so correctly blocks the undo), but that is reasoning, not a test.
- **No screen was looked at.** The history rows and the Merge Games tab are covered by jsdom render tests only; no
  browser, no screenshot, no check against the satin standard by eye. The settings dialog and the drawer are older
  inline-styled surfaces, not satin primitives; I matched them (raised keys, navy faces, cobalt for selected) and
  did not convert them. Dan's standing rule is to see designs before they are published.
- **Undo has no desk key** until you add wiring A. The route and RPC are done.
- **The split scan has no desk surface** until you add wiring C.
- **The four production splits are not repaired.**
- Spanish: the waitlist components are not in `SPANISH_COVERED_FILES`; I added entries for my new strings anyway.
  The event titles are composed on the server and rely on the template entries (`Lists Merged: {{1}} Into {{2}}`);
  I did not check them in a Spanish session.
- Restoring a removed entry that has no `game_id` and carries a name that was since merged away brings that old
  name back as a one-player list. With no tie to a game the database cannot tell where it belongs. Not fixed.
- `move-seat` history rows are built from the shape you described; untested against your route.
