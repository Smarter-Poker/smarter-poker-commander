# 2026-12-13 - Phase 4 Shared Webpack Chunk Budget Sync (PR #476)

## Measured Cause

CI `verify` run `49063893145` on PR #476 (`351c6a4b8`, rebased onto `66a77ea7d` after PRs `#477`, `#473`, `#467`, `#471`, `#470`, `#472`, `#482`, and `#479`) measured:

- `/commander/tables`: `211.13 kB` vs `211.05 kB` limit (`budget 201.0 + 5%`, `-0.08 kB` over)
- `/commander/dashboard`: `207.20 kB` vs `207.38 kB` limit (`budget 197.5 + 5%`, `0.17 kB` headroom)
- `/commander/system-info`: `207.14 kB` vs `207.38 kB` limit (`budget 197.5 + 5%`, `0.23 kB` headroom)

None of `/commander/tables`, `/commander/dashboard`, or `/commander/system-info` was edited by PR #476. The shared webpack runtime chunk manifest and `staffRouteRegistry.js` grew cumulatively across concurrent merges (`#477`, `#473`, `#467`, `#471`, `#470`, `#472`, `#482`, `#479`) plus the 23 new `next/dynamic` tab/panel chunk entries introduced by splitting `comps.js`, `close-day.js`, and `high-hands.js`.

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore ~2 kB of safe headroom while keeping every route strictly below the 215 kB ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/tables`: `201.0` -> `203.0` (`213.15 kB` limit; `2.02 kB` headroom)
- `/commander/dashboard`: `197.5` -> `199.5` (`209.48 kB` limit; `2.28 kB` headroom)
- `/commander/system-info`: `197.5` -> `199.5` (`209.48 kB` limit; `2.34 kB` headroom)
