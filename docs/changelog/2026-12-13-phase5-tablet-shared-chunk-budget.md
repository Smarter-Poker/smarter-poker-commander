# 2026-12-13 - Tablet First-Load Budget Sync Over #526/#523 (PR #507)

## Measured Cause

CI `verify` on `origin/main` (`a309da5a2`, job `151035456366`) and on PR `#507` (`ab0ab56e0`, job `151035657613`) measured identical First Load JS on `/commander/tablet/[tableNumber]`:

- `/commander/tablet/[tableNumber]`: `198.03 kB` vs `197.93 kB` limit (`budget 188.5 + 5%`, `-0.10 kB` over)

Before PRs `#526` (`0eab1ee43`) and `#523` (`a309da5a2`) merged into `main`, `/commander/tablet/[tableNumber]` measured `197.72 kB` (`0.21 kB` headroom, job `151034506022` on `31f3b067b`). PR `#507` does not modify `/commander/tablet/[tableNumber]` or any client page; the `+0.31 kB` growth came from `#526` tablet QR hardening and `#523` shared `CommanderLayout`/`commanderLogout` bundle additions (which increased every tracked route by `+0.23` to `+0.31 kB`).

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore `~2.00 kB` of headroom while remaining strictly below the `215 kB` ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/tablet/[tableNumber]`: `188.5` -> `190.5` (`200.03 kB` limit; `~2.00 kB` headroom)
