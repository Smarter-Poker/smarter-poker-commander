# Commander Displays — Clear Remove TV Control & Sync Hardening

Date: 2026-12-15

## Summary

Fixed the missing discoverable "Remove TV" action inside `/commander/displays#display-devices` and hardened the removal workflow end to end:

1. **Visible, high-contrast `Remove TV` buttons (`pages/commander/displays/index.js`, `TvWallGridOverview.jsx`, `TvDiagnosticsDrawer.jsx`)**:
   - Replaced the unlabeled, low-contrast red-on-garnet icon-only trash square on each paired device card with a full-height (`min-h-[44px]`) labeled danger `SatinButton` (`Remove TV` for TV/monitor/projector displays, `Remove Device` for non-TV devices) displaying `Removing...` with spinner while deleting and using Satin's high-contrast `#FFF4F5` foreground.
   - Added `Remove TV` danger actions to `TvWallGridOverview` tiles in `#display-devices`, `TvDiagnosticsDrawer` footer, and `Paired Clock Screens` (`#clock-screens`).
2. **Immediate local state cleanup, realtime revocation broadcast, and accurate confirmation copy (`pages/commander/displays/index.js`)**:
   - `handleRemoveDevice` now removes the deleted device from local `devices` immediately after confirmed `DELETE`, clears any open drawer/wizard/target/zone filter referencing that device, broadcasts `broadcastChange('displays')` and `broadcastTvSignal(venueId, 'config', { device_id, removed: true, unpaired: true })`, updates the confirmation message to match immediate credential revocation, and extends confirmation timeout to 30 seconds.
3. **Verified persistence on `DELETE /api/displays/[deviceId]/config`**:
   - Chains `.select('id, device_id')` onto the PostgreSQL `DELETE` so a concurrent already-deleted row returns HTTP 404 honestly instead of a false 200, and returns `device_id` in the 200 response body.
4. **Spanish coverage & regression tests**:
   - Added the confirmation string translation to `src/lib/commander/i18n/staff-es.json`.
   - Added unit/API regression tests (`tests/unit/displayRemoveTv.test.js`) and Playwright E2E coverage in `tests/e2e/tv-hub-device-control.spec.ts`.
