# Round 6 Slice 3 — Async Race Elimination, Double-Submit Guards & First Load JS Bundle Cuts (2026-12-12)

## Measured First Load JS Reductions (`npm run build && node scripts/check-first-load-budget.mjs`)

Baseline measured on `e05cd97` vs Round 6 Slice 3 on identical Next.js 16.5.1 webpack build:

| Route | Baseline (`e05cd97`) | After R6-3 | Saved | Old Budget | New Budget | New Limit (+5%) | Headroom |
|---|---:|---:|---:|---:|---:|---:|---:|
| `/commander/login` | `176.11 kB` | `117.39 kB` | `-58.72 kB` | `168.1` | `115.0` | `120.75 kB` | `3.36 kB` |
| `/commander/waitlist/status/[id]` | `183.76 kB` | `122.38 kB` | `-61.38 kB` | `176.9` | `120.0` | `126.00 kB` | `3.63 kB` |
| `/commander/waitlist/desk` | `198.87 kB` | `197.91 kB` | `-0.96 kB` | `191.7` | `191.7` | `201.28 kB` | `3.37 kB` |
| `/commander/dashboard` | `206.32 kB` | `205.92 kB` | `-0.40 kB` | `197.5` | `197.5` | `207.38 kB` | `1.46 kB` |
| `/commander/analytics` (added) | `220.14 kB` | `215.56 kB` | `-4.58 kB` | — | `208.5` | `218.93 kB` | `3.36 kB` |
| `/commander/settings` (added) | `220.74 kB` | `220.74 kB` | `0.00 kB` | — | `213.5` | `224.18 kB` | `3.43 kB` |
| `/commander/reports` | `218.16 kB` | `217.65 kB` | `-0.51 kB` | — | — | — | — |
| `/commander/leagues` | `215.28 kB` | `211.64 kB` | `-3.64 kB` | — | — | — | — |
| `/commander/time-clock` | `212.78 kB` | `209.02 kB` | `-3.76 kB` | — | — | — | — |
| `/commander/promotions` | `226.67 kB` | `222.85 kB` | `-3.82 kB` | — | — | — | — |
| `/commander/high-hands` | `230.73 kB` | `226.91 kB` | `-3.82 kB` | — | — | — | — |

Total budget banked across existing budgeted routes: **110.0 kB** (`53.1 + 56.9 kB`), while adding `/commander/analytics` and `/commander/settings` to `scripts/ci/first-load-budget.json` with `>3.3 kB` headroom on every lowered/added route.

### Root Changes
1. **Dynamic post-mount `supabase` loading**: Removed top-level eager `supabase` imports from `ApprovedWorldHubHeader.jsx`, `StandaloneGlobalHeader.jsx`, `pages/commander/dashboard.js`, `pages/commander/login.js`, and `pages/commander/waitlist/status/[id].js` (plus tap-only dynamic `webPushClient.js` import on `waitlist/status/[id].js`).
2. **Click-only dynamic `reportExport.js` & `ownerBoardPacket.js` loading**: Switched top-level `reportExport.js` imports to click-time dynamic `import(...)` in `reports/index.js`, `leagues.js`, `time-clock.js`, `promotions.js`, and `high-hands.js`, click-only `ownerBoardPacket.js` in `ReportPresetsBar.jsx`, and click-only `resilientWrite.js`/`undoBus.js`/`floorOperationKey.js` in `waitlist/desk.js`.
3. **Systemic `readJson` `AbortError` root fix + cancel/sequence/finally/double-submit guards**: `readJson(res)` now re-throws `AbortError` instead of returning `null` (preventing false error banners during navigation/filter abort across all call sites); added `AbortController`/sequence guards, aborted `finally` guards, synchronous ref double-submit locks (including `admin/pin-entry.tsx` + safe object error message extraction), and fixed lowercase `fetchpriority` -> `fetchPriority` DOM props.
