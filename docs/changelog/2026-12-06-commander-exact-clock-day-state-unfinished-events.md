# Exact tournament clock, "Day Not Opened", unfinished events, cage roles

- **Exact clock.** A level advance always arrives a few seconds late, and those
  seconds were added to every level. The next level now starts when the old
  one was due to end (`nextLevelStartTime`). An early manual advance, a paused
  clock, or an advance more than five minutes late starts the level now; the
  last case means nobody was following the clock, and levels are not skipped
  silently.
- **Day Not Opened.** The dashboard said "Room Closed" with tables running,
  because opening a game does not open the business day. That state now reads
  "Day Not Opened" (`roomDayStatus`).
- **Unfinished events.** A tournament nobody finished stays "running" forever.
  The Tournaments screen now lists live events with no clock activity for
  twelve hours and links to each (`findUnfinishedTournaments`).
- **Cage routes by role.** Chip fills, receipts and session totals: cage roles
  and floor. Player boxes, compliance records and the vault: cage roles only.
