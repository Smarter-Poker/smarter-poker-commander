/**
 * Opening a staff shift. `api/time-clock` and the dealer scan endpoints both
 * write a clock-in through here, so a scan at the table and a punch at the
 * wall make the same row.
 *
 * The time clock already accepts a badge scan as a punch, and no club setting
 * asks for a PIN or a manual clock-in, so a dealer who scans in at a table is
 * clocked in by that scan (owner request 2026-12-22).
 */

/** The one clock-in write. Returns the raw `{ data, error }`. */
export function insertClockIn(sb, { venueId, staffId, clockInIso }) {
  return sb
    .from('commander_time_clock')
    .insert({ venue_id: venueId, staff_id: staffId, clock_in: clockInIso })
    .select()
    .maybeSingle();
}

async function readOpenShifts(sb, { venueId, staffId }) {
  const { data, error } = await sb
    .from('commander_time_clock')
    .select('id, clock_in')
    .eq('venue_id', venueId)
    .eq('staff_id', staffId)
    .is('clock_out', null)
    .order('clock_in', { ascending: true })
    .limit(10);
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/**
 * Make sure this employee is on the clock. Never throws: a time clock problem
 * must not undo a dealer who is already at the table.
 *
 * The table has no unique index on open shifts, so two scans in the same
 * moment can both insert. Each one re-reads after its insert and takes its own
 * row back unless it is the earliest.
 *
 * @returns {{ clockedIn: boolean, autoClockedIn: boolean }}
 */
export async function ensureOpenShift(sb, { venueId, staffId, nowIso = new Date().toISOString() }) {
  let open;
  try {
    open = await readOpenShifts(sb, { venueId, staffId });
  } catch (err) {
    // Unknown is not "off the clock": do not insert and do not prompt.
    console.warn('[staff-shift] open shift read failed:', err?.message || err);
    return { clockedIn: true, autoClockedIn: false };
  }
  if (open.length > 0) return { clockedIn: true, autoClockedIn: false };

  try {
    const { data: created, error } = await insertClockIn(sb, { venueId, staffId, clockInIso: nowIso });
    if (error || !created?.id) {
      console.warn('[staff-shift] clock-in write failed:', error?.message || 'no row returned');
      return { clockedIn: false, autoClockedIn: false };
    }
    try {
      const now = await readOpenShifts(sb, { venueId, staffId });
      const first = now.slice().sort((a, b) => (
        String(a.clock_in).localeCompare(String(b.clock_in)) || String(a.id).localeCompare(String(b.id))
      ))[0];
      if (first && String(first.id) !== String(created.id)) {
        const { error: undoErr } = await sb
          .from('commander_time_clock')
          .delete()
          .eq('id', created.id)
          .eq('venue_id', venueId)
          .is('clock_out', null);
        if (undoErr) console.warn('[staff-shift] duplicate clock-in cleanup failed:', undoErr.message || undoErr);
        return { clockedIn: true, autoClockedIn: false };
      }
    } catch (err) {
      console.warn('[staff-shift] clock-in re-read failed:', err?.message || err);
    }
    return { clockedIn: true, autoClockedIn: true };
  } catch (err) {
    console.warn('[staff-shift] clock-in failed:', err?.message || err);
    return { clockedIn: false, autoClockedIn: false };
  }
}
