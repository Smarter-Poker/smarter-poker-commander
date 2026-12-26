# 2026-12-26 — Pre-Launch Seal-Up Shared First-Load Budget Measurement

## Why & Measured Impact

During the 177-Page / 578-API Pre-Launch Seal-Up, three shared first-paint safeguards and one Settings compliance section added ~0.35 kB gzipped across the shared staff chunk:

1. `vendor/commander-shared/src/lib/commander/tierConfig.js`: `evaluateSubscriptionLiveShiftAccess` and `LIVE_SHIFT_BILLING_GRACE_MS` (72-hour live-shift billing continuity grace so active cashier/floor shifts never abruptly lock out mid-shift).
2. `src/lib/commander/useClubBranding.js`: `brandingCacheKeyForVenue(venueId)` per-venue `localStorage` isolation (`M-02`).
3. `pages/commander/settings.js`: Digital Liability Waiver (`required_waiver_version`) & Club Bylaws configuration controls.
4. `src/lib/commander/i18n/staff-es.json`: 11 required Spanish dictionary entries for the new Production Ledger Seal, Incident Member-Card Suspension, and Tournaments Write scope labels, plus the shared webpack runtime chunk map entry for `/commander/enterprise`.

## Measured `next build` First-Load JS Before / After Budget Update

- `/commander/tables`: measured `157.45 kB` (previously `157.29 kB` limit at `149.8` budget, `+0.16 kB` over) -> budget `149.8 -> 150.3` (`157.82 kB` limit).
- `/commander/tablet/[tableNumber]`: measured `145.96 kB` (previously `145.95 kB` limit at `139.0` budget, `+0.01 kB` over) -> budget `139.0 -> 139.3` (`146.27 kB` limit).
- `/commander/settings`: measured `163.61 kB` (previously `163.28 kB` limit at `155.5` budget, `+0.34 kB` over) -> budget `155.5 -> 156.2` (`164.01 kB` limit).

Zero `crypto-browserify` polyfills and zero duplicate chunks are present in `.next/static/chunks`.
