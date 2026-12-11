# Room TVs: #SmarterDesign stage and panels

2026-12-11. Visual only; no data, routing or refresh behaviour changes.

The Promotions, Leaderboard, Combined and Dealer Rotation screens were flat
black with unframed content. `styles/commander-device-materials.css` now gives
every screen under `.commander-public-screen` an ink stage with a cobalt top
light, and adds `cmd-tv-panel`, `cmd-tv-panel--hero`, `cmd-tv-grid`,
`cmd-tv-row` and `cmd-tv-rail`, built from the existing `--sd-*` tokens. The
four pages attach those classes to their content blocks. The leaderboard's
leader row takes the cobalt row style in place of an inline gradient.

Not changed: Announcements (already panelled), the Waitlist board (its colours
come from the room's saved desk theme), stream overlays and printed boards.

Before/after screenshots went to the owner on 2026-12-11 before this was
pushed.
