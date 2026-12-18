# Reviewed migrations waiting to be installed

A file here is reviewed SQL that is NOT installed in production. It lives
outside `supabase/migrations/` so the repository never claims a schema object
production does not have. To install one: confirm the pre-flight query in its
changelog returns zero rows, run it outside the 23:45 to 04:15 America/Chicago
DDL freeze, verify with the post-install query, then move it into
`supabase/migrations/` with a fresh timestamp in the same change that records
the installation.

- `commander_seeding_adopts_live_entry.sql`: freeroll and league seeding adopt
  a qualifier's own live entry, and the one-live-entry indexes then cover
  seeded entries; the league final seats its whole field in one transaction
  (`commander_seat_league_qualifiers`). The app change ships right after it.
  Rehearsed; install
  held for the owner's approval on 2026-12-18 because it drops and rebuilds the
  two indexes. Pre-flight: no live seeded entries, no duplicate live pairs.
  Proof: scripts/ci/test-seeding-adopts-live-entry.sh. Install outside the
  23:45-04:15 America/Chicago DDL freeze.
