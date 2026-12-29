// @ts-check
/**
 * POST /api/commander/tournaments/[id]/checkin-lookup  { code }
 *
 * The cage scans a player's check-in QR (2026-12-14, Phase 6). Staff of the
 * event's own room only (cashier and floor roles). Answers who the code
 * belongs to and whether they have paid, so the registration form can fill in:
 * registering that same player then converts their unpaid online entry into a
 * paid one (pages/api/tournaments/[id]/register.js). Read-only.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { verifyCheckinCode, isEntryPaid } from '../../../../src/lib/commander/checkinCode';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('tournaments/[id]/checkin-lookup'));
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tournament Check-In')) return;
    const tournamentId = String(req.query.id || '');

    const entryId = verifyCheckinCode(req.body?.code);
    if (!entryId) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_CODE', message: 'That Is Not A Valid Check-In Code' } });
    }

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments').select('id, venue_id, name').eq('id', tournamentId).maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const { data: originalEntry, error: eErr } = await getSupabase()
      .from('commander_tournament_entries')
      .select('id, tournament_id, player_id, player_name, player_phone, status, payment_method, cashier_staff_id, metadata, table_number, seat_number, profiles (id, display_name)')
      .eq('id', entryId)
      .maybeSingle();
    if (eErr) throw eErr;
    let entry = originalEntry;
    if (!entry || String(entry.tournament_id) !== String(tournament.id)) {
      return res.status(404).json({ success: false, error: { code: 'WRONG_EVENT', message: 'This Check-In Code Is For A Different Tournament' } });
    }
    if (entry.status === 'cancelled' && entry.metadata?.converted_to_entry_id && entry.player_id) {
      // A player may still be showing the original QR when the cage request
      // committed but its response was lost. Follow only the transaction's
      // reciprocal link, in this same event and for this same player.
      const { data: converted, error: convertedError } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_id, player_name, player_phone, status, payment_method, cashier_staff_id, metadata, table_number, seat_number, profiles (id, display_name)')
        .eq('id', entry.metadata.converted_to_entry_id)
        .eq('tournament_id', tournament.id)
        .eq('player_id', entry.player_id)
        .maybeSingle();
      if (convertedError) throw convertedError;
      if (converted?.metadata?.converted_from_entry_id === entry.id && isEntryPaid(converted)) entry = converted;
    }
    if (entry.status === 'cancelled') {
      return res.status(409).json({ success: false, error: { code: 'CANCELLED', message: 'This Registration Was Cancelled' } });
    }

    const body = {
      success: true,
      data: {
        entry_id: entry.id,
        player_id: entry.player_id || null,
        player_name: entry.player_name || entry.profiles?.display_name || null,
        player_phone: entry.player_phone || null,
        status: entry.status,
        paid: isEntryPaid(entry),
        table_number: entry.table_number ?? null,
        seat_number: entry.seat_number ?? null,
      },
    };
    return res.status(200).json(body);
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* logging only */ }
    console.warn('[checkin-lookup] error:', err?.message || err);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Look Up That Check-In Code' } });
  }
}
