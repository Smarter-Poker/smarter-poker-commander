# Desk And Payout Writes Use The Atomic Functions (2026-12-10)

Branch `wip/security-cmd-rpc-desk-and-payouts-2026-12-10`, lane CMD-RPC, on top
of main at `3455b0f`. Source and tests only: no migration in this repository,
nothing applied to production, no deploy, and no production query.

## Merge Only After

This branch calls two database functions that do not exist on production yet.
They are installed by Club Arena PR #13067 (lane CA-DB2):

- `20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock`
  (`public.fn_commander_desk_patch`)
- `20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock`
  (`public.fn_commander_record_tournament_payouts`)

Merge this branch only after both versions are in
`supabase_migrations.schema_migrations` and both functions read back (each
migration's `@live-proof` line). Merged before them, every desk save and every
tournament payout answers 500 (`function does not exist`): nothing is written
wrongly, but nothing is written.

## Cause

1. **Desk value lost updates.** About twenty Commander writers keep their state
   inside one jsonb value, `commander_venue_settings.desk_customization`
   (chip fills, the vault, player markers, jackpot pools, display takeovers,
   push subscriptions, table house rules, private bookings, the table-change
   queue, the concierge queue, player boxes, coalition alerts, membership
   auto-renew, the device registry, the device credential version, the room
   status, the payer details, display colours). Each read the whole value,
   changed its key and wrote the whole value back (`upsert` or `update` of
   `desk_customization`). Two saves at the same moment both started from the
   same copy, so the later one erased the earlier one without an error: a fill
   ticket or a marker could vanish, and an unrelated save could lower a device
   credential version that had just been raised (re-admitting unpaired
   tablets). Lane CMD-C had made three of the routes conditional on the
   version read; the rest still wrote the whole value unconditionally.
2. **Tournament payouts over the prize pool.** `payout.js`
   (`refuseIfOverPrizePool`) read the recorded total, compared it with the
   ceiling and then wrote, in separate requests, so two saves at once could
   both pass and together record more than the pool. `eliminate.js` wrote
   `payout_amount` for a bust and for the winner with no check at all.

## Fix

`src/lib/commander/deskCustomizationWrite.js` stays the one helper every route
calls; it is now backed by `fn_commander_desk_patch`, which sets (or removes)
ONE key under the room row's lock and stamps a new `updated_at`:

- `setDeskKey`: a key set outright (a takeover, the room status, the payer
  details, a display colour). No version compared.
- `patchDeskKeyIfUnchanged`: a value computed from the old one (a list
  appended to, a map merged, a counter raised). Applied only to the version
  read (`p_expected_updated_at`); otherwise nothing is written and the route
  answers `DESK_CONFLICT_BODY` (409, `DESK_CHANGED`). A room with no settings
  row gets an empty one first and the patch is made against that version.
  A route that changes several keys of `tc_config` from one read (the vault
  route: vault, drops, markers, audit head hash; the settings save) patches
  `tc_config` as a whole onto the version read, so all its keys land in one
  transaction and nothing else can be lost in between.

| Writer | Key | Mode |
|---|---|---|
| `cashier/fills` | `tc_config.chip_fills` | version read |
| `cashier/vault-markers` | `tc_config` (four keys) | version read |
| `promotions/jackpot-ledger` | `tc_config.jackpot_pools` | version read |
| `cashier/player-boxes` | `tc_config.player_boxes` | version read |
| `tables/house-rules` | `tc_config.table_house_rules` | version read |
| `tables/private-booking` | `tc_config.private_table_bookings` | version read |
| `waitlist/table-changes`, `dealer/seat-change` | `tc_config.table_changes` | version read |
| `notifications/push-subscribe` | `tc_config.push_subscriptions` | version read |
| `player/table-concierge` (two writes) | `tc_config.concierge_queue` | version read |
| `responsible-gaming/coalition-alerts` (two writes) | `tc_config.coalition` | version read |
| `memberships/auto-renew` | `tc_config.membership_auto_renew` | version read |
| `devices/revoke` | `tc_config.device_registry` | version read |
| `deviceCredential.raiseDeviceCredentialVersion` | `tc_config.device_credential_version` | version read, retried from a fresh read (3 tries) |
| `webPushSender` (prune of expired endpoints) | `tc_config.push_subscriptions` | version read; skipped on a conflict (the next send prunes) |
| `settings` (PUT) | `tc_config` when changed (version read); each display colour key outright | mixed |
| `admin/venues/[id]/settings` (PATCH) | each top-level display key | outright |
| `displays/takeover` (three writes) | `tc_config.tv_takeover` | outright |
| `open-day` | `tc_config.room_status`, `tc_config.last_open_day` | outright |
| `tax/w2g` | `tax_payer` | outright |

Columns outside `desk_customization` (`room_open`, `club_logo_url`, the
settings columns) are still upserted as before, without `desk_customization`.

`payout.js` now calls `fn_commander_record_tournament_payouts` for every payout
write (`recordPayoutsLocked` / `recordPayoutsUnderLock`): the ceiling is still
`payoutCeilingFor` (one prize-pool definition), and the function re-reads the
recorded total under a per-tournament lock and writes all rows or none.
`payouts_exceed_prize_pool` answers the existing `PAYOUTS_EXCEED_PRIZE_POOL`
(400). The bulk save sends every resolvable row in one call. `eliminate.js`
records the bust's payout and the winner's status, place and prize through the
same function, then writes the rest (chips, metadata) as before.

## What A Room Notices

- Two staff saving the same list at the same instant: the second sees
  "Another Change Was Saved At The Same Time. Nothing Was Recorded, Please Try
  Again" (409) instead of silently erasing the first. Saves of different keys
  no longer collide at all when either is set outright.
- A bust whose table amount would take the recorded payouts over the prize pool
  (only possible if amounts were recorded by hand beyond the table): the bust
  is still recorded, the payout is not, and the response carries
  `payoutWriteFailure` with `PAYOUTS_EXCEED_PRIZE_POOL`. For the last bust the
  winner is not recorded either and `winner_warning` says so, so the event is
  not closed out over the pool. Before, those amounts were written.
- Bulk payouts: the rows that resolve are now recorded together or not at all.
  A row whose amount or position is not a number, or that names an entry
  already named, is listed in `skipped` with its reason instead of erroring
  one update. Two rows naming the same entry: the later row is saved, as the
  row-by-row updates left it, and the earlier is listed as skipped.
- A single payout whose place is not a number answers 400 (it was a database
  error, 500).
- One value cannot be stored through the function: a top-level JSON `null`
  for a key (SQL NULL means "remove the key"). Writers that set a key to null
  now remove it. The settings save keeps nulls inside `tc_config` because it
  patches `tc_config` whole.

## Tests

`tests/unit/cmdrpc-desk-and-payout-writes.test.js` (11 cases; real handlers,
real `auth.js`, in-memory database). The stand-ins for both functions
(`tests/unit/helpers/cmdRpcHarness.js`) implement the migrations' documented
semantics and are installed by default in `helpers/memoryDb.js`. Run against an
export of `3455b0f` (`CMDRPC_PRE=<export>`), every restricted case fails: the
takeover erases the fill and lowers the credential version, the house rule
save answers 200 over the newer copy, and both payout races and the bust
record more than the pool.

Updated to the new write path: `cmdc-fill-cosign-and-desk-lost-update`,
`c2-floor-device-credential`, `noChangeSettingsSave.law`, `qaWave2F.law`,
`openDayRoomState.law`, `wave-a-floor-cage-superpowers`,
`wave-t-social-ops-compliance.law`, `tournamentQaSweepB.law` (import order).
`scripts/ci/commander-schema-manifest.json` lists both functions with the
parameters in the migrations.

Not run: anything against a real database, the functions themselves (their SQL
is proved in the Club Arena branch), a browser, or production.
