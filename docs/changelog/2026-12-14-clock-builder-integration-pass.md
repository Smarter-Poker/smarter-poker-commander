# Tournament Clock Builder: Integration Pass

A final check of the whole Tournament Clock Builder programme as one product (phases 1 to 6 and the slices merged on 2026-12-13 and 2026-12-14), read and run together rather than one slice at a time.

## Fixed

- **Next level shown twice on a break.** The break blinds change made the blinds panel show the first level after the break under the title Next Level. The line beneath it (Next Level / Next Round) still showed the same level, so every break on every screen read "Next Level 200 / 400" over "Next Level 200 / 400 · BBA 400". Found on the starter template break screens at 1920x1080. The line is now left out only while the panel already shows that same level; a different round, a break coming next and every non-break moment draw exactly as before. Rule: `clockShowsNextRoundLine` in `src/lib/commander/clockBreakBlinds.js`, used by `clock-display.js`.

## Checked And Fine

- Desktop app (Electron wrapper, real Electron run against production): the phone page, Split Clock, dealer view, clock TV and stream overlay open as locked in-app windows; wake lock, fullscreen and clipboard are granted; Sponsor Report CSV and preset Export JSON downloads reach the download handler; file pickers (preset Import, Custom Image, background, Build It For Me photo) open. Orientation lock is not supported on desktop and the pages do not depend on it. No desktop change was needed.
- Fire TV: a portrait-mounted TV with the existing rotation setting draws the portrait board turned the right way at the Fire Stick's 960x540 page size; the clock QR on production decodes to the phone page. The native app's WebView keeps local storage on, which the moment ledger needs.
- Break blinds: no surface shows "0 / 0" (TV board on every screen, Split Clock, dealer view, phone view, overlay, rehearsal, director and dealer tablet screens).
- Locking covers every new preset write (screens, moments, portraits, accessibility, Build It For Me through the normal save); the schedule and the per-TV choice stay open by design.
- The two presets in production saved before 2026-12-13 carry no layout data and are read unchanged.
- No em dashes in new user-visible text.

## Tests

`tests/unit/clockMomentsTvLayouts.test.js`: the next level is not repeated during a break; a different round, a break next and no break keep the line; the clock screen uses the rule.

No migration, dependency, vendored file or financial path changed.
