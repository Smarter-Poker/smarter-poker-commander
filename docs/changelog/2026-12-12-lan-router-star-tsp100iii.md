# 2026-12-12 — Router / LAN Star TSP100III Support (TCP Port 9100)

## Summary
- Added direct router/LAN thermal receipt printing (`transport: 'lan'`) to `src/lib/commander/escposPrinter.js`, integrating with the origin-gated `window.clubCommanderLanPrinter` bridge in Club Commander Desktop (`v1.1.3`).
- Automatically discovers router-connected Star Micronics TSP100III LAN/Wi-Fi printers (`TSP143IIILAN` / `TSP143IIIW`) on port `9100`, selects native Star Graphic Mode (`576`-dot raster with partial cut), saves the printer IP locally, and silently reconnects across all Commander receipt flows (`autoPrintReceipt`, `printReceiptsDirect`, `printEscPosReceipt`) with zero print dialogs and zero clicks.
- Added Router / LAN discovery, manual IP/port connection, and Disconnect controls (using `SatinButton` primitives and full Spanish i18n coverage) to `pages/commander/print-station.js`, plus a Desktop App link for standard web browsers.
- Added unit and Playwright E2E regression tests covering router discovery, Star Graphic Mode TCP-9100 dispatch, manual LAN IP connection, and zero-click tournament receipt auto-printing.
