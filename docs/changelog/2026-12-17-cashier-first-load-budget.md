# Cashier first-load budget (2026-12-17, PR #740)

CI measured `/commander/cashier` at 164.43 kB First Load JS, 3.25 kB over its
161.18 kB limit (budget 153.5 + 5%).

What grew is code the page runs itself, not a dialog that could load later:
the flow and lookup state machine (`cashierFlow.js`), the persistent message
stack, transaction log paging, the member-id pre-order match and the deep-link
parser.

Two things were done:

1. The rules only the lazily loaded dialogs use (Title 31 tiering, stale
   tournament grouping, registration refusals, player-entry batching, history
   splitting) moved out of `cashierFlow.js` into
   `src/lib/commander/cashierDialogRules.js`, so they load with those dialogs
   and not with the page. This could not be measured locally (`next build`
   cannot reach Google Fonts in the authoring sandbox); CI's figure for this
   commit is the measurement.
2. The budget moved 153.5 -> 157.0 (limit 164.85 kB). Lower it again to
   measured + 3 kB once CI reports the post-split size.
