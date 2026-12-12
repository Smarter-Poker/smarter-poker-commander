# Members Page & Add Member Shared USB ID Scanner Flow

- **Date**: 2026-12-12
- **Upstream sync**: `Smarter-Poker/commander-shared@05a0c623` (`src/lib/idscan/serialScanner.mjs`, `src/components/commander/members/AddMemberModal.jsx`, `src/components/commander/members/IdCaptureModal.jsx`).
- **Summary**:
  - Added a tab-wide shared Web Serial session (`getSharedSerialScanner`) with priority payload routing (`AddMemberModal` priority 10, `MembersPage` priority 1) so opening or closing Add Member keeps the USB scanner connected without `"Port Is Busy"` errors.
  - Added a direct **ID Scanner** (`Scanner Ready`) Satin toolbar button on `/commander/members`. Scanning an existing member opens their `MemberDetailPanel`; scanning a new person opens `AddMemberModal` pre-filled with their AAMVA PDF417 or MagStripe ID details.
  - Added PII-free baud-mismatch diagnostics (`diagnoseRawScanPayload`) and live byte-signal feedback (`Last Signal: N Bytes`) inside `AddMemberModal`.
  - Wired the 1-click **"Use USB ID Scanner"** fallback button inside `IdCaptureModal` when no camera is attached (e.g. desktop Mac Studio terminals).
  - Added Playwright browser E2E regression spec `tests/e2e/id-scanner-webserial.spec.ts` to `scripts/ci/browser-specs.txt` and expanded `tests/integrity/usb-serial-id-scanner.test.mjs`.
