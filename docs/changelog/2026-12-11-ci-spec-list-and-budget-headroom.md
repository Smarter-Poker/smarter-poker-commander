# 2026-12-11 - Browser spec list in its own file, every spec runs somewhere, budget headroom shown

## Why (what broke today and how)

1. **The one shared Playwright line.** Every browser spec the required shards ran was on one line of
   `.github/workflows/ci.yml`. Any two pull requests that each added a spec conflicted on that line;
   on 2026-12-11 that happened on roughly ten merges, each needing a hand rebase, and one resolution
   briefly ran every spec twice.
2. **Specs that ran nowhere.** Because adding a spec meant editing that line, three new specs
   (`title31-currency-reports`, `r3-owner-reports`, `accounting-connections`) were written and
   passed locally but were not in CI; two older ones (`pin-gate`, `commander-full-lifecycle`) had
   never run anywhere.
3. **No warning before the first-load budget broke.** `/commander/tables` sat at 208.1 kB against a
   208.1 kB limit and the check printed one decimal and "ok" until it printed "OVER", turning main
   and every open pull request red.

## What changed

- `scripts/ci/browser-specs.txt` lists the specs the required `browser (i/6)` shards run, one per
  line; the CI step reads it (`mapfile`). New specs are a new line, so parallel pull requests no
  longer conflict. `title31-currency-reports` and `pin-gate` now run (both pass on a local build).
- `scripts/ci/browser-specs-excluded.txt` lists specs CI deliberately skips, each with the workflow
  that runs it instead. `commander-full-lifecycle` needs the live backend, so it now runs signed out,
  GET only, against production in `login-bridge-probe.yml` (11/11 passed against production today).
- `tests/unit/browserSpecList.law.test.js` fails when a spec is in neither file, a listed spec does
  not exist, a spec is listed twice or in both files, an exclusion has no reason or names a workflow
  that does not run it, or the CI step stops reading the list.
- `scripts/check-first-load-budget.mjs` prints each route's headroom to two decimals, labels a route
  NEAR LIMIT under 0.5 kB with a CI warning, and a failure says how much is over and what to do.
  Pinned by `tests/unit/firstLoadBudgetHeadroom.law.test.js`.
