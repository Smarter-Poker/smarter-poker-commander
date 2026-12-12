# No baby blue: the Add Table blue everywhere, and a black table rail (2026-12-11)

## Owner direction

> "why are we using purple instead of black for
> https://commander.smarter.poker/commander/tables and who authorized the use
> of baby blue? use the same color blue that is inside this '+add table'
> button. replace any and all baby blue with that color blue inside the
> '+add table' button globally inside of club commander."

## The blue

The face of the approved Add Table key, sampled: **#2D53D3** (key highlight
top #3B71E5, deep lower face #101D51). `src/lib/commander/sdBlue.js`
(`SD_BLUE`, `SD_TEXT`, `legibleText()`, `isSdBlue()`; shimmed from
`@smarter-poker/commander-shared/lib/commander/sdBlue`). CSS uses
`var(--sd-blue, #2d53d3)` (the `--sd-blue` token is added to `:root` in the
key-face change); JS inline styles and Tailwind arbitrary classes use the
literal `#2D53D3`.

## Legibility rule

- Fills, borders, bars, badges, pills, rings, focus outlines, progress bars,
  chart series, selected states and glows: **#2D53D3** (alpha suffixes and
  `rgba()` alpha kept).
- Text and small icons that were baby blue: **#F2F7FF**, the light text
  colour. #2D53D3 text on the dark staff background fails contrast.
- An accent used both as a fill and as text (status maps, tier colours,
  `accent` props, timer colours): the value is #2D53D3 and every text use of
  it goes through `legibleText()`, which turns only #2D53D3 (any alpha) into
  #F2F7FF and leaves red, silver and venue-saved colours as they are.
- Dark text that sat on a solid cyan fill (`bg-[#22D3EE] text-[#040D18]`,
  `background: '#22D3EE', color: '#040D18'`) is now white on the blue.
- Pale steel inset bevel highlights (`inset 0 1px 0 #a9cdea59` and the like)
  became neutral white at the same alpha, so the bevel stays a highlight.
- Four-colour deck diamonds use the key highlight #3B71E5 (a suit glyph must
  stay blue and readable).

## What counts as baby blue

Hue 180-235 degrees, saturation 50%+, lightness 45-88% (58-88% above hue 218,
so deep royal blues such as #0C55C0 stay), or a strong cyan (hue 180-200,
saturation 70%+, lightness 40%+). Tailwind `sky`/`cyan` 200-600 and `blue`
200-500 utilities. The key colours #2D53D3, #3B71E5, #101D51 are legal.

## Inventory (before, on main 91a7cce)

Scope: `pages/commander/**`, `src/components/commander/**`, `styles/**`,
`vendor/commander-shared/src/components/commander/**`, `tailwind.config.js`,
plus the saved-colour defaults in `src/lib/commander/sdPalette.js`,
`src/lib/commander/floorLabels.js`, `pages/api/game-types.js` and
`pages/api/membership-plans.js`.

- **6,846** baby-blue colour literals (hex, `#RRGGBBAA`, `rgb()`/`rgba()`)
  in **273** files, 105 distinct values, plus **53** Tailwind sky/cyan/blue
  utility classes.
- By value: #22D3EE 2206, #5AA9FF 1667, #86DAFF 1584, #1981EC 961,
  #38BDF8 140, #3B82F6 57, #00D4FF 52, #0EA5C6 8, #67E8F9 7, #3A8FC0 6,
  #93C5FD 6, #9FE2FF 6, then 93 values used five times or fewer.
- By area: pages/commander 4611, src/components 1578, vendor shared
  components 527, styles 108, saved-colour defaults 19, tailwind.config.js 3.
- By role after classification: Tailwind text 2374 -> #F2F7FF, Tailwind
  fill/border/ring 1927 -> #2D53D3, CSS/inline text 905 -> #F2F7FF, CSS/inline
  fill 1045 -> #2D53D3, shared accents 177 -> #2D53D3 with 190 text uses
  wrapped in `legibleText()`, palette utilities 43, inset highlights 12; the
  vendor components the same way (upstream PR below).

The sampled live colours: the Tables live-table header bar was
`linear-gradient(135deg, #5AA9FF 0%, #5AA9FF 100%)` (rendered
rgb(104,158,249)); it is now the Add Table key face
`linear-gradient(180deg, #3B71E5 0%, #2D53D3 45%, #101D51 100%)`, and the idle
header `linear-gradient(180deg, #2D53D3 0%, #101D51 100%)`.

Inline-style and class selectors that gave the Add Table key its cobalt face
(`[style*="background:#1981EC" i]`, `.bg-\[\#1981EC\]`, the ConfirmModal
`#22d3ee` confirm key) now match #2D53D3, so the Add Table key and every key
that was a baby-blue fill keep the key face.

## Saved colours and the swatch picker

`SD_SWATCHES` no longer offers Ice #86DAFF, Cyan #22D3EE, Sky #38BDF8, Light
Blue #5AA9FF, Cobalt #1981EC or Azure #3A8FC0; it offers Key Blue #3B71E5,
Commander Blue #2D53D3 and Deep Key #101D51. Defaults and starter themes
(TV clock themes, desk header, game type and plan fallbacks, seat-state
marks) are #2D53D3. A colour a venue already SAVED in venue settings is the
venue's and renders as saved: `normalizeSdColor` does not rewrite blues.

## The table rail

The rail is painted in `public/images/club-arena-table/ocean-blue-felt-landscape.webp`
(the felt every Commander table view draws: Tables, Table Tablets, tablet,
TV table board, table detail, waitlist seat picker, table assignments). It
was a purple-grey leather (sampled rgb(114,111,136)) with a cyan rail light.
`scripts/design/recolor-club-arena-rail.py` recolours it: pixels outside the
rail light (found by flood fill from the image edge) become near-black leather
(#0b0d10 shadows to a #3a3e46 top-roll highlight, the stitching and grain
kept from the original luminance); the rail light becomes the key blue ramp
(#101D51 -> #2D53D3 -> #3B71E5). Felt pixels are untouched; seat pucks are
CSS and unchanged.

## Exclusions (the guard's allow-list)

- Global header / navigation artwork (`GlobalHeader.jsx`,
  `StandaloneGlobalHeader.jsx`, `headerSceneVariants.js`,
  `CommanderImageHeader.jsx`, `[data-cobalt-global-header]`,
  `approved-global-header`, `.cmd-approved-header*` rules) and masthead
  artwork images.
- The shared key-face materials `--sd-cobalt`, `--sd-control`,
  `--sd-danger-key` and the `--sd-*-depth` bevels (recut in the key-face
  change).
- The World Hub ClubButtons nav rules (`.cmd-clubbuttons`) in the shared
  layout.
- Venue-saved colours (from venue settings; not in source).
- Photographic artwork (dashboard tiles, mastheads) is image content.
- Not screens, so not changed: HTML email bodies and SMS
  (`pages/api/notifications/*`, `schedule/broadcast`, `weeklyOwnerReport`),
  the tournament story image renderer, and the historical one-shot
  `scripts/smarterdesign-palette.mjs`.

## Vendor (law 3.5)

The shared components changed upstream first:
Smarter-Poker/commander-shared PR (same lane), then
`scripts/sync-vendor-from-upstream.sh` brought each file here and recorded
its commit in `vendor/commander-shared/UPSTREAM_SYNC.json`.
`components/commander/shared/CommanderLayout.jsx` is on the divergence
ratchet already; its vendor copy got the same replacements directly.

## Guard

`tests/unit/noBabyBlue.law.test.js` scans every file in the scope above with
the same rule and the documented allow-list, pins the Tables header face, the
`legibleText` helper and the key-face selectors. Upstream,
`tests/sdBlue.test.mjs` pins the helper and scans the shared components.

## Tests updated for the new colour

dealer-push-string-single-path, pageHelp.law, reports-systems-lane-d,
sdColorPickers.law, wave-a-floor-cage-superpowers, wave-c-td-promo-accounting-ai,
wave-e-master-lifecycle.law, wave2-rg-ledger-rep, wave5-settings-admin-auth:
each asserted a literal baby-blue value; each now asserts the Add Table blue
(or the light text colour) in the same place.
