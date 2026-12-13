# Player removal retains the selected occupant

A delayed coordinate-only dealer removal could discover a newly seated player and release or bill that replacement. Untimed removals now carry the selected raw member/name/seated-at snapshot; the API checks that identity and the existing atomic seat transaction retains its final comparison. Coordinate requests never discover a time-billing session, and an absent explicit session never falls back to a chair. Timed callers use the original durable session ID.

Dealer single/bulk removal, table tablets, display seat actions and scanner quick actions preserve this contract. Queued old coordinate-only requests and ambiguous legacy untimed rows without an occupancy timestamp refuse safely with a visible refresh error; no generation is manufactured. Existing staff/venue guards, billing-winner refunds, comps and notification ownership remain in place. No schema migration is required.

Regression coverage exercises the real API for delayed untimed/timed replacement requests, same-player reseating, sub-millisecond changes, missing identity and absent explicit sessions, plus raw seat-only DTO identity and the existing financial/authenticated synthetic-seat flow.

The same original timestamped occupant produces an opaque server-only SHA-256 vacancy key. Lost-response recovery reads only that same currently empty chair and matching room/table/seat receipt; a refill or later vacancy refuses recovery. Raw occupancy snapshots are staff-only and stripped from both public and paired-device DTOs. The floor drawer and isolated sandbox workflow also capture the selected occupant before removal; an empty sandbox chair is skipped only after an authoritative read.
