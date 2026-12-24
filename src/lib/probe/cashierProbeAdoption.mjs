/**
 * The cashier probe's seeding adoption check (2026-12-22).
 *
 * Since migration 20261218160712 the freeroll seeders (seed_entry, seed_batch,
 * podium_autoseat) and the league Championship Final no longer insert an entry
 * blind: they call commander_adopt_live_entry, which finds the person's own
 * live entry (their account first, else their member card on an entry with no
 * account) and stamps the qualifier markers on it. Before, a player who had
 * registered AND qualified got two seats; under the one-live-entry rule one
 * such collision would abort the whole seeding. Nothing proved the function
 * live after the migration.
 *
 * This calls it on the entry the run has just registered, as the seeders do
 * for a qualifier known by member card: p_player_id null (the probe member has
 * no account, so the entry has no player_id), p_member_id the probe member,
 * markers {"probe_adoption_check": true} and NO chips, table or seat, so the
 * entry is not seated and keeps its stack. The answer must be that same entry,
 * and the tournament must still hold one live entry for the member. No
 * freeroll is created and nothing outside the probe tournament is touched.
 *
 * The undo writes the entry's metadata back to what it was: the marker and the
 * two keys the function adds (adopted_by_seeding_at, adopted_from_status) are
 * removed unless the entry already had them. This is the probe's second direct
 * write, on its own entry in its own sandbox tournament.
 */
import { isDeepStrictEqual } from 'node:util';
import { LIVE_ENTRY_STATUSES } from '../commander/tournamentEntryStatus.js';
import { single, verdict } from './cashierProbeShared.mjs';

export const ADOPT_RPC = 'commander_adopt_live_entry';
export const ADOPTION_MARKER = 'probe_adoption_check';
/** The keys commander_adopt_live_entry writes on top of the markers. */
export const ADOPTION_STAMPS = Object.freeze([ADOPTION_MARKER, 'adopted_by_seeding_at', 'adopted_from_status']);

/** The metadata with every adoption key put back as it was in `before`. Pure. */
export function restoredMetadata(current, before) {
  const out = { ...(current && typeof current === 'object' ? current : {}) };
  const prior = before && typeof before === 'object' ? before : {};
  for (const key of ADOPTION_STAMPS) {
    if (Object.prototype.hasOwnProperty.call(prior, key)) out[key] = prior[key];
    else delete out[key];
  }
  return out;
}

/** deps: { db, config, step } */
export function adoptionCheck({ db, config, step }) {
  const readEntry = async (id) => single(db.from('commander_tournament_entries')
    .select('id, tournament_id, status, player_id, current_chips, table_number, seat_number, metadata')
    .eq('id', id).eq('tournament_id', config.tournamentId).maybeSingle());

  async function run(entryId) {
    let before = null;
    let called = false;
    let adoptedId = null;
    await step('adoption_check', async () => {
      before = await readEntry(entryId);
      if (!before) return { ok: false, detail: 'the registered entry could not be read', code: 'ENTRY_MISSING' };
      // The identity rule this exercises: a member card on an entry with no account.
      if (before.player_id) return { ok: false, detail: 'the probe entry has a player account; the member card rule cannot be checked', code: 'ADOPTION_IDENTITY' };
      called = true;
      const { data, error } = await db.rpc(ADOPT_RPC, {
        p_tournament_id: config.tournamentId,
        p_player_id: null,
        p_member_id: config.memberId,
        p_markers: { [ADOPTION_MARKER]: true },
        p_chips: null,
        p_table: null,
        p_seat: null,
      });
      if (error) return { ok: false, detail: error.message || 'the adoption call failed', code: 'ADOPTION_FAILED' };
      adoptedId = data?.entry_id ? String(data.entry_id) : null;
      const [after, live] = await Promise.all([
        readEntry(entryId),
        single(db.from('commander_tournament_entries').select('id')
          .eq('tournament_id', config.tournamentId).eq('metadata->>member_id', config.memberId)
          .in('status', [...LIVE_ENTRY_STATUSES, 'alternate'])),
      ]);
      const problems = [];
      if (!adoptedId) problems.push('no entry was adopted');
      else if (adoptedId !== String(entryId)) problems.push(`entry ${adoptedId} was adopted, not the member's registered entry`);
      if ((live || []).length !== 1) problems.push(`${(live || []).length} live entries for the member, expected 1`);
      if (after?.metadata?.[ADOPTION_MARKER] !== true) problems.push('the marker is not on the entry');
      for (const field of ['status', 'current_chips', 'table_number', 'seat_number']) {
        if ((after?.[field] ?? null) !== (before[field] ?? null)) problems.push(`${field} changed from ${before[field] ?? 'empty'} to ${after?.[field] ?? 'empty'} with no stack or seat given`);
      }
      const code = adoptedId && adoptedId !== String(entryId) ? 'ADOPTED_ANOTHER_ENTRY' : 'ADOPTION_WRONG';
      return verdict(problems, code, 'the registered entry was adopted, still one live entry');
    });
    if (!called) return;

    // Whatever happened: take the probe's keys back off every entry it may have stamped.
    await step('adoption_undo', async () => {
      const ids = [...new Set([String(entryId), ...(adoptedId ? [adoptedId] : [])])];
      const problems = [];
      for (const id of ids) {
        const row = await readEntry(id);
        if (!row) continue;
        const want = restoredMetadata(row.metadata, id === String(entryId) ? before.metadata : {});
        if (isDeepStrictEqual(want, row.metadata || {})) continue;
        const { error } = await db.from('commander_tournament_entries')
          .update({ metadata: want }).eq('id', id).eq('tournament_id', config.tournamentId);
        if (error) { problems.push(error.message || 'the metadata could not be written'); continue; }
        const back = await readEntry(id);
        if (!isDeepStrictEqual(back?.metadata || {}, want)) problems.push(`entry ${id} still carries adoption keys`);
      }
      return verdict(problems, 'UNDO_INCOMPLETE', 'the adoption keys are gone');
    });
  }

  return { run };
}
