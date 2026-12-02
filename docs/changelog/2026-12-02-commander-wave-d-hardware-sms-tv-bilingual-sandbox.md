# Club Commander Wave D — Hardware Direct-Print & NFC, Two-Way SMS, TV Fleet Takeover, Bilingual Player Flows & Training Sandbox

**Date:** 2026-12-02  
**Scope:** Direct ESC/POS thermal receipt printing & Web NFC card reading, dedicated Cashier Customer Display monitor, Two-Way Twilio inbound SMS waitlist commands, Room-Wide TV Takeover & remote display fleet reload, English/Spanish bilingual player-facing flows, Staff Training Sandbox mode, 10-Minute Migration Wizard CSV vendor presets, and 1-Click Room Starter Blueprints.

## Summary Of Changes

### 1. Hardware Direct-Print, Web NFC & Cashier Customer Display
- **ESC/POS Thermal Printer Bridge (`src/lib/commander/escposPrinter.js`):** Zero-dependency 80mm thermal receipt encoder (`buildEscPosReceipt`) emitting ESC `@` initialization bytes, formatted venue/line/total/footer content, and GS `V` partial cut bytes; WebSerial/WebUSB direct print helpers (`isDirectPrintSupported`, `connectThermalPrinter`, `disconnectThermalPrinter`, `printEscPosReceipt`) with browser-print fallback; and persisted Silent Auto-Print toggle (`isSilentAutoPrintEnabled`, `setSilentAutoPrintEnabled`).
- **Web NFC & RFID Card Helper (`src/lib/commander/nfcReader.js`):** `parseCardPayload` normalizing `/check-in/<code>` URLs, `CMD-...` member codes, and hex RFID serials (`04:A1:2B:3C`), plus `isWebNfcSupported` and `startNfcScan` with clean `AbortController` teardown.
- **Print Station & Dealer Tablet Integration (`pages/commander/print-station.js`, `pages/commander/dealer/[tableNumber].js`):** Wired direct ESC/POS thermal printer connection, Silent Auto-Print persistence, and NFC card scan support.
- **Customer-Facing Cage Monitor (`pages/commander/displays/cashier-customer.js`):** Dedicated `#SMARTERDESIGN` second-screen cashier display listening on `BroadcastChannel('commander_cashier_customer_display')` with `localStorage` fallback for live itemized buy-ins, cash-outs, time remaining, and comp balances.

### 2. Two-Way Inbound SMS Waitlist Webhook
- **Twilio Inbound Webhook (`pages/api/webhooks/twilio/inbound.js`):**
  - Verifies Twilio HMAC-SHA1 signatures using `crypto.timingSafeEqual` **before** rate limiting (`LIMITS.write`) and sets `Cache-Control: private, no-store`.
  - Pure command parser `parseInboundSmsCommand` supporting `1` / `YES` / `CONFIRM`, `2` / `PASS` / `DELAY`, `STATUS` / `POS`, `LEAVE` / `CANCEL` / `STOP`, `JOIN <stakes game>`, and fallback `help`.
  - Pure XML-escaping TwiML builder `buildTwimlResponse` preventing XML/script injection.

### 3. Room-Wide TV Takeover & Remote Display Fleet Reload
- **TV Takeover & Fleet Reload API (`pages/api/displays/takeover.js`):** Staff-read (`guardStaff`) / Manager-write (`guardManager`), `denyCrossVenue`, `LIMITS.write` / `LIMITS.read`, and `Cache-Control: private, no-store` endpoint supporting `trigger` (`high_hand`, `bbj`, `break`, `announcement`), `clear`, and `reload_all` with `commander_activity_log` auditing.
- **Shared TV Takeover Overlay (`src/components/commander/displays/TvTakeoverOverlay.jsx`):** Full-screen countdown alert overlay with `soundEngine` audio cues and automatic remote fleet reload on `reload_nonce` change, mounted across `waitlist.js`, `tables.js`, `combined.js`, and `promotions.js` displays and controlled from `pages/commander/displays/index.js` and `pages/commander/system-info.js`.

### 4. Bilingual Player Flows (English / Spanish) & Table-Side Runner Service
- **Zero-Dependency i18n Dictionary (`src/lib/commander/i18n.js`):** Complete English (`en`) and Spanish (`es`) dictionaries (`DICTIONARY`, `SUPPORTED_LANGS`, `getCommanderLang`, `setCommanderLang`, `t`) wired into `kiosk.js`, `lobby.js`, `check-in/[code].js`, and `waitlist/status/[id].js`.
- **Floor Calls Runner Queue & Player Table Service (`pages/commander/floor-calls.js`, `pages/commander/player/[tableNumber].js`):** Added dedicated `Runner Queue` tab with 1-tap `Delivered By Runner` fulfillment in Floor Calls and enhanced Table-Side Service Drawer (`Food & Drink`, `Chip Runner`, `Brush / Table Change`, `Floor Ruling`, and `pay_with_comps`) on Player Table displays.

### 5. Training Sandbox Mode, 10-Minute Migration Wizard & Room Starter Blueprints
- **Sandbox, Migration & Blueprints Core (`src/lib/commander/sandboxMode.js`):**
  - `isSandboxMode`, `setSandboxMode`, `toggleSandboxMode` persisted in `sessionStorage` (`commander_sandbox_mode`) with `'commander-sandbox-mode-change'` custom event dispatch.
  - `getSandboxSnapshot()` returning a realistic simulated room dataset (6 tables, 12 players, 4 waitlist entries, 2 active floor calls, mock cage summary) for zero-risk staff practice.
  - `MIGRATION_VENDOR_PRESETS` (`table_captain`, `bravo_poker`, `generic_csv`) and `applyVendorPresetMapping(headers, presetId)` for 1-click CSV column auto-mapping.
  - `ROOM_STARTER_BLUEPRINTS` (`social_club_6`, `texas_club_18`, `casino_room_40`) with table counts, default games/stakes, billing rates, and waitlist call timers.
- **Global Power Host Sandbox Banner (`src/components/commander/shared/CommanderPowerHost.jsx`):** Added `"Training Sandbox"` toggle button in the Command Palette footer strip and a high-visibility `#0C55C0` / `#22D3EE` banner (`"Training Sandbox Mode Active — Simulated Practice Session"`) with 1-tap `"Exit Sandbox"` button while preserving all existing Command Palette, Urgent Floor Call, Offline Pill, and Keyboard Shortcuts features.
- **10-Minute Migration Wizard (`pages/commander/member-import.js`):** Added 1-click `PokerAtlas Table Captain CSV`, `Bravo Poker Live CSV`, and `Standard Club CSV` preset selectors in Steps 1 and 2 to auto-map vendor columns immediately.
- **Room Starter Blueprints (`pages/commander/onboarding.js`):** Added 1-click `Small Social Club — 6 Tables`, `Texas Poker Club — 18 Tables`, and `Casino Card Room — 40 Tables` blueprint cards pre-filling table counts, default games, billing defaults, and call timers.

### 6. Regression & Contract Test Suite
- Added `tests/unit/wave-d-hardware-sms-tv-bilingual-sandbox.test.js` covering:
  - `escposPrinter.js`: ESC `@` init bytes, receipt content bytes, GS `V` cut bytes, and Silent Auto-Print toggle persistence.
  - `nfcReader.js`: `parseCardPayload` on `/check-in/CODE` URLs, `CMD-1234`, and hex RFID tags.
  - `pages/api/webhooks/twilio/inbound.js`: `parseInboundSmsCommand`, `buildTwimlResponse` XML escaping, and webhook security invariants (Twilio HMAC signature verification before rate limiting, `timingSafeEqual`, `Cache-Control: private, no-store`).
  - `pages/api/displays/takeover.js`: `guardStaff`/`guardManager`, `denyCrossVenue`, `Cache-Control: private, no-store`, and `LIMITS.write`.
  - `i18n.js`: 100% English-to-Spanish translation parity and `t('es', 'joinWaitlist')` resolution.
  - `sandboxMode.js`: session persistence, `getSandboxSnapshot()` structure, `applyVendorPresetMapping` for Table Captain & Bravo Poker headers, and all 3 `ROOM_STARTER_BLUEPRINTS`.
  - UI integration checks across `print-station.js`, `displays/cashier-customer.js`, `displays/index.js`, `displays/waitlist.js`, `kiosk.js`, `lobby.js`, `floor-calls.js`, `player/[tableNumber].js`, `member-import.js`, `onboarding.js`, and `CommanderPowerHost.jsx`.
