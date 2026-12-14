# Tournament Clock Builder, Phase 2: Room Tiles, Tile Settings And Show When Rules

Phase 2 of 6. A room can now put its own records and its own words on the tournament clock, and choose when each tile shows. Free placement, per-tile size and label styling, background and logo controls, undo, multiple screens, per-TV layouts and sharing are later phases and are not started.

## What Changed

- **Tiles held from Phase 1.** Re-Entries counts the separate re-entry records. Last Player Eliminated shows the most recent elimination. Late Registration now reads the clock feed's own report, which stays open through the break after the last late registration level (the same rule the registration desk enforces) and adds the remaining time of an unscheduled break; while the clock is stopped with no known end the number is held, not counted down.
- **Room tiles, each from records the room already keeps.** Sponsor Logos rotates the room's existing sponsor slides (the ones managed on Displays, with their schedules and break-only setting). Announcements Ticker scrolls the room's existing announcements along the bottom strip. Seating shows tables, seats filled and open seats from the entry rows and table sizes. League Standings shows the top five of the active league the event counts toward, by the same season and event-filter rules a finished event is applied with. Mystery Bounties lists the largest prizes that still have envelopes, only for a mystery bounty event with a configured vault. Hand For Hand shows only while staff have switched hand for hand on from the clock controls. Next Tournament shows the room's next scheduled event.
- **Custom Text and Custom Image.** Custom Text is the room's own line (120 characters, control characters and angle brackets removed) and can carry live values such as `{players_remaining}`, `{places_paid}` and `{prize_pool}`, filled from the same facts the tiles read. Custom Image shows a picture chosen from the room's display image library, or one uploaded through that same library and its existing type and 300KB checks; an uploaded clock image is saved switched off so it never joins the TV slide rotation.
- **Show When.** Every tile can carry one rule from a fixed list: Always, Registration Open, Near The Bubble, In The Money, On Break, Final Table, Level Before Color Up. The TV evaluates it from the live clock. Near The Bubble means within a tenth of the paid places of the money, and never fewer than three players away. A rail whose tiles are all hidden gives its column back to the timer.
- **Builder.** Each placed tile in the Elements tab has a Show When picker, and Custom Text and Custom Image have their own fields. The preview switches between five sample moments (Level 1, Bubble, Break, Final Table, Large Numbers) so every rule can be seen before saving. The guided tour on Tournament Clocks gained four steps for the Elements builder.
- **Text fit.** Custom Text, Next Tournament and a sponsor with no logo choose the largest type that fits: short wording fills the tile on one line, longer wording wraps onto up to four balanced lines, and a detail line stays on one smaller line beneath. Shorter wording is never drawn smaller than longer wording.
- **Frame.** The new tile forms (list, text, image, sponsors) use the same bevelled steel border, accent glow, inset highlight and cast shadow as every other tile.

## Stored Shape

`display_options.layout` gained an optional `options` map keyed by tile id: `{ when, text, image }`. A layout that has any is written as `version: 2`; a layout with none is written exactly as `version: 1`, so every preset saved before this change is read and stored unchanged and the default board renders the same markup. The same validator runs on the clock-presets API and in every reader: unknown rules, settings a tile does not take, settings of tiles that are not placed and unsafe text are dropped. No migration.

## Feeds

- The public clock GET and the staff floor view both report late registration (`clock.lateRegistration` / `clock.late_registration`).
- The public clock GET answers `?include=extras&tiles=...` with only the tiles named. A clock asks only when its saved layout places one of them, so a room that does not use these tiles adds no reads. Each part is read independently; a missing record or failed read is left out and its tile hides.
- Player names in that block (last elimination, league standings) leave as the public alias, first name and last initial, unless the caller is the room's own staff or paired device, the rule the chip board already follows.
- Sponsor slides, clock images and announcements are read from the room's existing endpoints with the screen's own staff session or paired TV credential. A screen with neither is refused and those tiles stay hidden.

## Held

Nothing in the Phase 2 list is held. Two limits are worth knowing: Sponsor Logos on the clock does not add to the sponsor impression counts, and the bottom strip still holds one item, so a room chooses between Chip Leaders, Announcements Ticker and Custom Text there until free placement arrives.

## Tests

- `tests/unit/clockLayoutPhase2.test.js`: stored shape and version rule, validation on write (clock-presets API) and read, Show When rules and sample moments, Custom Text tokens and cleaning, facts for every new tile, hidden when absent, sponsor and announcement selection, late registration with scheduled and unscheduled breaks, re-entry count, last elimination, seating, mystery bounty tiers, and the public feed (extras only when asked, alias for strangers and other rooms, full name for the room's own staff).
- `tests/unit/clockLayoutPhase2Board.test.js`: ruled tiles on the board, custom text, image, sponsors, announcements strip, every sample moment, unchanged default board.
- `tests/e2e/tournament-clock-screen.spec.ts`: every new tile on a live clock at 1280x720 and 1920x1080 with frame, fit and overflow checks; Show When rules through each real moment; an unpaired wall clock on the public feed; the builder (Custom Text, live value, image pick and upload with type and size refusals, Show When, sample moments, save, reload, reset); Custom Text at short, medium and long lengths and a name-only sponsor at 1280x720 and 1920x1080, each inside its frame and filling it.

No migration, dependency, vendored file or financial path changed.
