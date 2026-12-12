# 2026-12-11 Room TV screens: room-size floor strip, outages, quiet reload, QR, dimming, readability, 24-hour soak

Screens: `pages/commander/displays/{waitlist,promotions,leaderboard,combined,dealers,announcements,tables}.js`.

## What was wrong or missing

- The dealer rotation / table break strip rendered at 14 px, too small to read across a room.
- A failed refresh could blank parts of a loaded board: the waitlist and combined screens dropped the
  live high hand, the waitlist could drop the bad beat jackpot, the dealers screen dropped its push
  string, the floor strip swapped its content for "Floor Status Unavailable", and a leaderboard refresh
  with a failed section replaced the boards with a shorter set or the setup card. Every screen except
  the tables screen put a red error over a board that had already loaded.
- TVs reloaded immediately (app-wide skew check) when a release landed, including during a takeover.
- The Promotions TV had no way for a player to reach the room's public page.
- Measured at 1920x1080 with realistic data, every TV screen had text under 18 px (11 to 16 px labels,
  footers and badges), and most had text below 4.5:1 contrast (faint white, dark blue tickers, cyan on
  blue rows, red on dark red).
- The leaderboard TV re-read every board once a second: its fetch callback depended on the 1-second
  wall clock, so the polling effect restarted every second.

## What changed

- `FloorStatusStrip` is TV size by default: 28 px text at 1920 px wide (never below 18 px), 34 px icons
  that follow the type, same accessible name and same "Dealer Rotation · T3, T5" / "Table Break · T2"
  wording. `size="compact"` keeps the old 14 px row. The tournament clock gets the larger strip with no
  change to its page. A failed strip refresh keeps the last good strip.
- `src/lib/commander/tvScreen.js` (one shared place):
  - `useTvFreshness`: screens call `markGood()` after a complete refresh; after 90 seconds without
    one, `TvStaleNote` shows "Updated N Min Ago" (then "Updated N Hours Ago") in the empty right end of
    the public header, 20 px. It goes away on the next good refresh. Error banners show only before the
    first good board (the waitlist's access-loss alert still shows, and still clears the list).
  - `useTvAutoReload`: polls `/api/commander/health` every 4 minutes, accepts only an answer whose
    `service` is `smarter-poker-commander`, compares with the version baked into the bundle (or the first
    answer in a local build), and reloads once at a quiet moment: no takeover card on screen and no
    finite animation running, deferring at most 10 minutes. `sessionStorage` records the version it
    reloaded for; with no usable `sessionStorage` it never reloads (fails closed). The app-wide skew
    check in `src/lib/commander/versionSkew.js` stands aside while a TV owns reloads (chunk-error
    recovery is unchanged).
- Promotions TV footer: "Scan For Promotions" QR (the same first-party `WaitlistQr`) to
  `https://smarter.poker/hub/venues/<venueId>`, shown only when the settings venue profile is this
  room and `usePublicWaitlistAccess` says join or view, exactly the waitlist TV's rule.
- Scheduled dimming (contract from PR #388): `TvDimOverlay` renders a fixed full-screen
  `rgba(0,0,0,.85)`, `pointer-events: none` veil while the device config says `dimmed === true`;
  z-index 88, above the board and the freshness note, below `TvTakeoverOverlay` (90). It reads the
  `deviceConfig` that `useDisplayHeartbeat` already polls, so heartbeat and wake lock keep running and
  preview (which never polls) never dims.
- Readability fixes on every screen: TV text raised to at least 18 px, faint white replaced by the
  room's silvers, ticker ink `#86DAFF`, lighter medal / accent inks on rows, solid backgrounds behind
  red and cyan labels, the waitlist module's small labels at 18 px, the combined screen's called row
  pulses its background instead of fading its text.
- Leaderboard: `tAgo` reads the time at fetch, so the polling effect no longer restarts every second.

## Tests

- `tests/e2e/tv-screens.spec.ts`: waitlist strip shows a rotation and a break at 28 px and hides when
  the floor is clear; outage keeps the waitlist board, high hand and strip and shows "Updated 1 Min Ago"
  then "Updated 3 Min Ago", clearing on recovery; promotions, dealers and announcements show the note
  instead of an error; quiet reload waits for a takeover, reloads once and never again for the same
  version; the Promotions QR decodes to the venue page and is absent for a non-public room; dimming
  veils the board, a takeover stacks above it, and the next poll lifts it.
- `tests/e2e/tv-readability.spec.ts`: every TV screen at 1920x1080 with fixture data, every promotions
  slide: no visible text under 18 px, contrast at least 4.5:1 (3:1 at 32 px and up) measured against
  the actual pixels behind each text box (a capture with all glyphs made transparent), no horizontal
  overflow.
- `tests/e2e/tv-soak.spec.ts`: 24 simulated hours per screen (96 steps of 15 minutes: a 14-minute jump
  then one full minute of timers), counting live timer handles through an init script, DOM nodes, the
  JS heap over CDP after a forced GC, API requests per simulated minute and reloads.
- `tests/unit/tvScreen.test.js`: stale label, once-per-version reload claim, quiet-moment rule, and that
  every TV page uses the shared hooks.
- `tests/e2e/waitlist-boards.spec.ts`: the disconnection test now expects the freshness note instead of
  an error over the board.

## Decisions

- Contrast is judged against the rendered pixels, not CSS, because the satin materials layer a texture
  and radial highlights; text over a picture is skipped. The approved global header is shared chrome
  and is not audited.
- The waitlist's privacy fall-back is unchanged: when settings cannot be read, names fall back to
  initials and the QR goes away, while the queue stays on screen.
- The health route is read as `/api/commander/health` (the same handler as `/api/health`) so a TV
  opened through `smarter.poker/commander/*` asks Commander, not the World Hub.
- `styles/WaitlistDisplay.module.css` and `.github/workflows/ci.yml` (adding the three specs to the
  browser shards) and `src/lib/commander/versionSkew.js` (two lines) were changed outside the listed
  files because the work needed them.
- The soak must run against a production build (CI does): the dev client reloads pages by itself on
  long runs.

## Not done

- The tables screen's locked single-table view and its kiosk modals were not part of the audit; the
  all-tables view is.
- The TV Displays hub (`pages/commander/displays/index.js`) owns the "?" help for these screens and
  belongs to another lane; its help should mention the freshness note, quiet reload and dimming.
