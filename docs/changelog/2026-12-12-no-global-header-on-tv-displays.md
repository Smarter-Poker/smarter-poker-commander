# 2026-12-12 — Remove Global Header From All Display And TV-Connected Pages

## Owner Direction
The Smarter.Poker global header must never appear on any display page or any page, feature, detail, or function connected to a TV (waitlist display, tournament clocks, promotions board, announcements, combined split-screen, dealer rotation, leaderboard, tables display, pit boss wallboard, cashier customer monitor, lobby display, player/table/dealer displays, embed, and stream overlay).

## Changes
- `pages/_app.js`: Added `DISPLAY_AND_TV_ROUTES` and `isDisplayOrTvRoute(pathname)` covering all `/commander/displays/*` display pages, `/commander/lobby`, `/commander/player/[tableNumber]`, `/commander/tablet/[tableNumber]`, `/commander/dealer/[tableNumber]`, and `/commander/tournaments/[id]/{clock,seating,structure}-display`. Updated `shouldShowPublicHeader(pathname)` so none of these routes ever mount `<GlobalHeader publicScreen />` in any mode while keeping `.commander-public-screen` room-TV styling active and moving the header height offset to `.commander-public-screen--with-header`.
- `styles/commander-smarterdesign.css`: Set `--commander-public-viewport: 100dvh` on `.commander-public-screen` and subtract the global header height only on `.commander-public-screen--with-header`.
- `src/components/commander/displays/DisplayPreviewBackButton.jsx`: Added a compact `SatinButton` Back control used only when staff preview or manage a display (`?preview=1` / `?manage=1`).
- `pages/commander/displays/{announcements,combined,dealers,floor-wallboard,leaderboard,promotions,tables}.js`: Removed `CommanderLayout` wrapping in preview/manage mode so the World Hub global header never mounts on any display page, restored full `100vh`/`100dvh` viewport sizing, and wired `DisplayPreviewBackButton` for staff preview navigation (keeping `floor-wallboard`'s existing Back To Floor Map button).
- Regression guards updated in `tests/integrity/global-header.test.mjs`, `tests/unit/clockMirrorHeader.law.test.js`, `tests/e2e/device-coverage.spec.ts`, `tests/e2e/cobalt-dashboard.spec.ts`, and `tests/e2e/waitlist-boards.spec.ts`.
