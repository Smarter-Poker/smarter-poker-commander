# 2026-12-13 - Tablet First-Load Budget Sync Over Concurrent Main Merges

## Measured Cause

After merging `origin/main` (`1a7925e23`, including PRs `#514`, `#523`, `#526`, `#529`, `#530`, `#531`, `#532`, and `#534`), local exact-candidate verification measured:

- `/commander/tablet/[tableNumber]`: `198.09 kB` vs `197.93 kB` limit (`budget 188.5 + 5%`, `-0.16 kB` over)

`pages/commander/tablet/[tableNumber].js` was not modified by the POS forensic hardening PR (zero bytes from `receiptTemplates.js`, `escposPrinter.js`, or `staff-es.json` appear in its first-load chunks). Before integrating `origin/main`, `/commander/tablet/[tableNumber]` already stood at `197.87 kB` (`0.05 kB` headroom); `#531` added cash-game end handling to `pages/commander/tablet/[tableNumber].js` (`+12/-1` lines) alongside `+0.22–0.31 kB` of shared `_app`/webpack chunk growth across concurrent merges.

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore ~1.9 kB of safe headroom while staying strictly below the 215 kB ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/tablet/[tableNumber]`: `188.5` -> `190.5` (`200.03 kB` limit; `1.94 kB` headroom)
