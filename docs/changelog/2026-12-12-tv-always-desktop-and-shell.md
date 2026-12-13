# 2026-12-12 — Always-Desktop TV Displays, Universal TvDisplayShell & Direct-TV Zero-Chrome Cleanup

## Root Cause
1. Smart TV browsers (Hisense Roku TV, Amazon Fire TV Silk, Samsung Tizen, LG webOS, Android TV) report `devicePixelRatio = 2` (`960x540` / `960x484`) or `devicePixelRatio = 3` (`640x360`) CSS pixels under Next.js's default `width=device-width` viewport. On the Waiting List TV (`waitlist.js`), `board.clientWidth < 1080` collapsed 7 games into a 2-column mobile/tablet layout (`Page 3/5`), and Tailwind `sm:`/`md:`/`lg:`/`xl:` breakpoints collapsed multi-column TV layouts (`dealers`, `combined`, `floor-wallboard`, `seating-display`, `structure-display`, `cashier-customer`) into mobile stacked views.
2. Direct-TV launches of `announcements.js`, `floor-wallboard.js`, and `leaderboard.js` still rendered interactive staff controls (`Manage`, `Back To Floor Map`, `Room Boards` / `POY Standings` chips) outside `?preview=1` / `?manage=1`.
3. `lobby.js`, `cashier-customer.js`, `clock-display.js`, `seating-display.js`, and `structure-display.js` lacked `DisplayPreviewBackButton` and unified TV shell primitives (`TvErrorBoundary`, `TvOrientationFrame`, `TvStaleNote`, `TvDimOverlay`, `TvTakeoverOverlay`, `TvEmergencyOverlay`, remote `displayPrefs`, `Identify TV` overlay, audio autoplay unlock pill).
4. `pages/_app.js` eagerly imported `GlobalHeader` and ran a 5-minute `installVersionSkewRecovery` poll alongside `useTvScreen()`, and retired `CobaltDashboardHeader` files remained unused in the repository.

## Permanent Source Fix
1. **Triple-Layer Always-Desktop TV Engine (`src/lib/commander/tvViewportFit.js`, `src/components/commander/displays/TvViewportFitController.jsx`, `pages/_app.js`, `pages/_document.js`, `public/manifest.json`, `styles/commander-smarterdesign.css`, `styles/WaitlistDisplay.module.css`)**:
   - Emits `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />` on non-preview TV routes (preserving native Blink `resize`/`ResizeObserver` firing across Silk toolbar & HDMI transitions) while applying the always-desktop `1920x1080` scaled canvas synchronously before first paint.
   - Dynamically mounts `TvViewportFitController` (`ssr: false`, zero First-Load JS on staff routes) to scale a logical `1920x1080` landscape (or `1080x1920` explicit portrait) desktop canvas edge-to-edge on any TV viewport (`640x360`, `854x480`, `960x484`, `960x540`, `1280x720`, `3840x2160`) with zero horizontal overflow, idle cursor auto-hide, W3C Screen Wake Lock, overscroll/touch-callout lockdown, and TV remote fullscreen activation.
   - Fixes `waitlist.js` column calculation via `resolveWaitlistColumnCount` so landscape TVs always display 4 desktop columns (never 2-column mobile pagination) and adds desktop layout overrides across all 13 TV displays.
2. **Unified `<TvDisplayShell>` + `TvErrorBoundary` across all 13 TV displays**:
   - Consolidates dark-themed auto-recovering error boundary, orientation frame, remote `displayPrefs` (overscan, high-contrast, OLED burn-in shift), outside-frame overlays (`TvStaleNote`, `TvDimOverlay`, `TvTakeoverOverlay`, `TvEmergencyOverlay`), 5-second high-contrast `Identify TV` Realtime overlay, and audio autoplay-suspended unlock pill + `primary_audio` secondary mute support.
3. **Zero Direct-TV Chrome + Uniform Preview Back**:
   - Gates `Manage`/mute in `announcements.js`, `Back To Floor Map`/controls in `floor-wallboard.js`, and mode chips in `leaderboard.js` to preview/manage mode only.
   - Adds iframe-aware `DisplayPreviewBackButton` to `lobby.js`, `cashier-customer.js`, `clock-display.js`, `seating-display.js`, and `structure-display.js`.
4. **Version-Skew Dedup & Bundle Hygiene**:
   - Disables redundant 5-minute `installVersionSkewRecovery` polling on TV routes while preserving chunk-load recovery.
   - Lazy-loads `GlobalHeader` in `pages/_app.js` and deletes retired `CobaltDashboardHeader` files.
