# Physical Hardware Certification Checklist Runbook (P6-21)

**Target Audience:** Field Deployment Engineers, Poker Room IT Installers, and Opening-Day Shift Managers  
**Prerequisite Runbooks:** `docs/runbooks/first-room-device-checklist.md`, `docs/runbooks/cashier.md`  
**Practice & No-Write Safety:** Run Cashier hardware checks inside Practice Mode (`/commander/cashier?practice=1`) or via `/commander/print-station` diagnostic test prints before opening the live room day.

Every poker room opening on Club Commander must sign off all 6 hardware classes below with explicit **PASS / FAIL** floor verification. Every code module, localhost port, hardware protocol, and automated regression test cited in this checklist corresponds to active repository source.

---

## 1. Thermal Receipt Printers & Cash-Drawer Kick (Star TSP100III / Epson TM-T88)

### 1.1 Supported Hardware, Transports & Code Authority
- **Printers:** Star Micronics TSP100III (`TSP143IIILAN`, `TSP143IIIW`, `TSP143IIIU` USB VID `0x0519` in native Star Graphic 576-dot raster mode) and standard 80mm / 58mm ESC/POS printers (Epson TM-T88 USB VID `0x04b8`, Bixolon `0x1504`, Citizen `0x1d90`, Generic USB Printer Class `7`).
- **Transports:**
  - **Localhost Companion LAN Print Bridge:** `http://127.0.0.1:18100` (`LOCAL_PRINT_BRIDGE_URL` in `src/lib/commander/escposPrinter.js` and `LAN_BRIDGE_BASE_URL` in `src/lib/commander/lanPrintClient.js`) forwarding raw TCP `:9100` streams to private RFC1918 LAN IPv4 addresses (`10.x.x.x`, `172.16-31.x.x`, `192.168.x.x`) authenticated via `X-Bridge-Token`.
  - **Direct Browser WebUSB / WebSerial:** `src/lib/commander/escposPrinter.js` (`USB_PRINTER_FILTERS`, explicitly excluding `0x28a6` E-Seek M280 ID scanners so printer discovery never claims the ID flatbed).
  - **Receipt Builders & Floor Print Station:** `src/lib/commander/escposReceiptBuilders.js`, `src/lib/commander/receiptTemplates.js`, and `pages/commander/print-station.js`.
- **Automated Coverage:** `tests/e2e/autoprint-star-tsp100iii.spec.ts`, `tests/unit/freerollsPhase4OpsAndHardware.law.test.js`.

### 1.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 1.1 - LAN Bridge Health Probe:** On the cage/desk workstation running the companion bridge, confirm `GET http://127.0.0.1:18100/health` returns `{ "ok": true }` and `probeLanPrintBridge()` (`src/lib/commander/lanPrintClient.js`) reports `available: true, paired: true`. **Pass Criteria:** Status badge shows connected with a private RFC1918 printer IP (`isValidPrivateLanIpv4 === true`); public IPs are rejected with `INVALID_PRINTER_IP`.
- [ ] **Step 1.2 - 80mm Calibration & Logo Print:** Open `/commander/print-station` (`pages/commander/print-station.js`) and trigger the 80mm Thermal Calibration & Test Receipt (`buildCalibrationThermalPayload` in `src/lib/commander/receiptTemplates.js`). **Pass Criteria:** Club logo renders crisp monochrome dithered ink without clipping, partial auto-cutter leaves clean tear tab, and QR verification symbol scans cleanly.
- [ ] **Step 1.3 - RJ11 Cash-Drawer Solenoid Kick (Cage Only):** Trigger drawer kick (`kickLanCashDrawer` -> `POST http://127.0.0.1:18100/kick-drawer` sending `ESC p 0 25 250` over TCP `:9100`). **Pass Criteria:** Physical cash drawer latches open within `< 500ms`; Practice Mode (`window.__cashierPractice`) suppresses physical kicks and paper output.
- [ ] **Step 1.4 - Offline Spool & Dedupe Guard:** Unplug printer Ethernet for 10 seconds, queue a test print, reconnect Ethernet, and retry spool. **Pass Criteria:** Duplicate clicks within 5,000ms are suppressed by `_recentPrintDedupe`, and queued job prints once upon reconnect.

---

## 2. USB & Bluetooth HID Keyboard-Wedge MSR & 2D Barcode/QR Scanners

### 2.1 Supported Hardware & Code Authority
- **Scanners:** Socket Mobile S740 (Bluetooth HID), Honeywell / Zebra 2D USB QR imagers, and MagTek USB HID swipe readers.
- **Code Authority:**
  - Global focus-proof keystroke-burst capture: `src/lib/commander/hardwareWedge.js` (`DEFAULT_MAX_INTERKEY_MS = 180`, duplicate-scan cooldown `1500ms`, distinguishes `CMD-` / `MBR-` member cards from `STAFF-` / `DLR-` / `EMP-` staff badges and `SEAT-MOVE-V2-` transfer slips) and `src/lib/commander/hidScannerWedge.js` (`HID_WEDGE_MAX_INTERVAL_MS = 35`, offline queue `commander_hid_scan_outbox_v1`).
  - Component & page bindings: `src/lib/commander/useCardWedgeScanner.js`, `src/components/commander/members/ScanMemberModal.jsx`, `pages/commander/kiosk.js`, and `pages/commander/cashier.js`.
- **Automated Coverage:** `tests/e2e/qr-scanner-workflows.spec.ts`, `tests/e2e/qr-chaos-stress.spec.ts`.

### 2.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 2.1 - Unfocused Window Burst Capture:** Open `/commander/kiosk` or `/commander/cashier`, click empty background space so **no `<input>` is focused**, and scan a `CMD-...` player card. **Pass Criteria:** Keystroke burst is captured without triggering stray browser hotkeys and resolves the member profile in `< 400ms`.
- [ ] **Step 2.2 - Staff Badge vs. Member Card Separation:** Scan a `STAFF-...` or `DLR-...` badge at a member check-in prompt. **Pass Criteria:** `isMemberCardScan` returns `false` and `isStaffBadgeScan` routes the badge exclusively to staff authentication (`src/lib/commander/hardwareWedge.js`).
- [ ] **Step 2.3 - Cross-Club Card Rejection:** Scan a QR card issued to a different venue. **Pass Criteria:** Server returns `404` / `403` without leaking cross-venue patron PII.

---

## 3. Government Photo-ID Scanners (E-Seek M280 Flatbed / Slot Serial) & Self-Hosted Tesseract WASM OCR

### 3.1 Supported Hardware & Code Authority
- **Scanners:** E-Seek M280 / M280v2 Flatbed Optical + PDF417 Imager (WebUSB VID `0x28a6`), WebSerial RS-232 / USB-CDC slot readers, and tablet camera fallback.
- **Code Authority:**
  - Direct hardware hooks & single-copy flatbed pipeline: `src/lib/commander/useDirectIdScanners.js`, `src/lib/commander/flatbedIdScan.js`, and `vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx`.
  - Decoders & ephemeral pixel zeroing: `vendor/commander-shared/src/lib/idscan/m280Flatbed.mjs`, `vendor/commander-shared/src/lib/idscan/serialScanner.mjs`, `vendor/commander-shared/src/lib/idscan/pdf417.mjs`, `vendor/commander-shared/src/lib/idscan/aamva.mjs`, and `vendor/commander-shared/src/lib/idscan/licenceFace.mjs`.
  - Offline-capable self-hosted OCR asset bundler: `scripts/copy-tesseract-assets.mjs` (bundles `worker.min.js`, 3 WASM LSTM cores, and `eng.traineddata.gz` into `public/tesseract/<version>` during `prebuild` so offline rooms never call an external CDN).
- **Automated Coverage:** `tests/e2e/id-scanner-webserial.spec.ts`, `tests/unit/flatbed-id-scan.law.test.js`.

### 3.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 3.1 - Back-Side AAMVA PDF417 Decode:** Open Add Member -> Scan ID (`vendor/commander-shared/src/components/commander/members/IdCaptureModal.jsx`) and place a US driver's license barcode-side down on the M280 glass. **Pass Criteria:** Legal First Name, Last Name, Date of Birth, ID Number, State, and Expiration Date populate accurately (`method: 'barcode'`).
- [ ] **Step 3.2 - Front-Side Portrait & OCR Fallback:** Flip the ID face-side down on the M280 glass. **Pass Criteria:** Portrait crop and OCR read succeed locally via self-hosted Tesseract WASM with zero external network requests, and raw RGBA buffers are zeroed (`rgba.fill(0)` in `src/lib/commander/flatbedIdScan.js`).
- [ ] **Step 3.3 - Expired ID Compliance Stop:** Scan an expired government ID at the door or cage Title 31 check. **Pass Criteria:** Hard stop banner fires (`tests/e2e/expired-id-stop.spec.ts`) refusing unapproved admission or CTR progression.

---

## 4. Wall-Mounted 1080p, 4K UHD & Portrait TV Displays (Fire TV Stick / Smart TV / HDMI)

### 4.1 Supported Hardware & Code Authority
- **Displays:** Amazon Fire TV Stick 4K Max (Silk Browser / Fire TV APK), Android TV / Google TV HDMI sticks, Apple TV / mini-PC HDMI wall monitors (`1920x1080` landscape, `3840x2160` 4K UHD, and `1080x1920` 9:16 portrait).
- **Code Authority:**
  - Zero-typing 6-character + QR pairing receiver: `pages/tv.js` and `pages/commander/tv.js`.
  - Tournament wall displays: `pages/commander/tournaments/[id]/clock-display.js` and `pages/commander/tournaments/[id]/seating-display.js`.
  - Dual-layer Screen Wake Lock + silent H.264/WebM media keep-awake: `src/lib/commander/tvKeepAwake.js` (`document.documentElement.dataset.tvWakeLock` = `'screen+video' | 'screen' | 'video'`).
  - 24/7 OLED/QLED 8-point integer pixel-orbit burn-in shield (`[-2px, +2px]` every 30s over `240,000ms` period) + after-hours auto-dim: `src/lib/commander/tvBurnInShield.js`.
  - Overscan & viewport fit: `src/lib/commander/tvViewportFit.js`.
- **Automated Coverage:** `tests/e2e/tv-firestick-fullscreen-fit.spec.ts`, `tests/e2e/tv-phase2-burnin-4k-portrait.spec.ts`, `tests/e2e/firetv-pro-wall.spec.ts`, `tests/unit/firetvProHardening.law.test.js`.

### 4.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 4.1 - Zero-Typing Pairing (`/tv`):** Navigate the TV to `/tv` (`pages/tv.js`), scan the on-screen QR or enter the 6-character code in `/commander/displays` -> Pair TV. **Pass Criteria:** TV claims its signed `X-Device-Credential` and launches the assigned board automatically within 3 seconds.
- [ ] **Step 4.2 - Fullscreen Fit & Zero Chrome Leak:** Inspect waitlist, tables, clock, and seating wall boards at `1920x1080` and `3840x2160`. **Pass Criteria:** Zero horizontal or vertical scrollbars (`scrollWidth <= innerWidth`, `scrollHeight <= innerHeight`), zero staff global header/navigation controls, and legible tabular numerals from 30 feet.
- [ ] **Step 4.3 - 30-Minute Wake-Lock & Burn-In Shield Soak:** Leave paired Fire TV Stick idle for 30 minutes without touching the remote. **Pass Criteria:** Fire OS screensaver never activates (`data-tv-wake-lock` active), `data-tv-burn-in-shield="active"` integer pixel orbit is active without sub-pixel text blur, and power-cycling the stick with Wi-Fi unplugged boots the cached offline TV shell via `public/sw.js`.

---

## 5. Table-Mounted iPad / Android Dealer & Floor Kiosks

### 5.1 Supported Hardware & Code Authority
- **Tablets:** Apple iPad (10th Gen / Air / mini, iPadOS Safari Guided Access) and Android commercial tablets (Chrome Kiosk Mode) in `768x1024` portrait and `1024x768` landscape, plus self-service lobby kiosks.
- **Code Authority:**
  - Dealer & Table Tablets: `pages/commander/dealer/[tableNumber].js` and `pages/commander/tablet/[tableNumber].js`.
  - Self-Service Lobby Kiosk & Floor Views: `pages/commander/kiosk.js` (60-second PII inactivity reset to Welcome screen) and `pages/commander/floor.js`.
  - PWA Offline Shell & Zero-PII Static Caching: `public/sw.js` (`commander-shell-v4` & `commander-qr-wasm-v1`, precaching `/zxing/zxing_reader.wasm`, caching zero-PII `/commander/dealer/*` and `/commander/floor` shells while never caching authenticated staff HTML or `/api/*` responses) and `src/lib/commander/resilientWrite.js`.
- **Automated Coverage:** `tests/e2e/player-kiosk-approved.spec.ts`, `tests/e2e/table-tablet-qr-and-verify.spec.ts`, `tests/e2e/tablet-dealer-camera-scan-in.spec.ts`, `tests/e2e/device-coverage.spec.ts`.

### 5.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 5.1 - Dealer Badge & Player Seat Scan:** On `/commander/dealer/1` (`pages/commander/dealer/[tableNumber].js`), scan a dealer QR badge to push in, then tap an empty seat and scan a player QR card via rear/front tablet camera (`ScanMemberModal.jsx` low-light torch toggle when supported). **Pass Criteria:** Dealer push-in and player seat countdown timer activate immediately; all primary touch targets measure `>= 44x44px`.
- [ ] **Step 5.2 - Kiosk 60-Second PII Auto-Reset:** On `/commander/kiosk` (`pages/commander/kiosk.js`), scan a player card to open balances, then leave the screen untouched for 65 seconds. **Pass Criteria:** Kiosk wipes displayed patron state and returns to the Welcome attract screen automatically.
- [ ] **Step 5.3 - Wi-Fi Drop Recovery & Offline Queue:** Drop tablet Wi-Fi for 15 seconds during a floor waitlist write, then restore Wi-Fi. **Pass Criteria:** No white browser error screen appears (`public/sw.js` dark `#040D18` recovery shell or live state stays mounted) and `resilientWrite.js` queued action flushes cleanly on reconnect.

---

## 6. NVR / VMS Surveillance Camera `T - 30s` Bookmark Deep-Links

### 6.1 Supported Systems & Code Authority
- **Supported VMS / NVR Providers:** UniFi Protect, Hikvision, Dahua, Axis, Milestone, DW Spectrum / Nx Witness, Verkada, Rhombus, and Generic ONVIF HTTPS (`SUPPORTED_NVR_PROVIDERS` in `src/lib/commander/nvrDeepLink.js`).
- **Code Authority:** `src/lib/commander/surveillanceBookmark.js` (`DEFAULT_DISPUTE_PREROLL_SECONDS = 30`, `DEFAULT_DISPUTE_POSTROLL_SECONDS = 60`, `buildDisputeSurveillanceBookmark`), `src/lib/commander/nvrDeepLink.js` (`resolveNvrCameraTarget`, `buildNvrClipJumpUrl`), and `pages/api/cashier/dispute-evidence-packet.js`.
- **Automated Coverage:** `tests/unit/freerollsPhase4OpsAndHardware.law.test.js`.

### 6.2 Floor Sign-Off Steps (PASS / FAIL)
- [ ] **Step 6.1 - Camera Channel Mapping & NTP Clock Sync:** Verify the poker room NVR and Commander workstations synchronize via NTP within `< 1 second` skew, and map `cageWindow: 'main'` plus each physical `tableNumber` to its NVR camera channel over `https://` (`http://` non-TLS clip links are refused/sanitized).
- [ ] **Step 6.2 - `T - 30s` Dispute Packet Deep-Link Verification:** Generate a cage dispute evidence packet (`pages/api/cashier/dispute-evidence-packet.js`) for a test transaction and open `clip_jump_url` from a surveillance-VLAN workstation. **Pass Criteria:** NVR web console opens directly at `event_utc - 30s` (`t_minus_30s_utc`) through `event_utc + 60s` (`clip_end_utc`) on the exact mapped cage or table camera channel.

---

## 7. Final Room Sign-Off Block

| Hardware Domain | Device Model / Firmware | Tested By (Staff Name & Role) | UTC Timestamp | Verdict (PASS / FAIL) |
| :--- | :--- | :--- | :--- | :--- |
| 1. Thermal Receipt Printers & Cash Drawer | | | | |
| 2. HID USB / Bluetooth QR & MSR Scanners | | | | |
| 3. E-Seek M280 / Serial ID & WASM OCR | | | | |
| 4. Wall TVs (1080p / 4K / Portrait Fire TV) | | | | |
| 5. Dealer / Table / Lobby Kiosk Tablets | | | | |
| 6. NVR Surveillance `T - 30s` Deep-Links | | | | |
