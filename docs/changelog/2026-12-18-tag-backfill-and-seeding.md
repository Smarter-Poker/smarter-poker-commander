# Older cage rows get the member tag; seeding adopts the person's own entry

Date: 2026-12-18

## 1. Backfill (installed)
`supabase/migrations/20261218034319_commander_cash_member_tag_backfill.sql`.
Rows written before 20261218024235 by rebuy, add-on, pre-registration and
payout paths carry "(ID: <entry>)" but no member tag. Each one whose entry
resolves, through `commander_member_cash_tag`, to exactly one member of the
row's own venue gets the tag, placed first like the live writers. The old note
goes to the audit log (action `member_tag_backfill`). The backfill is
idempotent and guesses nothing from a typed name.

Production result: 13 rows named an entry; 1 resolved to a member and was
tagged and audited. The other 12 are walk-ups with no member. Older buy-in rows
that never recorded their entry ID cannot be linked without guessing, so they
are left as they are. The audit row's metadata names the file by its draft
version (20261218040000); the installed version is 20261218034319.

Proof: the backfill section of scripts/ci/test-cash-rows-carry-member.sh
(tags the resolvable row, leaves a walk-up, a wrong-venue row and an entry-less
row, audits the old note, a second run changes nothing).

## 2. Seeding adopts a live entry (reviewed, NOT installed)
`supabase/migrations/20261218160712_commander_seeding_adopts_live_entry.sql`.

Why it broke: the freeroll seeders (seed_entry, seed_batch, podium_autoseat)
and the league Championship Final inserted one entry per qualifier without
looking for the qualifier's own registration. A player who registered AND
qualified held two seats, so the one-live-entry indexes had to exclude seeded
rows.

Fix: `commander_adopt_live_entry` is the one rule. The person's existing
live entry takes the qualifier markers. An entry still waiting to play also
takes the earned stack and drawn seat; an entry in play is never moved. The
three seeders call it, and the indexes drop the exclusion.

The install was held: the database tool asked for confirmation because it
drops and rebuilds the indexes, and no answer came. The league final's app-side
adoption ships with the install.

Proof: scripts/ci/test-seeding-adopts-live-entry.sh (CI postgres job).
