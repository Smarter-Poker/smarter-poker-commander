# Tablets, Room TVs, Accessibility, Tablet Scroll And Page Weight (Lane H)

Floors run Club Commander on iPads held both ways up, on room TVs and on phones. Until now the browser checks proved every staff page at 390px and 1440px only, nothing checked accessibility, and nothing measured scrolling on a slow device. This change adds those checks to the required `build` check, fixes everything they found, and wins back first-load headroom on the tightest staff screens.

All local measurements below were taken on a shared 2-core machine with a load average of 6 to 7 (other agents building beside it), so single runs are noisy; ranges are given where runs were repeated.

## 1. Device coverage (`tests/e2e/device-coverage.spec.ts`)

Fake owner session against a local `next start` (`tests/e2e/staffDeviceFixtures.ts`: no secrets, every `/api` answer synthetic, nothing leaves the machine).

- **Every staff route** in `pageHeaders.js` (81 of 85: the four `[param]` routes need a real member or tournament and are covered by the census) at **768x1024** and **1024x768**, with touch and the iPad Safari user agent, in **Chromium and WebKit**. WebKit is Safari's engine and the closest headless stand-in for iPad Safari; it is not a real iPad (the moving toolbar viewport and the software keyboard are not covered).
  Each page must not scroll sideways; its masthead must be on screen with the whole scene drawn inside the bezel (or the page shows its PIN or admin gate); and every control on the first screen must be inside the viewport, not cut off by a clipping parent, and the topmost thing at its own centre.
- **Every room TV output** (`displays/*` except the staff Displays hub, the tournament clock and seating screens) at **1920x1080** in Chromium: no scrolling either way, the screen covers the whole display, no menu, no masthead and no controls in the TV header.

Result: no layout defect at tablet sizes or on the TVs. Two things the first version of the check reported were not defects and the rule was corrected: controls inside a closed `<details>` keep layout boxes in current engines, and a fixed or sticky layer (the Quick Jump dock) covers different content as the page scrolls. The dock covering content at the end of a page is being handled in #390.

## 2. Accessibility (`tests/e2e/staff-accessibility.spec.ts`)

axe-core 4.11.3 (now an explicit, exactly pinned devDependency; it was already in the lockfile through eslint-config-next) on every staff route at 390px and 1440px, WCAG 2.0/2.1 A and AA rules; any serious or critical violation fails. The spec also checks that the first six keyboard stops show a focus change (outline, ring, shadow or a `::before`/`::after` ring) at 1440px, and that every page bar and toolbar key is at least 44x44 at 390px. There is no allow-list: everything found was fixed here.

| Found | Fix |
| --- | --- |
| Dashboard phone navigation: white on `#007fe3` at 11px, 4.1:1 | Active tab on `#2d53d3` (6.4:1), the Add Table blue |
| Incidents "Report" key: white on `#EF4444` at 13px, 3.8:1 | `#DC2626` (4.8:1) |
| Admin PIN keypad backspace had no name (all three admin routes) | `aria-label="Delete Last Digit"`, icon hidden |
| Tournaments: each event card was a `<button>` holding four more keys | The card is a pointer shortcut `<div>`; its own keys (Open In Director, Save As Template, Clone, Event Readiness) stay the keyboard path |
| Member Import: a "Choose File" `<button>` inside the drop zone `role="button"` | The inner label is a `<span aria-hidden>`; the drop zone is the one control |
| Time Billing: rate and auto-comp inputs not tied to their labels | `htmlFor`/`id` |
| System Info: Fill Table broadcast Stakes, Game Type and Players Needed not tied to their labels | `htmlFor`/`id`, note field named |
| Time Clock: `aria-label` on a plain `div` | `role="group"` |
| 13 routes with page bar keys 30 to 42px tall at 390px (Members, Tournaments, Activity, Time Clock, Room Presets, Tournament Controls, High Hands, Leagues, Shift Handoff, Clock Setup, Tournament Maintenance, Member Import, System Info) | One shared rule in `styles/commander-staff-relief.css`: below 768px every page bar and toolbar key has `min-height` and `min-width` 44px. Wider layouts do not change |

## 3. Tablet scroll (`tests/e2e/tablet-scroll.spec.ts`)

Dashboard, Tables, Floor Map, Waitlist Desk and Members at 768x1024 with a busy synthetic room (24 tables, 8 running games, 60 waiting players, 80 members), CPU slowed 5x through `Emulation.setCPUThrottlingRate`, scrolled top to bottom by one DevTools scroll gesture (1500 px/s), once as a finger swipe and once as a mouse wheel, counting every animation frame.

**Cause of the jank.** `body.cmd-sd` painted its top glow with `background-attachment: fixed`. A fixed body background makes Chromium repaint the whole page on every wheel-scroll frame (the trace shows main-thread Paint of 2.2 s and Layerize of 0.5 s during one Members scroll). The many-layer satin shadows and row textures were tested one by one with the glow removed and were not the cause: turning them all off did not change the long-frame share beyond the run-to-run noise.

**Fix.** The glow is now its own fixed layer (`body.cmd-sd::before`, `position: fixed`, `z-index: -1`, screen only); the body is clear and the canvas carries the ink. Screenshots of Dashboard, Members, Tables and Settings at 1440, 768 and 390, at the top and scrolled 300px, have zero pixels differing by more than 16 levels between before and after (the only differences at 390 are the intended colour and key height changes above).

Share of frames over 50 ms (long frames), 5x CPU, 768x1024, range over 2 to 4 runs (median):

| Page | Wheel before | Wheel after | Swipe before | Swipe after |
| --- | --- | --- | --- | --- |
| Dashboard | 4.7 to 7.0% (5.5) | 3.6 to 3.7% | 0% | 0% |
| Tables | 21.7 to 37.5% (29.2) | 2.7 to 27.9% (9.8) | 0% | 0 to 1.4% |
| Floor Map (271 px of scroll) | 1.6 to 7.2% (4.1) | 0 to 10.9% (2 to 5 frames) | 0% | 0 to 1.4% |
| Waitlist Desk | 0.5 to 20.8% (1.9) | 0 to 14.9% (2.4) | 0% | 0% |
| Members | 40.3 to 57.4% (56.5) | 2.8 to 22.2% (6.0) | 1.0% | 0.3 to 0.7% |

"Wheel before" includes the first runs, which stepped `page.mouse.wheel`; those also carried Playwright's own per-step script evaluation (about 60 ms per step on Members at 5x), which is why the spec now uses a single `Input.synthesizeScrollGesture` per scroll. A finger swipe scrolls on the compositor and was smooth before and after; the regression the fix removes shows on wheel and trackpad scrolling (keyboard-case iPads and desktops). The spec fails a page above 25% long frames on a swipe or 35% on a wheel: the old fixed background measured 40 to 57% on Members.

## 4. First-load weight

Measured with `scripts/check-first-load-budget.mjs` after `next build --webpack`. "Before" and "saved" are on main `bd43913` (where the change was written); "after" is this change merged with main `8322a6d`, which itself added about 0.2 kB to every route.

| Route | Before (kB) | Saved | After, merged (kB) | Limit after | Headroom |
| --- | --- | --- | --- | --- | --- |
| /commander/waitlist/desk | 202.4 | 3.3 | 199.3 | 202.3 (budget 193.2 -> 192.7) | 3.0 |
| /commander/cashier | 213.5 | 3.2 | 210.4 | 213.5 (budget 205.5 -> 203.3) | 3.1 |
| /commander/waitlist/status/[id] | 189.3 | 6.7 | 182.7 | 185.7 (budget 181.5 -> 176.9) | 3.0 |
| /commander/dashboard | 204.8 | 0.6 | 204.4 | 207.4 (budget 197.5, unchanged) | 3.0 |
| /commander/system-info | 211.5 | 0 | 211.7 | 220.0 | 8.3 |
| /commander/tablet/[tableNumber] | 202.0 | 0 | 202.4 | 209.7 | 7.3 |
| /commander/login | 173.5 | 0 | 173.7 | 176.5 | 2.8 (main's own growth; not touched here) |
| /commander/tables | 208.4 | 0 | 208.6 | 209.5 | 0.9 (not reached, see below) |

- `resilientWrite` no longer imports the IndexedDB offline queue (3.4 kB gzip) statically. It reads the staff identity from the new `offlineContext.js` and imports the queue through the narrow `offlineEnqueue.js` when a write has to be queued; the import is warmed when the page goes idle, so the queue is in memory before a connection drops. If it still cannot be loaded, the write reports that it could not be queued, never a fake success. The narrow entry module matters: importing `offlineQueue.js` itself dynamically kept all its exports in every chunk and added 1.1 kB to Table Tablet and System Info.
- The player's waitlist status page took `getMemberCardQrPayload` from the cashier helpers and loaded all of them (2.9 kB plus their imports). The function now lives in `src/lib/commander/memberCardQr.js`; `cashierUtils.js` re-exports it.
- The dashboard's TV wall card draws its screens after first paint; until then the card shows the same wall photo at the same size.
- Budgets were lowered by what was saved beyond 3 kB of headroom on the merged build. No budget was raised.

**Tables is not at 3 kB.** Everything left on its first load that is not the page itself is shared with every staff page and lives in the vendored `CommanderLayout`, `ConfirmModal`, `EventBus` and the Supabase client (the hamburger menu alone carries 22 lucide icons that only render when the menu opens). Splitting those is a `vendor/commander-shared` change that has to land upstream first (CLAUDE.md 3.5), and the Tables page itself is being edited by #387 (which moves the table writes out, 0.5 kB) and two other open lanes. Recorded here rather than forced.

## Wiring

- CI: a new `device` job (four shards on `ubuntu-24.04`, the same pin the login-bridge probe uses because Playwright has no WebKit for ubuntu-latest) builds the commit, starts it and runs the three specs in Chromium and WebKit. The required `build` gate now needs `verify`, `postgres`, `browser` and `device`.
- `tests/unit/deviceA11yWeight.law.test.js` pins the lazy offline queue (and that an offline write is still queued), the QR helper module, the lazy TV wall art, the fixed glow layer, the 44px rule and the CI wiring.
