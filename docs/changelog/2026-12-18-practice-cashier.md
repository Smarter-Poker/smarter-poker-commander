# Practice Cashier: learn every cage task on an imaginary room

**Why.** A new cashier could only learn on the real cage. Every practice Buy-In was a real ledger row, a real receipt and a real difference to explain at close.

**What.** `/commander/cashier/practice` (`/commander/cashier-practice` redirects to it) shows the real Cashier page, the same component and windows, on an imaginary room kept in the tab's memory: six invented players (one with an expired ID, one banned), an opening bank, time packages, membership plans, two tournaments, tables and cashier drawers. A fixed bar says Nothing Here Is Real and gives the practice PIN (1234), with Tasks, Start Over and Leave Practice. It opens from More Cashier Tools, Cage And Compliance, Practice Cashier. A reload starts over.

**Why the path is under `/commander/cashier`.** The role map (`vendor/commander-shared/.../roleAccess.js`) opens a path to whoever may open its parent. A sibling path would need a vendored edit, upstream first, and a second list to keep in step. Here the cashier's roles open it by construction.

## How it stays apart from the real room

| Wall | Where | What it stops |
| --- | --- | --- |
| The switch | `commanderFetch.js` asks `window.__cashierPractice` first | Every cashier request is answered by `practiceRoom.js`. What the room does not simulate is a 403 "Not Available In Practice", never a thrown network error, which the cashier would queue and send later |
| The fetch wall | `practiceWall.js` wraps `fetch` while practice is on | Anything that does not use `commanderFetch`. Only the room's settings, the health check, Supabase sign-in and sign-out pass |
| The venue | The page works under venue `practice` | Storage slots and sync keys never meet the station's. A request that still leaked names a venue the server refuses. The practice room refuses any other venue in turn |
| The offline queue | `offlineQueue.js`, `resilientWrite.js` | See below |
| Hardware and other tabs | `escposPrinter.js`, `receiptTemplates.js`, `memberCardPrint.js`, `cashier.js`, `practiceWall.js` | Printers, the cash drawer, the print audit, the customer display, cross-tab messages and station preferences |

The wall goes up at the page's first commit, before the router is ready and before the Cashier renders (waiting for the router let two background requests of the layout out first, seen in Safari), and comes down after its last cleanup. Entering and leaving are full page loads, so nothing half finished crosses over. Leaving by any other link takes the wall down too.

**The trap: a real sale waiting offline.** The queue replays through `commanderFetch` and drops an item once it is answered "recorded". With practice open, a real Buy-In saved during an outage would have been recorded in the imaginary room and deleted. The queue now does nothing while practice is on. A replay already running stops before its next item, and an item the wall refuses half way stays queued. A practice sale is never queued.

**Money.** The room adds up its ledger with the shared cage functions (`buildCageZReport`, `drawerExpectedCash`), and the unit test compares every figure with the Cashier route's own summary and with the independent ledger sum.

**Not simulated.** Title 31, vault and markers, chip fill dispatch, player boxes, leagues, seating, vouchers, pre-orders and card rotation answer "Not Available In Practice". Promo codes are always unknown.

**Guards.** `tests/unit/practiceCashier.test.js` (money, refusals, fail closed, queue isolation, wall removal, and the law that `commanderFetch` asks practice before any network) and `tests/e2e/cashier-practice.spec.ts` (every task at 390 and 1280 wide with no player, money or write request leaving the browser, then the real cashier on the network again).
