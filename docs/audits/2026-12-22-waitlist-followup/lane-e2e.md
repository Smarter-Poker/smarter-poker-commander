# HANDOFF: lane e2e

Branch `agent/waitlist-followup-e2e`, pushed, one commit `2c302192` on top of `f592b439`. No migration, no SQL,
no production read or write, no pull request. `pages/commander/waitlist/desk.js` is unchanged in the branch.

## What was built

| File | What |
| --- | --- |
| `tests/e2e/waitlist-merge.spec.ts` (new) | 12 browser tests, own fixture (`desk()`), added at the end of `scripts/ci/browser-specs.txt` |
| `src/lib/commander/waitlistGameMatch.js` (new) | `likelySameGame`, `mergeSuggestions`, plus `stakesParts`, `catalogTitle` |
| `src/components/commander/waitlist/WaitlistSecondaryModals.jsx` | Add Game room keys, Other Game, same-game warning; new export `addGameCatalog`; 44px phone keys in Edit Game and Add Game; the two props pass through the default export |
| `src/components/commander/waitlist/MergeGameDialog.jsx` | CSS only: light theme fix |
| `src/components/commander/waitlist/WaitlistMustMoveColumns.jsx` | One line removed (inline `minHeight: 32` on the Move key) |
| `src/lib/commander/i18n/staff-es.json` | 7 entries appended |
| `tests/unit/waitlistGameMatch.test.js`, `tests/unit/waitlistAddGameModal.test.js` (new) | 38 + 15 tests |
| `docs/changelog/2026-12-22-waitlist-merge-browser-spec-and-add-game-room-games.md` (new) | Changelog |

## Desk wiring the lead must add (exact)

The patch is `/home/claude/briefs/e2e-desk-wiring.patch` (`git apply` it). It adds two props to the existing
`<WaitlistSecondaryModals ...>` in desk.js, next to `onAddGame={handleAddGame}`:

```jsx
venueGameTypes={venueGameTypes}
boardColumns={allGames.map(([label]) => deskColumn(label))}
```

`deskColumn(label)` already returns `{ label, title, tables, waiting }`, which is the shape both helpers take.
Nothing else changes: `onSubmit(pin, requestId)`, the state setters and `handleAddGame` are as they were. A chosen
room game sets `newGameType` to the catalog `short_code` (upper case) and `newGameStakes` to the catalog stakes.

Until that is applied, Add Game on the desk is the free-typed form it was, and the three Add Game browser tests
skip themselves (they read desk.js for `boardColumns={`). They run with no further step once it is applied.

Optional, not wired by me: `mergeSuggestions(allGames.map(([label]) => deskColumn(label)), venueGameTypes)` returns
`[{ from, into, reason }]` (`from` and `into` are the same column objects; `reason` is display copy such as
"PL 2/5/10 Looks Like PLO 2/5/10, Running At T4"). To act on one: `openMergeGame(suggestion.from.label)`. Importing
it into desk.js adds the helper to the desk's first load; the first-load budget was not measured for that.

`likelySameGame(typedType, typedStakes, boardColumns, venueGameTypes)` returns null or
`{ where: 'board' | 'catalog', label, title, gameType, stakes, tables, sameStakes, message }`.

## Fixes: what was broken, why, the fix, the test that pins it

1. **Merge Game window unreadable in the light theme.** Choice names were `#f2f7ff` on the frost sheet (measured
   1.0:1), and the chosen key lost its cobalt face because the light theme's card rule outranked the window's own
   pressed rule, so the choice was unmarked. Cause: hard-coded dark colours and a lower-specificity pressed rule.
   Fix: the window's colours are variables on `.wl-merge` (the same literal values in dark; `--sd-text`,
   `--sd-surface-inset`, `--sd-border` and the light alert colours in light) and the pressed rule carries one more
   class. Pinned by "in the light theme the merge and main game windows keep 4.5:1...", "...a refused merge shows
   its reason at 4.5:1" and "the dark merge window keeps its approved colours" (computed dark colours).
2. **Keys under 44px on a phone.** Edit Game keys were 39px and its close key 30px (sized by padding only); the
   Feeder List Move key was 34.5px because an inline `minHeight: 32` defeated the satin phone height. Fix: a phone
   rule on the two legacy sheets, and the inline height removed (desktop stays 32px from `size="sm"`). Pinned by
   the two "on a 390 x 844 phone..." tests.
3. **Add Game made second spellings.** Free typing only. Fix as described above. Pinned by the two unit files and,
   once wired, the three Add Game browser tests. The same specificity defect as item 1 was found and fixed in the
   new room keys before commit.

## Tests run and results

- `tests/e2e/waitlist-merge.spec.ts`, Chromium only (system Chrome at /usr/bin/google-chrome, `next dev --webpack
  -p 3107`, `CI=1 CHROME_PATH=... PLAYWRIGHT_BASE_URL=http://127.0.0.1:3107`, one worker, no committed config change):
  - branch as pushed: **9 passed, 3 skipped** (the three Add Game tests).
  - with the wiring patch applied locally to desk.js, then reverted before commit: **12 passed**.
  - WebKit and mobile Safari were not run; Playwright's browsers cannot be downloaded here.
- vitest, targeted only: 13 files, 201 tests passed (the two new files, waitlistGameMerge, browserSpecList,
  e2eNetworkAndFlakeGuards, ciShards, staffSpanishCoverage, wave-j, satinPrimitives, hydrationSafeRender,
  lightModeTheme, staffRouteRegistry, smarterdesignPolish).
- `npm run lint:undef` clean; schema manifest freshness passed; SQL migration laws 0 findings; Spanish coverage 0 missing.
- The whole vitest suite, `next build` and the first-load budget were NOT run.

## Screenshots (/home/claude/shots/e2e/, taken with the wiring patch applied)

`add-game-{dark,light}-{1280,390}-1-room-games.png`, `-2-room-game-chosen.png`,
`-3-other-game-same-game-warning.png` (12 files). Driver: `shoot-addgame.mjs` in the same folder. I looked at
dark 1280 (warning), light 1280 (chosen) and light 390 (warning); the other nine were produced but not inspected.

## Decisions and things not done, stated plainly

- **PLO5 is not treated as PLO.** The lane text lists "PL/PLO/PLO5"; I made PL and PLO one family and kept PLO5
  (five card) separate, so PLO5 2/5 beside PLO 2/5 raises no warning. Change `FAMILY_ALIASES` if you want them alike.
- **An entry with the very same key as a column or catalog game is never reported**, because Add Game with a
  table number on an existing game is how a second table is opened.
- **Prefix rule:** 2/5 matches 2/5/10 only when the shorter side is not already known in full from the game list
  or its code, so typed "NLH 1/2/3" does not match catalog "NL Hold'em 1/2".
- The warning never blocks Add Game; it offers "Use <Game>" (not offered when a room game is chosen and the
  look-alike is a hand-typed list).
- Catalog games with no `short_code` or no stakes are not offered as keys (they can still be typed).
- The same-game messages are built in the helper with the game name inside, so they have no Spanish template
  entry and stay English on a Spanish device. The seven static strings have entries.
- The Add Game window is still the legacy sheet (not `SatinDialog`); only its new keys are satin primitives.
- Desk-owned items I measured or saw but could not change: `.wl-main-key` ("Set Main Game") is 28px and
  `.wl-game-control` is 36px tall on a phone, both under 44px, and are not asserted; the merge banner reads
  "Merged Into PLO2510 2/5" (the code, from `result.label`) rather than the room name; on a phone only the selected
  game's column is in the accessibility tree, so the spec picks the game in the Game list first.
- The spec's contrast figure is the computed text colour against the pixels of the element's box with the words
  hidden, second percentile; the Close Game window and the Edit Game window were not contrast-measured in light.
- The Close test follows the fixture path (Yes, PIN, server 409). A desk that already knows the game is running
  shows the merge offer without the PIN step; that path is not driven.
- `WaitlistMustMoveColumns.jsx` may also be touched by another lane; my change is the single removed line.
- The dev server was killed once by the machine's memory limit during my last run; I restarted it and the 9/3
  result above is from the rerun. It is stopped now.
