# Cashier Station landing page redesign and hardening

## What changed

- Rebuilt `/commander/cashier` around `CashierStationShell` (`src/components/commander/cashier/CashierStationShell.jsx`) to match the approved Cashier Station reference layout:
  - Room scene header (`hero-cage-desk.webp` and `hero-cage-desk-640.webp`) with `Room Tools · Cashier` pill, `Close Cashier Station` exit control returning to `/commander/dashboard?card=staff` (omitted inside Practice Cashier), glowing poker chip mark, `Cashier Station` heading, subtitle, and `Station 01 · Shift Active` status badge.
  - Suppresses the legacy vault page masthead via `PageHeaderSlotContext.Provider` (`noImageHeader`) while preserving `/commander/cashier` registration in `PAGE_HEADERS` and keeping a single `<h1>` on the page.
  - Illustrated `01 Scan Player Card` panel (`scan-player-card.webp`) with inline `Walk-Up Mode · No Player Selected` indicator pill (or the selected player card, pre-order pickup banner, and live camera view when active) and `Open Scanner` / `Stop Scanning` CTA.
  - `Choose A Tool` section heading and 2-column tool grid (`CobaltCashierActions.jsx`) with bespoke 3D Cobalt WebP illustrations (`tool-add-time.webp`, `tool-tournament-registration.webp`, `tool-update-membership.webp`, `tool-cash-buyin.webp`, `tool-cash-out-chips.webp`, `tool-tournament-cash-out.webp`) and `Open Tool` action pills.
  - Illustrated `Daily Cage Drawer` summary panel (`CageReconciliationBar.jsx`, `daily-cage-drawer.webp`) with `Expected Cash` badge, refresh key, 2-column totals grid, and expandable reconciliation breakdown.
  - Compact `More Cashier Tools` collapsible section retaining mounted draft state and all grouped secondary cage, tournament, drawer, practice, and hardware tools.

## Root causes identified and hardened

1. **Modal-over-page collision and viewport clipping**: Wrapping the entire `/commander/cashier` page in a fixed `SatinDialog` overlay trapped focus away from the global header, obscured the `CommanderPowerHost` `S740 Ready` scanner focus status bar, collided with `[role="dialog"]:visible` single-window focus checks, and clipped `More Cashier Tools` on `522x864` viewports. Replaced with an in-flow `CashierStationShell` frame (`[data-cashier-station]`) so every tool modal opens as the sole active dialog, `More Cashier Tools` fits inside `522x864` with zero clipping, and `S740 Ready` remains cleanly below the workspace.
2. **Light Mode text contrast and dark-ground 3D artwork**: Hardcoded light hex colors on body copy became low-contrast in Light Mode (`html[data-sd-theme="light"]`), while screen-blended dark-ground 3D icons washed out against light cards. Scoped `data-dark-surface=""` to the dark photo hero and cobalt `Open Tool` pill, used theme-aware `--sd-text` / `--sd-silver` tokens on body surfaces, and added a dark icon well in Light Mode.
3. **Satin button edge flushness and page file-size ceiling**: Kept every visible `.cmd-satin-btn` with explicit horizontal padding (`>= 6px`), kept `pages/commander/cashier.js` under the 1,500-line ceiling by isolating `CashierStationShell.jsx` and registering it in `CASHIER_WINDOWS.page`, and added Spanish translations in `staff-es.json`.

## Verification and regression protection

- Unit and law tests: `cobaltCashier.test.js` (verifying `CashierStationShell`, practice-mode close-button suppression, and all 10 WebP assets on disk), `singlePageH1.law.test.js`, `cashierFileSize.law.test.js`, `cashierButtonPadding.law.test.js`, `titleCase.law.test.js`, `cashierHardening.law.test.js`, `smarterdesign.law.test.js`, and `staffRouteRegistry.law.test.js`.
- Browser E2E tests: `cobalt-cashier.spec.ts` (522x864 reference geometry, all 9 visible station images decoded, zero clipping, `Close Cashier Station` navigation, scanner pill clearance, and 390px/1440px club and standard flows), `cashier-every-window.spec.ts`, `cashier-practice.spec.ts`, `cobalt-dashboard.spec.ts`, and `staff-headers.spec.ts`.
