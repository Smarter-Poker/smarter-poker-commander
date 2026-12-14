# Tournament Clock Builder, Phase 1: Layout And Addable Tiles

Phase 1 of 6. A room can now build what its tournament clock shows instead of only using the default template. Later phases (tiles needing new inputs, conditional tiles, free placement, per-tile styling, multiple screens, per-TV layouts) are not started.

## What Changed

- **Saved layout.** A clock preset can carry `display_options.layout` (jsonb, no migration): `{ version: 1, zones: { left, center, right, bottom } }`, each an ordered list of tile ids. Zones and caps: Left Rail 6, Blinds Panel 2, Right Rail 6, Bottom Strip 1. A preset with no layout draws the approved default board with the same markup and classes as before; a before/after render of the default board, the sample preview and a live board with QR and chip key was byte-identical.
- **One registry.** `src/lib/commander/clockLayout.js` describes every tile (id, label, category, zones allowed, form, data selector, sample), validates layouts, and turns the live feed into tile values. It never invents a number: a value the feed did not send hides its tile.
- **Tiles.** Existing: Total Entries, Players Remaining, Average Stack, Chips In Play, Prize Pool, Payouts, Next Break, Chip Leaders, Next Level, Chip Denominations. New: Players Eliminated, Rebuys, Add-Ons, Players To The Money, Average Big Blinds, Starting Stack, Time To Color Up, Next Blinds, Upcoming Levels, Elapsed Time, Current Time, Late Registration, Places Paid, First Place, Next Payout, Buy-In, Guarantee, Overlay, Bounty, Bounty Pool, Tables Remaining, Game Type.
- **Board.** `TournamentClockBoard` renders from the layout. Added tiles use the same bevelled steel frame, radial accent glow, inset highlights and cast shadow as the default tiles. Tiles in a rail share height; labels and numbers fit their tile by container size. Prize Pool and Next Break keep their slim band beside a list and stand as full tiles without one. An emptied rail gives its column back to the timer. The timer and blinds keep the 66/34 split.
- **Safe fallback.** A malformed layout resolves to the default. If a tile throws while rendering, the board shows the default template until the layout changes; the TV never blanks.
- **Validation on write and read.** The clock-presets API and every reader go through the same validator: unknown ids, duplicates, tiles in a zone they do not belong in and anything over a cap are dropped. A layout equal to the default is stored as no layout. The public clock feed publishes only a validated layout.
- **Editor.** Customize Preset on Tournament Clocks has an Elements tab: per zone, the current tiles with move up, move down and remove; Add Element grouped by Time, Blinds, Players, Chips, Prizes and Room; Reset To Default Layout. The preview updates as the room edits and uses sample data for every tile. Saving uses the existing preset API and the same broadcast saved colours use, so open clocks update. Starter themes are unchanged.
- **Wall TVs.** Paired wall TVs read the public clock feed, which now also reports four room counts it already computed or read (rebuys, add-ons, players eliminated, active tables) so those tiles work on a wall TV and not only on a staff screen. Counts only; no player data was added.
- **Labels.** TV labels go through `tr()`; Spanish entries were added for the new tiles and the editor tab.

## Switches And Layouts

Prize Pool, Payouts, Next Level and Chip Denominations already had Display Options switches. A tile shows when the layout places it and its switch is on. The builder keeps both in step: removing one of these tiles turns its switch off, adding it turns the switch on, and a change that only removes switched tiles from the default is stored as switches alone, exactly as presets were saved before.

## Held For Phase 2

- Re-Entries: the feed counts rebuys; re-entries are separate entry rows and no feed reports their count.
- Last Player Eliminated: the TV feeds do not carry the eliminated roster, and the public feed needs a privacy rule for names first.
- Late Registration shows a countdown while it is open and the schedule allows one, otherwise the closing level. A countdown that follows unscheduled breaks needs the clock feed to report it.

## Tests

- `tests/unit/clockLayout.test.js`: registry shape, sample for every tile, nothing shown from an empty feed, layout validation, editing rules, tile values from feed inputs, API write validation, public feed layout and counts, reader wiring.
- `tests/unit/clockLayoutBoard.test.js`: custom layout order, absent values hidden, default for missing/malformed/default layouts, default board after a tile throws, every tile previewed with sample data.
- `tests/e2e/tournament-clock-screen.spec.ts`: builder add, remove, reorder, save, delivery to an open clock, reload, reset; six and two tiles per rail at 1280x720, 1920x1080 and 3840x2160 with no overflow; unchanged default for presets without a layout or with a broken one. The existing 66/34, payouts, top ten and saved colour cases are unchanged.

No migration, dependency, vendored file or financial path changed.

## Blocker Repaired On The Way

`tests/unit/r7RbacTabletAndOpsSecurity.test.js` (closed business day on session add time) failed on unchanged main every day from 00:00 to 06:00 UTC: the venue time zone is memoised per process, an earlier case left the default Chicago zone cached, and the case's UTC `close_date` was then tomorrow. It would have turned the required check red for this delivery. The case now clears that cache before seeding its UTC venue. Test only; no application code changed.
