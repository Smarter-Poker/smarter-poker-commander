# Tournament Clock Builder: Preset Locking, Sharing Between Rooms And Usage

A slice of the Tournament Clock Builder on Tournament Clocks (`/commander/displays?filter=clock`).

## What A Room Can Now Do

- **Lock a preset.** An owner or manager (and the legacy `admin` role, which reads as a manager) can Lock Preset and Unlock Preset. A locked preset shows a Locked badge on its card and in the editor. Every supervisor can still choose it, preview it, duplicate it, export it and set it as the room default; only owner and manager can rename it, re-theme it, change its layout or options, delete it or unlock it. The gallery hides Customize Preset and Delete Preset for anyone else, and the editor opens read-only if a preset is locked while it is open.
- **Export and Import.** Export downloads the selected preset as `<name>.clock.json` (format `smarter-poker-clock-preset`, version 1): name, colours and display options only, never ids, venue, lock or usage. Import (beside New Preset) creates a new, unlocked, non-default preset in the current room.
- **Copy To Another Room.** Shown when the signed-in account is a supervisor in another room (owner of an active or trialing subscription there, or an active owner, manager, admin, dual rate or floor staff row). The copy is created in the target room only after the server checks the caller's role there.
- **Last Used.** Every saved preset card shows Last Used (latest save or clock screen load), or Never.
- **Tile Usage (owners).** A Tile Usage key in the gallery shows which tiles this room's presets place and how many clock screen loads showed each tile, plus each preset's loads and Last Used. Scoped to the owner's current room.

## How It Is Enforced

- `src/lib/commander/clockPresetSharing.js` holds the rules used by the server and the screens: who may lock, who may edit a locked preset, the import and copy sanitiser, image rules, usage counting and the tile summary.
- Storage is two server-owned keys in `commander_clock_presets.display_options` (jsonb), so **no schema change**: `lock` `{ locked, by_role, at }` and `usage` `{ saves, loads, last_saved_at, last_loaded_at, tiles }`. The API strips both from every request body and carries the stored values forward; a client cannot lock, unlock or set counts through `display_options`.
- `pages/api/clock-presets.js`: PUT and DELETE read the preset first. A content change or delete of a locked preset by a supervisor who is not owner or manager answers 403 `This Preset Is Locked. Only An Owner Or Manager Can Change It`; a lock change by such a role answers 403 `Locking Presets Is Not Available For Your Role`. Choosing a default is not a content change. Every PUT now writes only over the version it checked (`updated_at`), so a lock or save that lands in between answers 409 `This Preset Changed. Reload And Try Again` instead of being undone, and the room's previous default is cleared only after the new default is written. Unlocked presets behave exactly as before, plus a save count.
- `pages/api/clock-preset-share.js` (new): GET lists the other rooms for Copy To Another Room; POST `import` and `copy`. Both rebuild the preset key by key (known keys of the right type only, approved colours, the one layout validator, chip denominations bounded, name without control characters and at most 80 characters, at most 64 KB). Images: https only; an image in Smarter Poker storage is kept only when its path is scoped to the target room, so another room's uploads are dropped.
- `pages/api/clock-preset-usage.js` (new): POST from a clock screen (paired TV credential or staff session) adds one load for a preset of the caller's room and tallies the tiles that screen shows; GET is owner only. Counts only, no player data. A count does not move `updated_at`, so it never refuses an editor's save; two screens loading the same preset in the same instant can count once.
- `pages/commander/tournaments/[id]/clock-display.js` sends one load per preset per page load, never in a rehearsal or preview. A public unpaired screen has no credential and is not counted.

## Tests

- `tests/unit/clockPresetSharing.test.js` (21): lock rules per role, a 403 for each blocked write (rename, re-theme, layout, smuggled lock in options, unlock, lock, delete) by dual rate and floor, default still allowed on a locked preset, owner/manager/admin edit, unlock, lock and delete, unlocked behaviour unchanged, lock and usage never taken from a body, 409 when a lock lands mid-save; import validation with malicious and malformed files (prototype keys, CSS and script values, javascript and http images, wrong format, version, size, no name); export then import round trip; copy-to-room authorization (no account, no role, dealer role, inactive row, same room, another room's preset) and cross-venue image refs; usage counting, tile tally, Last Used text and the owner-only summary.
- `tests/unit/clockLayout.test.js`: the stored-options assertions ignore the new server-owned usage key.
- `tests/e2e/clock-preset-sharing.spec.ts` (added to the browser shard list): manager lock and unlock with the Locked badge, floor on a locked preset (no Customize, Delete or Lock; Duplicate and Export available), Export then Import round trip with Last Used on every card, a refused bad file, Copy To Another Room, the owner Tile Usage panel, and one usage load per clock screen with none for a rehearsal preview.
- Spanish entries for every new label and message; `ClockDisplayThemes.jsx` and `ClockPresetTools.jsx` joined the Spanish coverage list.

No migration, dependency, vendored file or financial path changed.
