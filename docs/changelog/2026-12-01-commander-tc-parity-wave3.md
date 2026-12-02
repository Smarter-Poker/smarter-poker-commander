# 2026-12-01 — Club Commander Table Captain Parity Wave 3 (Tournaments, Leagues, Clock, TV Displays & Full TD Suite)

## Summary
Wave 3 resolves all 26 audited P0 defects and delivers Table Captain 1:1+ operational upgrades across all 23 Tournament Manager, Controls, Templates, Calendar, Leaderboards, Clock Setup, Leagues, TV Displays, Public Page, Event Settings, and 11-page Tournament Director (TD) Suite screens and their supporting APIs.

## Key Source Fixes (P0)
- **Tournament Clock & Final Table (`pages/api/tournaments/[id]/clock.js`, `floor-view.js`, `td/[tournamentId]/clock.js`, `tournaments/[id]/clock-display.js`)**:
  - `final_table` status now supports all clock controls (`pause`, `resume`, `next_level`, `prev_level`, `add_time`, `set_level`, `set_time`, `start_break`, `end_break`, 0:00 auto-advance) and preserves `final_table` on `resume`.
  - Scheduled/registration tournaments emit `'not_started'`/`'scheduled'` cleanly and Start dispatches `'start'` (never `'resume'`).
  - Reused a single `AudioContext` on TV Clock Display with edge-triggered break/final-table transition chimes (zero poll siren loops or AudioContext leaks).
- **TD Suite Stability & Data Integrity (`pages/commander/td/[tournamentId]/*`, `pages/api/tournaments/[id]/*`)**:
  - Fixed Header Refresh button passing React SyntheticEvent as AbortSignal on TD Control Center, Clock, and Tables.
  - Safe string error extraction across all TD screens so raw `{code, message}` objects never crash React toasts.
  - Aligned `balance-execute.js` to accept `'registered'` seated players matching `balance-suggest.js`.
  - Protected recorded deals in `td/[tournamentId]/payouts.js` & `pages/api/tournaments/[id]/payout.js` against accidental empty `payouts: []` overwrites.
  - Aligned TD Reports Cashier tab & CSV export fields (`cashier_staff_id`, `entries`, `collected`, `by_payment_method`) and fixed false Bounty variance on table-paid bounties.
- **TV Displays, Public Page, Freerolls & Calendar (`pages/commander/tournaments/**`, `tournament-*.js`, `leagues.js`, `clock-setup.js`)**:
  - Fixed `$0.00` payouts on TV Clock Display and Public Page by reading both `p.pct` and `p.percentage`.
  - Included `'seated'` and `'bagged'` in remaining players on Public Page, replaced dead `/auth/login` with `/commander/login` and `/api/social/create-post` with first-party story route.
  - Supported `$0` freerolls cleanly across creation, templates, and event settings (`??` instead of `||` so `$0` never resets to `$100+$20`), persisted multi-day & bounty fields, fixed Calendar UTC day-shift & 100-item cap via venue `businessDateKey`/`businessDayRange`, and removed global `.limit(100)` standings truncation on Leagues.

## Table Captain 1:1+ Upgrades (P1)
- Saved Venue Templates CRUD with custom date/time launcher and multi-flight series linking across `tournaments/index.js`, `tournament-settings.js`, and `tournaments/[id]/settings.js`.
- TD Clock `set_level`, `set_time` (MM:SS), `start_break`/`end_break`, keyboard shortcuts (`Space`/`Arrows`/`N`/`P`), and shot-clock trigger; TD Register eliminated-player re-entry detection, late-reg countdown, and thermal ticket print jobs; TD Control Center one-tap player push notifications.
- TD Payouts inline W-2G Required (Net >= `$5,000`) badges & printable Deal Agreement signature sheet; TD Chips `K`/`M` shorthand (`45k`, `1.2m`), Save All Tables & printable break chip sheets; TD Color-Up TDA Rule 27 odd-chip race picker & print queue; TD Reports Bounty Leaderboard.
- TV Clock Display configurable multi-screen rotation, full-width announcement ticker & QR to live Public Page; Seating Display A-Z search & 10ft TV auto-paging; Public Page "Find My Seat Or Stack".

## Regression Protection
- `tests/unit/wave3-tournaments-leagues.test.js`
- `tests/unit/wave3-td-core.test.js`
- `tests/unit/wave3-td-ops.test.js`
- `tests/unit/wave3-displays-settings.test.js`
