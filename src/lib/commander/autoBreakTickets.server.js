import { issueTournamentTicket } from './tournamentTicketToken';

// The shared auto-break queue stores seats, not entry IDs. Only the staff
// station can turn a confirmed live move into a signed dealer ticket.
export async function attachAutoBreakTickets(db, job) {
  const slips = job.payload?.receipts;
  if (job.job_type !== 'table_break' || job.source !== 'auto_break' ||
      !job.tournament_id || !Array.isArray(slips) || !slips.length) return;
  const { data, error } = await db.from('commander_tournament_entries')
    .select('id,table_number,seat_number,metadata,commander_tournaments!inner(venue_id)')
    .eq('tournament_id', job.tournament_id)
    .eq('commander_tournaments.venue_id', job.venue_id)
    .in('status', ['active', 'seated'])
    .in('table_number', [...new Set(slips.map(s => s.to_table))]);
  if (error) throw error;
  for (const slip of slips) {
    if (slip.seat_ticket) continue;
    const matches = (data || []).filter(row => {
      const move = row.metadata;
      return row.table_number === slip.to_table && row.seat_number === slip.to_seat &&
        move?.move_reason === 'auto_table_break' &&
        move.last_moved_from?.table === slip.from_table && move.last_moved_from?.seat === slip.from_seat &&
        Date.parse(move.last_moved_at) <= Date.parse(slip.timestamp);
    });
    if (matches.length === 1) {
      slip.seat_ticket = issueTournamentTicket({ venueId: job.venue_id, tournamentId: job.tournament_id, entryId: matches[0].id });
    }
  }
}
