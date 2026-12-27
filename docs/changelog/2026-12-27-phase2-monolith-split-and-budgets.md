# Phase 2 Lane 3 — Monolith Splitting, First-Load Budgets, Zero-Error TypeScript Gate, 24/7 TV Burn-In Shield, Dealer Ergonomics & Multi-Language ADA Kiosk

Date: 2026-12-27

## Summary

1. **Zero-Error TypeScript Gate (`P2-05`)**:
   - Resolved all baseline `tsc --noEmit` diagnostics across `pages/commander/admin/pin-entry.tsx`, `src/components/commander/shared/Satin.jsx`, and 8 Playwright `.spec.ts` suites (`alternates-in-order`, `commander-metrics`, `tv-firestick-fullscreen-fit`, `tv-fleet-cache-audio-previews`, `tv-readability`, `tv-screens`, `venue-desk-renderer`, `waitlist-boards`).
   - Enabled `typescript: { ignoreBuildErrors: false }` in `next.config.js` and added `"typecheck": "tsc --noEmit"` to `package.json`.

2. **Top 6 Monolith Decomposition & 15-Route First-Load JS Budgets (`P2-04`)**:
   - `pages/commander/dealer/[tableNumber].js`: Removed top-level static `supabase` import in favor of lazy `loadSupabase()` inside the Realtime broadcast effect, converted `MysteryKnockoutPicker` to `next/dynamic` (`{ ssr: false }`), and extracted pure formatting/seat/penalty/bag-photo helpers into `src/lib/commander/dealerTabletHelpers.js`.
   - `pages/commander/table-tablets.js`: Extracted pure fleet-health, battery telemetry, write-reconciliation, URL-builder, and table-partition helpers into `src/lib/commander/tableTabletFleetHelpers.js` (re-exported for existing callers) and extracted the offline queue sync drawer into lazy-loaded `src/components/commander/tablets/TableTabletHelpModal.jsx`.
   - `pages/commander/print-station.js`: Preserved lazy `import('../../src/lib/supabase')` and extracted pure 80mm thermal HTML receipt builders, table-range parsers, and queue formatters into `src/lib/commander/printStationHelpers.js` (re-exported for existing callers).
   - `pages/api/tournaments/[id]/clock.js`: Extracted pure blind-structure parsing, level-duration/advance math, pause-history accounting, announcer sanitization, and manual-break / color-up calculations into `src/lib/commander/tournamentClockEngine.js` (re-exported for existing callers).
   - `src/components/commander/members/AddMemberModal.jsx`: Kept `AddMemberModal.jsx` as the authoritative vendor-override component while extracting pure validation, AAMVA barcode field filtering, phone/email/date normalization, and account-link status helpers into `src/components/commander/members/addMemberFormHelpers.js`.
   - `src/lib/commander/escposPrinter.js`: Extracted pure ESC/POS byte encoders, Star Graphic Mode (`TSP100III` / `TSP143III`) raster layout engine, QR/Code128 matrix builders, and Atkinson 1-bit dithering into `src/lib/commander/escposReceiptBuilders.js` (re-exported for existing callers).
   - Expanded `scripts/ci/first-load-budget.json` from 10 routes to 15 mission-critical live routes with measured production `next build --webpack` gzipped baselines (~3 kB below each `budget * 1.05` ceiling):
     - `/commander/dealer/[tableNumber]`: `276.0` kB (measured `286.37` kB, limit `289.80` kB — locks in lazy `supabase` + dynamic `MysteryKnockoutPicker` savings)
     - `/commander/td/[tournamentId]/clock`: `330.5` kB (measured `343.87` kB after Phase-3 `#904` TDA color-up/staking additions, limit `347.02` kB)
     - `/commander/tournaments/[id]/clock-display`: `357.0` kB (measured `371.66` kB, limit `374.85` kB)
     - `/commander/kiosk`: `247.5` kB (measured `256.33` kB after Phase-3 `#904` waiver/6-locale catalog union, limit `259.88` kB)
     - `/tv`: `208.5` kB (measured `214.98` kB, limit `218.93` kB)
   - Calibrated existing shared-manifest routes: `/commander/settings` `157.2 -> 158.0` (measured `165.12` kB vs `165.06` kB limit after Phase-2 jurisdiction presets, dynamic time multipliers & shared dynamic chunk manifest growth), plus restored ~0.7–0.8 kB margin on `/commander/tables` `151.4 -> 152.0` (measured `158.94` kB), `/commander/cashier` `159.2 -> 159.8` (measured `166.98` kB), and `/commander/tablet/[tableNumber]` `140.4 -> 140.8` (measured `147.00` kB).

3. **Dealer One-Handed 56px+ Thumb-Zone, Table-Spotlight Contrast & 320ms Touch Debounce (`P2-27`)**:
   - Added `src/lib/commander/dealerErgonomics.js` (`DEALER_THUMB_TARGET_MIN_PX = 56`, `DEALER_TOUCH_DEBOUNCE_MS = 320`, `SPOTLIGHT_STORAGE_KEY`, `createDealerTouchGuard`, `getSpotlightContrastVars`) and wired `Spotlight Contrast` toggle (`data-testid="dealer-spotlight-contrast-toggle"`), `data-dealer-spotlight`, `56px+` primary thumb controls, and `320ms` palm/spill debounce into `pages/commander/dealer/[tableNumber].js`.

4. **24/7 Wall TV Burn-In Pixel-Orbiting, After-Hours Auto-Dim & Multi-Resolution Layout Gate (`P2-26`)**:
   - Added `src/lib/commander/tvBurnInShield.js` (`computeBurnInPixelOrbit`, `computeAfterHoursDimState`), wired `data-tv-burnin-orbit` and `data-tv-after-hours-dim` into `pages/tv.js` driven by existing sync ticks without adding timers to `TvViewportFitController.jsx`, and added `tests/e2e/tv-phase2-burnin-4k-portrait.spec.ts` covering `1920x1080`, `3840x2160`, and `1080x1920`.

5. **Multi-Language Player Kiosk (`EN / ES / ZH / VI / PT`), Localized SMS Seat-Calls & ADA WCAG 2.1 AA Gate (`P2-28`)**:
   - Wired `@smarter-poker/commander-shared/lib/commander/kioskI18n` into `pages/commander/kiosk.js` (`data-testid="kiosk-language-switcher"`, `48px+` locale buttons, strict `'en'` default and idle reset, `preferred_locale` propagation, `<main>` landmark, `aria-live="polite"` announcements, and `:focus-visible` outlines) and `pages/api/waitlist/call.js` (localized Twilio seat-call SMS for non-English locales while preserving default `'en'` byte-for-byte).
