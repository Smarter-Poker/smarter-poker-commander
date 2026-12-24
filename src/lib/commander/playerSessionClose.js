/**
 * Closing a player's visit (commander_player_sessions), 2026-12-23.
 *
 * Seating opened a session and only the desk's Checkout button ever closed
 * one, so every player stayed "in the room" for good: Free Roll hours, member
 * hours and seated alerts all read the open row. Every path that empties a
 * seat now ends the visit here, and Close Day ends whatever is left.
 *
 * A session closes only when the player holds no seat left in the room, so a
 * move, a must-move or a table break that finds them another seat keeps it.
 * Nothing here throws: a seat is already empty by the time this runs, and the
 * caller must still answer for that.
 */
import { noteWrite } from './writeGuard';
import { readAllPages } from './pagedRead';

const LIVE_GAME_STATUSES = ['waiting', 'running', 'breaking'];
const LIVE_TIME_STATUSES = ['active', 'paused', 'meal_break'];
const present = (values) => [...new Set((values || []).filter(Boolean).map(String))];

async function rows(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

async function closeRows(supabase, sessions, nowIso) {
  let closed = 0;
  for (const session of sessions) {
    const minutes = Math.round((Date.parse(nowIso) - Date.parse(session.check_in_at)) / 60000);
    // Only an open row is written, so two paths closing at once count it once.
    const done = await rows(supabase
      .from('commander_player_sessions')
      .update({
        status: 'completed',
        check_out_at: nowIso,
        total_time_minutes: Number.isFinite(minutes) ? Math.max(0, minutes) : 0,
      })
      .eq('id', session.id)
      .is('check_out_at', null)
      .select('id'));
    closed += done.length;
  }
  return closed;
}

/** Player ids that still hold a cash seat or a running time session here. */
async function stillInASeat(supabase, venueId, playerIds, members) {
  const seated = new Set();
  const seats = await rows(supabase
    .from('commander_seats')
    .select('game_id, player_id')
    .in('player_id', playerIds)
    .in('status', ['occupied', 'away']));
  const gameIds = present(seats.map((s) => s.game_id));
  if (gameIds.length > 0) {
    const live = new Set((await rows(supabase
      .from('commander_games')
      .select('id')
      .eq('venue_id', venueId)
      .in('id', gameIds)
      .in('status', LIVE_GAME_STATUSES))).map((g) => String(g.id)));
    for (const seat of seats) if (live.has(String(seat.game_id))) seated.add(String(seat.player_id));
  }
  const memberIds = present(members.map((m) => m.id));
  if (memberIds.length > 0) {
    const [tableSeats, clocks] = await Promise.all([
      rows(supabase.from('commander_table_seats').select('member_id')
        .eq('venue_id', venueId).eq('status', 'occupied').in('member_id', memberIds)),
      rows(supabase.from('commander_table_sessions').select('member_id')
        .eq('venue_id', venueId).in('status', LIVE_TIME_STATUSES).in('member_id', memberIds)),
    ]);
    const held = new Set([...tableSeats, ...clocks].map((r) => String(r.member_id)));
    for (const m of members) if (held.has(String(m.id))) seated.add(String(m.user_id));
  }
  return seated;
}

/**
 * End the visit of players who just left a seat. Players are named by profile
 * id, member id, or both; anyone still in a seat in this room is left alone.
 * Returns { closed, error }.
 */
export async function closeDepartedPlayerSessions(supabase, {
  venueId, playerIds = [], memberIds = [], nowIso = new Date().toISOString(),
} = {}) {
  const wantedMembers = present(memberIds);
  let players = present(playerIds);
  if (venueId == null || (players.length === 0 && wantedMembers.length === 0)) return { closed: 0, error: null };
  try {
    if (wantedMembers.length > 0) {
      const linked = await rows(supabase.from('commander_members').select('id, user_id')
        .eq('venue_id', venueId).in('id', wantedMembers));
      players = present([...players, ...linked.map((m) => m.user_id)]);
    }
    if (players.length === 0) return { closed: 0, error: null };

    const open = await rows(supabase.from('commander_player_sessions').select('id, player_id, check_in_at')
      .eq('venue_id', venueId).in('player_id', players).is('check_out_at', null));
    if (open.length === 0) return { closed: 0, error: null };

    const members = await rows(supabase.from('commander_members').select('id, user_id')
      .eq('venue_id', venueId).in('user_id', players));
    const seated = await stillInASeat(supabase, venueId, players, members);
    const gone = open.filter((s) => !seated.has(String(s.player_id)));
    return { closed: await closeRows(supabase, gone, nowIso), error: null };
  } catch (error) {
    noteWrite({ error }, 'playerSessionClose:commander_player_sessions.update', { venueId });
    return { closed: 0, error };
  }
}

/** Close Day: the room is empty, so every open visit ends now. */
export async function closeAllPlayerSessions(supabase, { venueId, nowIso = new Date().toISOString() }) {
  if (venueId == null || venueId === '') return { closed: 0, error: null };
  try {
    const { rows: open } = await readAllPages(() => supabase.from('commander_player_sessions')
      .select('id, check_in_at').eq('venue_id', venueId).is('check_out_at', null), { maxRows: 50000 });
    return { closed: await closeRows(supabase, open, nowIso), error: null };
  } catch (error) {
    noteWrite({ error }, 'playerSessionClose:commander_player_sessions.closeDay', { venueId });
    return { closed: 0, error };
  }
}
