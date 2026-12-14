# Tournament Clock: High Contrast Reaches The Page Strips

On a Tournament Clock TV (`/commander/tournaments/[id]/clock-display`) with the High Contrast look, the board, header and frames turned black, but the thin event info strip directly under the header (game type, flight, table size, mystery bounty, Est. Finish) stayed navy. A check of everything else the page draws around the board found the same miss in the mystery bounty vault strip, the mystery bounty pull reveal, the floor announcement ticker, the Connection Interrupted notice and the TV bottom bar (Powered By, floor status), whose words stayed light blue.

## What Changed

- `pages/commander/tournaments/[id]/clock-display.js`: when the clock look is High Contrast (`theme.contrast === 'high'`, from `clockAccessibleTheme`), those strips take a pure black field, white words and a silver (`#f4f8fc`) edge, using `CLOCK_HIGH_CONTRAST`. Their pills (Est. Finish, vault tiers, Live Pull EV, reveal tier) do the same. The announcement ticker keeps its `[ALERT]` / `[NOTICE]` words, so its kind is still shown without colour. The frame carries `data-clock-contrast="high"`; the event info strip carries `data-clock-meta-strip`.
- `styles/TournamentClockBoard.module.css`: on a High Contrast frame the TV bottom bar is black with a silver top edge and white words.
- Every other look (default, every finish) gets the same styles as before: each High Contrast addition is `null` there.

The header, QR panel, chip leader strip and the editor and Rehearsal preview footers were already black in High Contrast and are unchanged.

## Tests

- `tests/e2e/clock-accessibility-build.spec.ts`, the High Contrast 1920x1080 test, now runs a Pot Limit Omaha mystery bounty event with a floor alert, so every page strip is on screen. For the event info strip, the vault strip, the ticker and the bottom bar it measures pixels (field `#000000`, words AAA) and checks that no element inside has a colour other than black or white; the header band is measured AAA too. Against the previous code it failed on the event info strip (field `#061220`); with this change it passes.
- Local: `npm run lint:undef`, `npm test`, `npm run build`, and against that production build (`next start`, Chromium) `clock-accessibility-build`, `tournament-clock-screen` and `tv-firestick-fullscreen-fit`: 54 passed.

No migration, dependency, vendored file or financial path changed.
