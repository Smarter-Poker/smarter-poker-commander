# Member Card Reprint Redesign, Set-Once Auto-Print, And End-To-End QR Code Hardening

Date: 2026-12-12

## Summary

- **Redesigned Member Card Printouts**: Centered a large, high-contrast scannable QR code in the middle of every member card printout (`52mm x 52mm` on 80mm thermal paper, `29mm x 29mm` on CR80 card stock, and ~340-384 dots wide in Star Graphic Mode 576-dot raster plus native ESC/POS `GS ( k` QR commands) across Member Profile, Cashier, Print Station, Staff QR Badges, and shared `MemberCard.jsx`.
- **"Set Once" Zero-Popup Auto-Print**: Eliminated tiny `window.open(..., 'width=420,height=300')` / `400x300` / `500x400` / `400x500` print popups everywhere. Saved card size (`80mm Thermal` / `CR80 Card`), output mode (`Auto-Print` / `Print Station`), and paired Star TSP100III thermal printer persist across sessions so clicking **Reprint Card** auto-prints immediately; Print Station now silently auto-prints `member_card` jobs too.
- **End-To-End QR Code Audit & Hardening**:
  - Added authoritative server helper `src/lib/commander/memberQrLookup.js` for case-insensitive `qr_code` and `member_number` matching, `/check-in/<code>` and query URL parsing, strict club/venue isolation (`403 CARD_OTHER_VENUE` with zero PII leak on both prefixed and custom cross-club QR codes), and fail-closed ban/suspension/self-exclusion checks across all 10 scan/search/check-in/dealer/tournament APIs.
  - Added `qr_code` search support to `GET /api/commander/members/search` and `qr_code` direct registration to `POST /api/commander/tournaments/[id]/register`.
  - Fixed `hardwareWedge.js` to preserve QR hex case and classify `STAFF-` cards and `/check-in/` URLs as `member_card`, and wired `HARDWARE_SCAN_EVENT` across Members Desk, Cashier, Dealer Tablets, and Tournament Registration.
  - Added lazy self-hosted `zxing-wasm` camera QR fallback (`registerQrFallback.js` + `qrDecode.js`) across all camera QR scanners so iPad/iPhone Safari and Firefox decode QR codes reliably, removed `CMD-`-only camera filters, and added Cashier **Seat In Cash Game** + **Tournament Registration** QR workflows plus a camera QR scanner on `/commander/td/[tournamentId]/register`.
