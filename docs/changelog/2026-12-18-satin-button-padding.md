# Satin keys get their padding back

Date: 2026-12-18

## What was seen
Across Commander, keys had their words and icons against their own edges:
"More Tools", "Tools", "Issue Pass", "Offline & Hardware", "Go To Tables &
Floor", the Grace Period chips. Beside long labels, icons shrank to a dot.

## Why
`styles/commander-satin-primitives.css` wrote each size's padding inside
`:where()`, which has no specificity, so that a caller's class could win.
Tailwind's base reset, `button { padding: 0 }`, has the specificity of one
element, so it won too. Every `SatinButton` or `SatinChip` without a padding of
its own rendered with 0px. Nothing failed: the minimum height still applied.

Icons shrank because an icon beside words is a flex item like any other, and
gave up its width before the words wrapped.

## The fix
- Each size now only names its padding (`--cmd-satin-pad`). One rule applies it:
  `button:where(.cmd-satin-btn, .cmd-satin-chip)`. That ties the reset and loads
  after it, so it wins. Any one class or an inline style still beats it.
- Sides: 16px (12px on a phone), small 12px (10px), large 20px (16px), chips
  13.6px (10px). The top and bottom are 3 to 4px: the minimum height already
  spaces a one-line key, so no row changed height, and a wrapped label no
  longer touches the rim.
- Two kinds of key get none, by rule: `variant="card"`, whose content owns its
  spacing, and a key with a fixed width class (`w-11`, `size-8`).
- Rows that the wider keys made wrap or overflow were set to fit: the print
  station, TD operations, staff and calendar keys use `text-xs` like their
  neighbours, the preset weekday row says `px-0.5`, and a text field beside a key
  gives way (`min-w-0`) instead of pushing the key out.
- Four keys fixed by an inline width say `padding: 0`. Keys in tight four and
  five column grids say `px-1.5`. The two tender bin keys say `px-0`.
- An icon directly inside a key no longer shrinks.
- Clock preset, tournament action and announcement expiry keys set 2 to 4px of
  their own in page styles; they now set 6 to 8px.
- The dealer screen's header keys wrap on a phone instead of pushing the page
  sideways.

## Not changed
The same reset also overrides the primitive's font size, weight, line height
and colour, so a small key without a text class shows 16px words. That changes
how every key reads and is a separate decision.

## Guards
- `tests/unit/satinButtonPadding.law.test.js`: the applying rule ties the reset,
  loses to one class, loads after it, every size has real sides, and a key with
  an inline pixel width states its padding. Four of its six checks fail on the old code.
- `tests/e2e/staff-accessibility.spec.ts`: on every staff route at 1440px, no
  satin key with words has under 6px at its sides, apart from a short list with
  reasons in `staffDeviceFixtures.ts`. It reuses pages that spec already opens.
