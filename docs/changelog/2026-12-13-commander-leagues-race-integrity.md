# 2026-12-13 — Poker Leagues: race integrity and edge cases

- Self-excluded and banned players come off the league board (no rank, no
  qualifying spot, no Final seat, no prize), read through the existing
  self-exclusion guard. If that check does not answer, Final seating and
  season payouts are held (fail closed).
- Moving a player to another division league, with or without their points.
- Final standings review: the manager publishes the final standings, players
  get a review window (default 48 hours, `dispute_window_hours`), and the cage
  can pay only after the window ends with every question answered. Payouts
  follow the published order, not the live board.
- Player questions: `/api/commander/leagues/[id]/dispute` lets a signed-in
  player flag points that look wrong; the director answers in the new
  Integrity tab. Both sides are in the league audit trail.
- Cut-line ties: the board says which tiebreaker decided a tie on the bubble,
  or that the director must decide.
- Cancelled weeks shrink the events left, so clinching math stays right.
- Championship no-shows: the seat goes to the next eligible player below the
  cut, at their earned stack, with an audit record.
- Undo a duplicate-player merge (merges now record what they moved).
- Soft-play and collusion signals for the director: repeat chops between the
  same pair, one player always finishing just behind another, and repeat
  knockouts between the same two players.
- Older leagues re-score once so their rows get event dates, knockouts and
  entries (movement arrows, streaks and awards then work for them too).

Tests: `tests/unit/leaguesIntegrity.test.js`.
