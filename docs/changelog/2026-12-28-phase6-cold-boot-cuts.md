# Phase 6 Cold-Boot First-Load JS Cuts (2026-12-28)

## Summary
Eliminates non-initial-paint thermal receipt template engines, camera QR modal bundles, and deferred PA/ICM/rehearsal modules from initial cold-boot bundles across high-traffic Club Commander staff, kiosk, and Fire TV display routes (`P6-04`).

## Dynamic Import Splits

1. **`pages/commander/td/[tournamentId]/clock.js`**
   - Removed static top-level `printSeatChangeCards` import from `src/lib/commander/receiptTemplates.js` (~179.5 KB source).
   - Converted `printAutoBreakReceipts` to on-demand `await import('../../../../src/lib/commander/receiptTemplates')` executed only when an auto-break produces printable seat-change receipts.

2. **`pages/commander/kiosk.js`**
   - Removed static top-level `autoPrintReceipt` and `receiptLogoHtml` imports from `src/lib/commander/receiptTemplates.js` (~179.5 KB source).
   - Loaded `receiptTemplates` on-demand via `await import('../../src/lib/commander/receiptTemplates')` inside `handlePrintKioskReceipt()` only after a check-in or waitlist receipt is ready to print.

3. **`pages/commander/tournaments/[id]/clock-display.js`**
   - Removed static top-level imports of non-initial-paint modules:
     - `src/lib/commander/icm-utils` (`calculateICM`, `calculateChipChop`) -> loaded dynamically only when `activeScreen === SCREENS.ICM`.
     - `src/lib/commander/clockRehearsal` (`clockRehearsal`) -> loaded dynamically inside `fetchData` only when `?rehearsal=...` preview mode is active.
     - `src/lib/commander/blindSpeechStitcher` (`playDynamicBlindAnnouncement`) -> loaded dynamically on blind-level voice PA announcements.
     - `src/lib/commander/paAnnouncer` (`announceCustom`) -> loaded dynamically when voice PA announcements fire.
     - `src/lib/commander/announcementVoices` (`preloadAnnouncerVoice`, `previewAnnouncerVoice`, `armRoomAudio`, `ANNOUNCEMENT_CLIPS`) -> loaded dynamically when voice PA is enabled or interacted with, keeping lightweight synchronous voice metadata/event constants inline for instant first paint.
     - `src/lib/commander/offlineAudioCache` (`precacheVoicePack`) -> loaded dynamically only when voice PA is enabled on the display.
     - `src/lib/commander/offlineBlindAudio` (`announceBlindLevelChange`) -> loaded dynamically inside `onToggleVoice`.
     - `src/lib/commander/paScheduler` (`findDueScheduledAnnouncements`) -> loaded dynamically on primary PA displays when scheduled announcements exist.

4. **`pages/commander/members.js`**
   - Converted static `ScanMemberModal` import (`src/components/commander/members/ScanMemberModal.jsx`, camera BarcodeDetector + torch lifecycle) to `next/dynamic(..., { ssr: false })` gated behind `{showScanModal && <ScanMemberModal ... />}` so camera scan code loads only when the Scan modal is opened.

## Measured First-Load JS Ratchet (`-61.3 kB` Net Budget Cut, Zero Increases)
- `/commander/td/[tournamentId]/clock`: measured `296.57 kB` -> budget lowered `328.8 -> 295.0` (`-33.8 kB`, `13.18 kB` limit headroom).
- `/commander/kiosk`: measured `225.78 kB` -> budget lowered `247.5 -> 225.0` (`-22.5 kB`, `10.47 kB` limit headroom).
- `/commander/tournaments/[id]/clock-display`: measured `310.71 kB` -> budget lowered `305.0 -> 300.0` (`-5.0 kB`, `4.29 kB` limit headroom).
- All dynamic import contracts are pinned by `tests/unit/phase6ServiceRequestReroute.law.test.js` and `scripts/ci/first-load-budget.json`.
