import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { denyNonDirector } from '../../../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { ticketNumber } from '../../../../../../src/lib/commander/tournamentTicket';
import { issueTournamentTicket } from '../../../../../../src/lib/commander/tournamentTicketToken';
import { originalBuyIn, originalBuyIns } from '../../../../../../src/lib/commander/directorDesk';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';

const drawerFields = 'type,amount,notes,created_at,voided_at,payment_method,player_name';

async function purchase(db, event, entry) {
  const drawer = () => db.from('commander_cash_transactions').select(drawerFields)
    .eq('venue_id', event.venue_id).eq('tournament_id', event.id).eq('type', 'buy_in');
  const { data: linked, error } = await drawer().like('notes', '% (ID: ' + entry.id + ')').limit(20);
  if (error) throw error;
  // Several rows are one buy-in only when the registration says so and wrote
  // that many. Anything else is a duplicate the cage has to look at.
  if (linked?.length) {
    const legs = (entry.metadata?.buyin_settlement?.legs || []).filter(leg => leg.kind === 'entry').length || 1;
    return linked.length === legs ? originalBuyIns(linked, entry.id) : null;
  }

  // Older tickets had the entry ID on the registration audit only. Require a
  // single matching audit and drawer row, including voids in the ambiguity check.
  const { data: logs, error: auditError } = await db.from('commander_audit_logs')
    .select('metadata').eq('venue_id', event.venue_id).eq('action_category', 'tournament')
    .in('action', ['register_player', 'reenter_player'])
    .eq('metadata->>tournament_id', event.id).eq('metadata->>entry_id', entry.id).limit(2);
  if (auditError) throw auditError;
  const record = logs?.length === 1 && logs[0].metadata;
  if (record && record.amount === 0 && entry.registered_at) {
    return { buyin_amount: 0, buyin_fee: 0, timestamp: entry.registered_at, player_name: record.player_name };
  }
  if (!record?.player_name || !(Number(record.amount) > 0)) return null;
  const { data: legacy, error: readError } = await drawer().eq('player_name', record.player_name)
    .eq('amount', record.amount).limit(2);
  if (readError) throw readError;
  return legacy?.length === 1 ? originalBuyIn(legacy[0], entry.id) : null;
}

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
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('tournament receipt'));
    const { data: event, error: eventError } = await db.from('commander_tournaments')
      .select('id,venue_id,name,scheduled_start,flight_label,status').eq('id', id).maybeSingle();
    if (eventError) throw eventError;
    if (!event) return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    if (denyCrossVenue(res, staff, event)) return;
    const { data: entry, error } = await db.from('commander_tournament_entries')
      .select('id,status,registered_at,player_name,metadata,table_number,seat_number')
      .eq('tournament_id', event.id).eq('id', entryId).maybeSingle();
    if (error) throw error;
    if (!entry) return res.status(404).json({ success: false, error: 'Ticket Not Found' });
    const receipt = event.status !== 'cancelled' && entry.status !== 'cancelled' && await purchase(db, event, entry);
    if (!receipt) return res.status(409).json({ success: false,
      error: 'No Unique, Valid Buy-In Record. Check The Original Receipt At The Cage.' });
    return res.json({ success: true, data: {
      ...receipt, isReprint: true, receipt_num: ticketNumber(entry.id), entry_number: ticketNumber(entry.id),
      player_name: entry.metadata?.ticket_name || receipt.player_name || entry.player_name,
      table_number: entry.table_number, seat_number: entry.seat_number, is_alternate: entry.status === 'alternate',
      seat_ticket: issueTournamentTicket({ venueId: event.venue_id, tournamentId: event.id, entryId: entry.id }),
      tournament_name: event.name, scheduled_start: event.scheduled_start, flight_name: event.flight_label,
    } });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Could Not Verify Original Receipt' });
  }
}
