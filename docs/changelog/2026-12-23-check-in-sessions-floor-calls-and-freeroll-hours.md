# Check-in, player visits, floor calls, overtime and Free Roll hours

Each entry: what broke, why, the fix, and the test that now fails if it returns.

## "I'm Here" and texting HERE were refused for web and app sign-ups

**Why.** Both routes changed `signup_method` to `checked_in`, a value
`commander_waitlist_signup_method_check` does not admit, so the database refused
the whole write. Each route had its own copy of the rule.
**Fix.** `src/lib/commander/waitlistArrival.js` is the one place an arrival is
written. `checked_in_at` says the player is here; how they joined never changes.
Readers of `checked_in` read `checked_in_at`. The status page offers GPS
check-in only when the room has coordinates, and otherwise sends the player to
the front desk.
**Also found there.** Texting 15 answered "Extended" and left the hold where it
was. A number stored as 512-555-0100 (26 of 43 on file) never matched a text.
No-shows are stored as `passed`, which the reliability score did not count.
**Test.** `tests/unit/waitlistArrival.test.js`, on a database double that
enforces the live CHECK values (`tests/unit/helpers/enforceChecks.js`).

## Player visits opened on a waitlist join and never closed

**Why.** Joining a list opened a `commander_player_sessions` row and only the
desk's Checkout closed one. Checkout itself could not work for a linked player:
the trigger `session_comps_trigger` calls `calculate_session_comps`, which does
not exist, so the database refused every close (46 rows, none closed).
**Fix.** Joining opens nothing. `src/lib/commander/playerSessionClose.js` ends the
visit when the player holds no seat left in the room: tablet unseat, dealer end,
floor pick-up, must-move cash-out, table break, time stop, and Close Day. A move
keeps it. Undoing a force close, and a called player arriving at the table, start
one. Migration `20261223053000_commander_player_visit_can_close.sql` removes the
broken trigger and counts a finished visit once instead of on every later edit.
**Test.** `tests/unit/playerVisitLifecycle.test.js`,
`scripts/ci/test-player-visit-close.sh` (real PostgreSQL).

## Any staff role could close or reopen any floor call

**Why.** `PATCH /floor/requests` changed the same rows as `PUT /floor-calls` with
none of its rules.
**Fix.** Both call `src/lib/commander/floorCallTransition.js`: dispatch role, the
operator who claimed the call, allowed moves, and a write that lands only on the
row it read.
**Test.** `tests/unit/floorCallTransition.test.js` runs both routes through the
same cases, and fails if either writes the row itself.

## Weekly overtime forgot the days before the chosen dates

**Why.** The 40 hours were added up only from shifts inside the range.
**Fix.** The read starts on the Sunday of the first week. Earlier shifts fill the
40 hours and are not listed; overtime is charged to the shift that passed 40.
**Test.** `tests/unit/timeClockWeeklyOvertime.test.js`.

## Tablet actions left no audit row

**Why.** Seat change, house rules and table concierge wrote `actor_type: 'device'`,
which the CHECK refuses, and the law test could not read an optional chain.
**Fix.** `system`, with `metadata.access = 'device'`; the audit drawer still says
Table Tablet.
**Test.** `tests/unit/checkConstraintValues.law.test.js` reads every actor value
in the routes and libraries, inline or through a variable.

## Free Roll hours

**Why.** Off-peak hours were read in UTC in two places, and one ignored the hours
the room typed. A window nobody had played in yet fell back to month-to-date
hours and qualified players. Players with nothing left in the window stayed
qualified. Session reads could stop at one database page, or skip rows between
pages that had no order.
**Fix.** `src/lib/commander/freerollOffPeak.js` reads the schedule on the venue's
clock for the engine, the seat display and the badges, including several windows
joined by "&". The running stats stand in only when there is no window. Listed
players the read no longer finds are worked out again at zero; staff-added,
redeemed and carried-over rows stay. All reads page on a unique key.
**Test.** `tests/unit/freerollSyncWindow.test.js`. Tests that pinned UTC now pin
the room's time.

## Tablets

**Why.** Away timers were stored by seat number, so the next player inherited one.
A verify refused because the player had been moved asked staff to pair the tablet.
**Fix.** A timer records whose sitting it is (`src/lib/commander/seatAwayTimer.js`).
A wrong-table answer is shown and the table reloads.
**Test.** `tests/unit/seatAwayTimer.test.js`,
`tests/unit/tablet-player-action-entry.test.js`.

## Found while reading the routes the audit had not covered

- Launching a league finale stored the game (NLH) as the tournament type, which
  the database refuses, and queued vouchers under a job type that does not exist.
- League dues paid from comps that stopped part way refunded the balance and kept
  the ledger entry, so every retry failed. The retry now finishes the payment.
- A table change sent the request's member id as the player's account id, so a
  player without a linked account could not be moved.

**Test.** `tests/unit/leagueFinaleAndCompDues.test.js`,
`tests/unit/tableChangeIdentity.test.js`.

## Held until the database change is approved

The migration `commander_player_visit_can_close` (it removes a trigger that calls a function that does not exist) is not in this release. Until it is installed the database refuses to close a linked player's visit, exactly as it did before; the app logs it and carries on. Joining a waitlist no longer opens a visit.
