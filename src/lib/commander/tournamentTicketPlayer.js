/**
 * Who a tournament receipt or seat ticket (`TKT-V1...`) belongs to. Server only.
 * Table tablets seat with it (`dealer/player-scan-in`); the cage, the
 * tournament desk and check-in look the player up with it (`members/scan`).
 */
import { verifyTournamentTicket } from './tournamentTicketToken';

/**
 * Load the entry a verified ticket names, and the player behind it. A walk-up
 * with no club card answers a member with no id, so nothing is linked to them.
 */
export async function loadTicketPlayer(supabase, { ticket, venueId, columns = '*' }) {
  const { data: entry, error } = await supabase
    .from('commander_tournament_entries')
    .select(columns)
    .eq('id', ticket.entryId)
    .eq('tournament_id', ticket.tournamentId)
    .maybeSingle();
  if (error) throw error;
  if (!entry) return null;

  const memberId = entry.metadata?.member_id || null;
  let member = null;
  for (const [column, value] of [['id', memberId], ['user_id', entry.player_id]]) {
    if (member || !value) continue;
    const { data: rows, error: memberErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .eq(column, value)
      .limit(1);
    if (memberErr) throw memberErr;
    member = rows?.[0] || null;
  }
  return {
    entry,
    member: member || { id: null, user_id: entry.player_id || null, venue_id: venueId, photo_url: null },
  };
}

/**
 * Resolve a scanned ticket for a desk. Never registers, seats or changes anyone.
 * `member` is null for a walk-up with no player card.
 */
export async function lookupTicketForDesk(supabase, { raw, venueId }) {
  const verified = verifyTournamentTicket(raw, { expectedVenueId: venueId });
  if (!verified.ok) return verified;
  const { ticket } = verified;
  const { data: event, error } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, status')
    .eq('id', ticket.tournamentId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) throw error;
  const holder = event
    ? await loadTicketPlayer(supabase, { ticket, venueId, columns: 'id, player_id, player_name, table_number, seat_number, status, metadata' })
    : null;
  if (!holder) {
    return { ok: false, status: 404, code: 'TICKET_NOT_FOUND', error: 'This Tournament Receipt Is No Longer On File. Scan The Player Card Instead.' };
  }
  const { entry, member } = holder;
  return {
    ok: true,
    member: member.id ? member : null,
    ticket: {
      tournament_id: event.id,
      tournament_name: event.name || 'Tournament',
      tournament_status: event.status || null,
      entry_id: entry.id,
      player_name: entry.metadata?.ticket_name || entry.player_name || 'Player',
      status: entry.status || null,
      table_number: entry.table_number ?? null,
      seat_number: entry.seat_number ?? null,
    },
  };
}
