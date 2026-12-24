/**
 * Remote sign-up arrival hold (QA wave 2 A24, 2026-12-07).
 *
 * A player who joins from outside the room (call-in, phone, web) holds their
 * place for a set time to arrive and check in. The desk and the TV drew an
 * "Expired" badge from a hard-coded 60 minutes on the screen only, and the
 * name never actually left the list. Now one rule decides the hold, the
 * server expires it on read (desk refresh, TV refresh, status page, public
 * list - no scheduler), and every screen draws the server's hold_expires_at.
 *
 * Hold length: desk_customization.tc_config.call_in_hold_minutes when the
 * room sets it (5-240), otherwise 60 minutes. Checking in ("On My Way" or
 * arriving at the desk) ends the hold. An expired hold is stored as 'passed'
 * (the no-show status) with a note, so Waitlist History can restore it.
 */
export const DEFAULT_REMOTE_HOLD_MINUTES = 60;
export const REMOTE_SOURCES = new Set(['web', 'call_in', 'phone']);
export const HOLD_EXPIRED_NOTE = '[Arrival Hold Expired]';

export function entrySource(entry) {
  const notes = typeof entry?.notes === 'string' ? entry.notes : '';
  const tag = notes.match(/\[SOURCE:([a-z_]+)\]/i);
  if (tag) return tag[1].toLowerCase();
  return String(entry?.signup_method || 'walk_in').toLowerCase();
}

export function remoteHoldMinutes(settingsRow) {
  const raw = Number(
    settingsRow?.call_in_hold_minutes ??
      settingsRow?.tc_config?.call_in_hold_minutes ??
      settingsRow?.desk_customization?.tc_config?.call_in_hold_minutes
  );
  return Number.isFinite(raw) && raw >= 5 && raw <= 240 ? Math.round(raw) : DEFAULT_REMOTE_HOLD_MINUTES;
}

/** ISO time the hold ends, or null when the entry holds nothing. */
export function remoteHoldExpiresAt(entry, holdMinutes) {
  if (!entry || entry.status !== 'waiting' || entry.checked_in_at) return null;
  if (entry.hold_expires_at) return entry.hold_expires_at;
  if (!entry.created_at) return null;
  if (!REMOTE_SOURCES.has(entrySource(entry))) return null;
  const t = new Date(entry.created_at).getTime();
  if (!Number.isFinite(t)) return null;
  return new Date(t + (holdMinutes || DEFAULT_REMOTE_HOLD_MINUTES) * 60000).toISOString();
}

/**
 * True when the entry's arrival hold has run out. Pure: for read paths that
 * must not write (2026-12-08). An anonymous GET used to run expireRemoteHolds,
 * so any visitor to a public list wrote to the room's waiting list. Callers
 * with no authority over the room now hide or relabel overdue holds with this
 * and leave the stored row to the room's own (staff or holder) reads.
 */
export function isRemoteHoldOverdue(entry, holdMinutes, nowMs = Date.now()) {
  const at = remoteHoldExpiresAt(entry, holdMinutes);
  return Boolean(at) && new Date(at).getTime() <= nowMs;
}

export async function loadRemoteHoldMinutes(supabase, venueId) {
  const { data, error } = await supabase
    .from('commander_venue_settings')
    .select('call_in_hold_minutes:desk_customization->tc_config->call_in_hold_minutes')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.warn('[remoteHold] Venue settings lookup failed:', error.message || error);
    return remoteHoldMinutes(null);
  }
  return remoteHoldMinutes(data);
}

/**
 * Expire overdue remote holds for a venue. Returns { expiredIds, holdMinutes }.
 * Never throws: a failed sweep must not break the list it runs in front of.
 */
export async function expireRemoteHolds(supabase, venueId, nowMs = Date.now()) {
  try {
    const holdMinutes = await loadRemoteHoldMinutes(supabase, venueId);
    const { data: rows, error } = await supabase
      .from('commander_waitlist')
      .select('id, status, signup_method, notes, created_at, checked_in_at, hold_expires_at')
      .eq('venue_id', venueId)
      .eq('status', 'waiting')
      .is('checked_in_at', null)
      .lte('hold_expires_at', new Date(nowMs).toISOString())
      .limit(200);
    if (error) return { expiredIds: [], holdMinutes };
    const overdue = (rows || []).filter((r) => {
      const at = remoteHoldExpiresAt(r, holdMinutes);
      return at && new Date(at).getTime() <= nowMs;
    });
    const expiredIds = [];
    for (const r of overdue) {
      const notes = typeof r.notes === 'string' && r.notes.trim() ? `${r.notes.trim()} ${HOLD_EXPIRED_NOTE}` : HOLD_EXPIRED_NOTE;
      const write = supabase
        .from('commander_waitlist')
        .update({ status: 'passed', notes })
        .eq('id', r.id)
        .eq('status', 'waiting')
        .is('checked_in_at', null)
        .eq('venue_id', venueId)
        .eq('hold_expires_at', r.hold_expires_at);
      const { data: done, error: expireErr } = await (r.notes == null ? write.is('notes', null) : write.eq('notes', r.notes)).select('id');
      if (expireErr) {
        console.warn('[remoteHold] Expire remote hold update failed:', expireErr.message || expireErr);
        continue;
      }
      if (done && done.length) expiredIds.push(r.id);
    }
    return { expiredIds, holdMinutes };
  } catch {
    return { expiredIds: [], holdMinutes: DEFAULT_REMOTE_HOLD_MINUTES };
  }
}

/** Add hold_expires_at to each row for the screens to draw. */
export function withHoldExpiry(rows, holdMinutes) {
  return (rows || []).map((r) => ({ ...r, hold_expires_at: remoteHoldExpiresAt(r, holdMinutes) }));
}
