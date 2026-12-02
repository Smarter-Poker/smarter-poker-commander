# Club Commander Wave B — PWA Offline Shell, Singleton Audio Engine, Realtime Sync & Speed

**Date:** 2026-12-02  
**Scope:** Club Commander PWA resilience, unified Web Audio synthesis, realtime cross-tab sync, `<LoadError>` recovery banners, Page Visibility polling guards, and First-Load JS bundle splitting.

## Summary Of Changes

### 1. Table Tablets Monolith Split, Sound Engine & Resilience (`pages/commander/table-tablets.js`)
- **Lazy-Loaded Modals:** Extracted 9 inline modal surfaces (Player Action Menu + Tournament Chip Count keypad, Tournament Notice, Undo Bust Confirmation, Seat Scanner, Inline Add Time, Cross-Table Move Picker, High Hand Alert, Dealer Scan-In, and Manager PIN Unlock keypad) into `src/components/commander/tablets/TableTabletModals.jsx`, dynamically loaded via `next/dynamic(..., { ssr: false })` only when a modal is active.
- **Zero Raw `AudioContext`:** Removed remaining `AudioContext` comment/references and wired `playSuccess` (tablet unlock) and `playClockWarning` (call clock expiration) through `src/lib/commander/soundEngine.js`.
- **Error Recovery Banner:** Added `loadError` tracking in `fetchAll` and mounted `<LoadError message={loadError} onRetry={() => fetchAll()} />` inside `CommanderLayout`.
- **Page Visibility Throttling:** Guarded the 30-second `displays/status` background polling interval with `if (typeof document !== 'undefined' && document.hidden) return;`.

### 2. Promotions Monolith Split & Resilience (`pages/commander/promotions.js`)
- **Lazy-Loaded Editor & Wizard:** Extracted the Create/Edit Promotion modal wrapper (moving both `PromotionEditor` and `PromotionBuilder` off the initial page bundle) into `src/components/commander/promotions/PromotionEditorModal.jsx`, lazy-loaded via `next/dynamic(..., { ssr: false })`.
- **Error Recovery Banner:** Added `loadError` tracking in `fetchPromotions` and mounted `<LoadError message={loadError} onRetry={() => fetchPromotions()} />` inside `CommanderLayout`.

### 3. Page Visibility Throttling On Displays & Lobby
- Added `if (typeof document !== 'undefined' && document.hidden) return;` guards inside background 30-second network refresh intervals (while keeping 1-second wall-clock ticks and display carousels intact) in:
  - `pages/commander/displays/combined.js`
  - `pages/commander/displays/waitlist.js`
  - `pages/commander/displays/tables.js`
  - `pages/commander/lobby.js`

### 4. PWA Offline Shell, Offline Mutation Queue, Audio Consolidation & Sync Coverage (Wave B Suite)
- `public/sw.js` & `pages/_app.js`: Service worker registration with cache-first `/_next/static/`, zero `/api/` caching, and `#SMARTERDESIGN` dark offline recovery shell (`#040D18` / `#0A1829`).
- `src/lib/commander/offlineQueue.js` & `src/components/commander/shared/CommanderPowerHost.jsx`: LocalStorage mutation queue (24-hour TTL, 50-item cap, sequential flush dropping 2xx/permanent 4xx and retaining 5xx/network errors) paired with the live offline status pill.
- `src/lib/commander/soundEngine.js`: Single reusable `AudioContext` supporting `playTone`, `playSoundPack`, `playSeatCall`, `playUrgentFloorCall`, `playClockWarning`, `playLevelEnd`, and `playSuccess` with zero raw `AudioContext` / `webkitAudioContext` occurrences remaining under `pages/commander/`.
- `useCommanderSync` wired across standalone operational pages and all 9 `/commander/reports/*.js` subpages, plus `<LoadError>` coverage across staff and Tournament Director pages.

### 5. Regression & Structural Law Tests
- Added `tests/unit/wave-b-pwa-audio-sync-speed.test.js` covering:
  - `offlineQueue.js` unit behavior (enqueue, cap, 24h TTL pruning, 2xx/4xx/5xx/network flush, clear).
  - `soundEngine.js` unit behavior (`playTone`, `playSoundPack` across all packs/events, mute/force, singleton `AudioContext` reuse).
  - Permanent structural law banning `AudioContext` / `webkitAudioContext` anywhere under `pages/commander/`.
  - PWA service worker + `CommanderPowerHost` offline pill contracts.
  - `useCommanderSync`, `<LoadError>`, `next/dynamic({ ssr: false })`, and Page Visibility guard coverage.
