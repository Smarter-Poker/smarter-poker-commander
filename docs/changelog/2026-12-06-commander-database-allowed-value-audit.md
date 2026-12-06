# 2026-12-06 Database allowed-value audit (Wave X)

## What was checked
Every table, column, RPC and literal value the Commander code reads or writes,
compared against the live production database (project kuklfnapbkmacvwxktbh).

- Tables: 2 referenced tables do not exist (`commander_cashier_transactions`,
  `commander_staff_time_entries`). Both are optional secondary reads with a
  working primary source; left in place.
- Columns: 0 missing (already enforced by commanderSchema.law.test.js).
- RPCs: 0 missing.
- Allowed values (CHECK constraints): 12 defects across 22 write sites. Not
  previously enforced by anything.

## Defects fixed (database rejected the write; failure was silent or a 500)
| Where | Wrote | Now writes |
| --- | --- | --- |
| Close Day, end seat-time sessions (2 paths) | `completed` | `ended` |
| Close Day, clear waitlist | `cancelled` | `removed` |
| Time-billing Stop | `completed` | `ended` |
| Seat on one list clears the player's other lists | `cancelled` | `removed` |
| SMS reply LEAVE / CANCEL | `cancelled` | `removed` |
| Twilio inbound LEAVE | `cancelled` | `removed` |
| Session checkout frees seats | `available` | `empty` |
| Kiosk tournament sign-up (failed every time) | registration_method `kiosk` | `walk_in` + metadata.registration_channel `kiosk` |
| Staff auto-member record | membership_tier `staff` | `standard`, member_type `employee` |
| Promotions auto-expiry | `expired` | `completed` (UI counts both) |
| Marketplace dealer/equipment notifications | 2 unknown types | `custom` + metadata.kind |
| 9 audit writers (cage fills, vault markers, self-exclusion, coalition alerts, shift handover, dealer fairness, loyalty sync, concierge, win-back) | categories outside the CHECK; win-back status `queued` | `normalizeAuditCategory()` + metadata.category_detail; status `success` + metadata.delivery_status |

## Root cause
The schema law covered column names but not values. Writers were added in
later waves with natural-sounding status words, and because audit/cleanup
writes are deliberately non-blocking, the rejection never surfaced.

## Permanent hardening
- `scripts/ci/commander-check-constraints.json`: snapshot of the live CHECK
  allowed-value lists.
- `tests/unit/checkConstraintValues.law.test.js`: fails CI on any literal
  insert/update/upsert value outside the snapshot (verified: flags all 23
  original violations on the pre-fix tree, 0 false positives).
- `src/lib/commander/auditCategory.js`: single mapping for audit categories.

## Not done here (needs owner go-ahead; blocked by session safety guard)
- Install `20261202_commander_dedicated_ledgers.sql` and
  `20261202_commander_hot_query_indexes.sql` in production. Verified safe: no
  venue has fallback history to hide. Code keeps working on the fallback.
- Add VAPID keys to the Commander Vercel project (push stays off until then).
