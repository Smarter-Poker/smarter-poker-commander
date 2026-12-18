# Cashier buttons with no padding

Date: 2026-12-18

## What was seen
"Daily Cage Drawer" had its dollar sign against the left edge, and the
"S740 Ready" pill had its dot on the border. History, Print Card, Switch Player,
the void dialog's keys and the Tournament Cash Out keys had the same fault.

## Why
`styles/commander-satin-primitives.css` declares the button's padding inside
`:where()`, which has no specificity, so a caller's utility can win. Tailwind's
base reset (`button { padding: 0 }`) also wins. A `SatinButton` that sets no
padding of its own therefore renders with 0px (measured in Chrome: every size).
Nothing failed, because the button still had its minimum height.

## The fix
The 17 affected buttons in the Cashier files and the scanner pill state their
padding, at the values the primitive intends for their size.

## Not changed
About 1,100 other SatinButton tags across Commander set no padding utility.
Some get it from a page stylesheet, and some pages were laid out around the zero.
Correcting the primitive would move all of them at once, so it needs its own
change with a visual pass per screen.

## Guards
- `tests/unit/cashierButtonPadding.law.test.js`: a cashier SatinButton must
  state a padding, a fixed size or a class from the cashier's own sheets.
- `tests/e2e/cobalt-cashier.spec.ts`: reads the computed padding of every visible
  button, at rest and with a player selected.
