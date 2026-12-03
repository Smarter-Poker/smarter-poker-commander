# Wave R+S — Offline Continuity, Security Hardening, Mystery Bounty, WebPush, Hardware Wedge, Live Floor Bridge & Concurrency Proof

- **Date:** 2026-12-02
- **Scope:** Full-stack operational resilience, security headers, concurrency control, Mystery Bounty + Color-Up Audit, WebPush, 4-language i18n, hardware scan-anywhere UX, and Commander public live-floor alignment with World Hub social club cards.

## Changes
1. **Resilient Offline Writes (`src/lib/commander/resilientWrite.js`) Wired Across All 6 Core Staff Surfaces:**
   - Automatic `X-Idempotency-Key` UUID generation, optional `If-Match` / `X-Expected-Updated-At` optimistic concurrency handling (`409 CONFLICT`), and IndexedDB queueing on network loss wired into `waitlist/desk.js`, `cashier.js`, `dealer/[tableNumber].js`, `tablet/[tableNumber].js`, `floor-calls.js`, and `td/[tournamentId]/index.js`.
   - `CommanderPowerHost.jsx` now counts both IndexedDB and localStorage queued actions, hosts the universal 15-second Undo Mis-Tap toast (`undoBus.js`), listens globally for USB/Bluetooth barcode/MagStripe/AAMVA hardware wedge scans (`hardwareWedge.js`), and runs passive first-party Web Vitals observation (`perfTelemetry.js`, zero external telemetry SDKs).
2. **Security, Concurrency & Regulatory Hardening:**
   - Added `Content-Security-Policy` and `Permissions-Policy` response headers in `next.config.js`.
   - Added distributed opt-in sliding-window rate limiting (`applyDurableRateLimit` in `src/lib/apiRateLimit.js`) with bounded local LRU fallback.
   - Added `src/lib/commander/concurrencyAndSchema.js` (CAS `checkExpectedUpdatedAt`, declarative `validateRequestBody`, `Server-Timing` builder, idempotency cache, PII masking).
   - Added `pages/api/devices/revoke.js` (Floor-Device Registry & Remote Kill Switch) and `pages/api/exports/regulatory-packet.js` + `src/lib/commander/zipBuilder.js` (One-Click Daily Regulatory & Audit Packet `.zip` with SHA-256 manifest and PII redaction), wired into `pages/commander/system-info.js` via lazy-loaded `SystemSecurityOpsPanel.jsx`.
3. **Mystery Bounty, WebPush, 4-Language i18n, TV Accessibility & Interest-List Launch:**
   - Added `src/lib/commander/mysteryBounty.js`, `pages/api/tournaments/[id]/mystery-bounty.js`, and lazy-loaded `MysteryBountyDrawer.jsx` inside `pages/commander/td/[tournamentId]/payouts.js` (including Live Chip-Count Audit & Color-Up Calculator).
   - Added `pages/api/notifications/push-subscribe.js` + `src/lib/commander/webPushClient.js` wired into `pages/commander/waitlist/status/[id].js`.
   - Expanded `src/lib/commander/i18n.js` to 4 languages (`en`, `es`, `zh`, `vi`) + localized SMS templates.
   - Added TV Display Accessibility Controls (`displayPrefs.js`, `DisplayAccessibilityBar.jsx`) + offline local Blind-Clock audio announcer (`offlineBlindAudio.js`) in `pages/commander/tournaments/[id]/clock-display.js`.
   - Added atomic Interest-List Launch Table & Bulk-Notify (`pages/api/games/launch-interest.js`) wired into `pages/commander/open-game.js`.
4. **Live Floor Split-Brain Fix (`src/lib/commander/liveFloorSource.js`):**
   - Updated `pages/api/public/venue-live-snapshot.js` and `pages/api/public/embed-feed.js` to bridge active `commander_tables` (`status = 'in_use'`, non-tournament) + `commander_table_sessions` (`active`/`paused`/`meal_break`) + `commander_waitlist` so live rooms never report `0` tables running in World Hub or embeds.
5. **Anti-Regression & Concurrency Proof:**
   - Added `tests/unit/wave-r-s-hardening-and-concurrency.law.test.js` covering all new contracts plus a deterministic rush-hour concurrency stress harness.
