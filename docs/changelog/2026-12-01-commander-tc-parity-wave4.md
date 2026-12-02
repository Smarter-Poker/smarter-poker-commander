# 2026-12-01 — Club Commander Table Captain Parity Wave 4 (TV Displays, Kiosk, Table Tablets, Player Facing, High Hands, Promotions, Leaderboards, Comms & Streaming)

## Summary
Wave 4 resolves all 123 audited P0 defects and delivers Table Captain 1:1+ operational upgrades across all 26 TV Displays, Player Kiosk, Table Tablets, Dealer/Player/Tablet Views, Lobby, Check-In, Waitlist Status, Print Station, QR Code, Table Vibes, High Hands, Promotions, Leaderboard Builder, Announcements, Notifications, Streaming, and Marketplace pages and their supporting APIs.

## Key Source Fixes (P0)
- **TV Displays, Print Station, QR Code & Table Vibes (`pages/commander/displays/*`, `print-station.js`, `qr-code.js`, `table-vibes.js`, `pages/api/{displays,print-jobs}/*`)**:
  - Passed `&venue_id=` on `dealer/sessions-batch` & `dealer/sessions` in `displays/tables.js` (eliminating HTTP 400 on every active table).
  - Fixed `displays/combined.js` ClockPanel & PromotionsPanel response shapes, `displays/dealers.js` real `current_status`/`break_started_at` + rotations join, `displays/index.js` venue-scoped tournaments/table count & `&preview=1` URL fix, `displays/announcements.js` default-closed staff sidebar & priority sort, and `pages/api/displays/[deviceId]/content.js` column queries.
  - Fixed `qr-code.js` high-contrast fullscreen display & Blob/SVG download; changed `print-station.js` table-range input from `inputMode="numeric"` to `text` for iPad hyphens/commas.
- **Kiosk, Table Tablets & Player Facing (`pages/commander/{kiosk,table-tablets,lobby}.js`, `dealer/[tableNumber].js`, `player/[tableNumber].js`, `tablet/[tableNumber].js`, `check-in/[code].js`, `waitlist/status/[id].js`, `pages/api/{kiosk,checkin,dealer,services,tables/by-number,waitlist/[id]}*`)**:
  - Fixed `dealer/[tableNumber].js` missing `&venue_id=`, PIN-terminal auth on `tables/by-number.js`, and venue scoping on `dealer/current.js`.
  - Replaced 4 missing `/assets/tablet-buttons/*.png` (404s) with `#SMARTERDESIGN` Lucide buttons, eliminated `confirm()`/`prompt()` in fullscreen kiosk mode, and restored Manual Member/Phone/QR entry fallback for iPads.
  - Included `'paused'` and `'meal_break'` across session fetch/add-time/end/check-in routes and factored `total_paused_minutes` + active `paused_at` into remaining time and refund math.
  - Fixed `kiosk.js` empty-queue deadlock, wired real DB check-in (`POST /api/commander/members/checkin`), refused banned/suspended members, returned `session_id` in `checkin/self.js`, removed nonexistent `status='active'` filter in `tablet-data.js`, and scoped `waitlist/[id].js` `queue_position` by normalized `stakes`.
- **High Hands, Promotions & Leaderboard Builder (`pages/commander/{high-hands,promotions,leaderboard-builder}.js`, `pages/api/{high-hands,promotions,leaderboards}/*`)**:
  - Eliminated infinite fetch loop on `promotions.js`, removed redundant Bearer-only lockouts on promotions write APIs for PIN staff & venue owners, normalized numeric `hand_rank` & interval durations on High Hands, and fixed Leaderboard `autoCalculate` beyond empty `commander_player_stats` / 100-row cap.
- **Announcements, Notifications, Streaming & Marketplace (`pages/commander/{announcements,notifications,streaming,marketplace}.js`, `pages/api/{announcements,notifications,streaming,marketplace}/*`)**:
  - Enforced fail-closed `denyCrossVenue` + table ownership across all 4 streaming API routes; resolved `verifyStaffSession()` before Bearer `getUser()` in notifications APIs; mapped `notification_type`; weighted priority sort (`urgent` FIRST) in `pages/api/announcements.js`; hardened marketplace booking/rental dates & pricing.

## Table Captain 1:1+ Upgrades (P1)
- TV Display device pairing, live heartbeats, remote playlists, High Hand hero slides, Bad Beat Jackpot ticker, split-screen layouts, and Scan-To-Join QR; 80mm thermal Cash Seat, Member Card, W-2G, and Test Receipt printing on Print Station.
- Kiosk Self-Service Buy-Time + 60s PII inactivity auto-reset; full Dealer Table Tablet Quick-Action Tray (Chip Runner, Brush, Food/Drink, High Hand Alert, Dealer Break/Push, Cash Pause/Meal-Break/Missed-Blinds); Player Tablet service requests & PIN-gated Dealer Mode; live Waitlist Status "Called To Seat" countdown + "I'm Here" / "Leave Waitlist".
- High Hand live interval countdown, rollover engine, and visual 52-card picker with automatic hand evaluator; Progressive Bad Beat Jackpot manager & Promotion Award lifecycle; full Leaderboard Builder CRUD + CSV export.
- Multi-surface Broadcast & SMS/Push/In-App Composer with delivery retry; Streaming RTMP/OBS overlay URL panel + RFID security delay lock + live table roster; Marketplace "My Bookings & Rentals" tab + live filters.

## Regression Protection
- `tests/unit/wave4-displays-print.test.js`
- `tests/unit/wave4-kiosk-tablets.test.js`
- `tests/unit/wave4-promos-highhands.test.js`
- `tests/unit/wave4-comms-streaming.test.js`
