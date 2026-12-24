# One live tournament entry per person (2026-12-17)

Builds on `2026-12-17-tournament-register-idempotency.md`, which left one hole
open: two cashiers (two different keys), or two requests with no key,
registering the same player in the same tournament at the same moment both
pass the look-then-insert check and create two live entries and two buy-ins.

## What changed

Migration `supabase/migrations/20261218023535_commander_tournament_entry_live_identity.sql` (installed in production 2026-12-18 02:35 UTC after the owner's approval; pre-flight found 0 conflicting groups among 2,112 rows; live-proof query true)
(authored here, NOT applied by this change) adds two partial unique indexes on
`commander_tournament_entries`:

- `uq_commander_entries_live_player (tournament_id, player_id)` where the
  entry has a `player_id`.
- `uq_commander_entries_live_member (tournament_id, metadata->>'member_id')`
  where the entry has NO `player_id` and a non-empty member card.

Both only for status `registered`, `seated`, `active`, `bagged`, `alternate`,
and both skip entries whose metadata carries `qualification_id` or
`league_qualifier_of`.

Routes answer the refusal by index name
(`src/lib/commander/liveEntryIdentity.js`, `isLiveEntryIdentityConflict`):

| Route | Before (with the index present) | Now |
| --- | --- | --- |
| `tournaments/[id]/register` insert and conversion RPC | 409 `WRITE_CONFLICT` | 400 `ALREADY_REGISTERED`, no buy-in row; same key still replays |
| `tournaments/[id]/entries` POST | 409 `WRITE_CONFLICT` | 400 `ALREADY_REGISTERED` |
| `kiosk/tournament-register` | 500 | 409 Player Is Already Registered For This Tournament |
| `dealer/player-scan-in` walk-up | 409 `SEAT_OCCUPIED` (wrong reason) | 409 `ALREADY_REGISTERED` |
| `entries/[entryId]/restore` | 409 `WRITE_CONFLICT` | 409 `PLAYER_HAS_LIVE_ENTRY` |
| `tournaments/[id]/combine-flights` | 500 | 409 `DUPLICATE_PLAYER` |

The register route writes the buy-in row only after the entry insert returns
a row, and nothing else is written before the insert, so the refused request
leaves no entry, no buy-in and no side effect.

## Why this predicate and not the one first proposed

The first proposal was "status not in (eliminated, cancelled)" with a member
index over every entry. Reading every writer of the table showed three places
where that would refuse a write that is accepted today.

1. `cashed` must be outside. `payout.js` flips a paid finish from `eliminated`
   to `cashed`. Re-entry requires the prior entry to be `eliminated`
   (`register.js`, `REENTRY_NOT_ELIGIBLE` otherwise), so a player can bust in
   the money, re-enter, and then be paid on the first entry: `cashed` beside a
   live re-entry. A negative list would refuse the payout write. The index
   lists the live statuses instead.
2. The member index must not cover entries that have a `player_id`. Identity
   everywhere is "player_id, else member card" (`merge-flights.js`
   `playerMatchKey`, `playerIdentity.js` `entryIdentity`). The same member can
   appear once linked and once not (the kiosk never sets `player_id`; the cage
   fills it from the member row). The Day 2 merge and league seeding then
   build two rows that share a member id, in one statement. A member index
   over all rows would abort the whole Day 2 commit or the whole seeding.
3. Seeded entries must be outside. `commander_freeroll_seed_batch`,
   `_seed_entry` and `_podium_autoseat` insert one row per qualification and
   look only for `metadata.qualification_id`, never for the player's own live
   entry (an app self-registration, a cage registration, or a tablet freeroll
   walk-up, which does not set `seeded_entry_id`). `actSeedChampionship`
   (`leagues/[id]/season.js`) does the same for the league final. With the
   index, one such qualifier would abort the whole batch with a 500. Those
   rows carry `qualification_id` / `league_qualifier_of`, and the index skips
   them, so seeding behaves exactly as it does today.

## What stays open

- A member registered at the same moment once with and once without a
  `player_id` (kiosk against cage, for a member who has an account). The
  sequential check in `register.js` still refuses it; the race does not have
  a constraint. Closing it needs the merge and league identity rule changed
  first.
- A seeded qualifier who also holds their own registration still ends up with
  two entries, as today. The fix is for the three freeroll functions and
  `actSeedChampionship` to adopt the existing entry; the two marker keys can
  then be dropped from the predicates.
- Name-only walk-ups have no identity; the idempotency key is their
  protection.
- `satellite-voucher.js` and `satellite-tickets.js` answer a refusal with
  their existing 500 after restoring the voucher. Not changed here.
- Writers of this table outside this repository (World Hub, Club Arena,
  database functions not in `supabase/migrations`) were not read.

## Order

Either order is safe. The deployed route already answers a 23505 from these
indexes without a 500 and without a buy-in row (409 `WRITE_CONFLICT`), and the
new code is inert until the indexes exist. Schema first is preferred, per
`PUBLISHING.md`.

## Pre-flight (read-only), must return zero rows

```sql
SELECT 'player' AS idx, tournament_id, player_id::text AS identity, count(*), array_agg(id) AS ids
FROM public.commander_tournament_entries
WHERE player_id IS NOT NULL
  AND status IN ('registered','seated','active','bagged','alternate')
  AND NOT (coalesce(metadata,'{}'::jsonb) ?| ARRAY['qualification_id','league_qualifier_of'])
GROUP BY 1,2,3 HAVING count(*) > 1
UNION ALL
SELECT 'member', tournament_id, metadata->>'member_id', count(*), array_agg(id)
FROM public.commander_tournament_entries
WHERE player_id IS NULL AND metadata->>'member_id' IS NOT NULL AND metadata->>'member_id' <> ''
  AND status IN ('registered','seated','active','bagged','alternate')
  AND NOT (coalesce(metadata,'{}'::jsonb) ?| ARRAY['qualification_id','league_qualifier_of'])
GROUP BY 1,2,3 HAVING count(*) > 1;
```

If a duplicate appears between this and the install, the migration fails with
23505 and leaves nothing behind.

## After install

```sql
SELECT c.relname, i.indisunique, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid)
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
WHERE i.indrelid = 'public.commander_tournament_entries'::regclass
  AND c.relname IN ('uq_commander_entries_live_player','uq_commander_entries_live_member');
```

Two rows, all three flags true, and each definition lists the five statuses
and both marker keys. The line-1 `@live-proof` predicate checks the same.

## Tests

`tests/unit/tournamentEntryLiveIdentity.test.js` (20): the real register and
restore handlers over the in-memory database with the constraint standing in.
With the route changes reverted, 7 fail. The migration was also run against a
throwaway local PostgreSQL 16: applied twice, proof false before and true
after, every status and marker case, cancel-then-insert in one transaction,
and refusal to install over an existing duplicate.
