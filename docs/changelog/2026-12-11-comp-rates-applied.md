# 2026-12-11 Comp rates applied (lane comp-rates-applied)

## What was wrong

The Comps page Rates tab saved earn rules in `commander_comp_rates`, but nothing
read them when comps were earned. `commander_txn_award_comp` (definition read
from the catalog today) only writes the ledger row under an idempotency key and
moves balances; it knows nothing about rates. Every automatic award paid
`minutes / 60 x commander_venue_settings.auto_comp_rate` ("Auto Rake-Back
Rate"). The help said the multipliers were saved but not applied.

Three routes award seat-time comps automatically, not one:

- `pages/api/time-billing/sessions/[id]/stop.js` (key `auto-comp:<session>`)
- `pages/api/dealer/sessions/[id]/end.js` (key `auto_hourly:<session>`)
- `pages/api/dealer/player-unseat.js` (key `auto_hourly:<session>`)

Each claims the active-to-ended transition before paying, so only one of them
ever pays for a session. All three now use the same rule.

## The rule (src/lib/commander/compRateRules.js)

**Hourly rates.** For a finished session, pick the single best active hourly
rate of the session's room. A rate fits when:

- its Game Types list is empty or holds the table's game (case-insensitive,
  punctuation ignored, so "NLH" = "nlh");
- its Min Stakes is empty or the table's stakes are at or above it. Stakes
  are read as "small/big" ("$2/$5", "1/2 Test" and "100/200 (200a)" all
  read); the big blind decides, then the small blind. A rate with Min Stakes
  never fits a table whose stakes cannot be read;
- its Minimum Session Hours is empty or the session lasted that long.

Tie-break, most specific first: highest Min Stakes; a rate naming games over
an every-game rate; highest Minimum Session Hours; Default For Type; oldest
`created_at`; lowest id. The result does not depend on read order.

Earned = hours / per_unit x comp_value x one multiplier, rounded to cents.
`per_unit` is not on the form (the API stores 1); it is honoured as "comp
value per N hours". Hours are the same minutes each route already paid on:
billable minutes (paused time excluded) at the cage, elapsed minutes on the
dealer tablet.

The game and stakes are the table's (`commander_tables.game_type`,
`stakes`, by venue and table number), falling back to the table's current
game (`commander_games`) for whichever is blank. They are read when the
session ends; a table changed mid-session earns at its game at the end.

**No hourly rate fits:** the Auto Rake-Back Rate pays exactly as before, with
the same reason text and key. The rate award and the rake-back award use the
route's one existing idempotency key, so a session can never be paid both,
and a retried or raced stop replays instead of paying again.

**Per Session rates.** The form quotes them "$X/session", so they pay a flat
comp value x one multiplier once per finished session that fits (same
matching, including Minimum Session Hours), as a separate ledger row keyed
`rate-session:<session>`, beside whichever hourly award the session earned.
Decision: a room that set up both an hourly and a per-session rate meant both.
Room members only (the profile-only branch of the cage stop route is not
given a session rate).

**Multipliers do not stack.** The form says nothing about combining them,
so the single largest applicable one is used:

- Weekday or Weekend, by the venue-local calendar day the session started
  (venue zone from `poker_venues`, DST-safe; Saturday and Sunday are the
  weekend; business-day rollover hour is not used, a session starting at
  1 AM Saturday is a Saturday session);
- VIP, when the member's `membership_tier` is `vip` (shown as "Legacy VIP
  Access"). Yearly members are not VIP for this purpose, although the
  Members quick filter groups them together; paying a 2x or 3x multiplier to
  every yearly member was too large a change to make by inference. The tier
  is read from `commander_members`, falling back to the session's snapshot.
- Happy Hour is NOT applied. The only place a room could store happy hour
  times is a `happy_hour` promotion's `start_time`/`end_time`, but the
  promotion editor has no time fields and production has no happy hour
  promotion with times (catalog count today). The help says so.

A multiplier that is missing, zero, negative or not a number counts as 1. A
rate with a negative or non-numeric comp value never fits. A fitting rate
with comp value 0 pays nothing (the room's explicit choice) and rake-back is
not paid for that session.

**Rates that cannot be read** (database error) pay nothing automatically for
that session, the same as when the Auto Rake-Back Rate itself cannot be read
today; paying rake-back instead could pay the wrong amount under a key that
cannot be paid again. The error is logged by the route.

**Reason text** on the ledger row, shown in the Comp Log and on the member's
comp history: `Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00 × 1.5 Weekend`
(multiplier omitted when 1). The ledger `notes` carries `rate:<rate id>`.
Type and category stay `auto_hourly`, so reports, close day, voids and the
EOD digest count these awards exactly as before.

## Tournament rates: not wired

`tournamentRateComp()` is the rule for one entry ("$X/entry": fits when Game
Types is empty or names the event's game or "tournament"; same tie-break and
multipliers), with tests. No route calls it. Reasons:

- No tournament route awards comps today, so there is no existing idempotent
  hook to extend.
- Registration (`pages/api/tournaments/[id]/register.js`) is the natural
  point, but unregistration cancels and refunds an entry; a comp paid at
  registration would need a matching reversal there, and alternates and
  re-entries need a decision on whether each entry earns.
- An entry is linked to a room member only through `metadata.member_id`
  when the cage picked a card; most entries are platform players or walk-ins.

What remains: call `tournamentRateComp` at registration for entries with
`metadata.member_id`, key `rate-tournament:<entry id>`, and void it with the
same key family in the cancel path. The Rates tab marks tournament rates
"Not In Use" and says to award them with Issue Comp.

## Rates tab and help

Each rate now shows "In Use For: NLH, PLO At 2/5 And Up" (or "Not In Use"),
names the rate that always wins over it when two rates fit the same tables
(production venue 1996 has every hourly rate twice), and a one-line example
("3 Hr On A Weekday Earns $6.00, On A Weekend $9.00, Up To 2x For VIP").
Game codes display in capitals. The Auto Rake-Back card says it is paid when
no hourly rate fits. The "?" help explains the rule and removes the "not
applied" line.

## Who is affected (production, catalog counts 2026-12-11)

- Venue 1996: 6 active hourly rates (three identical pairs: 1/2 NLH $1,
  2/5 NLH/PLO $2, 5/10 NLH/PLO/Mixed $4; weekend 1.5x-2x, VIP 2x-3x) and 2
  tournament rates; Auto Rake-Back $1.50/hr. NLH 1/2+ tables now earn $1/hr
  weekdays and $1.50/hr weekends (rake-back was $1.50/hr every day); 2/5 and
  5/10 tables earn more. Stud and other unlisted games keep rake-back.
- Venue 3708: 1 active hourly rate (NLH/PLO 2/5 and up, $2/hr, no
  multipliers); Auto Rake-Back $1/hr. NLH/PLO tables at 2/5 or higher now earn
  $2/hr; everything else keeps $1/hr.
- 5 rates (3 hourly, 1 session, 1 tournament) have no venue and apply to no
  room.
- No room has an active Per Session rate, no member has tier `vip`, and no
  room has happy hour times, so none of those changes moves money today.
- Every other room has no rates and keeps exactly today's award.
- Last 30 days: ended member sessions occurred at venues 3706 (2) and 3708 (2).

Found, not changed (not this lane): the API accepts rate types `tier` and
`bonus`, but the table's CHECK allows only hourly, buyin, session,
tournament, manual, so saving a VIP Tier or Bonus rate from the form fails.

## Tests

- `tests/unit/compRateRules.test.js`: stakes parsing, matching, tie-break
  (read order independent), weekday/weekend by venue-local day incl. both DST
  transitions and a Los Angeles venue, non-stacking multipliers, VIP tier,
  per_unit, no match, zero/negative guards, session and tournament rules,
  Rates tab wording.
- `tests/unit/compRatesApplied.route.test.js`: the real stop and dealer end
  handlers with real auth.js on the in-memory database: no-rate room pays the
  old amount with the old reason and key; rate award amount, reason and
  notes; Wednesday vs Saturday; VIP at 5/10; unmatched game falls back to
  rake-back; one row per session after a retried and a raced stop; session
  rate row; unreadable rates pay nothing; dealer end same rule and its old
  reason with no rates.
- Screenshots of the Rates tab at 1440 px and 390 px with fixture rates.

## Coordinator ruling: the Auto Rake-Back Rate is the floor
As first built, a room whose saved rate was below its rake-back would have
paid players less than before: in room 1996, NLH 1/2 on weekdays would have
dropped from $1.50/hr (rake-back) to $1.00/hr (rate). A comp change should not
quietly cut what players earn, so a session now earns the HIGHER of the
matching hourly rate and the room's Auto Rake-Back Rate (`chooseSeatAward` in
`src/lib/commander/compRateEarning.js`, used by all three routes). A tie pays
the rate so its reason text shows.

Also changed from the first version: when the comp rates cannot be read, the
rake-back pays exactly as before (it previously paid nothing for that
session). Per Session rates still need the rates to be readable.

Effect in production by the counts above: room 1996, NLH 1/2 keeps $1.50/hr
on weekdays and earns the rate ($1.00 x 1.5 = $1.50) on weekends, so no
change there; 2/5 and 5/10 earn more where the rate is higher. Room 3708: the
$2/hr rate tables earn $2/hr, everything else keeps $1/hr. No player earns
less than before in any room.

Also fixed: the Rates form offered "VIP Tier" and "Bonus" rate types, which
the database does not accept, so saving them always failed. They are removed
from the form; a stored rate of an unlisted type shows its own type name
instead of "Hourly".
