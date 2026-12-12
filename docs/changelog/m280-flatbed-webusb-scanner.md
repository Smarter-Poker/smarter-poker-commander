# E-Seek M280/M280v2 WebUSB Flatbed Imager & Scanner UX Upgrade

- **Date**: 2026-12-12
- **Upstream sync**: `Smarter-Poker/commander-shared@44c02c8a` (`src/lib/idscan/m280Flatbed.mjs`, `src/lib/idscan/serialScanner.mjs`, `src/components/commander/members/AddMemberModal.jsx`).
- **Summary**:
  - Added direct browser WebUSB driver (`m280Flatbed.mjs`) for the E-Seek M280 (`0x28A6:0x0280`) and M280v2 (`0x28A6:0x0282`) flatbed glass imager with zero macOS/Windows driver installation (`CMD_GET_IMGINFO 0xEE`, `CMD_INIT_CAMERA 0xE1`, `CMD_GET_STATE 0xEA` physical Capture Button polling, `CMD_ST_CAP 0xDA`, Bulk IN endpoint `0x86`, big-endian RGB565 decoding, local PDF417 + front-face OCR decoding, immediate in-memory canvas wipe).
  - Added a prominent **`Scan ID On Flatbed`** trigger button in `AddMemberModal` and **`Scan Flatbed`** in the `/commander/members` toolbar, plus automatic scan triggering when the physical capture button on the M280v2 housing is pressed.
  - Hardened Web Serial slot reader (`serialScanner.mjs`) with E-Seek `NR0..NR3`/`ND` no-read feedback and 1-click **`Test Slot Reader`** (`\x01<TXPING:>\x04` -> `ACK`) verification.
  - Fixed scanner drawer UX: unclipped full-width buttons, Baud speed tucked behind an optional `"Speed: 9600 Baud"` toggle, and keyboard-wedge textarea hidden while a USB scanner is connected.
  - Expanded Playwright E2E spec (`tests/e2e/id-scanner-webserial.spec.ts`), integrity tests (`tests/integrity/usb-serial-id-scanner.test.mjs`), and Spanish i18n coverage (`src/lib/commander/i18n/staff-es.json`).
