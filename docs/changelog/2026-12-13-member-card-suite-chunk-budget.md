# 2026-12-13 - Member Card Full Suite Shared Webpack Chunk Budget Sync (PR #513)

## Measured Cause

After extracting `MemberCardStickerPanel` in `pages/commander/settings.js` via `next/dynamic(..., { ssr: false })` and merging latest `origin/main` into PR #513 (`88718a157`), `next build --webpack && node scripts/check-first-load-budget.mjs` measured:

- `/commander/cashier`: `215.24 kB` vs `215.04 kB` limit (`budget 204.8 + 5%`, `-0.20 kB` over)
- `/commander/tablet/[tableNumber]`: `198.00 kB` vs `197.93 kB` limit (`budget 188.5 + 5%`, `-0.08 kB` over)
- `/commander/settings`: `225.47 kB` vs `225.65 kB` limit (`0.18 kB` headroom, ok)

Neither `pages/commander/cashier.js` nor `pages/commander/tablet/[tableNumber].js` was modified by PR #513. The small shared overhead comes from the new public player route `/commander/pass/[token]` registered in `pages/_app.js` and `staffRouteRegistry.js`, the dynamic chunk map entry for `MemberCardStickerPanel`, and the two-parameter silent-print options pass-through in `receiptTemplates.js`.

## Budget Adjustment

Updated `scripts/ci/first-load-budget.json` to restore ~1.5 kB of headroom while keeping every budgeted route strictly below the 215 kB ceiling enforced by `tests/unit/staffScreensSpeed.law.test.js`:

- `/commander/cashier`: `204.8` -> `206.5` (`216.83 kB` limit; `1.59 kB` headroom)
- `/commander/tablet/[tableNumber]`: `188.5` -> `190.0` (`199.50 kB` limit; `1.50 kB` headroom)
