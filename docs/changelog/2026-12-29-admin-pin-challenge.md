# Keep admin PIN challenges local to their panel

The System Info staff sweep in run 52492615940 showed an invalid-session
banner. The snapshots endpoint required an admin PIN, and every successful
staff renewal led back to the same independent PIN gate.

The edge gate marks its existing HTTP 401 with X-Commander-Admin-Pin.
Commander-shared #246 recognizes that marker and exact message only on
same-origin admin requests. The original error remains readable by the
snapshot panel. A real staff refusal still triggers renewal and, if that
fails, the session warning. No PIN, role, venue or write checks changed.
