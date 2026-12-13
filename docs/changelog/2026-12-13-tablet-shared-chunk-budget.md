# 2026-12-13 - Tablet First-Load Budget Sync Over Concurrent Merges (PR #528)

## Measured Cause

After merging `origin/main` (`a309da5a2`, incorporating PRs `#523`, `#526`, `#531`, and `#532`) into PR #528 (`e78c5bb56`), `node scripts/check-first-load-budget.mjs` measured:

- `/commander/tablet/[tableNumber]`: `198.10 kB` vs `197.93 kB` limit (`budget 188.5 + 5%`, `0.18 kB` over)

Before merging `a309da5a2`, `/commander/tablet/[tableNumber]` measured `197.78 kB` (`0.15 kB` headroom). PR #528 does not modify `pages/commander/tablet/[tableNumber].js` or `_app.js`; the `+0.32 kB` delta came from PR #526's tablet hardening changes (`+12/-1` lines in `pages/commander/tablet/[tableNumber].js`) combined with shared webpack chunk manifest growth from PR #523.

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore ~1.9 kB of safe headroom while staying well below the 215 kB ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/tablet/[tableNumber]`: `188.5` -> `190.5` (`200.03 kB` limit; `1.93 kB` headroom)
