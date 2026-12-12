# 2026-12-12 — Wave 3: Deep API/DB Baby-Blue Normalization, Semantic Tokens, Floor High-Contrast Mode, `/` Shortcut & Print Polish

## Summary
- **Write-time API normalization**: Added `normalizeSdDeep` (`src/lib/commander/sdPaletteRuntime.js`, re-exported by `src/lib/commander/sdPalette.js`) and wired `pages/api/settings.js` to normalize nested `desk_customization` color strings on write, backed by `tests/unit/sdPaletteWriteGuard.test.js`.
- **Database backfill migration**: Added idempotent `supabase/migrations/20261212213000_commander_normalize_baby_blue_colors.sql` normalizing legacy baby-blue/cyan values across `commander_game_types`, `commander_membership_plans`, `commander_clock_presets`, and `commander_venue_settings.desk_customization` (applied live and verified 0 remaining legacy rows).
- **Design tokens & Bright-Room Floor/TV mode**: Added semantic `--sd-*` CSS tokens, expanded `tabular-nums` coverage, and added `html[data-sd-contrast="high"]` with a persisted `cmd_high_contrast` dock toggle in `CommanderPowerHost.jsx`.
- **Floor ergonomics & print hardening**: Added `/` shortcut to focus page search inputs, upgraded offline banner/undo control to Satin primitives, and hardened `styles/commander-print.css` for crisp grayscale Satin borders and hidden transient overlays.
