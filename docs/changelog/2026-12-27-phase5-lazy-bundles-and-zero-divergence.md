# Phase 5 First-Load JS Reductions, Monolith Splits & Zero-Divergence `commander-shared@0.1.9` Calibration (2026-12-27)

## Summary

Phase 5 delivers a **net `-87.7 kB` gzip First-Load JS budget reduction** across the 15 gated staff and display screens (`2,960.0 kB -> 2,872.3 kB` summed budgets):

1. **Massive Display Cold-Boot Cuts (`-109.9 kB` lowered across 5 routes):**
   - `/tv`: `208.5 -> 155.5 kB` (`-53.0 kB` budget cut; measured `159.50 kB`, limit `163.28 kB`, headroom `3.78 kB`) by converting `pages/tv.js` and `src/lib/commander/tvRealtime.js` from synchronous `@supabase/supabase-js` imports to post-mount asynchronous `import()`.
   - `/commander/tournaments/[id]/clock-display`: `357.0 -> 305.0 kB` (`-52.0 kB` budget cut; measured `316.76 kB`, limit `320.25 kB`, headroom `3.49 kB`) by removing eager `@supabase/supabase-js` via `tvRealtime.js` and switching from the full swatch catalog `smarterDesignPalette` to lightweight `sdPaletteRuntime`.
   - `/commander/waitlist/status/[id]`: `121.5 -> 118.8 kB` (`-2.7 kB`; measured `121.23 kB`, limit `124.74 kB`, headroom `3.51 kB`).
   - `/commander/td/[tournamentId]/clock`: `330.5 -> 328.8 kB` (`-1.7 kB`; measured `341.68 kB`, limit `345.24 kB`, headroom `3.56 kB`) after extracting `TdClockSecondaryModals.jsx` via `next/dynamic({ ssr: false })`.
   - `/commander/dealer/[tableNumber]`: `276.0 -> 275.5 kB` (`-0.5 kB`; measured `285.55 kB`, limit `289.28 kB`, headroom `3.73 kB`) after extracting `DealerTabletSecondaryModals.jsx` via `next/dynamic({ ssr: false })`.

2. **Zero-Divergence `CommanderLayout` (`commander-shared@0.1.9`) & Dynamic Chunk Manifest Calibration (`+22.2 kB` across 7 `CommanderLayout` routes):**
   - Reconciling `CommanderLayout.jsx` upstream to `0` allowed vendor divergences (`scripts/ci/vendor-upstream-divergence.json` `"allowed": {}`) added synchronous cross-tab sign-out & PIN-lockout synchronization (`crossTabAuthSync.js`), `onChangeOwnPin`, `preloadStaffSpanishDict` frame-0 dictionary caching, and webpack runtime chunk-ID entries for 15 new `next/dynamic` Phase 5 & `#915` panels/modals (`+1.35 kB` gzip across `CommanderLayout` pages), plus the `"Batch Provision Tables"` launcher on `/commander/tables` and preferred-seat badge rendering on `/commander/waitlist/desk`:
     - `/commander/tables`: `153.8 -> 157.5 kB` (measured `162.92 kB`, limit `165.38 kB`, headroom `2.46 kB`)
     - `/commander/waitlist/desk`: `135.0 -> 137.0 kB` (measured `141.61 kB`, limit `143.85 kB`, headroom `2.24 kB`)
     - `/commander/cashier`: `161.6 -> 165.0 kB` (measured `171.00 kB`, limit `173.25 kB`, headroom `2.25 kB`)
     - `/commander/dashboard`: `147.4 -> 150.8 kB` (measured `156.15 kB`, limit `158.34 kB`, headroom `2.19 kB`)
     - `/commander/system-info`: `148.4 -> 151.8 kB` (measured `157.17 kB`, limit `159.39 kB`, headroom `2.22 kB`)
     - `/commander/analytics`: `156.9 -> 159.8 kB` (measured `165.43 kB`, limit `167.79 kB`, headroom `2.36 kB`)
     - `/commander/settings`: `160.0 -> 163.4 kB` (measured `169.26 kB`, limit `171.57 kB`, headroom `2.31 kB`)
   - `/commander/tablet/[tableNumber]` (`140.4 kB`, measured `145.02 kB`), `/commander/login` (`115.5 kB`, measured `120.11 kB`), and `/commander/kiosk` (`247.5 kB`, measured `258.15 kB`) remain completely unchanged.
