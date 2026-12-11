# Satin primitives, flat-button ratchet and the staff route registry (2026-12-11)

## Why

The Members satin depth (#347, #356) reached Commander pages through broad
CSS painted over them. A page that authored its own flat Tailwind `bg-*`
button, an inline `background:` or its own popup only had depth if a selector
happened to match it, and the owner kept finding the ones that did not. The
staff census iterated `PAGE_HEADERS`, so a page without a header entry was
also never visited, and nothing said so.

## What changed

- `src/components/commander/shared/Satin.jsx` with
  `styles/commander-satin-primitives.css` (loaded in `pages/_app.js`):
  `SatinButton` (primary, secondary, danger, ghost, card; sizes; `pressed`
  toggles; disabled), `SatinChip` (selected, danger tone), `SatinPanel`
  (raised, inset, row) and `SatinDialog` (scrim plus a satin sheet that owns
  `role="dialog"`, with a registered `id`). They use the Members variables
  (`--sd-control`, `--sd-cobalt`, `--sd-navy`, `--sd-key-depth`,
  `--sd-panel-depth`, `--sd-row-depth`), so the raised upper highlight, the
  lower cast shadow and a visible focus ring come by construction, inside or
  outside the staff workspace and in portals. Layout stays with the caller
  (`:where()`); the material does not.
- `ConfirmModal` is now a real local override of the vendored twin: same
  contract and behaviour (both call styles, settle-on-replace, 10 s
  auto-cancel, Escape, resolve false on unmount), its sheet
  (`ConfirmSheet.jsx`, loaded when a confirmation opens) built on
  `SatinDialog` + `SatinButton`. The vendored file is untouched.
- `PageHelpDialogBody` and `LoadError` use `SatinButton`.
- Pages migrated to the primitives (zero raw flat buttons left): Members,
  Tables, Floor Map, Tournament Manager; Waitlist Desk down to the one
  room-themed must-move key. Dashboard tools already had none.
- `scripts/scan-flat-buttons.mjs` + `scripts/ci/flat-button-ratchet.json` +
  `tests/unit/satinFlatButtonRatchet.law.test.js` (blocking via `npm test`):
  a `<button>` under `pages/commander/**` that paints its own face (`bg-*`
  class or inline background) without a satin class fails CI above its file's
  baseline. The baseline may only shrink: a migrated file must be lowered or
  delisted in the same change. 1253 remaining in 102 files (including eight added on main by #366 and #393 before the ratchet landed) on this date
  (1285 in 106 before this change). Styles held in variables are not
  resolved (known limit).
- `src/components/commander/shared/staffRouteRegistry.js` +
  `tests/unit/staffRouteRegistry.law.test.js`: every page file under
  `pages/commander/**` is registered as census-covered (header or headless)
  or excluded with a reason; every raw `role="dialog"` / `<dialog>` popup
  file is listed with its exact count (may only shrink) and every
  `SatinDialog` id is registered. `tests/e2e/staff-headers.spec.ts` now
  iterates `CENSUS_ROUTES` and requires all of them (86): the registry found
  `/commander/table/[id]`, a CommanderLayout staff page the census never
  visited, which it now visits with a real table id.

## Checks

`npm test`, `npm run build`, `node scripts/check-first-load-budget.mjs`
(Tables stays at 208.0 kB, unchanged from main, because the confirmation
sheet loads on demand), `eslint.undef.config.mjs`, and the staff census in
fake-session mode against a local build for the migrated pages.
