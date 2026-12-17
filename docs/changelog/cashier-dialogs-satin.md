# Cashier dialogs on the satin primitives (2026-12-17)

Visual change only. No handler, prop, test id, aria-label, heading, button
text, placeholder or request changed.

## What was wrong

The Cashier page was rebuilt on the satin primitives, but the dialogs it opens
were still flat full-screen panels written with ad-hoc Tailwind hex classes:
Add Time, Cash Game Buy-In, Update Membership, Cash-Out / Table Chip Fill /
Table Chip Credit, Find Player, the PIN keypad and Transaction History. They
stretched edge to edge at 1440px, their keys were raw `<button>` elements, and
the Tournament Registration dialog's payment and toggle chips had no padding
of their own (the primitive's layout sits in `:where()`, which Tailwind's
`button { padding: 0 }` reset outranks), so they touched each other at 390px.

## What changed

- New `src/components/commander/cashier/CashierDialogs.module.css`: layout,
  spacing and type for every cashier dialog. It defines no gradient; faces and
  depths come from `cmd-satin-sheet`, `SatinPanel`, `SatinButton`, `SatinChip`,
  `SatinInput` and the `--sd-*` tokens.
- Each legacy dialog is now a satin sheet on a scrim: sticky header with an
  icon seal and a 44px close key, inset panels for the player, totals and
  lists, raised keys for amounts and packages (selected turns cobalt and
  stays raised), a four-column grid of 44px payment chips, sunk fields, and
  one illuminated primary action (garnet for Cash-Out). Phones get a bottom
  sheet, as `SatinDialog` does; 900px and wider gets two columns (choice on
  the left, payment and action on the right) at a 920px sheet.
- Tournament Registration / Seat In Cash Game keeps its `SatinDialog` and
  takes the same sheet, header, panels and chip grids. Wide screens put the
  player and payment on the left and the events on the right.
- PIN keypad: 58px keys, sunk PIN wells that light cobalt, club name on its
  own line.
- Cashier toast: a satin panel with an icon seal per message type and a 44px
  Dismiss key.

## Behaviour that was deliberately kept

- The legacy dialogs keep their own `fixed inset-0 z-50` scrim (keypad and
  success overlay `z-[60]`), scrim-click close and no focus trap. They were
  not moved to `SatinDialog`: it would add its own Escape handler, focus move
  and focus restore beside the page's Escape order in
  `pages/commander/cashier.js`, and its ids live in `staffRouteRegistry.js`.
- Find Player and Transaction History use an opaque scrim (`--sd-ink`)
  because they open over a dialog that stays mounted (Cash-Out, Update
  Membership); the full-screen panel they replace hid it the same way.
- DOM order of every control is unchanged, so Tab order is unchanged.

## One markup addition

Selected quick amounts, time packages, membership plans, payment methods and
table chips now carry `aria-pressed` (the primitives set it). Accessible
names and roles are unchanged.

## Checks

`tests/unit/cashierDialogsSatin.law.test.js` pins: no raw button, field or hex
face in a cashier dialog; the sheet and layer classes; 44px minimums; the
stylesheet takes its faces from the shared tokens.
