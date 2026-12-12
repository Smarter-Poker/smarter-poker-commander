# 2026-12-11 Key faces match the Members / Add Table example

Owner direction: buttons had "this weird fading blue" running through the
whole face instead of the Members example, a solid key with light fading in
at the top and bottom lips only.

## Change
- `--sd-cobalt`, `--sd-control` and `--sd-danger-key` (styles/commander-smarterdesign.css)
  are re-cut from pixel samples of the approved keys: the blue from the Tables
  "Add Table" key, the dark keys from Members "Import CSV". Light strikes the
  top lip and fades into a deep face; a softer light rises above the bottom
  lip. The cyan-to-navy fade (#8bd5ff top to #012063) is gone.
- `--sd-blue: #2d53d3` is the Add Table face colour, for solid fills.
- `--sd-key-light` replaces the generic control overlay that darkened the
  lower face of any author-coloured key.
- The device-materials copy of `--sd-danger-key` is removed so one definition
  applies everywhere.
- Floor Calls' submit and Table Assignments' close key used private gradients;
  both now use the shared faces.

Every button, chip, tab, selected toggle, menu item and dialog key reads these
tokens, so the whole application changes together.

## Verification
- Local production build; all first-load budgets pass.
- Rendered Members, Announcements, Analytics and Tables at 1440 and 390 with a
  fake owner session and compared with the owner's example image.
- `tests/unit/keyFaces.law.test.js` pins lit lips, a deep face and the Add
  Table blue.

## Admin dashboard load race (found by CI on this PR)
`/commander/admin` could show "Failed To Load Venues (200)" over a good
load. When a load was superseded and aborted, reading its body threw, the
`.catch(() => ({}))` swallowed the abort, and the stale load reported the
empty body as a failure. The loader now returns when its signal is aborted
after each body read. `commander-metrics.spec.ts` "clear search icons" went
from 2 failures in 6 local runs to 6 of 6 passing.
