import { logAction } from './audit';

export const TOURNAMENT_CORRECTION_ACTIONS = ['ticket_correction', 'seat_correction', 'correct_chip_count'];

export async function resolveTournamentAuditActor(db, staff) {
  if (!staff?.id) return {};
  const { data, error } = await db.from('commander_staff').select('id').eq('id', staff.id).maybeSingle();
  if (error) console.warn('[tournament correction] Staff attribution lookup failed:', error.message);
  return data ? { staffId: data.id } : { userId: staff.id };
}

export async function recordTournamentCorrection(db, { staff, req, tournamentId, entryId, action, changes, metadata = {} }) {
  try {
    const actor = await resolveTournamentAuditActor(db, staff);
    return await logAction({ action, category: 'tournament' }, {
      venueId: staff.venue_id,
      ...actor,
      actorType: 'staff',
      targetId: entryId || tournamentId,
      targetType: entryId ? 'commander_tournament_entries' : 'commander_tournaments',
      changes,
      metadata: {
        ...metadata,
        tournament_id: tournamentId,
        entry_id: entryId,
        staff_name: staff.display_name || staff.name || null
      },
      req
    });
  } catch (error) {
    console.warn('[tournament correction] Audit write failed:', error?.message);
    return null;
  }
}
