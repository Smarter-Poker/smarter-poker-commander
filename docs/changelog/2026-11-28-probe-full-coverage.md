# Full 100% Live Probe Coverage: 85/85 Staff Routes + 37/37 Player Routes (2026-11-28)

## Summary

Upgraded the signed-in live `Login Bridge Probe` Playwright censuses to eliminate silent blind spots across both Club Commander staff screens and World Hub `/hub/commander/*` player pages:

1. **85/85 Staff Routes (`tests/e2e/staff-headers.spec.ts`)**:
   - Kept all 66 unlocked staff route assertions (`1` visible `[data-page-image-header]`, `1` `[data-page-help]`, no invalid-session banner) and added `0` Next.js Application error and `0` uncaught `pageerror` assertions on every route.
   - Replaced the skip of all 19 PIN/Admin routes (16 `SENSITIVE_ROUTES` + 3 `/commander/admin*` routes) with a live read-only verification pass asserting `0` Next.js Application errors, `0` uncaught `pageerror`, no invalid-session banner, and that either the `#SmarterDesign` staff PIN gate (`.cmd-pin-gate-overlay` / `Access Restricted`), the `/commander/admin/pin-entry` Admin PIN gate, or the unlocked `[data-page-image-header]` + `[data-page-help]` header is visibly rendered, saving screenshots for all 85 routes and requiring `visited >= 85`.

2. **37/37 World Hub Player Routes (`tests/e2e/player-pages.spec.ts`)**:
   - Expanded read-only tournament ID discovery in `resolveIds` to query `/api/commander/tournaments?status=active`, `?status=all`, `?limit=20`, and venue-scoped `?venue_id=<id>`.
   - Added non-existent read-only sentinel IDs (`00000000-0000-0000-0000-000000000000` for UUIDs/IDs, `PROBE000` for squad invite codes) whenever the probe account has no live row for a dynamic route family, preserving the strict `page.route` abort on any non-GET `/api/commander/*` request.
   - Annotated every dynamic route with its ID source (`real-id` vs `sentinel`) and raised `MIN_VISITED` from `26` to `37` (`visited === routes.length`) so 100% of `/hub/commander/*` pages are verified at both `393px` and `1280px` every run.

3. **Regression Law Tests (`tests/unit/staffHeadersCensus.law.test.js`, `tests/unit/playerPagesCensus.law.test.js`)**:
   - Pinned the `85/85` staff route threshold, PIN/Admin gate selectors, `pageerror` / `Application error` assertions, expanded tournament discovery, sentinel fallbacks, write-abort guard, and `37/37` player route threshold.
