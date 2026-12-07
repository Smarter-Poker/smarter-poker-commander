# Players only see live play that is live (2026-12-07)

Found in the full verification sweep:

- The main site's "Live Games Now" list (from `/api/games/live`) showed a hidden
  internal test room's game to the public. It now lists listed rooms only
  (`poker_venues.is_active`), and only games opened in the last day.
- A real room's public waiting list (`/api/waitlist/venue/[venueId]`) showed 19
  names from February 28 as waiting now, because that room never closed the day.
  Players now see only the last day's names, and a hidden room has no public
  list at all. Staff screens are unchanged and
  the room's records are untouched.

The main site's own venue page and Poker Near Me got the same rule in
Smarter-Poker-World-Hub ("Live floor never shows stale seats or waitlist names").
