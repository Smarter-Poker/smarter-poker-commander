# 2026-12-01 — Club Commander Round 2B: Power UX, Shared Sound Engine & Bundle Speed Optimizations

## Summary
Building on the 158 root-cause security/contract fixes and 17 permanent anti-regression laws shipped in Round 2A (`PR #193`, live SHA `7825981d`), Round 2B delivers high-frequency operator productivity features and bundle-size optimizations across Club Commander while preserving all `#SMARTERDESIGN`, Title Case, API-resilience, and First-Load JS laws.

## What Changed

### 1. Shared Leak-Free Web Audio Sound Engine (`src/lib/commander/soundEngine.js`)
- Singleton `AudioContext` manager with automatic gesture resume and persisted global mute state (`commander_audio_muted`).
- Synthesized poker-room audio cues (`playSeatCall`, `playUrgentFloorCall`, `playClockWarning`, `playLevelEnd`, `playSuccess`) with zero external MP3 dependencies and zero browser `AudioContext` leaks.
- Adopted in `pages/commander/cashier.js`, `pages/commander/waitlist/desk.js`, and `CommanderPowerHost.jsx`.

### 2. Global Commander Command Palette (`Cmd+K` / `Ctrl+K`), Urgent Floor Call Pill & Shortcuts Cheat Sheet (`?`)
- Created `src/components/commander/shared/CommanderPowerHost.jsx`, lazy-loaded via `next/dynamic({ ssr: false })` in `pages/_app.js` **strictly on authenticated staff routes** (excluded on `/commander/login`, `/commander/kiosk`, `/commander/displays/*`, `/commander/lobby`, `/commander/check-in/*`, and public/tablet views).
- **Command Palette (`Cmd+K` / `Ctrl+K`)**: Instant multi-token fuzzy search across 55+ Commander staff screens (role-filtered via `canRoleAccessRoute`), live debounced Member lookup (`/api/commander/members/search`) with 1-click Profile or Cashier jump, live open Table jump, 1-tap Floor Call dispatch (`Floor Assist`, `Chip Fill`, `Buy-In / Cash`, `Dealer Relief`, `Security`), and global Audio Mute toggle.
- **Live Urgent Floor Call Alert Pill**: Non-intrusive floating alert when a high/urgent pending floor call arrives while staff are working on another page, playing `playUrgentFloorCall()` once per newly arrived call with 1-tap **Acknowledge** and **Open**.
- **Keyboard Shortcuts Cheat Sheet (`?`)**: Always-accessible modal documenting global, Waitlist Desk, Cashier, and Tables shortcuts.

### 3. Keyboard-First Desk & Cage Shortcuts
- **Waitlist Desk** (`pages/commander/waitlist/desk.js`): `N` Add Walk-In Player, `C` Call Next Waiting Player (with seat-call chime), `/` Focus Search, `Esc` Close Modal.
- **Cashier & Cage** (`pages/commander/cashier.js`): `B` Cash Game Buy-In, `O` Cash-Out, `T` Add Seat Time, `/` Find Player, `Esc` Close Modal.
- **Tables & Floor** (`pages/commander/tables.js`): `N` Add / Bulk Provision Tables, `/` Focus Table Search, `Esc` Close Modal/Drawer.

### 4. First-Load JS Bundle Optimizations
- Extracted `AddTableModal` out of `pages/commander/tables.js` into lazy-loaded `src/components/commander/tables/AddTableModal.jsx` (`ssr: false`).
- Extracted `CashierPinKeypad`, `CashierPlayerSearchModal`, `CashierBuyInModal`, and `CashierMembershipModal` out of `pages/commander/cashier.js` into lazy-loaded `src/components/commander/cashier/CashierSecondaryModals.jsx` (`ssr: false`).

## Verification
- `tests/unit/round2b-ux-optimizations.test.js` (unit & structural law checks)
- Full local CI suite: `check-vendor-drift`, `check-vendor-upstream-sync`, `check-explicit-table-access`, `check-module-parse-and-bindings`, `npm test`, `npm run build`, `check-first-load-budget`, `probe-login-bridge`, and Playwright `check-api-resilience`.
