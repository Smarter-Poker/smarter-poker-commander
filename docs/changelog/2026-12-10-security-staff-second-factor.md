# 2026-12-10: Staff Changes Ask For The Second Factor When The Policy Row Says So (lane W3-B)

Companion PRs: Club Arena (policy table `public.staff_second_factor_policy`,
append-only audit tables) and World Hub, branch `claude/security-staff-mfa-audit-2026-12-10`.

## Inventory

- Roles: owner, manager, admin (manager-level), floor, cashier, dealer, brush.
- Money: cage and cashier routes (`/api/cashier*`, fills, vault markers,
  prepaid, chip pre-orders) run on a signed staff session; staff changes
  (`POST /api/staff`, `PATCH`/`DELETE /api/staff/[id]`, PIN resets included)
  need a manager session; the owner's own staff PIN needs the Commander Admin
  PIN step-up (`owner-staff-pin`), and every `/api/admin` route needs it too.
- Audit: staff add/update/remove and PIN changes write `commander_audit_logs`
  (never the PIN itself). Club Arena migration 20261211030041 makes that table,
  `commander_activity_log` and `commander_home_audit_log` append-only (the last
  one granted UPDATE and DELETE to every signed-in browser until now).

## Change

`src/lib/commander/auth.js` (law 3.6, the one auth authority) gains
`staffSecondFactorVerdict` / `guardStaffSecondFactor`. Owner maps to the
`commander_owner` row, manager and admin to `commander_manager`; other roles are
never asked. When the row is ON, the platform sign-in on the request must be the
staff row's linked account and its verified JWT must carry `aal = 'aal2'`; a
PIN-only session is refused with `requiresEnrollment`. A policy that cannot be
read is 503; a table not installed yet reads as OFF. The staff session format is
unchanged (law 3.3). Wired into `POST /api/staff`, `PATCH` and `DELETE
/api/staff/[id]`.

## Decision

Both Commander rows are installed OFF: no venue owner or manager can reach aal2
(there is no TOTP enrolment anywhere yet), and the World Hub text-code proof
cookie is not readable here (host-only on smarter.poker, and its signing secret
is not in this project). Turning a row ON is one UPDATE once enrolment exists.

## Left

- Cage money routes are not gated by this yet (they are run by cashier roles on
  shared devices with PIN sessions); add `guardStaffSecondFactor` to their
  owner/manager writes when the rows are turned on.

## Tests

`tests/unit/staffSecondFactor.test.js` (new, 8 cases); the two route tests that
mock `auth` gained the guard.
