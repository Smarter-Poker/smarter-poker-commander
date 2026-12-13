# Hard Stop Restricted To Charity Accounts Only & Midway Club Upgraded

Date: 2026-12-12

## What changed

1. **Charity-only Hard Stop (`tierConfig`, API, and UI)**:
   - Added `hard_stop` feature flag in `commander-shared` (`src/lib/commander/tierConfig.js`, synced to `vendor/commander-shared/src/lib/commander/tierConfig.js`): `true` for `charity`, `false` for `club` (clubs & casinos) and `home_game`.
   - Added `src/lib/commander/hardStopAccess.js` and enforced charity-only Hard Stop across `pages/api/settings.js`, `pages/api/admin/venues/[id]/settings.js`, and `pages/api/venues/[id].js`:
     - Non-charity venues receive `hard_stop_enabled: false`, `hard_stop_time: null`, and `hard_stop_available: false`.
     - Enabling `hard_stop_enabled: true` on non-charity venues returns `403 Hard Stop Is Available For Charity Accounts Only`.
   - Updated `pages/commander/dashboard.js`, `pages/commander/room-presets.js`, and `pages/commander/settings.js` so Hard Stop countdowns and configuration controls are hidden for clubs, home games, and casinos and shown only for Charity accounts.
   - Cleared stored `hard_stop_enabled` / `hard_stop_time` on Club JAQK (1996), The Felt Society (3710), The Midway Club (3709), and all non-charity venues in `commander_venue_settings`.

2. **The Midway Club (`venue_id = 3709`) upgraded to full access**:
   - Updated `poker_venues.commander_tier` to `'club'` and `commander_subscriptions` (`tier = 'club'`, `status = 'active'`, `max_tables = 999`, `max_staff = 999`, `max_sms_per_month = 99999`, `trial_ends_at = NULL`, all 17 features enabled) so The Midway Club has full Club Commander access with no upgrade locks.
