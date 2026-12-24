/**
 * Is the room clear enough to file the day close? (2026-12-11)
 *
 * The Close Day screen will not reach sign-off while a table is open, a time
 * session is running or a name is on the list. The route used to accept the
 * close regardless, so a stale screen, a second device or a direct request
 * could file the day over live activity. This is the same test, on the server.
 *
 * The statuses match the screen (pages/commander/close-day.js) and Force
 * Close (pages/api/close-day.js), which is what empties them.
 */
export const ROOM_NOT_CLEAR = 'ROOM_NOT_CLEAR';
export const ROOM_STATE_UNAVAILABLE = 'ROOM_STATE_UNAVAILABLE';

// Exported for the Close Day checklist (src/lib/commander/floorRecords.js),
// so the screen lists exactly what this test refuses.
export const OPEN_TABLE_STATUSES = ['in_use', 'reserved'];
export const LIVE_SESSION_STATUSES = ['active', 'paused', 'meal_break'];
export const LIVE_WAITLIST_STATUSES = ['waiting', 'called'];
// 2026-12-18: a cashier's own drawer. Counting one is still not counted.
export const LIVE_DRAWER_STATUSES = ['open', 'counting'];
const READ_LIMIT = 500;

export async function readRoomBlockers(supabase, venueId) {
  const [tables, sessions, waitlist, drawers] = await Promise.all([
    supabase.from('commander_tables').select('id, mode')
      .eq('venue_id', venueId).in('status', OPEN_TABLE_STATUSES).limit(READ_LIMIT),
    supabase.from('commander_table_sessions').select('id')
      .eq('venue_id', venueId).in('status', LIVE_SESSION_STATUSES).limit(READ_LIMIT),
    supabase.from('commander_waitlist').select('id')
      .eq('venue_id', venueId).in('status', LIVE_WAITLIST_STATUSES).limit(READ_LIMIT),
    supabase.from('commander_cashier_drawers').select('id')
      .eq('venue_id', venueId).in('status', LIVE_DRAWER_STATUSES).limit(READ_LIMIT),
  ]);
  const failed = [tables, sessions, waitlist, drawers].find((r) => !r || r.error);
  if (failed !== undefined) return { error: (failed && failed.error) || new Error('room state read failed') };
  const counts = {
    open_tables: (tables.data || []).filter((t) => t.mode !== 'inactive').length,
    active_sessions: (sessions.data || []).length,
    waitlist: (waitlist.data || []).length,
    open_drawers: (drawers.data || []).length,
  };
  return { counts, clear: counts.open_tables + counts.active_sessions + counts.waitlist + counts.open_drawers === 0 };
}

export function describeRoomBlockers(counts) {
  const parts = [];
  if (counts.open_tables > 0) parts.push(`${counts.open_tables} Open Table(s)`);
  if (counts.active_sessions > 0) parts.push(`${counts.active_sessions} Active Session(s)`);
  if (counts.waitlist > 0) parts.push(`${counts.waitlist} Waitlist Entry(s)`);
  if (counts.open_drawers > 0) parts.push(`${counts.open_drawers} Cashier Drawer(s) Not Closed`);
  return `Room Is Not Clear: ${parts.join(', ')}. Return To The Checklist And Clear The Room First.`;
}
