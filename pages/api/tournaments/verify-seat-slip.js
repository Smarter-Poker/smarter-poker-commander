// Auth: signed table staff. This POST reads an assignment without verifying presence or moving a player.
// Keep the reference in the body so it stays out of URL access logs.
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyTableStaff } from '../../../src/lib/commander/tournamentRoles';
import { readSeatSlipReference } from '../../../src/lib/commander/seatSlipReference';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';

let supabase;
function getSupabase() {
  supabase ||= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
    requireServiceRoleKey('tournaments/verify-seat-slip'),
  );
  return supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: { message: 'Method Not Allowed' } });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  const staff = await guardStaff(req, res);
  if (!staff || denyTableStaff(res, staff)) return;

  const slip = readSeatSlipReference(req.body?.reference);
  if (!slip || slip.venueId !== Number(staff.venue_id)) {
    return res.status(404).json({ success: false, error: { message: 'Seat Slip Is Invalid Or Belongs To Another Club' } });
  }

  try {
    const { data: entry, error } = await getSupabase()
      .from('commander_tournament_entries')
      .select('table_number, seat_number, status, last_moved_at:metadata->>last_moved_at, commander_tournaments!inner(venue_id, status)')
      .eq('id', slip.entryId)
      .eq('tournament_id', slip.tournamentId)
      .eq('commander_tournaments.venue_id', slip.venueId)
      .maybeSingle();
    if (error) throw error;

    const printed = { table: slip.table, seat: slip.seat };
    const tournamentOpen = entry?.commander_tournaments &&
      !['completed', 'cancelled'].includes(entry.commander_tournaments.status);
    const currentTable = Number(entry?.table_number);
    const currentSeat = Number(entry?.seat_number);
    const current = tournamentOpen && LIVE_SEAT_STATUSES.includes(entry.status) &&
      Number.isInteger(currentTable) && currentTable > 0 && Number.isInteger(currentSeat) && currentSeat > 0
      ? { table: currentTable, seat: currentSeat } : null;
    const matches = current?.table === printed.table && current.seat === printed.seat &&
      Date.parse(entry?.last_moved_at) === slip.movedAtMs;
    return res.status(200).json({
      success: true,
      data: { status: matches ? 'current' : current ? 'superseded' : 'unassigned', printed, current },
    });
  } catch (error) {
    console.error('[verify-seat-slip] Assignment lookup failed', error?.code || 'UNKNOWN');
    return res.status(503).json({ success: false, error: { message: 'Could Not Check The Current Assignment' } });
  }
}
