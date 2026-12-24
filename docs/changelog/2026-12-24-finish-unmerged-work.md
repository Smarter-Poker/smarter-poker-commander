# Unfinished pull requests, finished and combined (2026-12-24)

Combines #779 (Close Day and Shift Handoff), #780 (button text, tap size, one
red and one blue), #781 (every cage window works in Practice), #629 (the desk
keeps working when the internet drops) and #867 (alarms that can be believed).
Each has its own changelog. Run together in a browser for the first time, they
showed four more faults.

## A missing file took the page away while offline

`versionSkew.js` reloaded the page whenever a file failed to load, meant for a
new release that removed the old file. With no internet the same thing happens,
and the reload replaced the working screen with the browser's "No Internet"
page. This was already live on every screen. It now reloads only after the
server has answered. Test: `versionSkew.test.js`.

## Add To Waitlist could not be saved offline

`warmOfflineDesk.js` loaded the write helper in advance, but webpack had given
the page's own `import()` of the same module a different file. Every `import()`
of a warmed module now carries one `webpackChunkName`, so there is one file.
Tests: `offlineDeskFiles.law.test.js`, `offline-desk.spec.ts`.

## Two pages over their first-load limit

webpack merges identical chunks before it splits them, and the split left 19
exact copies. Each copy lengthens the list every page downloads first, so new
lazy windows pushed Cashier and System Info 0.06 kB over. `next.config.js`
merges again after the split. No limit was raised. The first-load check now
fails if copies return. Test: `noDuplicateChunks.law.test.js`.

## Two tests that were wrong

The amendment test waited for "Manager Sign-Off" where a closed day rightly
says "Owner Override Sign-Off". The payout test pressed Escape while the pay
window was still recording money, when it is meant to be ignored.

## A test that failed one run in 18

`seat-moves-unverified.test.js` seated Player 1 in a chair the random draw could
also give Player 2, so checks failed by chance. Player 1 now takes a chair that
is not in the draw.
