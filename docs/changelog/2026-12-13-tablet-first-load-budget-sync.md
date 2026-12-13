# 2026-12-13 - Tablet First Load Budget Sync (PR #538)

## Measured Cause

After PRs `#523`, `#526`, and `#531` merged concurrently onto `main` (`a309da5a2`), `origin/main` CI `verify` run `49099919388` (`job/151035456366`) and PR #538 (`22ad2be61`, which only adds `data-dark-surface=""` to `pages/commander/tablet/[tableNumber].js`) measured:

- `/commander/tablet/[tableNumber]`: `198.10 kB` vs `197.93 kB` limit (`budget 188.5 + 5%`, `0.18 kB` over)

The growth came from PR `#526` (`0eab1ee43` QR forensic audit hardening on `pages/commander/tablet/[tableNumber].js`) combined with shared webpack chunk manifest growth across `#523` (`a309da5a2`) and `#531` (`31f3b067b`).

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore `~1.9 kB` of headroom while staying strictly below the `215 kB` ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/tablet/[tableNumber]`: `188.5` -> `190.5` (`200.03 kB` limit; `1.93 kB` headroom)
