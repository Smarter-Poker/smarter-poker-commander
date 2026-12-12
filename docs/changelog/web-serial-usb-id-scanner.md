# Web Serial USB ID Scanner + Scan ID Modal Stacking Fix

- Synced upstream `@smarter-poker/commander-shared` (`c46cfc94`) adding `src/lib/idscan/serialScanner.mjs`, AAMVA Magnetic Stripe + serial framing support in `src/lib/idscan/aamva.mjs`, and `zIndex: 100000` on `IdCaptureModal.jsx`.
- Upgraded the Club Commander Satin `AddMemberModal` (`src/components/commander/members/AddMemberModal.jsx`) so front-desk staff can pair USB Virtual COM ID scanners (such as the E-Seek M280v2 FTDI `0x0403:0x6001` verified live at `9600 8N1`) directly in Chrome/Edge via **Connect USB Scanner**, with automatic reconnect, baud-rate selection (`9600` default for E-Seek), disconnect/unplug teardown, and debounced keyboard-wedge HID scanning side-by-side.
- Fixed `IdCaptureModal` portal z-index (`100000`) so clicking **Scan ID** always renders above Satin dialog scrims (`99999`) and the global header (`1100`).
- Added regression coverage in `tests/integrity/usb-serial-id-scanner.test.mjs`.
