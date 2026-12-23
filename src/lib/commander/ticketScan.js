/**
 * What a desk says after scanning a tournament receipt. `ticket` is the summary
 * `members/scan` returns when the screen sends `accept_ticket: true`.
 */
const LIVE = new Set(['registered', 'active', 'seated', 'bagged', 'alternate']);

/** Shape only; the server checks the signature. */
export function looksLikeTicket(code) {
  return /^[?\]~]*TKT-V\d+\./i.test(String(code || '').trim());
}

export function ticketIsLive(ticket) {
  return LIVE.has(String(ticket?.status || '').toLowerCase());
}

export function ticketPlace(ticket) {
  if (ticket?.table_number == null) return '';
  return `Table ${ticket.table_number}${ticket.seat_number != null ? `, Seat ${ticket.seat_number}` : ''}`;
}

/** One line: who, which event, and where they sit or that they are out. */
export function ticketSummary(ticket) {
  if (!ticket) return '';
  const who = `${ticket.player_name} In ${ticket.tournament_name}`;
  if (!ticketIsLive(ticket)) return `${who}: No Longer In Play`;
  return `${who}: ${ticketPlace(ticket) || 'No Seat Yet'}`;
}

/** For a walk-up, or a receipt from a different event than the one on screen. */
export function ticketRefusal(ticket, tournamentId = null) {
  if (!ticket) return '';
  if (tournamentId && String(ticket.tournament_id) !== String(tournamentId)) {
    return `This Receipt Is For ${ticket.tournament_name}, Not This Tournament`;
  }
  return '';
}
