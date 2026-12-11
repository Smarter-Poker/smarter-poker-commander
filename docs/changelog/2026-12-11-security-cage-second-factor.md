# 2026-12-11 Cage money asks for the second factor (security lane X3)

Stacked on #339 (staff second factor for staff and role changes).

## What was wrong
#339 put `guardStaffSecondFactor` on staff and role changes only. The cage
routes that move money never asked, so turning a role's row ON in
`public.staff_second_factor_policy` would still have let that role take a
buy-in, pay a cash-out, void a transaction, issue a marker, record a chip fill
or move a player's chip box on a PIN or password alone. Cashier and dual-rate
sessions, who do most cage work, had no policy row at all.

## What changed
- `src/lib/commander/auth.js`: cashier and dual-rate map to the new
  `commander_cashier` scope; the policy read asks for every Commander scope;
  the role is matched case-insensitively. `guardCageSecondFactor` is the cage
  entry point (same verdict as staff changes).
- The gate runs after the staff session and role checks and before any
  database call in: `/api/cashier` POST and PATCH (`handlePost` /
  `handlePatch`, which also serve `/api/cashier/prepaid` and
  `/api/cashier/membership`), `/api/sessions/:id/buyin`,
  `/api/sessions/:id/checkout`, `/api/cashier/vault-markers` POST,
  `/api/cashier/fills` POST, `/api/cashier/player-boxes` writes and
  `/api/cashier/chip-preorder` POST/PATCH. Reads are not gated.
- Club Arena migration `20261211141644` adds the `commander_cashier` row,
  installed OFF, beside the existing `commander_owner` / `commander_manager`
  rows (also OFF). Nothing changes for anyone until the owner turns a row on,
  which should wait for a Commander enrolment screen.

## Proof
`tests/unit/x3-cage-second-factor.test.js` (11 cases, 10 fail on the #339
base): each cage route calls the gate before its first database call; a
refused buy-in reaches no table and no function; cage staff are governed by
`commander_cashier` and only by it.
