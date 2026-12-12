# Members Framed-Box Navigation, Universal Receipt Auto-Print & Star TSP100III Support

1. **Members directory framed-box click (`pages/commander/members.js`):**
   - Clicking anywhere inside a member's framed row (desktop) or framed card (mobile) now opens that member's full data page (`/commander/members/[id]`), preserving text drag-selection safety, the accessible `Full Profile` action button, zero raw flat buttons, zero axe-core nested-interactive violations, and directory search/filter/page/scroll restoration on back.
2. **Star Micronics TSP100III recognition & native Star Graphic Mode (`src/lib/commander/escposPrinter.js`):**
   - Added WebUSB transport (`navigator.usb`) alongside WebSerial (`navigator.serial`), explicitly filtering Star Micronics (`VID 0x0519`, `PID 0x0003` TSP100III / TSP143IIIU), Epson, Bixolon, Citizen, Generic POS, and USB Printer Class `7`.
   - Added zero-dependency native **Star Graphic Mode** (576-dot / 72-byte raster stream with `ESC * r R`, `ESC * r A`, `ESC * r P 0 NUL`, `ESC * r E 13 NUL`, `b 48 00 <72 bytes>`, `ESC FF EOT` partial cut, `ESC * r B`) auto-selected whenever a Star TSP100III is connected, including automatic translation of existing `buildEscPosReceipt()` callers.
   - Added silent auto-reconnect (`tryReconnectThermalPrinter()` via `navigator.usb.getDevices()` / `navigator.serial.getPorts()`) and USB hot-plug subscriptions so a once-paired Star TSP100III prints silently across every Commander screen with zero re-prompting.
3. **Universal Auto-Print Standard (`src/lib/commander/receiptTemplates.js` and all receipt screens):**
   - `isSilentAutoPrintEnabled()` and Print Station `Auto Print` now default to **ON** as the standard.
   - `printHtml` uses a zero-popup hidden `<iframe>` first (eliminating browser popup-blocker failures after async requests), and `autoPrintReceipt` routes direct Star TSP100III / ESC-POS printing first with hidden-iframe fallback.
   - Wired across Print Station (full multi-copy/multi-receipt thermal output), Tournament Registration / Re-Entry / Waitlist Conversion, Tournament Rebuy / Add-On / Quick Re-Entry / Seat Cards / Auto-Break, Tournament Payouts / Results / Reconciliation / Chip Race, Cashier Cage (Buy-In, Cash-Out, Chip Fill, Table Credit, Add Time, Membership), Comps, Time Billing, and Kiosk (Check-In, Waitlist, Time Purchase, Comp Redemption).
