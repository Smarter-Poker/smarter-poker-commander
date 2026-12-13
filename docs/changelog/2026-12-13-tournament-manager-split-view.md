# Tournament Manager list and details

The approved Option C replaces repeated event cards with a selectable schedule and dedicated details. On narrow screens, selecting a row opens the same details in a dialog. The existing header, venue controls, Director, readiness, scheduling, template and creation flows remain in place.

The Upcoming total includes all scheduled and registration events with future starts. The image buttons separate live events, starts later today and later dates using venue midnight. Completed counts finishes by ended_at within a rolling 30 days. Filters includes records, formats, cancelled events, older history and events awaiting a start after their scheduled time.

The staff-only manager list uses stable ID pagination instead of a 250-event limit. History loads on demand. Other list consumers retain their existing contracts. No schema, clock or payout changes.

Tests cover venue midnight across DST, completion boundaries, scoped pagination, selection, schedule changes and returning from Director.
