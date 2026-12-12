# Round 5 Slice 5 — First Load JS Bundle Cuts, `#SMARTERDESIGN` Color Purge & Satin Flat-Button Burn-Down (2026-12-12)

## Measured First Load JS Reductions (`npm run build && node scripts/check-first-load-budget.mjs --print`)

Baseline measured on `48144dac` vs Round 5 Slice 5 on identical Next.js 16.5.1 webpack build:

| Route | Baseline (`48144dac`) | After R5-5 | Saved | Old Budget | New Budget | New Limit (+5%) | Headroom |
|---|---:|---:|---:|---:|---:|---:|---:|
| `/commander/system-info` | `212.74 kB` | `204.05 kB` | `-8.69 kB` | `209.5` | `197.5` | `207.38 kB` | `3.33 kB` |
| `/commander/tablet/[tableNumber]` | `203.36 kB` | `194.44 kB` | `-8.92 kB` | `199.7` | `188.5` | `197.93 kB` | `3.49 kB` |
| `/commander/waitlist/desk` | `199.51 kB` | `198.27 kB` | `-1.24 kB` | `192.7` | `191.7` | `201.29 kB` | `3.02 kB` |

Total budget banked across the three routes: **24.2 kB** (`12.0 + 11.2 + 1.0 kB`), keeping `>3.0 kB` headroom on every lowered route.

### Root Changes
1. **`/commander/system-info`**: Dynamic-imported `offlineQueue.js` inside its post-mount effect and extracted the Hardware Checkup (`hardwareCheckup.js`), Display/Print Fleet diagnostics, and Realtime WebSocket probe (`supabase`) into `next/dynamic(..., { ssr: false })` component `src/components/commander/system/SystemDiagnosticsPanels.jsx`.
2. **`/commander/tablet/[tableNumber]`**: Dynamic-imported `offlineQueue.js`, `reportExport.js`, `escposPrinter.js`, and `@supabase/supabase-js` realtime client on demand, and extracted the 3 inline action modals into `next/dynamic(..., { ssr: false })` component `src/components/commander/tablets/TabletActionModals.jsx`.
3. **`/commander/waitlist/desk`**: Split lightweight runtime helpers into `src/lib/commander/sdPaletteRuntime.js` so the large swatch catalog only loads inside dynamic `SdSwatchPicker`.
4. **`#SMARTERDESIGN` Color Purge & A11y**: Eliminated remaining yellow/gold text violations (`#F6C760`, `#FCD34D`) and added them to `scripts/smarterdesign-palette.mjs` permanently; upgraded 6 low-contrast `<4.5:1 AA` text instances to `#94A3B8`; added keyboard/role semantics to 4 clickable non-button elements.
5. **Satin Flat-Button Burn-Down**: Converted 201 raw flat `<button>` elements across 15 core daily-ops staff pages to `SatinButton` / `SatinChip`, lowering `scripts/ci/flat-button-ratchet.json` from `1,003` to `802`.
