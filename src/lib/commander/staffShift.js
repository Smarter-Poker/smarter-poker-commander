/**
 * Opening a staff shift. `api/time-clock` and the dealer scan endpoints both
 * write a clock-in through here, so a scan at the table and a punch at the
 * wall make the same row.
 *
 * A dealer who scans their badge in at a table is clocked in by that scan
 * (owner request 2026-12-22): they are standing at the table with the badge.
 * At the Time Clock itself a clock-in takes the badge and then the person's
 * PIN, and a PIN alone never opens a shift (owner rule later the same day,
 * pages/api/time-clock.js).
 */

/**
 * A shift still open after this long was never clocked out. Twenty hours clears
 * the longest double shift a room runs, so nobody still working is called
 * forgotten.
 *
 * 2026-12-22: eleven Club JAQK shifts had been open since December 12. Those
 * people could not be clocked in by a scan, and their next PIN punch would have
 * closed the old shift as about 250 paid hours. A forgotten shift now blocks
 * nothing and is never closed by a punch or by Close Day: a manager enters the
 * time the person really left.
 */
export const FORGOTTEN_SHIFT_MS = 20 * 60 * 60 * 1000;
export const FORGOTTEN_SHIFT_MESSAGE = 'This Shift Was Never Clocked Out. Use Edit To Enter The Time They Left.';

export function isForgottenShift(row, nowMs = Date.now()) {
  if (!row || row.clock_out) return false;
  const started = Date.parse(row.clock_in);
  return Number.isFinite(started) && nowMs - started > FORGOTTEN_SHIFT_MS;
}

/** The clock-in time a shift must be newer than to count as on shift now. */
export function onShiftSinceIso(nowMs = Date.now()) {
  return new Date(nowMs - FORGOTTEN_SHIFT_MS).toISOString();
}

/** The one clock-in write. Returns the raw `{ data, error }`. */
export function insertClockIn(sb, { venueId, staffId, clockInIso }) {
  return sb
    .from('commander_time_clock')
    .insert({ venue_id: venueId, staff_id: staffId, clock_in: clockInIso })
    .select()
    .maybeSingle();
}

/** Shifts this person is working now. A forgotten one is not among them. */
async function readOpenShifts(sb, { venueId, staffId, nowMs }) {
  const { data, error } = await sb
    .from('commander_time_clock')
    .select('id, clock_in')
    .eq('venue_id', venueId)
    .eq('staff_id', staffId)
    .is('clock_out', null)
    .order('clock_in', { ascending: false })
    .limit(10);
  if (error) throw error;
  return (Array.isArray(data) ? data : []).filter((row) => !isForgottenShift(row, nowMs));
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
  const nowMs = Date.parse(nowIso) || Date.now();
  let open;
  try {
    open = await readOpenShifts(sb, { venueId, staffId, nowMs });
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
      const now = await readOpenShifts(sb, { venueId, staffId, nowMs });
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
