/**
 * Tournament auto-break (shim over the vendored commander-shared module).
 *
 * 2026-12-09 (security wave 5): the vendored module builds its client with
 * `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`. With the
 * service key missing the check now logs the refusal and returns null ("no
 * break occurred", the vendored contract for any failed check) instead of
 * reading and writing tournament rows as the anon role.
 * Upstream fix:
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch.
 */
import { checkAndExecuteAutoBreak as sharedCheckAndExecuteAutoBreak } from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';
import {
  parseBlindStructure,
  displayPlayLevelNumber,
  isWithinConfiguredRegistrationWindow,
} from '../parseBlindStructure';
import { requireServiceRoleKey } from './serviceRoleKey';
import { createClient } from '../supabaseServerClient';
import { seatMovePatch } from './seatMovePatch';
import { matchEntrySnapshot } from './tournamentTicket';
import { runInBatches } from './batchAsync';
import { rerouteOpenServiceRequestsOnSeatMove } from './serviceRequestReroute';

export * from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';

export function isWithinConfiguredRebuyWindow(tournament) {
  if (!tournament || tournament.rebuy_end_level == null) return false;
  const endLevel = Number(tournament.rebuy_end_level);
  if (!Number.isFinite(endLevel) || endLevel <= 0) return false;
  const currentLevel = Number(tournament.current_level) || 0;
  const blindRows = parseBlindStructure(tournament.blind_structure);
  const playLevel =
    blindRows.length > 0 && currentLevel >= blindRows.length
      ? displayPlayLevelNumber(blindRows, blindRows.length - 1) + (currentLevel - (blindRows.length - 1))
      : displayPlayLevelNumber(tournament.blind_structure, currentLevel);
  return playLevel <= endLevel;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('tournamentAutoBreak'));
  return _supabase;
}

/**
 * The shared module writes the new chair and nothing else, so a player it moved
 * still read "Verified" at a table whose dealer had never seen them. The shared
 * copy is vendored (CLAUDE.md 3.5), so the arrival is written here, straight
 * after it returns. A dealer who already checked the player at the new table
 * (verified after the move) is not undone.
 */
async function markArrivals(tournamentId, moves) {
  await runInBatches(moves, 10, async (move) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { data: row, error } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, status, table_number, seat_number, metadata')
        .eq('id', move.entry_id)
        .eq('tournament_id', tournamentId)
        .maybeSingle();
      if (error) {
        console.error('[auto-break] arrival read failed', { entryId: move.entry_id, message: error.message });
        continue;
      }
      if (!row || row.table_number !== move.to_table || row.seat_number !== move.to_seat || !['seated', 'active'].includes(row.status)) return;
      const movedAt = row.metadata?.last_moved_at || new Date().toISOString();
      if (Date.parse(row.metadata?.verified_at) > Date.parse(movedAt)) return;
      const patch = seatMovePatch(
        { ...row, table_number: move.from_table, seat_number: move.from_seat },
        { table: move.to_table, seat: move.to_seat },
        { actor: 'Automatic Table Break', at: movedAt, metadata: { move_reason: 'auto_table_break' } }
      );
      const { data: saved, error: writeErr } = await matchEntrySnapshot(getSupabase()
        .from('commander_tournament_entries')
        .update({ status: patch.status, metadata: patch.metadata })
        .eq('id', move.entry_id)
        .eq('tournament_id', tournamentId), row).select('id').maybeSingle();
      if (saved) return;
      if (writeErr) console.error('[auto-break] arrival write failed', { entryId: move.entry_id, message: writeErr.message });
    }
  });
}

export async function checkAndExecuteAutoBreak(tournamentId, tournament) {
  try {
    requireServiceRoleKey('tournamentAutoBreak');
  } catch {
    return null;
  }
  if (!tournament) return null;
  // The shared module's rebuy/late-reg rule uses the raw clock index (which counts
  // interleaved break rows). Both late_registration_levels and rebuy_end_level
  // are expressed in playing levels, so enforce both break-aware cutoffs here
  // before either a clock advance or a bust can consolidate tables.
  if (isWithinConfiguredRegistrationWindow(tournament)) return null;
  if (isWithinConfiguredRebuyWindow(tournament)) return null;
  const result = await sharedCheckAndExecuteAutoBreak(tournamentId, tournament);
  if (result?.moves?.length) {
    try {
      await markArrivals(tournamentId, result.moves);
    } catch (err) {
      // The break itself stands; the players keep their new chairs.
      console.error('[auto-break] arrivals not marked', err?.message || err);
    }
    await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
      venueId: tournament.venue_id,
      moves: result.moves.map((m) => ({
        fromTableNumber: m.from_table,
        fromSeatNumber: m.from_seat,
        toTableNumber: m.to_table,
        toSeatNumber: m.to_seat,
        playerId: m.player_id || null,
        playerName: m.player_name || null,
      })),
      reason: 'tournament_auto_break',
    });
  }
  return result;
}
