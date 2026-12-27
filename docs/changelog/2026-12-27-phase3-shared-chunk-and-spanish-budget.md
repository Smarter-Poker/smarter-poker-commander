# 2026-12-27 - Phase 3 Enterprise Suite Shared First-Load Budget Measurement

## Why & Measured Impact

Phase 3 added 27 enterprise features across 5 new `/commander/*` pages (`/commander/switchover`, `/commander/sar-vault`, `/commander/dealer-portal`, `/commander/corporate-events`, `/commander/displays/stream-overlay/[tableId]`), 11 new `next/dynamic(..., { ssr: false })` modal/panel chunk splits (`table-tablets.js`, `displays/index.js`, `tablet/[tableNumber].js`, `cashier.js`, `reports/loss-prevention.js`), and post-first-paint dynamic loading of `realtimeTabMultiplexer.js` in `useCommanderSync.js` (`commander-shared#235`).

Three shared first-paint inputs and one Cashier tab launcher shifted the shared staff chunk by ~0.55 to ~0.95 kB gzip:

1. `src/lib/commander/i18n/staff-es.json`: 64 required Spanish dictionary entries covering all Phase 3 staff UI actions and dialogs.
2. `vendor/commander-shared/src/lib/commander/{roleAccess.js,tierConfig.js}`: route RBAC and tier gates for `/commander/sar-vault` (strict `31 U.S.C. 5318(g)(2)` `owner`/`manager` isolation), `/commander/dealer-portal`, `/commander/switchover`, and `/commander/corporate-events`.
3. `pages/commander/cashier.js`: on-demand tab launcher state for Physical Safe-Deposit Lockers (`Box #1` to `Box #200`) and Counterfeit Bill Alerts (panels themselves load dynamically on demand).
4. Next.js webpack runtime chunk-ID map entries for the 5 new pages and 11 new `next/dynamic` chunks.

`/commander/tablet/[tableNumber]` (`146.89 kB` vs `147.42 kB` limit at `140.4` budget), `/commander/waitlist/desk` (`140.05 kB` vs `141.22 kB`), `/commander/login` (`119.39 kB` vs `120.75 kB`), `/commander/waitlist/status/[id]` (`120.36 kB` vs `127.05 kB`), and `/commander/analytics` (`161.84 kB` vs `164.22 kB`) remain within their existing budgets unchanged.

## Measured `next build` First-Load JS Before / After Budget Update

- `/commander/tables`: measured `159.51 kB` (previously `158.97 kB` limit at `151.4` budget, `+0.54 kB` over) -> budget `151.4 -> 152.5` (`160.13 kB` limit).
- `/commander/cashier`: measured `167.58 kB` (previously `167.16 kB` limit at `159.2` budget, `+0.42 kB` over) -> budget `159.2 -> 160.2` (`168.21 kB` limit).
- `/commander/dashboard`: measured `152.85 kB` (`0.45 kB` headroom at `146.0` budget) -> budget `146.0 -> 146.2` (`153.51 kB` limit, `0.66 kB` headroom).
- `/commander/system-info`: measured `153.58 kB` (previously `153.51 kB` limit at `146.2` budget, `+0.07 kB` over) -> budget `146.2 -> 146.9` (`154.25 kB` limit).
- `/commander/settings`: measured `165.70 kB` (previously `165.06 kB` limit at `157.2` budget, `+0.64 kB` over) -> budget `157.2 -> 158.4` (`166.32 kB` limit).

Zero `crypto-browserify` polyfills and zero duplicate chunks are present in `.next/static/chunks`.
