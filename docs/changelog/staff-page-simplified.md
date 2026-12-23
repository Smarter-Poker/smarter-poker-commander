# Staff page simplified: one toolbar, one key per person, the rest in Settings

2026-12-22. Owner order: "needs to be completely simplified, remove all the
advanced features and put them in the settings of this page, make it super
easy and simple to use with as little buttons as possible".

## What the page shows now

- Toolbar: venue name, `Settings`, `Add Staff`. Nothing else.
- One search field.
- Staff Directory: name, role, and only the states that matter at a glance
  (`You`, `On Shift`, `Inactive`). The heading carries the two live counts
  (`N Active · N On Shift`) that the three metric tiles used to show.
- One key per person: `Edit`. `Set PIN` appears only for an active person
  with no PIN (they cannot sign in), and `Reactivate` only for an inactive
  person.
- The PIN lockout banner is unchanged: it only appears when a lockout exists.

## Where everything else went

Nothing was removed, only moved.

| Was on the page | Now |
| --- | --- |
| Change My PIN | Settings, "My PIN" |
| Active / Inactive / All tabs, role filter chips | Settings, "Who Is Shown". While a filter is on, the page shows one line saying so with `Show Active Staff` to clear it |
| Sync To Dealer Roster | Settings, "Dealer Roster" |
| Test Any Badge Or Player Card, Check Every Badge, Issue Series Dealer Pass | Settings, "Badges, Cards And Dealer Passes" |
| Per-row Link Code, Reprint Badge, Rotate Badge QR, Reset PIN, Deactivate | Edit: Staff QR Code (Reprint, Rotate), Smarter.Poker Account (Get Link Code, linked card), Staff PIN (Change PIN), Active Status |
| PIN Set / Linked / Custom Permissions chips | Edit |
| Active Staff, On Shift Now, Inactive Staff tiles | Directory heading counts; inactive count is on the Settings tab |

The red per-row Deactivate key and its DELETE call are gone from this page:
the Active Status switch in Edit already deactivates through PATCH with the
same dealer-roster and employee-member cascade on the server
(`pages/api/staff/[id].js`). The audit log records it as a staff update with
`is_active: false` instead of a staff removal.

Because that switch is now the only way to deactivate here, it carries the
rule DELETE had: nobody can deactivate their own account. The switch is
disabled on your own row and PATCH refuses it too (it did not before).

Page messages now sit above open dialogs (they were painted under the scrim),
and Edit still offers `Rotate Badge QR` for an active person with no badge
code. `tests/unit/staffPageSimplified.law.test.js` pins all of this.

## Files

- `pages/commander/staff.js`: the page; new `SatinDialog` `staff-page-settings`.
- `src/components/commander/shared/staffRouteRegistry.js`: registers it.
- `src/lib/commander/i18n/staff-es.json`: Spanish for the new wording.
- `tests/e2e/commander-forms.spec.ts`: the PIN hint check opens `Set PIN`.
- `tests/e2e/cobalt-staff-operations.spec.ts`: the 320px bounds check reads
  the Settings key and the directory keys (the metric tiles no longer exist).

## Checks

`npm test` green on the candidate (804 files, 9518 tests, plus the node
suites). Against a local server with the synthetic room: the Employee
Maintenance workflow at 390 and 1440, the 320px bounds check, the PIN hint
check at 390 and 1440, both PIN lockout banner cases and the add/edit staff
member case all pass. Screens were looked at, at 1440 and 390: page,
Settings, Edit, inactive view.
