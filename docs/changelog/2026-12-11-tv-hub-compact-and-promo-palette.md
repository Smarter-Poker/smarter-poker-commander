# TV Displays hub: one row per screen; Promotions palette and labels

2026-12-11. Promotions & Displays, staff pages.

## TV Displays hub (`pages/commander/displays/index.js`)
- Each screen was a tall card: name, a URL box with an icon-only copy button,
  then a full-width "Open Display" bar and Preview. A room with six tables
  produced a 3,973 px page at 1440 px wide. Each screen is now one row: name,
  description and URL on the left; Copy Link, Preview and Open Display on the
  right (wrapping under the text on a phone, single-line labels). Same
  handlers, same URLs.
- Player Table Displays (one entry per table) are a collapsed group, open by
  default only when the room has one or two tables. The same page is now
  1,814 px.
- "Room-Wide TV Controls" drew a second raised bar inside its card because the
  shared control material paints every `summary`. `cmd-hub-group` headings are
  now flat (`styles/commander-device-materials.css`, scoped to this page's
  class), with a visible focus ring.

## Promotions palette (synced from commander-shared #132)
- Drawing promotions were orange and leaderboard medals used amber-brown and
  orange text. Upstream changed them to silver and navy; this syncs
  `PromotionCard.jsx`, `PromotionBuilder.jsx` and `LeaderboardDisplay.jsx`
  and records the upstream commit in `UPSTREAM_SYNC.json`.

## Promotion card controls (`pages/commander/promotions.js`)
- The select box and up/down arrows had no visible label. They now explain
  themselves on hover (bulk actions; order on the Promotions TV, which sorts by
  `settings.display_order`).

Tests: `tests/unit/tv-hub-compact-and-promo-palette.test.js`. Screens checked
in a local build with mocked APIs at 1440 px and 390 px.

## Dealer rotation and table break strip (test only)
- The strip on the waitlist TV and the tournament clock had no test, and on
  production nothing was in rotation, so it had never been seen. A new case in
  `tests/e2e/tournament-clock-screen.spec.ts` serves a rotation at tables 3 and
  5 and a break at table 2, checks the clock shows both, then checks the strip
  disappears when the floor is clear. The waitlist TV was checked by screenshot
  with the same fixture. No behaviour change.
