# Tournament Clock Builder, Phase 3: Snap Grid, Tile Styling, Background And Logo, Readability, Undo And Versions

Phase 3 of 6. A room can now place its clock on a snap grid, style each tile, put its own picture behind the clock, move its logo, check that every tile can be read from across the room, undo and redo while it edits, and bring back an earlier saved layout. Multiple screens, starter templates, animations, per-TV layouts, overlays, sponsor scheduling, sharing, locking and rehearsal are later phases and are not started.

## What Changed

- **Snap grid.** The Elements tab has a Layout Mode switch: Four Zones (the default, unchanged) or Snap Grid. Switching to Snap Grid converts the current board in one step: the left rail, the timer over the blinds, the right rail, and the bottom strip beside the QR code on the last row of a 12 by 8 grid, with lists given more height than single numbers. Every frame (timer, blinds, QR code and each tile) takes whole cells, so frames stay aligned. No two frames may overlap and none may leave the board. The timer cannot be smaller than 5 by 3 cells, the blinds 4 by 2, a strip 4 by 1 and any other tile 2 by 1. Switching back to Four Zones keeps the tiles, their settings and the look.
- **Keyboard placement.** On the grid map a room picks a frame, then the arrow keys move it one cell and Shift with an arrow resizes it. The same moves are buttons (Move Left, Right, Up, Down; Narrower, Wider, Shorter, Taller). A refused move says why (That Is The Edge Of The Board, That Space Is Taken, Timer Is At Its Smallest Size) and the board stays as it was. An added tile goes into the first free cell; a full grid says No Free Space On The Grid.
- **Tile styling.** Every rail and strip tile has Label (its own wording, 40 characters, cleaned like Custom Text), Hide Label, Size (Compact, Standard, Large) and Frame (Steel, Black Chrome, Teal Edge, Cobalt). Each frame keeps the bevelled border, accent glow, inset highlight, cast shadow and thin single frame, in black, blue, teal, silver and white only. Size changes the type and, in the four zones, the tile's share of its rail.
- **Background and logo.** The Brand tab picks a background from the room's display image library or uploads one through it (the same path and 300KB and type checks the Custom Image tile uses), with a dim of Light, Medium, Strong or Heavy. Tiles let a little of the picture through their face. The room logo can sit on the left side (the default), in the center beside the event title, on the right side, or be off. A background chosen this way wins over the older Background Image URL field, which is kept for presets that use it.
- **Readability check.** The Elements tab judges each tile by the words a player reads in it (its value or list rows, not its heading band) at the room's TV: TV size 55, 65, 75 or 85 inches and viewing distance 20, 30 or 50 feet, 65 inches at 20 feet by default. It uses the TV distance simulator's own rule (`tvLegibility.js`, 12 arcminutes) on the preview's real rendered sizes scaled to a 1920 by 1080 TV. A small tile shows "Hard To Read From 50 Ft On A 65 In TV" (with its own distance and size) beside it and is outlined on the grid map. Saving with small tiles shows the warning with Keep Editing and Save Anyway.
- **Preview moments on the grid.** Level 1, Bubble, Break, Final Table and Large Numbers all draw the grid board.
- **Undo and redo.** Every change to the preset's display options is one step (typing in a field is merged into one). Undo and Redo buttons, Ctrl Z, Ctrl Shift Z and Ctrl Y (Cmd on a Mac); a text field keeps its own typing undo. Reset To Default Layout is unchanged and clears the grid, styling and look with the rest of the layout.
- **Saved versions.** Each save that changes the layout records it in `display_options.layout_history`, newest first, at most 10. A preset with no history yet keeps the layout it had before as its oldest version. Saved Versions lists them with Restore; a restore can itself be undone and is kept only when the preset is saved.
- **Guided tour.** Five steps: Snap Grid, Tile Style, Background And Logo, Readability Check, Undo And Versions.
- **Spanish.** Every new staff label, message and tour step has an entry in `staff-es.json`. No new words appear on the TV itself (a room's own tile labels are its own words), so `tvBilingual.js` needed no entry.

## Stored Shape

`display_options.layout` keeps its zones (which tiles are placed) and may now carry:

- `grid: { cols: 12, rows: 8, cells: { timer, blinds, qr, <tile id>: [x, y, w, h] } }`
- styling in `options[<tile id>]`: `label`, `hideLabel`, `size` (`compact` or `large`), `finish` (`black_chrome`, `teal_edge` or `cobalt`)
- `look: { background, dim, logo, screen, distance }`

A layout with any of these is written as `version: 3`. Defaults are never stored, so a layout without them is written exactly as version 1 or 2 as before. The one validator in `clockLayout.js` runs on the clock-presets API and every reader: unknown values are dropped, a cell that is malformed, too small or overlapping is placed again in the first free space at its minimum, a tile with no room left is taken off the board, and a grid without a usable timer and blinds is dropped so the four zones draw instead. `layout_history` entries are validated the same way and capped at 10. No migration.

A render of the default board, a malformed layout, saved version 1 and 2 layouts, the previews and the header was byte-identical before and after this change.

## Tests

- `tests/unit/clockLayoutPhase3.test.js`: conversion from the zones (default, full, empty rails, no strip), moves and resizes by whole cells, edge, overlap and minimum refusals (the timer's 5 by 3), stored cells validated on read, placing an added tile, back to the zones, switched-off tiles free their cell, styling validation and the version rule, the look, earlier versions read unchanged, validation on write through the clock-presets API, history record, cap of 10 and restore, and the readability rule against the TV distance simulator.
- `tests/e2e/tournament-clock-screen.spec.ts`: a styled grid clock with a background and a moved logo at 1280x720, 1920x1080 and 3840x2160 (frames on the board, apart, text inside, bevelled frame, the timer the largest frame, no overflow); the editor converting to the grid, keyboard moves and resizes with their refusals, the buttons, undo and redo by shortcut and button, label, hidden label, size and frame, every sample moment on the grid, background, dim and logo, the readability warning and Save Anyway, the stored shape and history, delivery to an already open clock, reload, Restore and undo of a restore.

No migration, dependency, vendored file or financial path changed.
