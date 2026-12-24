# Late buy-ins at the cage, the break alert, and carried freeroll hours

2026-12-24. The three faults the 2026-12-23 audit left open, and a larger one found behind the first.

## 1. Every late buy-in was refused, not only those in a paused event

**Why.** `commander_tournaments.late_reg_open` defaulted to `false`. The cage, the online sign-up and the database
conversion read `false` as "closed by hand", but no route or screen ever set it: all 328 events held the default. The one
thing that set it to true was the automated test week, so the tests passed. Each route also kept its own list of open
statuses: the cage refused `paused`, the online route took it only with the flag on, the kiosk hid it.

**Fix.** Late registration follows the playing level. Blank means that; `false` still closes an event early.
`src/lib/commander/registrationWindow.js` holds the rule for the cage, the online route, the kiosk, the clock, the floor
view and the public feed. Migration `commander_late_registration_follows_the_level` drops the default, blanks the untouched
rows and lets the conversion take a paused event. A buy-in on a night already bagged gets no chair. An entry can no longer
be unregistered through the register route while its event is paused.

**Tests.** `registrationWindow.test.js` (also fails if a route judges the flag itself), `scripts/ci/test-prereg-buyin-legs.sh`.

## 2. The two-minute break alert was never sent

**Why.** Two halves were missing. The phone clock looked for a push subscription and never made one, and nothing sent to
the phones that had registered. Turning alerts off told the server nothing.

**Fix.** `breakEndingPush.js` sends from any clock read in the last two minutes of a break, a pause with a resume time or a
break level. Each phone is claimed in the database first, so many screens make one alert. A fault in it cannot stop the
clock. The phone page makes the subscription, says when it may be closed, and takes itself off.

**Tests.** `breakEndingPush.test.js`, `writesReachTheDatabase.test.js`.

## 3. Hours carried into the next freeroll were lost

**Why.** They were written into `hours_logged`, which each sync replaces with the hours played.

**Fix.** Migration `commander_freeroll_rollover_hours` adds `rollover_hours`; the sync adds it, and leaves it out of the
progressive pool, which it grew in the last event. The two copies of the rollover code are now one (`buildRolloverRows`).

**Test.** `freerollSyncWindow.test.js` (two syncs, same hours, same pool).
