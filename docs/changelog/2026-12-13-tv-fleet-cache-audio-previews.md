# 2026-12-13 — Wall TV Fleet Cache, Offline Snapshots, Primary Audio TV & Live Previews

## Summary
Layers unique, non-overlapping fleet enhancements on top of Always-Desktop TV mode (PR #464) and Fire TV Pro Wall pairing (PR #477):

- **Proxy-safe `/commander/tv` alias:** Re-exports `pages/tv.js` with full headerless and always-desktop TV viewport registrations so both `commander.smarter.poker/tv` and `smarter.poker/commander/tv` (via World Hub `/commander/*` rewrite) work identically.
- **Seamless zero-spinner playlist cache (`tvSessionCache.js`):** Hydrates `deviceConfig` in `useDisplayHeartbeat.js` and room metadata across client-side playlist rotations on Frame 1.
- **Sanitized cold-boot offline snapshot fallback (`tvOfflineSnapshot.js`):** Persists bounded (120 KB max, 24h TTL) PII/secret-stripped snapshots per `(venueId, screen)` across all 8 core wall TV boards so cold boots during Wi-Fi outages show last-verified data with `"Updated N Min Ago"`.
- **Primary Audio TV synchronization:** Adds `primary_audio` support to `PATCH /api/displays/[deviceId]/config` (automatically muting sibling venue TVs via `primary_audio_only` and unlocking them when cleared) plus per-TV `Primary Audio TV` toggle and badges in `/commander/displays`.
- **Opt-in lazy-loaded Live Wall Previews:** Adds an OFF-by-default `"Show Live Wall Previews"` 16:9 muted thumbnail grid (`?preview=1&muted=1`, `loading="lazy"`, zero `device_id`) to `/commander/displays`.
- **Offline + stale-build TV Fleet Health:** Surfaces both offline (`>2 min`) and outdated-build paired TVs in `TvOfflineAlert` on the Dashboard using `app_version` from `/api/displays/status`.
