# Station Check, and the Spanish check sees every cashier window

**Station Check.** The cashier had been proven in browsers but nobody could say
whether a given iPad, printer, scanner or cash drawer worked until a guest was
waiting. More Cashier Tools now has Station Check: six steps on the device in
front of you (fast PIN, card scan, receipt printer, cash drawer, customer screen,
connection). The machine judges what it can; a person answers for paper, a drawer
and a second screen. The result is saved per station, with who and when. A card
scanned during the check does not open that player and is not stored.

**A scan reaches the window on top first.** Building this showed that the page
behind a window could take a scan before the window did: scans were sent at
`window` itself, where the browser runs listeners in the order they were added.
They are now sent at the document, so a window that asks for scans first gets
them first. Found by the browser test; a unit test that added its listeners in a
kinder order had passed.

**Spanish.** The coverage check read a hand-kept list of files, so every cashier
window added after the list was written shipped in English only: 165 phrases in 19
files. The check now reads the folder itself, so a new window is covered from its
first commit, and all of the phrases have Spanish entries.

Tests: `tests/unit/stationCheck.test.js`, `tests/e2e/cashier-station-check.spec.ts`,
`tests/e2e/cashier-every-window.spec.ts`, `tests/unit/staffSpanishCoverage.law.test.js`.
