# Cashier probe: rebuy and add-on replays, seeding adoption; nightly Title 31 by member (2026-12-22)

Three gaps in what production watches every hour and every night, each with a
named failure behind it.

## 1. A retried paid rebuy or add-on must be the replay

**The incident (2026-12-17).** A paid member rebuy sent a second time with the
same idempotency key (a double tap, a network retry) was answered "Maximum
Rebuys Reached" instead of the original charge. `tournamentChargeReplay.js`
decided "already charged" by testing how the cash row's note BEGINS, and the
member tag `[MEMBER:<id>]` now leads the note, so the replay was never
recognised and the route's friendly pre-checks refused a charge that had gone
through. A cashier reading that refusal could collect again. Fixed by
`noteBody()` (`src/lib/commander/cashMemberTag.js`). Nothing in production
would have noticed it coming back.

**The guard.** `src/lib/probe/cashierProbeCharges.mjs`, run by the hourly
cashier probe on the entry it has just registered: one paid rebuy and one paid
add-on through the real `rebuy.js` and `addon.js` handlers with a key, each
sent again with the same key. The second answer must be 200 with
`replayed: true`; there must still be exactly one cash row, of the tournament's
amount, tagged to the member, reading as that kind of charge for that entry,
and the entry's rebuy count / add-on flag and the drawer net must have moved
once. Each row is then voided through the Cashier void (the path the buy-in
undo uses) and the books must be exactly as before. The rebuy goes first:
`commander_txn_tournament_rebuy` puts the entry in play (status `active`),
which the add-on requires. Charge rows keep their key
`cashier-probe:<uuid>:rebuy|addon`; `isProbeLedgerRow` recognises it, so a run
killed mid-charge is cleaned by the next one.

The probe tournament must allow both. If it does not, `rebuy` / `addon` FAIL
with `PROBE_TOURNAMENT_NOT_CONFIGURED` and name the setting, never skip:
`allows_rebuys` true, `rebuy_amount` > 0, `max_rebuys` 1 (with no cap a
retry that is not replayed is not refused, so the regression could not show),
`rebuy_end_level` empty or >= 1, `allows_addon` true, `addon_amount` > 0.

Proved before/after: with `noteBody` taken back out of
`tournamentChargeReplay.js`, the probe fails `rebuy_retry MAX_REBUYS_REACHED`
in the unit suite and on real PostgreSQL with the real routes and functions
(the 12-17 message word for word); with it, both pass.

## 2. Seeding must adopt the person's own entry

**The gap.** Migration 20261218160712 made the freeroll seeders and the league
Championship Final call `commander_adopt_live_entry` instead of inserting
blind: a player who had registered AND qualified used to get two seats, and
under the one-live-entry rule a single collision would abort the whole seeding.
Nothing proved the function live after it shipped.

**The guard.** `src/lib/probe/cashierProbeAdoption.mjs`: the probe calls the
RPC on its own registered entry exactly as a seeder does for a qualifier known
by member card (`p_player_id` null, `p_member_id` the probe member, markers
`{"probe_adoption_check": true}`, no chips, table or seat). It must answer that
same entry id, the member must still have one live entry, and status, stack and
seat must be unchanged. `adoption_undo` writes the entry's metadata back
without the marker and the two stamps the function adds
(`adopted_by_seeding_at`, `adopted_from_status`), keeping any the entry already
had. No freeroll is created; only the probe's entry in its sandbox tournament
is touched.

## 3. Nightly: Title 31 by member against the raw tagged rows

**Why.** The member tag is how Title 31, Player History and member merge tie
cash to a member. The 12-17 replay and the 12-18 database writers that wrote
member cash untagged (`2026-12-18` cash rows carry member) were both readers and
writers disagreeing about it, and a member's Title 31 total is where that
disagreement costs most (a missed CTR or MTL).

**The guard.** `src/lib/commander/cageReconciliationCheck.js`
(`title31ByMemberForDay`, `rawMemberTitle31Cash`, `compareMemberTitle31`): for
every venue-day the nightly already checks, each member's cash in and cash out
from the cashier's own Title 31 member code (imported from
`pages/api/cashier/title31.js` and handed in by the route, not copied) against
a raw sum of the day's live cash rows whose note carries that member's tag
(`memberTagOf`). More than one cent apart on either side is a finding
(`check: title31_by_member`, venue, day, member, both totals, `direction`) and
fails the run like a drawer finding; a settlement history that cannot be read
is a venue error. The route answers `TITLE31_BY_MEMBER_DISAGREE` when it is the
first finding.

`title31.js` change, export only: `aggregateAsOnePlayer` exported;
`title31OwnerOf` (the ownership rule the handler used inline, now called by the
handler), `TITLE31_ROW_COLUMNS` (the handler's select list, now used by it) and
`MEMBER_HISTORY_LIMIT` exported. Behaviour of the route is unchanged.

## Tests

- `tests/unit/cashierProbe.test.js`: replay, replay refused (12-17 shape),
  second row written, untagged row, configuration failure (never a skip),
  leftover charge row cleaned, ownership of charge keys; adoption happy path
  with exact RPC arguments and no trace, another id, a second entry, a seated
  entry, RPC failure, `restoredMetadata`.
- `tests/unit/cashierProbeIntegration.test.js`: the real rebuy and add-on
  handlers and the adoption step end to end.
- `tests/unit/cageReconciliationCheck.test.js`: agreement, session-linked
  untagged cash, untagged settled sale, unreadable history, one-cent tolerance,
  both directions, raw leg rules.
- `tests/unit/cashierProbeRoutes.test.js`: the route hands in the real Title 31
  functions; a member finding's 500 body and run record.
- `scripts/ci/test-cashier-probe.sh` / `tests/postgres/cashierProbe.test.js`:
  installs the real `commander_txn_tournament_rebuy`, `_addon` and
  `commander_adopt_live_entry` from their migrations; every probe run now takes
  the charges and the adoption through them; kill-at-every-call covers the six
  new calls (62); broken-part cases for `rebuy_retry`, `addon_retry`,
  `rebuy_confirm` and `adoption_check`; the nightly Title 31 comparison on real
  rows. `tests/postgres/psqlClient.js` now answers a table-returning RPC as a
  list, as PostgREST does.

## Production configuration needed

The sandbox tournament (`CASHIER_PROBE_TOURNAMENT_ID`) needs the rebuy and
add-on settings above, or the hourly probe fails `rebuy` with
`PROBE_TOURNAMENT_NOT_CONFIGURED` from its first run after deploy.
`scripts/sandbox/provision-cashier-sandbox.sql` / `extend-cashier-sandbox.sql`
do not set them yet.

## Production setup and time budget (same change)

- The live sandbox event (`Cashier Probe Event (Never Starts)`, venue 3712)
  was given the charge settings before this deployed: rebuys allowed, rebuy
  10 for 10,000 chips, `max_rebuys = 1`, no rebuy window, add-on 5 for 5,000.
  `scripts/sandbox/provision-cashier-sandbox.sql` and
  `extend-cashier-sandbox.sql` set the same, so a rebuilt sandbox matches;
  the extension reports `charges_ready`.
- Time budget, from the production run of 2026-12-22 00:42 UTC (25.6 s): the
  new steps move the drawer check from about 12 s to about 20 s in.
  `LAST_DRAWER_START_MS` 22 s -> 26 s and `LAST_OPERATION_START_MS` 38 s ->
  40 s, so a slow hour has room and whatever starts last still has the 15 s
  pinned by the tests before the hub relay's 55 s.
