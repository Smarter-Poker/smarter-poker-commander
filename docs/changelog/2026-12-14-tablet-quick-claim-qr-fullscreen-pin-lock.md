# Table Tablet Quick Claim, In-App QR Pairing, Chromeless Fullscreen & Manager PIN Lock

Date: 2026-12-14

## Summary

Simplifies pairing and assigning a physical tablet on `/commander/table-tablets` into a one-tap or in-app QR scan workflow that enters full-screen mode with zero app chrome or browser URL bar and locks automatically with a Manager PIN.

### Changes
- **Exclusive Open-Table Claim API (`pages/api/dealer/device-token.js`)**:
  - Added `POST { action: 'claim_table', table_number }` which atomically verifies the target table is not already assigned to another active paired tablet (`409 TABLE_ALREADY_TAKEN`), mints a signed device credential, immediately registers an online row in `commander_table_displays` and `paired_devices`, and broadcasts `tablet_paired` over Realtime.
  - Added `exclusive: true` guard to `redeem_pairing_code` so scanning a QR code for an already-taken table refuses with `409 TABLE_ALREADY_TAKEN` without burning the code, and broadcasts `tablet_paired` on successful redemption.
- **One-Tap Table Claim & In-App QR Pairing Modal (`src/components/commander/tablets/TabletQuickPairModal.jsx`, `src/lib/commander/tabletQuickPair.js`, `src/components/commander/tablets/TabletFleetPanels.jsx`)**:
  - Added `Assign This Tablet` and `Scan Pairing QR` actions directly in `/commander/table-tablets` plus `This Device Is Table N` buttons on each open table row in `Tablet Assignment`.
  - Taken positions display as disabled (`Table N · Taken`) so another tablet cannot accidentally double-assign an occupied table.
  - In-app camera QR scanner (with front/rear camera toggle, USB/Bluetooth hardware wedge support, and manual code fallback) redeems pairing QR codes directly inside the web app without opening an external browser tab or exposing a URL.
- **Chromeless Fullscreen Mode & Automatic Manager PIN Lock (`pages/commander/table-tablets.js`, `src/components/commander/shared/CommanderPowerHost.jsx`, `pages/commander/tablet/[tableNumber].js`)**:
  - Unmounts `<CommanderLayout>` (global header, page masthead, nav chrome, quick jump bar) whenever a table screen is open or locked so ONLY the table tablet screen renders edge-to-edge (`100dvh`).
  - Invokes native browser Fullscreen API (`requestFullscreen({ navigationUI: 'hide' })` / `webkitRequestFullscreen()`) on table open, one-tap claim, and lock, plus provides a one-tap `Full Screen` button whenever browser fullscreen is exited.
  - Suppresses `CommanderPowerHost` shortcuts (`Cmd+K`, `?`) and redirects any other staff route back to `/commander/table-tablets` while `tablet_locked_table` is active; releases the tablet's table position back to Open on verified Owner/Manager/Admin PIN unlock.
- **Standalone PWA Out-Of-Scope Bar Prevention (`public/manifest.json`, `pages/commander/login.js`)**:
  - Widened `public/manifest.json` `"scope"` from `"/commander/"` to `"/"` so `/auth/sso` and all Commander routes stay in-scope on installed Home Screen iPads.
  - Prevented `autoBridgeThroughHub()` in `pages/commander/login.js` from kicking installed standalone Home Screen PWAs cross-origin into iPadOS's out-of-scope In-App Browser sheet.
- **Regression Coverage (`tests/unit/tabletQuickClaimAndKiosk.test.js`)**:
  - Added unit tests covering exclusive `claim_table` (open claim, `409 TABLE_ALREADY_TAKEN`, self re-claim), QR input parsing, fullscreen helpers, `TabletQuickPairModal` SSR, and PWA/chromeless contracts.
