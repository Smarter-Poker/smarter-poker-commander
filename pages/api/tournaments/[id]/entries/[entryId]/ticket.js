import { randomUUID } from 'node:crypto';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { denyNonDirector } from '../../../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { matchEntrySnapshot, rejectChangedEntry } from '../../../../../../src/lib/commander/tournamentTicket';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/ticket');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'PUT') {
    res.setHeader('Allow', ['PUT']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff || denyNonDirector(res, staff)) return;
    const { id, entryId } = req.query;
    const { expected_name, ticket_name, expected_correction_id } = req.body || {};
    const name = typeof ticket_name === 'string' ? ticket_name.trim() : '';
    if (!name || name.length > 80 || typeof expected_name !== 'string') {
      return res.status(400).json({ success: false, error: 'Enter A Ticket Name Of 1 To 80 Characters' });
    }
    const db = getSupabase();
    const { data: event, error: eventError } = await db.from('commander_tournaments')
      .select('id,venue_id').eq('id', id).maybeSingle();
    if (eventError) throw eventError;
    if (!event) return res.status(404).json({ success: false, error: 'Tournament Not Found' });
    if (denyCrossVenue(res, staff, event)) return;
    const { data: entry, error: readError } = await db.from('commander_tournament_entries')
      .select('id,player_name,player_id,status,table_number,seat_number,metadata')
      .eq('tournament_id', id).eq('id', entryId).maybeSingle();
    if (readError) throw readError;
    if (!entry) return res.status(404).json({ success: false, error: 'Ticket Not Found' });
    if (entry.player_id || !['registered','seated','active','alternate','bagged'].includes(entry.status)) {
      return res.status(409).json({ success: false, error: 'Only Open Walk-In Tickets Can Be Renamed' });
    }
    const original = entry.metadata?.ticket_name || entry.player_name;
    if (expected_name !== original || (expected_correction_id !== undefined &&
        expected_correction_id !== entry.metadata?.last_ticket_correction?.id)) return rejectChangedEntry(res);
    // Ledger/refund matching still uses the name recorded at purchase. Keep
    // the printed ticket correction separate and record its actor atomically.
    const correction = { id: randomUUID(), from: original, to: name, at: new Date().toISOString(), by: staff.id };
    const write = db.from('commander_tournament_entries').update({ metadata: {
      ...entry.metadata, ticket_name: name, last_ticket_correction: correction,
      correction_audit: { action: 'ticket_correction', id: correction.id, staff_id: staff.id, staff_name: staff.display_name || staff.name || null }
    } }).eq('id', entryId).eq('tournament_id', id).is('player_id', null);
    const { data: saved, error: saveError } = await matchEntrySnapshot(write, entry).select('id').maybeSingle();
    if (saveError) throw saveError;
    if (!saved) return rejectChangedEntry(res);
    return res.json({ success: true, data: correction });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Could Not Save The Ticket Correction' });
  }
}
