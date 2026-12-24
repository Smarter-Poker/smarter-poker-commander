# HANDOFF: lane "displays"

Branch `agent/waitlist-followup-displays`, pushed, one commit `ce5924ca` on top of `f592b439`.
Worktree `/home/claude/wt-displays`. No migration, no production write, no pull request.
`pages/commander/waitlist/desk.js` is untouched.

## 1. What was built

### New files
- `src/lib/commander/roomGameNames.js`: the desk's naming rule and column key, off the desk. Only calls
  `gameChoiceTitles` / `waitlistGameKey`; it defines no second rule.
  `readRoomGameCatalog(db, venueId)`, `cachedRoomGameCatalog` (60 s per room, tablet poll only),
  `publicGameCatalog`, `roomGameKey(row)`, `roomGameTitle(catalog, type, stakes)`, `roomGameTitles(rows, catalog)`,
  `withRoomGameTitles`, `boardGameColumns({ gameTypes, tables, waitlist, catalog })`, `waitlistByRoomTitle`.
- `src/lib/commander/mustMoveStatusRead.js`: `readMustMoveStatus(db, venueId, { alertsOnly })`. The body of
  GET `/api/commander/games/must-move-status`, moved out of the route unchanged except for alert generation.
- `src/lib/commander/feederDisplay.js`: `feederRouteLabel`, `feederBoards` (TV), `tabletFeederStatus` (tablet),
  `feederMoveLine`, `withFeederRows` (TV paging).
- `src/lib/commander/tabletFeederRead.js`: `tableIsInFeederLine`, `readTabletFeederStatus`.
- `src/components/commander/tablets/TabletFeederPanel.jsx`: the tablet panel.
- `src/components/commander/waitlist/FeederMoveAlerts.jsx`: desk alert bar (NOT mounted; see section 2).
- `tests/unit/waitlistFollowupDisplays.test.js`, `tests/unit/waitlistFollowupDisplaysApi.test.js`.
- `docs/changelog/2026-12-22-waitlist-followup-displays.md`.

### Changed files
`pages/api/games/must-move-status.js` (GET calls the shared read), `src/lib/commander/waitlistMerge.js`
(`nextFeederMoves`), `src/lib/commander/tvWaitlistRead.js`, `pages/api/displays/room-board.js`,
`pages/commander/displays/waitlist.js`, `styles/WaitlistDisplay.module.css`, `pages/commander/displays/combined.js`,
`pages/commander/displays/embed.js`, `pages/api/public/embed-feed.js`, `pages/api/waitlist/venue/[venueId].js`,
`pages/api/waitlist/[id].js` (GET only: one added field), `pages/commander/waitlist/status/[id].js`,
`pages/api/waitlist/call.js`, `pages/api/waitlist/[id]/call.js`, `pages/api/waitlist/sms-reply.js`,
`pages/api/dealer/tablet-data.js`, `pages/commander/dealer/[tableNumber].js`, `pages/commander/tablet/[tableNumber].js`,
`pages/commander/player/[tableNumber].js`, `src/components/commander/tablets/TabletFeltIdentity.jsx`,
`pages/api/games/[id]/must-move-notify.js`, `pages/api/settings.js`, `pages/commander/settings.js`,
`src/components/commander/settings/SettingsSecondarySections.jsx`, `src/lib/commander/venueSettings.js`,
`src/lib/commander/floorAttention.js`, `src/lib/commander/mustMoveChain.js`,
`src/components/commander/floor/FloorSuggestions.jsx`, `pages/commander/must-move.js` (React key only),
`src/lib/commander/tvBilingual.js`, `src/lib/commander/i18n/staff-es.json` (20 entries appended).
Tests updated for intended changes: `tests/unit/floor-attention-endpoint.test.js` (row label now names seats),
`tests/unit/w2c-waitlist-read-is-readonly.test.js` (`mobile_games[].title`),
`tests/unit/tablet-player-action-entry.test.js` (import map gains TabletFeederPanel).

### Possible merge conflicts with other lanes
- `pages/api/games/must-move-status.js`: the whole GET body (old lines about 91 to 342) is now
  `readMustMoveStatus` in `src/lib/commander/mustMoveStatusRead.js`. If the floor lane edited that GET body, apply
  its edit inside the new file.
- `pages/api/waitlist/[id].js`: I added one line (`game_title`) in the GET response and one import. The server
  lane owns PATCH there.
- `src/lib/commander/waitlistMerge.js`, `mustMoveChain.js`, `pages/commander/must-move.js`,
  `src/lib/commander/i18n/staff-es.json` (appended at the end; other lanes append there too).

## 2. Desk wiring the lead must add (desk.js is not touched)

The desk already holds everything needed (`mustMoveData`, `mmGroups`, `handleMoveMustMove`, the settings payload).
No new request and no new timer.

```jsx
const FeederMoveAlerts = dynamic(() => import('../../../src/components/commander/waitlist/FeederMoveAlerts'), { ssr: false });

// state: read the room switch from the settings payload the desk already fetches (GET /api/commander/settings)
// settingsPayload.feeder_move_text_enabled === true  ->  setFeederTextOn(true)

// render, next to <HostAlertsBar venueId={venueId} />
<FeederMoveAlerts
  alerts={mustMoveData?.move_alerts}
  textEnabled={feederTextOn}
  busyKey={null}
  onReview={alert => {
    const chain = mmGroups.flatMap(group => group.chain || []);
    handleMoveMustMove(
      chain.find(game => String(game.id) === String(alert.must_move_game_id)),
      chain.find(game => String(game.id) === String(alert.target_game_id)),
      alert.seat,
    );
  }}
/>
```

- Props: `alerts` (the `move_alerts` array), `onReview(alert)` (omit to hide the key), `actionLabel` (default
  "Move Player"), `busyKey`, `max` (default 3), `textEnabled` (default false), `send` (default `commanderFetch`).
- `handleMoveMustMove` moves on press and seats the player in `targetGame.open_seats[0]`. With one open seat that
  equals `alert.suggested_seat`. With two or more ready alerts for one table, the second alert's
  `suggested_seat` differs from `open_seats[0]`; the desk refetches after each move, so pressing them in order is
  correct. If the lead wants the exact seat, pass `alert.suggested_seat` as `target_seat_number`.
- Alert shape (unchanged fields, new semantics): `{ game_type, stakes, must_move_game_id, target_game_id,
  from_table, to_table, seat, player_name, from_seat, suggested_seat, open_seats }`. There is now ONE alert per
  open seat, so two alerts can share `must_move_game_id`; key by `feederAlertKey(alert)` (exported).
- Text Player posts `POST /api/commander/games/<must_move_game_id>/must-move-notify`
  `{ source: 'feeder_alert', seat_id, destination_table, destination_seat }`. Answers:
  200 `{ data: { notified, sms_sent, reason?, already_notified?, must_move_notice } }`,
  409 `{ error: { code: 'FEEDER_TEXT_OFF' } }` when the room switch is off.
  That route requires a supervisor role and the `manage_must_move` floor permission (existing rule, unchanged);
  a brush without it gets its 403 message on the key.
- When the bar is mounted on the desk, run `node scripts/staff-spanish-coverage.mjs` again. Spanish entries for
  its strings are already appended; I could not confirm coverage picks them up until the desk imports it.

Nothing else needs desk wiring. The TV, tablets, public list, status page, texts and Settings switch are live in
their own files.

## 3. Migrations to install

None. No SQL, no RPC, no schema manifest change.
The room switch is stored in the existing `commander_venue_settings.desk_customization.tc_config`
(`feeder_move_text_enabled`), through the existing settings PUT.

## 4. Item 1, per surface: names and merged lists

Root cause: every surface off the desk built its own label from the code and blinds and grouped by its own key.
Fix: all of them now go through `roomGameNames.js`. Pinned by
`waitlistFollowupDisplays.test.js` ("the room name of a game, off the desk", "the waiting-list board columns") and
`waitlistFollowupDisplaysApi.test.js` ("public surfaces carry the room name and one list per game").

| Surface | Before | Now | Verified |
| --- | --- | --- | --- |
| TV waiting-list board (`displays/waitlist.js`) | "PLO2510 2/5"; grouped by upper-case type plus stakes; configured labels split on the first space | room name; one column per desk key; catalog read with the lists | screenshot + tests |
| Combined display (`displays/combined.js`) | "2/5 PLO2510"; "$1/$3" and "1/3" were two lists | room name, one list | tests only |
| Public waiting list (`/api/waitlist/venue/[venueId]`) | grouped by lower-case type; no name | one list per desk key; `waitlists[].title`, `mobile_games[].title` added | tests only |
| Embed feed (`/api/public/embed-feed`) and `displays/embed.js` | code and stakes | `title` on `games`, `cash_games`, `waitlist_summary`; embed page prints it | tests only |
| Player status page (`status/[id].js`, GET `/api/waitlist/[id]`) | "$2/$5 PLO2510" | `game_title` from the server; page prints it | screenshot (mocked API) + source test |
| Seat-call text and push (`waitlist/call.js`, `waitlist/[id]/call.js`) | "2/5 PLO2510" | room name | source test only; no text sent |
| Text replies (`waitlist/sms-reply.js`) | "2/5 PLO2510" | room name | source test only |
| Table tablet felt and player page | "PLO2510 · 2/5" | `table.game_title` from tablet-data | code + source test; not re-shot after this change |

After a merge the merged-away name has no rows and no board label (the merge RPC moves them), so none of these
surfaces can print it; the column test "after a merge there is no column left for the name that was merged away"
pins the grouping side.

Wording change to know about: where a game has no catalog name, the fallback is the desk's ("NLH 1/3"), not the
old text order ("1/3 NLH"). The seat-call fallback for a missing game type is "NLH"/"OPEN", not "CASH GAME".

## 5. Item 2: Feeder List on the TV board

- Data: `feeder_lists` in `room-board?section=waitlist` (paired TV) and in the new
  `room-board?section=board-extras` (staff screen; also returns `game_catalog`). `section=game-names` returns the
  catalog only (combined display). The must-move read runs only when the room has a feeder game.
- Names follow the room's show-names setting for displays (short names when off). No seat, player or game ids.
- Rendered as rows inside the game's own list under the waiting players, so it pages and scales with the list:
  heading "Feeder List" plus "T6 · T7 To T4", then position, name, "T6 · Seat 2".
- Dealer rotation / table break (`FloorStatusStrip`) is still in the bottom bar; a source test pins the order.
- Cost on a staff screen: one extra request per board refresh. Paired TVs: none.
- A failed feeder or catalog read prints no feeder list / code names and never fails the board.

## 6. Item 3: Feeder list on the table tablets

- `tablet-data` returns `feeder_status: { feeder, main }` to staff and the table's own paired tablet only (never
  the public view), cash tables only. Shapes are documented in `feederDisplay.js`.
- No extra read for a table outside every chain: the tablet's existing games query now also returns the room's
  feeder games. A table in a chain runs the shared must-move read on each poll.
- `TabletFeederPanel` is mounted on `dealer/[tableNumber].js` and `tablet/[tableNumber].js`:
  feeder table: "Feeder Of T4", next in line, this table's next player and position, expandable list with
  "This Table" marks; main table: "Main Game", "6 In The Feeder Line", who is due each open seat.

## 7. Item 4: auto-move alert

What was broken: `move_alerts` named the first player of EVERY feeder whenever the target had any open seat, so two
feeders and one seat gave two "ready" players and the second was wrong. Why: alerts were built per feeder, not per
seat. Fix: `nextFeederMoves(chain)` pairs each open seat with the next player of the shared line. Pinned by
"moves that are ready" and "must-move read: one alert per open seat".

- (a) Feeder tablet: a prominent "Move To Main Game" alert naming player, from seat, table and seat, only for the
  feeder whose player is actually due. Pinned by "a feeder is not told to move its player while an earlier player
  at another feeder is due the only seat".
- (b) Existing alert path: Needs Attention rows read "Table 7 Seat 1 To Table 4 Seat 5"; `nextFeederLine`
  (FloorSuggestions) adds the seat; duplicate React keys fixed in FloorSuggestions and the Must-Move page;
  `FeederMoveAlerts` for the desk (section 2).
- (c) Text: Settings, Waitlist & Floor, "Text Feeder Players When A Main Seat Opens", OFF by default. It is
  STAFF-PRESSED, not automatic: with no polling job there is no server event to send from, and a send on a read
  would break the read-only GET. The key uses the existing must-move notice route (verified phone lookup,
  destination check, carrier suppression, global send guard). Added there: refused unless the room switch is on;
  no repeat text for the same player and seat inside the grace window; names the seat.
  Also fixed at the root: that route ignored the room's Text Messages switch for every caller; it now sends
  nothing while it is off. Pinned by "feeder move text" tests.
- Nothing moves a player. The notify route writes only the notice on the game row and an activity line (pinned).

## 8. Tests and checks run

- `npx vitest run tests/unit/waitlistFollowupDisplays.test.js tests/unit/waitlistFollowupDisplaysApi.test.js`:
  35 passed.
- 211 existing test files that reference the changed files: all pass except one that also fails on the base
  commit: `tests/unit/w2c-no-anon-fallback.law.test.js` ("no client this repository builds has a missing key").
  I confirmed it fails with my changes stashed; I did not investigate it.
  That run was before the last two edits (hygiene fix, tablet game title); after them I re-ran only the affected
  files plus the copy, Spanish, Title Case, satin and palette law tests (all pass), not the 211 again.
- `npm run lint:undef`: clean. `node scripts/ci/check-schema-manifest-freshness.mjs`: passed.
  `node scripts/ci/check-sql-migration-laws.mjs`: 0 findings. `node scripts/staff-spanish-coverage.mjs`: 0 missing.
  `node scripts/scan-api-hygiene.mjs`: 0/0/0.
- `node scripts/scan-flat-buttons.mjs` reports 1 in `pages/commander/tournaments/[id]/settings.js`, a file I did
  not touch; I did not check whether that is the allowed ratchet.
- Commit hooks ran normally (no `--no-verify`).
- NOT run: the whole vitest suite (per the brief), `next build`, `scripts/ci/test-floor-operations.sh` (no SQL).

## 9. Screenshots (`/home/claude/shots/displays/`, script `shoot-displays.mjs`, every API mocked)

- `1-tv-waiting-list-board.png`, `2-tv-plo-card-feeder-list.png`: TV board, room names, one PLO 2/5/10 column for
  tables 4 · 6 · 7 from three spellings, Feeder List under it.
- `3-dealer-tablet-t6.png` (feeder, alert, list open), `3-dealer-tablet-t7.png` (feeder, no alert),
  `3-dealer-tablet-t4.png` (Main Game). The dealer page's own table area shows "Could Not Load Dealer Table" in
  these: my fixture does not mock that page's other reads. The panel itself rendered from mocked `feeder_status`.
- `4-table-tablet-t6.png`: table tablet with alert and Feeder Of T4.
- `5-player-status-page.png`: status page reading "PLO 2/5/10".

Verified visually: TV board, both tablet pages' panel, status page. By code and tests only: combined display, embed
page, Settings switch, `FeederMoveAlerts` bar, Needs Attention rows, FloorSuggestions, player tablet page, the
Spanish TV strings. The TV shots were taken before `withFeederRows` was moved from the page into
`feederDisplay.js` (same code, unit tested) and the tablet shots before the felt showed the room name.

## 10. Not finished or not verified

1. Nothing was exercised against a real database or PostgREST. In particular the new tablet-data filter
   `.or('table_id.eq.<id>,parent_game_id.not.is.null')` is standard PostgREST syntax but was only run against
   mocks. If it were rejected, that sub-query fails soft (the tablet still loads) but incoming seat holds matched
   by game would stop matching. Check one paired tablet after deploy.
2. No text message was sent in any test environment. The feeder text is proven with mocked Twilio only.
3. The Hub's public waiting-list page lives in another repository. It still prints `game_type` and `stakes`; it
   must be changed to print the new `title` (and `mobile_games[].title` in the join picker). Until then the public
   page still shows the code, although the list is now grouped correctly.
4. Player-facing surfaces still labelled by code, not in this lane's list and not changed: `pages/commander/kiosk.js`,
   `pages/commander/check-in/[code].js`, `GET /api/waitlist/my`, the bust-offer cash games on
   `pages/commander/tournaments/[id]/public.js`, the dealer page's staff header line, the push payload fields
   (`game_type`, `stakes` data keys are unchanged on purpose; only the message text changed).
5. The TV board's offline snapshot keeps the game catalog but not feeder lists: a board running from its snapshot
   shows no feeder list.
6. A table in a must-move chain runs the full must-move read (about five queries) on every tablet poll, and a
   staff-session TV does one extra request per refresh. No cache was added for the must-move read.
7. `FeederMoveAlerts` is not mounted anywhere until the lead wires it (section 2); its Text Player key has unit
   tests for the request and the answer, not a rendered test.
8. The desk "Move Player" wiring moves on one press through the desk's existing handler; I did not add a
   confirmation step.
9. Spanish wording for the new strings is mine and unreviewed.
