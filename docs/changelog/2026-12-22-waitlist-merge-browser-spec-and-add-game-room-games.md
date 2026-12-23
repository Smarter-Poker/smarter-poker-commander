# Waitlist desk follow-up: the merge in a real browser, and Add Game offers the room's games

2026-12-22. Follow-up to `2026-12-22-waitlist-merge-games-and-feeder-list.md` (PR #831).

## What changed

- **Browser spec** `tests/e2e/waitlist-merge.spec.ts` (listed in `scripts/ci/browser-specs.txt`): Close on a running
  game is refused and offers the merge; Merge Game sends one signed request and leaves one column in join order;
  Edit Game locks a game in play; Main Game names the feeders and the Feeder List follows time seated; the same
  windows at 390 x 844; measured 4.5:1 contrast in the light theme.
- **Merge Game in the light theme.** The window wrote dark-only colours (`#f2f7ff` words, a `#040d18` well), so on
  the light sheet its choice names were white on frost and the chosen key lost its cobalt face to the light theme's
  card rule. Its colours are now variables on `.wl-merge`: the approved values in dark, the shared tokens in light.
- **Phone key heights.** Edit Game and Add Game keys were 39px (close key 30px) and the Feeder List Move key was
  held at 32px by an inline style. All take the 44px phone height the satin keys use.
- **Add Game** offers the room's game list first (`venueGameTypes`), by the room's names; choosing one fills the
  catalog code and stakes. Typing stays as "Other Game". A typed entry that is probably a game already on the board
  or in the game list is named before it is added (`likelySameGame` in `src/lib/commander/waitlistGameMatch.js`),
  with a key to use that game instead. `mergeSuggestions` names interest lists that are probably a running game.

## Not changed

`pages/commander/waitlist/desk.js` is not edited here. Until it passes `venueGameTypes` and `boardColumns` to the
forms, Add Game is the free-typed window it was, and the three Add Game browser tests skip themselves.

## Proof

`tests/unit/waitlistGameMatch.test.js`, `tests/unit/waitlistAddGameModal.test.js`, `tests/e2e/waitlist-merge.spec.ts`.

## Second pass, 2026-12-22: the integrated desk

The spec now drives the integrated desk (table view, rename, split, break feeder, Same Game prompt, Undo Merge,
Merge Games settings): 31 browser tests. Fixed at the root while doing so, dark values unchanged and pinned:

- Light theme: the table view, Split Table, Break Feeder, the Same Game prompt, the Undo bar refusal, the Feeder
  List Order keys and the merge role keys wrote dark-only colours. Their colours are now variables on each
  surface: the approved values in dark, the shared tokens in light. Chosen keys carry one more class so they stay
  cobalt in the light theme.
- Phone: Desk Settings keys (32px close key, 43px Cancel and Save) take the 44px height.
