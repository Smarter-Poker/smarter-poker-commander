# 2026-12-12 — End-to-End Pair TV Device Discovery, Handshake, Wireless Cast/QR & Signed TV Credentials

## Summary
Implemented live TV discovery, 6-character code pairing, one-time QR & W3C `PresentationRequest` wireless Cast invites, fullscreen TV pairing receiver (`/commander/displays/pair`), and signed `kind: 'tv'` device credentials with per-device revocation and automatic unpair recovery.

## Measured First-Load JS Budget Adjustment
- **`/commander/settings`:** `213.5` -> `214.5` (5% limit `224.18 kB` -> `225.23 kB`, measured `224.18 kB`, headroom `+1.05 kB`).
- **Measured cause:** `pages/commander/settings.js` was untouched by this PR. Cumulative shared-chunk growth from PR #433 (56 lines added to `settings.js`), PR #459 (`Satin.jsx` focus restoration), and Next.js's shared `_buildManifest.js` route entry for `/commander/displays/pair` pushed `/commander/settings` from `220.74 kB` (when added in R6-3) to `224.18 kB` (`+0.005 kB` past the prior limit). TV credential fetch logic in `commanderFetch.js` reuses the existing lazy `secondFactorRetry` dynamic chunk so staff routes load zero additional TV code on first paint.
