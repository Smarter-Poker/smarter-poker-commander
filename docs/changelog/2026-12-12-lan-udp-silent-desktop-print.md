# 2026-12-12 — Unified LAN Connect & Zero-Dialog Desktop Silent Print Fallback

## Summary
- Updated `connectThermalPrinter()` in `src/lib/commander/escposPrinter.js` to automatically run router/LAN discovery inside Club Commander Desktop (skipping non-thermal office/label printers), fixing all 7 "Connect Printer" entry points (`print-station`, `cashier`, `kiosk`, `members/[id]`, `tablet/[tableNumber]`, `ChipFillRunnerDrawer`, `PrintMemberCardModal`).
- Added zero-dialog Desktop OS silent print fallback (`listDesktopSystemPrinters`, `printHtmlSilentlyViaDesktop`, `getSavedSystemPrinter`, `setSavedSystemPrinter`) wired into `autoPrintReceipt()` in `src/lib/commander/receiptTemplates.js` and `pages/commander/print-station.js`, so HTML receipts (including QR Member Cards and W-2G slips) print silently with zero OS print dialogs inside Club Commander Desktop `v1.1.4+`.
- Added optional multi-subnet pass-through to `discoverLanPrinters({ extraSubnets })`, office/label printer labeling in Print Station, Spanish translations (0 missing), and unit + Playwright E2E regression tests.
