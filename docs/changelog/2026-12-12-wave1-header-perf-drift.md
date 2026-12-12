# 2026-12-12 — Wave 1: World Hub Header CSS Extraction, Zero-CLS Offset, Cache Headers & Drift Law

- Extracted `approvedHeaderSkin.js` static CSS string and `StandaloneGlobalHeader.jsx` inline styles into `styles/approved-global-header.css` imported once in `pages/_app.js`, and code-split `CommanderImageHeader` via `next/dynamic` (SSR enabled).
- Switched `useAppHeaderOffset` to synchronous client `useLayoutEffect` with pure-CSS `--app-header-height` and `estimateApprovedHeaderHeight()` fallback.
- Added explicit immutable / stale-while-revalidate `Cache-Control` headers for public static artwork and prebuilt WASM/OCR assets in `next.config.js` (pinned by `tests/unit/proxiedAssetCache.law.test.js`).
- Added SHA-256 World Hub header drift manifest (`docs/global-header-manifest.json` + `tests/unit/globalHeaderDrift.law.test.js`) and synced `colorUtils.js` from `Smarter-Poker/commander-shared#142`.
- Added missing Spanish entry `"Save Already In Progress"` to `src/lib/commander/i18n/staff-es.json`.
