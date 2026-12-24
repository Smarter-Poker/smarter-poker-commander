# Every Home Games Refusal Is A Client Answer; The Live Check Runs After Commander Releases

## Refusals
Before: the Home Games database raises about 316 UPPER_CODE refusals. Routes
mapped only the codes someone had listed (13 of 20 Home Games routes mapped
none) and answered the rest with HTTP 500. ONBOARDING_REQUIRED was raised on
every new account's join for eight months and read "Internal Server Error".

After: `src/lib/home-games/homeGamesDbError.js` maps trust refusals, membership
refusals, and any other raised UPPER_CODE (SQLSTATE P0001, P0002, 42501, 22023,
23514) to a 4xx with the contract body; server faults still answer 500. Every
`status(500)` in `pages/api/home-games/**` is preceded by it.
`tests/unit/homeGamesDbError.law.test.js` runs every raised code
(`tests/fixtures/home-games-raised-codes.json`, kept current by World Hub's
`home-games-refusal-codes` law) through the mapper and fails on an unguarded 500.

## Live check
Before: `home-games-live-check.yml` signed in with HG_PROBE_* passwords that
were never set; it never ran (issue #735, CANNOT RUN).

After: it dispatches World Hub's password-less Home Games live check after
every Commander Production deployment. The password-based probe
(`scripts/probe-home-games.mjs`, `src/lib/probe/homeGamesLiveCheck.mjs` and its
test) is removed. A refused dispatch files one issue labelled
home-games-live-check.
