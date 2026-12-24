# A visit left open for days no longer blocks the visits after it

2026-12-24. Seen on production at 03:50 UTC, in the floor sandbox, minutes after visits became able to close.

**Why.** `commander_player_stats.avg_session_hours` and `longest_session_hours` were `numeric(4,2)`: 99.99 at most. Until
2026-12-24 no linked visit could close, so some have been open for days. Once a player had such a visit on record, every
later close for that player was refused with "numeric field overflow".

**Fix.** `supabase/migrations/20261224054006_commander_long_visit_can_close.sql` gives both columns the size `total_hours`
already has. No value changes.

**Test.** `scripts/ci/test-player-visit-close.sh`: a 273 hour visit is refused before the migration and closes after it, and
so does the player's next visit.
