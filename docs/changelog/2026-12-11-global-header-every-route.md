# The Smarter.Poker global header on every Commander page and sub page

Owner, 2026-12-11: "make sure EVERY single page, and sub page of the club commander has the same global header we use EVERYWHERE else."

## What was wrong

Which header a page wore depended on whether the page itself happened to render `CommanderLayout`, or was hand-listed in `COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT`. Nothing gave a page the header by default:

- `/auth/callback` (the sign-in hop) had no header at all.
- The three player phone pages (`/commander/check-in/[code]`, `/commander/waitlist/status/[id]`, `/commander/tournaments/[id]/public`) wore only the brand strip (wordmark, no menu, no back / hub / wallet / VIP / chat / bell / avatar), because they shared the public-screen rule with the room TVs.
- A page that returned early (a loading or error state before its `CommanderLayout`), and any new page that did not use the layout, showed no header.

## What changed

`pages/_app.js` is now the one decision point. `globalHeaderOwner(pathname)` returns:

- `device`: the explicit `DEVICE_OUTPUT_ROUTES` list plus every room TV under `/commander/displays/`. These keep the brand-only strip (or nothing, for the iframe embed, the OBS overlay and staff previews), because a navigation bar would let the public walk off a locked device.
- `app`: routes without `CommanderLayout`, player phone pages, auth hops and error pages (`/404`, `/_error`). `_app` draws the full bar (`StandaloneGlobalHeader`).
- `layout`: everything else, including any new route. The page's `CommanderLayout` draws the bar with its full staff menu. It registers with `_app` through `src/lib/commander/globalHeaderRegistry.js`. While no layout is mounted (an early return, or a page that never uses it), `_app` draws the same bar itself through `LayoutHeaderFallback`. The count lives in a small external store (`useSyncExternalStore`), so the bookkeeping re-renders only the fallback and never the page. The fallback draws nothing on the server or before it has mounted. A child's layout effect commits before the fallback's mount effect, so a page that renders the layout on its first pass never shows two bars. A sampled check every 75 ms during load on Dashboard, Members, Tables, TD, Waitlist Desk and a 404 never saw more than one bar, and the server HTML has exactly one.

`StandaloneGlobalHeader` is now also the bar on player phone pages and sign-in. With no staff session its menu shows only "Staff Sign In". It has no staff screens, account switcher or sign-out, so it keeps the QA wave 2 A15 rule that a player is never led onto staff chrome.

## Device-output exceptions (each rendered full-screen at 1440px to confirm)

| Route | Why it has no navigation bar |
|---|---|
| `/commander/kiosk` | Locked self-service entrance terminal (`?lock=1`, Kiosk Exit PIN). |
| `/commander/lobby` | Full-screen lobby / entrance TV board. |
| `/commander/tablet/[tableNumber]` | Locked table tablet seat screen; the URL is the assignment. |
| `/commander/player/[tableNumber]` | Player-facing table tablet display at the seat. |
| `/commander/dealer/[tableNumber]` | Dealer mode of the same locked table tablet (PIN from the seat screen). |
| `/commander/tournaments/[id]/clock-display` | Tournament clock TV (and the TD clock mirror with `?preview=1`). |
| `/commander/tournaments/[id]/seating-display` | Tournament seating chart TV. |
| `/commander/tournaments/[id]/structure-display` | Tournament blind structure TV. |
| `/commander/displays/*` (tables, waitlist, combined, dealers, leaderboard, promotions, announcements, cashier-customer, embed, stream-overlay) | Room TVs, the cage's customer-facing second screen, the website iframe embed and the OBS overlay. |

The staff pages that configure these devices are normal staff pages and get the full header: `/commander/displays`, `/commander/table-tablets`, `/commander/td/[tournamentId]/clock`, `/commander/clock-setup` and `/commander/print-station`.

## Tests

- `tests/integrity/global-header.test.mjs` (blocking, `npm run test:global-header` in CI) evaluates `globalHeaderOwner` from `_app.js` for every page under `pages/` (excluding `api/` and `_` files). Every route must be `app`, `layout` or `device`. The `device` set must equal the reviewed exception list. No `app` route may render `CommanderLayout`, and no page may bypass the registering shim. A new route defaults to `layout`. Sign-in, PIN, auth hops, errors and player phone pages are `app`. Device-configuring staff pages are `layout`. A second test pins the wiring: the `app` and `layout` render branches, the registry provider, the shim's registration, the fallback's mounted/zero-count condition, no header state in `_app`, one `StandaloneGlobalHeader` and the guest menu. Mutations proved both tests fail: removing a device route, and dropping a render branch.
- `tests/e2e/staff-headers.spec.ts`: after the 85-route registry pass (which already required exactly one global header per route), it visits every other `pages/commander` route, read from the filesystem, at 390px and 1440px. It requires exactly one `[data-cobalt-global-header]` with its Open Menu control. For device outputs listed in `_app.js` it requires no navigation bar. Non-GET API calls are aborted on these loads. Screenshots are named `<route>-global-<width>.png` in the `staff-header-screenshots` artifact.

## Inventory (local production build, fake owner session, 390px and 1440px)

"yes" means exactly one visible approved global header with its menu. "brand strip only" means the controls-free public strip. "no" means no header.

| Route | Before (390 / 1440) | After (390 / 1440) | Owner / reason |
|---|---|---|---|
| `/auth/callback` | no / no | yes / yes | added: sign-in hop now app-drawn (was no header) |
| `/auth/sso` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/activity` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/admin` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/admin/leads` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/admin/pilots` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/admin/pin-entry` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/analytics` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/announcements` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/arena-ledger` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/cashier` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/check-in/[code]` | brand strip only / brand strip only | yes / yes | added: player phone page (was brand strip) |
| `/commander/choose-club` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/churn-prediction` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/clock-setup` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/close-day` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/comps` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/dashboard` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/dealer-rotation` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/dealer/[tableNumber]` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/dealers` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/displays` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/displays/announcements` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/cashier-customer` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/combined` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/dealers` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/embed` | no / no | no / no | device-output exception (embedded output: no bar) |
| `/commander/displays/leaderboard` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/promotions` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/stream-overlay` | no / no | no / no | device-output exception (embedded output: no bar) |
| `/commander/displays/tables` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/displays/waitlist` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/docs` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/docs/manager-guide` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/docs/staff-guide` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/docs/troubleshooting` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/downloads` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/exports` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/floor` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/floor-calls` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/game-types` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/high-hands` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/incidents` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/install` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/kiosk` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/leaderboard-builder` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/leagues` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/lobby` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/login` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/marketplace` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/member-import` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/members` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/members/[id]` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/membership-plans` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/must-move` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/notifications` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/onboarding` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/open-game` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/player/[tableNumber]` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/poker-room` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/print-station` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/promotions` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/qr-code` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/register` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/reports` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/analytics-daily` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/daily-summary` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/player-activity` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/revenue` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/staff-activity` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/table-utilization` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/tax-compliance` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/tournament-results` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reports/waitlist-metrics` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/reputation` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/responsible-gaming` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/room-presets` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/schedule` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/settings` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/shift-handoff` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/staff` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/streaming` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/system-info` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/table-assignments` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/table-tablets` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/table-vibes` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/table/[id]` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tables` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tablet/[tableNumber]` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/td/[tournamentId]` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/chips` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/clock` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/color-up` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/dealers` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/payouts` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/players` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/register` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/reports` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/results` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/td/[tournamentId]/tables` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/time-billing` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/time-clock` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournament-controls` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournament-leaderboards` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournament-maintenance` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournament-settings` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournaments` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournaments/[id]/clock-display` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/tournaments/[id]/public` | brand strip only / brand strip only | yes / yes | added: player phone page (was brand strip) |
| `/commander/tournaments/[id]/seating-display` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/tournaments/[id]/settings` | yes / yes | yes / yes | CommanderLayout (app fallback if none mounted) |
| `/commander/tournaments/[id]/structure-display` | brand strip only / brand strip only | brand strip only / brand strip only | device-output exception (brand strip, no navigation) |
| `/commander/waitlist/desk` | yes / yes | yes / yes | app-drawn (no CommanderLayout) |
| `/commander/waitlist/status/[id]` | brand strip only / brand strip only | yes / yes | added: player phone page (was brand strip) |

## First-load budget

The decision point, registry and fallback add 0.35 kB gzip to the `_app` chunk, measured as `_app` 10,323 B on main 8322a6d against 10,669 B on this branch, and that cost lands on every page. `/commander/waitlist/desk` measured 202.5 kB on main against its 202.9 kB limit, and 202.9 kB on this branch. Its budget is raised by 0.4, from 193.2 to 193.6, in `scripts/ci/first-load-budget.json`.
