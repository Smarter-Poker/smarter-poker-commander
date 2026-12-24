# The league final seats everyone or nobody, and adopts registrations

Date: 2026-12-18. Ships with the install of
`supabase/migrations/20261218160712_commander_seeding_adopts_live_entry.sql`.

## What was wrong
- `seed_championship` inserted one entry per qualifier without looking for the
  qualifier's own registration: two seats for one person.
- It inserted 200 rows at a time. A failure part way left a half seated final,
  and the "Qualifiers Are Already Seated" check then refused every retry.
- That check was a read before the write, so two directors could both pass it.
- The event was marked as the league's final in a separate write after the
  seating; if it failed, the no-show swap refused the event for good.
- The no-show swap cancelled the seat and then inserted the alternate: a failed
  insert lost the seat with nobody in it.
- Adoption matched a qualifier with an account by account only, so a player who
  registered by member card before the card was linked was seated twice.

## The fix
`commander_seat_league_qualifiers` does all of it in one transaction, locked on
the event row, through `commander_adopt_live_entry` (account first, else member
card). `seatLeagueQualifiers` in `pages/api/leagues/[id]/season.js` is its only
caller; a taken seat answers `SEAT_OCCUPIED` and nobody is seated.

## Guards
- `scripts/ci/test-seeding-adopts-live-entry.sh` (real PostgreSQL): all or
  nothing, double press, no-show swap, card-only registration, grants.
- `tests/unit/leagueFinalSeating.law.test.js`: no blind seeding insert can
  return to season.js; a partial answer is never reported as seated.
- `tests/unit/tournamentEntryLiveIdentity.test.js`: the rule has no
  seeded-entry exception.

## Installed
2026-12-18 at 10:07 Central as 20261218160712, with the owner's approval.
Pre-flight: 484 live entries, no duplicate live pair. Read back: all five
function bodies equal this file, service_role only, both indexes unique and valid
with no seeded-entry exception.
