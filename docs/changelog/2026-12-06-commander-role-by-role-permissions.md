# Role-by-role permissions review

Checked what each staff role can reach, on the screen and at the data route.

## Data that was open to every staff session

Reports, Analytics and the Activity Log are owner/manager screens, but their
routes answered any signed-in staff session (a dealer tablet's session could
read revenue by asking directly). Now manager-only at the route:
`analytics/multi-venue-rollup`, `analytics/players`, `analytics/room-intelligence`,
`reports/table-utilization`, `reports/revenue`, `reports/waitlist-metrics`,
`reports/staff-sla`, `reports/summary`, `reports/daily`,
`reports/regulatory-audit-pack`, `reports/close-day-toke-summary`, and reading
`activity` (any staff may still write to it).

- Anomaly Radar: supervisors and up (owner, manager, admin, dual-rate, floor).
- Cashier: only cage roles (owner, manager, admin, dual-rate, cashier) may
  record or void a transaction; the PIN-approving person is who is checked.
  Dealer, brush and security sessions can no longer read cage records.

## Screens that wrongly asked floor staff for a manager PIN

- Tournament Director (`/commander/td/...`) and a single table
  (`/commander/table/...`) were missing from the floor and dual-rate lists, so
  opening a tournament or table from their own lists hit "Access Restricted".
  Fixed upstream (commander-shared #107) and synced.
- Table Assignments is on the floor and dual-rate menus but its route was
  manager-only and returned 403. It now answers supervisors and up.

`src/lib/commander/roleGuard.js` holds the role lists;
`tests/unit/managerOnlyDataRoutes.law.test.js` pins all of the above.
