# 2026-12-14 — Staff screens load ~58 kB less JavaScript (Tournament Phase 2)

The Supabase browser client (supabase-js with GoTrue and Realtime, about 50 kB gzip plus its chunk overhead) was in every staff screen's first load. Its only uses on those screens all run after the page has painted, so each now imports it on demand:

- `CommanderLayout` (header photo, Sign Out) and `useHeaderPortrait` — commander-shared #196, vendor copy edited to match.
- `useCommanderSync` realtime channel manager — commander-shared #196, synced.
- `pages/commander/cashier.js` customer-display mirror channel.

Same-tab and cross-tab sync (BroadcastChannel) still starts immediately; the Supabase realtime channel connects a moment later, and the existing fallback poll covers that gap.

## Measured First Load JS (gzip kB, `check-first-load-budget`)
| Screen | Before | After |
|---|---|---|
| /commander/tables | 212.86 | 154.21 |
| /commander/cashier | 215.25 | 156.72 |
| /commander/analytics | 218.63 | 160.01 |
| /commander/settings | 224.2 | 159.91 |
| /commander/dashboard | 207.9 | 149.72 |
| /commander/system-info | 207.4 | 149.21 |
| /commander/tablet/[tableNumber] | 198.1 | 139.81 |
| /commander/waitlist/desk | 196.2 | 137.75 |

Budgets for these eight routes were lowered to bank the savings with 3 kB headroom each (`scripts/ci/first-load-budget.json`). `/commander/login` and `/commander/waitlist/status/[id]` did not load the client up front and are unchanged.
