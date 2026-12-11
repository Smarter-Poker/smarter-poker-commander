# Masthead titles fit on one line at phone widths

At 390px six page names wrapped to two lines (Tournament Leaderboards, Tournament Calendar, Tournament Manager, Responsible Gaming, Leaderboard Builder, Tournament Settings) while every other masthead held one, so the mastheads read unevenly.

The title now steps down only as far as it must. `src/components/commander/shared/headerTitleFit.js` measures the title in em with Arial Bold advance widths (Liberation Sans, used on Linux, is metric-identical) and the -.03em tracking. `CommanderImageHeader` puts that number on the h1 as `--cmd-title-em`. In `styles/commander-smarterdesign.css` the copy column is a size container and the title is `max(1.05rem, min(normal size, 96cqi / --cmd-title-em))`. Short titles keep their normal size; long ones shrink to fit the column; nothing is truncated, and below 1.05rem a title would wrap rather than clip. The 49px reserved for the "?" is outside the column, so the title never reaches the bezel or the help button. Browsers without container units keep the old clamp.

Desktop is unchanged: at 1024 and 1440px every registered title is already narrower than its column, so the normal size wins. The scene was not widened: 68 of 82 scenes are about 2.2:1 and `object-fit: contain` makes them height-limited at desktop (about 306px of a 790px box at 1440), so a wider box adds no fill; only the two 6:1 panoramas would change.

Local rendering in Chromium of the real stylesheet: at 360/390/430px every one of the six titles renders on one line (Tournament Leaderboards at 16.9/18.9/21.6px, the others 20.7-28px), Cashier stays at 27.3px at 390, and all stay at 61.6px at 1440.

`tests/unit/headerTitleFit.law.test.js` pins the wiring, the no-truncation rule and the stylesheet geometry, and proves every registered title fits one line at 360, 390 and 430px and keeps its desktop size at 1024 and 1440px.

First-load cost: the measurement ships with the header in `_app`, about 0.26 kB gzip on every staff page (the widths are one base-36 digit per glyph instead of a number array, and an index loop avoids the string iterator helper). `/commander/tables` was 0.13 kB under its limit, so its budget in `scripts/ci/first-load-budget.json` is raised by 0.3 kB (198.2 to 198.5) for this reason; no other budget changes.
