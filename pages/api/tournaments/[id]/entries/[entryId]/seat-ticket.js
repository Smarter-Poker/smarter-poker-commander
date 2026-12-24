/**
 * GET /api/commander/tournaments/[id]/entries/[entryId]/seat-ticket
 * The signed QR for one live entry, for a seat card printed after registration.
 *
 * Auth: STAFF - tournament director roles, own venue only.
 */
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { denyNonDirector } from '../../../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { LIVE_SEAT_STATUSES } from '../../../../../../src/lib/commander/tournamentSeating';
import { signTournamentTicket } from '../../../../../../src/lib/commander/tournamentTicketToken';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff || denyNonDirector(res, staff)) return;
    const { id, entryId } = req.query;
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('tournament seat ticket'));
    const { data: event, error: eventError } = await db.from('commander_tournaments')
      .select('id,venue_id,status').eq('id', id).maybeSingle();
    if (eventError) throw eventError;
    if (!event) return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    if (denyCrossVenue(res, staff, event)) return;
    const { data: entry, error } = await db.from('commander_tournament_entries')
      .select('id,status').eq('tournament_id', event.id).eq('id', entryId).maybeSingle();
    if (error) throw error;
    if (!entry) return res.status(404).json({ success: false, error: 'Ticket Not Found' });
    if (['completed', 'cancelled'].includes(event.status) || ![...LIVE_SEAT_STATUSES, 'alternate'].includes(entry.status)) {
      return res.status(409).json({ success: false, error: 'This Entry Is No Longer In Play' });
    }
    return res.json({ success: true, data: {
      seat_ticket: signTournamentTicket({ venueId: event.venue_id, tournamentId: event.id, entryId: entry.id }),
    } });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Could Not Create The Seat Ticket Code' });
  }
}
