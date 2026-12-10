/**
 * Conditional write of commander_venue_settings.desk_customization
 * (2026-12-10, lane CMD-C).
 *
 * Chip fill tickets, the vault, player markers, drop reconciliations and the
 * jackpot pool ledger all live inside ONE jsonb value, and each route read
 * it, changed its own part and upserted the whole value back. Two saves at
 * the same moment both started from the same copy, so the second write
 * silently erased the first: a marker that was issued, a repayment that was
 * taken or a fill that was signed could vanish with no error anywhere.
 *
 * The write here only applies to the value that was read: the row's
 * updated_at is the version (every writer of this value stamps it), and the
 * update matches zero rows when it has moved. The caller answers 409 and
 * writes nothing, the way promotions add_drop and the drawing route do.
 * commander_venue_settings has no trigger (catalog read 2026-12-10), so the
 * stamp is whatever the writer sets: this helper always sets a new one.
 */

export const DESK_VERSION_COLUMNS = 'desk_customization, updated_at';

function nextStamp(previous, nowIso) {
  const now = new Date(nowIso || Date.now());
  const prevMs = previous ? new Date(previous).getTime() : NaN;
  // The stamp IS the version, so it must change on every write.
  if (Number.isFinite(prevMs) && now.getTime() <= prevMs) return new Date(prevMs + 1).toISOString();
  return now.toISOString();
}

/**
 * @param readRow the row as read with DESK_VERSION_COLUMNS, or null when the
 *                room had no settings row.
 * @returns {{ ok: true, updated_at: string } | { conflict: true } | { error: object }}
 */
export async function writeDeskCustomizationIfUnchanged(supabase, { venueId, readRow, nextDesk, updatedBy = null, nowIso = null }) {
  const stamp = nextStamp(readRow?.updated_at || null, nowIso);

  if (!readRow) {
    const { data, error } = await supabase
      .from('commander_venue_settings')
      .insert({ venue_id: venueId, desk_customization: nextDesk, updated_at: stamp, updated_by: updatedBy })
      .select('venue_id')
      .maybeSingle();
    if (error) {
      if (String(error.code) === '23505') return { conflict: true };
      return { error };
    }
    return data ? { ok: true, updated_at: stamp } : { conflict: true };
  }

  let query = supabase
    .from('commander_venue_settings')
    .update({ desk_customization: nextDesk, updated_at: stamp, updated_by: updatedBy })
    .eq('venue_id', venueId);
  query = readRow.updated_at ? query.eq('updated_at', readRow.updated_at) : query.is('updated_at', null);
  const { data, error } = await query.select('venue_id').maybeSingle();
  if (error) return { error };
  return data ? { ok: true, updated_at: stamp } : { conflict: true };
}

export const DESK_CONFLICT_BODY = {
  success: false,
  code: 'DESK_CHANGED',
  error: 'Another Change Was Saved At The Same Time. Nothing Was Recorded, Please Try Again',
};
