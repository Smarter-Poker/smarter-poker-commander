# 2026-12-02: Fix Login-Bridge Probe 500s (`poker_venues` Phantom Columns) and Admin PIN Heading Drift

- **Incident:** `62d6926b-59c3-4dda-abe1-45414a53a7a5` (`OpenClawOperationalAlert`, `jobname=/api/internal/login-bridge-probe`, critical)
- **GitHub Issue:** `Smarter-Poker/smarter-poker-commander#194`

## 1. What Happened

Starting with the deployment of PR `#193` (`7825981d60`, 2026-12-02 04:58 UTC), every `GET /api/commander/settings` request in production returned HTTP `500 {"success":false,"error":"Failed To Load Settings"}`. Because `src/lib/probe/loginBridgeProbe.mjs` verifies both newly minted and renewed staff sessions against `GET /api/commander/settings`, both signed-in probe checks failed (`33 passed, 2 failed`), causing OpenClaw's hourly `:22` probe to fail twice in a row (05:22 UTC and 06:22 UTC) and page with `OpenClawOperationalAlert`.

During the same investigation, two companion regressions from PR `#192` (`d41a2a9298`) were identified:

1. `pages/api/system-info.js` queried nonexistent column `poker_venues.created_at`, causing `health.database.status` to always report `'error'` (`column poker_venues.created_at does not exist`) and `venue: null`.
2. `pages/commander/admin/pin-entry.tsx` changed its `<h1>` text from `'Admin PIN'` to `'Admin PIN Required'`, causing `tests/e2e/staff-headers.spec.ts` (run in `.github/workflows/login-bridge-probe.yml`) to fail on all three admin routes (`/commander/admin`, `/commander/admin/leads`, `/commander/admin/pilots`).

## 2. Why the System Allowed It & Why Nothing Caught It Sooner

- **Guessed schema columns with no schema-column law:** PR `#192` added `hours_of_operation` to `pages/api/settings.js` and `created_at` to `pages/api/system-info.js`. Neither column exists on production `public.poker_venues` (the real columns are `hours`, `hours_weekday`, `hours_weekend`, `commander_activated_at`, `registration_completed_at`).
- **Swallowed error delayed detection:** In PR `#192`, `pages/api/settings.js` destructured `{ data: venueRow }` without inspecting `venueErr`, so `GET /api/commander/settings` silently returned HTTP `200` with an empty `{ id }` venue profile while Postgres failed every query with `42703`. When PR `#193` fixed error handling (`if (settingsErr || venueErr)`), the latent schema bug immediately became a production 500.
- **Static-only unit tests:** `tests/unit/wave5-settings-admin-auth.test.js` checked regex patterns in source text rather than executing `pages/api/settings.js` or `pages/api/system-info.js` against the real `poker_venues` column set.
- **Post-merge-only E2E heading check:** `tests/e2e/staff-headers.spec.ts` asserts `main h1` matches `/^(Create )?Admin PIN$/i` only in `login-bridge-probe.yml` after merge; no PR-time law pinned `pages/commander/admin/pin-entry.tsx` against that regex.

## 3. Source Fixes

1. **`pages/api/settings.js` & `pages/commander/settings.js`:**
   - Replaced nonexistent `hours_of_operation` with the real `poker_venues` columns (`VENUE_PROFILE_SELECT` and `ALLOWED_VENUE_PROFILE_FIELDS` using `hours, hours_weekday, hours_weekend`).
   - Kept `venueErr` fail-loud (`500`) and added structured `console.warn` diagnostic logging on `GET` errors (Law 3.2).
   - Preserved backwards compatibility for any cached tab still submitting `venue_profile.hours_of_operation` by mapping it onto `venuePatch.hours` before calling Postgres (never sending `hours_of_operation` to `.select()` or `.update()`).
2. **`pages/api/system-info.js`:**
   - Replaced nonexistent `poker_venues.created_at` with real columns `commander_activated_at, registration_completed_at`, returning `created_at: venue.commander_activated_at || venue.registration_completed_at || null`.
3. **`pages/commander/admin/pin-entry.tsx`:**
   - Restored the verify-mode `<h1>` heading to `'Admin PIN'` to match `tests/e2e/staff-headers.spec.ts` (`/^(Create )?Admin PIN$/i`).
4. **`src/lib/probe/loginBridgeProbe.mjs`:**
   - Included a bounded 80-character error detail on non-200 guarded API probe failures so future probe reports name the API error immediately without leaking secrets.

## 4. Permanent Hardening Guards (Now Blocking in PR CI)

- **`tests/unit/pokerVenuesSchema.law.test.js`:** Pins the installed production `public.poker_venues` column allowlist, scans every `.from('poker_venues').select(...)` and embedded `poker_venues(...)` projection across `pages/` and `src/`, and checks `VENUE_PROFILE_SELECT` and `ALLOWED_VENUE_PROFILE_FIELDS`. Any guessed column fails PR CI before merge.
- **`tests/unit/settingsAndSystemInfo.test.js`:** Executes both `pages/api/settings.js` (`GET`/`PUT`) and `pages/api/system-info.js` (`GET`) against a strict PostgREST column-validating mock that raises `42703` on any unknown `poker_venues` column.
- **`tests/unit/staffHeadersCensus.law.test.js`:** Pins both setup and verify `<h1>` headings in `pages/commander/admin/pin-entry.tsx` against the exact regex in `tests/e2e/staff-headers.spec.ts`.
