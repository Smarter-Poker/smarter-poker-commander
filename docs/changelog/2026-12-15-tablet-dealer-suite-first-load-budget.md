# Tablet First Load Budget Adjustment (2026-12-15)

- **Route:** `/commander/tablet/[tableNumber]`
- **Change:** `136.1 kB` -> `137.0 kB` (limit `142.91 kB` -> `143.85 kB`)
- **Measured First Load JS:**
  - Before merging `#663` / `#664`: `142.53 kB` (0.38 kB under `142.91 kB` limit)
  - After merging `#656`, `#662`, `#663`, `#664`, `#667` into PR `#666`: `143.13 kB` (+0.60 kB from `#663` fullscreen `Maximize2` tracking and shared webpack chunk manifest growth across concurrent PRs, plus PR `#666` 1-tap dealer puck push-in and non-prompting camera permission heartbeat telemetry).
- **Mitigations already applied:**
  - `registerQrFallback` (`prewarmQrDecoderOnIdle`) is dynamically imported during browser idle time only.
  - `cameraErrors` is kept out of the first-load bundle of `tabletDeviceHooks` via a lightweight inline `navigator.permissions.query({ name: 'camera' })` helper.
  - `TabletFeedbackControls` remains statically imported because `tests/unit/tablet-player-action-entry.test.js` asserts `Mute Sound` synchronously on initial render.

## Wave 3 Update (PR #687, 2026-12-15)
- **Change:** `137.5 kB` -> `139.0 kB` (limit `144.38 kB` -> `145.95 kB`)
- **Measured First Load JS:** `144.47 kB` (+0.10 kB over `144.38 kB` limit after merging `#684`, `#686`, and `#689` shared webpack chunk/i18n growth plus lazy-loaded `PendingSyncBanner` and restored `MysteryChestOverlay`).
- **Mitigations applied:** `PendingSyncBanner` is dynamically loaded via `next/dynamic({ ssr: false })` only when `offlineScanCount > 0`.
