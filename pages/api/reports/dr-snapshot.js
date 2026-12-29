// @ts-check
/**
 * 1-Click End-of-Night Room Snapshot DR Bundle API (Phase 11 - P11-10)
 * GET /api/reports/dr-snapshot?venue_id=<id>[&download=1]
 *
 * Returns a deterministic, SHA-256 signed JSON Disaster Recovery bundle
 * covering active members, comp balances, front money accounts, open financial
 * holds/markers, and active tournament entries.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildRoomDrSnapshot } from '../../../src/lib/commander/roomDrSnapshot';
import { withApiSloTiming } from '../../../src/lib/commander/apiSloTracker';

const ALLOWED_ROLES = ['owner', 'manager'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/dr-snapshot');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {any} req
 * @param {any} res
 */
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, ALLOWED_ROLES, 'DR Snapshot')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'DR Snapshot')) return;

    const sb = getSupabase();
    const generatedAt = new Date().toISOString();

    const [
      venueRes,
      membersRes,
      frontMoneyRes,
      markersRes,
      tournamentsRes,
    ] = await Promise.all([
      sb
        .from('poker_venues')
        .select('id, name')
        .eq('id', venueId)
        .maybeSingle(),
      sb
        .from('commander_members')
        .select('id, first_name, last_name, membership_status, membership_active, comp_balance, time_balance_minutes')
        .eq('venue_id', venueId)
        .eq('membership_active', true)
        .limit(1000),
      sb
        .from('commander_front_money_accounts')
        .select('id, member_id, balance_usd, status, updated_at')
        .eq('venue_id', venueId)
        .eq('status', 'active')
        .limit(500),
      sb
        .from('commander_financial_holds')
        .select('id, member_id, hold_type, amount_cents, status, reason, created_at')
        .eq('venue_id', venueId)
        .in('status', ['open', 'active'])
        .limit(500),
      sb
        .from('commander_tournaments')
        .select('id, name, status')
        .eq('venue_id', venueId)
        .in('status', ['registration', 'running', 'paused', 'final_table'])
        .limit(100),
    ]);

    if (membersRes.error) throw membersRes.error;
    if (frontMoneyRes.error && String(frontMoneyRes.error.code || '') !== '42P01') throw frontMoneyRes.error;
    if (markersRes.error && String(markersRes.error.code || '') !== '42P01') throw markersRes.error;
    if (tournamentsRes.error) throw tournamentsRes.error;

    const activeTournamentIds = (tournamentsRes.data || [])
      .map((t) => t?.id)
      .filter(Boolean);

    let tournamentEntries = [];
    if (activeTournamentIds.length > 0) {
      const entriesRes = await sb
        .from('commander_tournament_entries')
        .select('id, tournament_id, player_name, status, total_invested, registered_at')
        .in('tournament_id', activeTournamentIds)
        .in('status', ['registered', 'active', 'seated'])
        .limit(1000);
      if (entriesRes.error) throw entriesRes.error;
      tournamentEntries = entriesRes.data || [];
    }

    const snapshot = buildRoomDrSnapshot({
      venueId,
      venueName: venueRes.data?.name || staff.venue_name || `Venue #${venueId}`,
      members: membersRes.data || [],
      frontMoneyAccounts: frontMoneyRes.data || [],
      openMarkers: markersRes.data || [],
      tournamentEntries,
      generatedAt,
    });

    if (String(req.query?.download || '') === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-dr-snapshot-venue-${venueId}.json"`
      );
    }

    return res.status(200).json({
      success: true,
      data: snapshot,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

export default withApiSloTiming('reports/dr-snapshot', handler);
