# An audit row is never lost to its actor

Digest item for 2026-12-06: "1 save failed
(games/[id]/must-move-decline:commander_audit_logs.insert x1)". That insert had no
`action_category`, a NOT NULL column. #231 added it ten minutes after the failure
and checks every direct audit insert for one.

The same table refused another row the next morning, unreported because the
helper swallows the error: an export by a PIN staff member put the staff id in
`user_id`, which must be a profile (23503).

- The three export routes no longer fall back to the staff id for `userId`.
- `log_audit_event()` files each id in the column whose table holds it, and keeps
  an id that fits neither in `metadata.unresolved_actor_id`.
- Waitlist joins no longer call `get_next_waitlist_position`, a stub that returns
  1 and takes a uuid venue id. Commander's venue ids are integers, so it was
  refused on every join (55 times that day). The route already computes the
  position from the list, so the position given to players does not change.

Guard: `tests/unit/auditActorAndWaitlistPosition.law.test.js`.
