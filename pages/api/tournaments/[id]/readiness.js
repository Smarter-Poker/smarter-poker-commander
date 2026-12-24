/**
 * Tournament Room Readiness Check API
 * GET /api/commander/tournaments/[id]/readiness
 *
 * Staff-authenticated pre-flight readiness & PA health check for a tournament.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError, withApiErrorHandler } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { evaluateRoomReadiness } from '../../../../src/lib/commander/roomReadinessCheck';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/readiness');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to the tournament venue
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

    const { id: tournamentId } = req.query || {};
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const supabase = getSupabase();
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, current_level, level_time_remaining, blind_structure, payout_structure, players_remaining, tables_remaining, buyin_amount, guaranteed_pool, settings, updated_at')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.warn('[readiness] tournament lookup error:', tErr.message || tErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const [displaysRes, tablesRes] = await Promise.all([
      supabase
        .from('commander_table_displays')
        .select('id, venue_id, device_id, device_name, device_type, display_mode, is_online, last_heartbeat, config, clock_tournament_id, reported_screen, reported_tournament_id, updated_at')
        .eq('venue_id', tournament.venue_id),
      supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, table_name, status, tournament_id')
        .eq('venue_id', tournament.venue_id)
        .eq('tournament_id', tournamentId),
    ]);

    if (displaysRes.error) {
      console.warn('[readiness] displays lookup error:', displaysRes.error.message || displaysRes.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Venue Displays' },
      });
    }
    if (tablesRes.error) {
      console.warn('[readiness] tables lookup warning:', tablesRes.error.message || tablesRes.error);
    }

    const displays = Array.isArray(displaysRes.data) ? displaysRes.data : [];
    const activeTables = Array.isArray(tablesRes.data)
      ? tablesRes.data.filter((tbl) => tbl && tbl.status !== 'maintenance')
      : [];
    const activeTableNumbers = new Set(activeTables.map((tbl) => Number(tbl.table_number)));

    const tournamentTablets = displays.filter((d) => {
      const dtype = String(d?.device_type || '').trim().toLowerCase();
      if (!['tablet', 'table_tablet', 'dealer_tablet'].includes(dtype)) return false;
      if (activeTableNumbers.size === 0) return true;
      return d.clock_tournament_id === tournamentId
        || d.reported_tournament_id === tournamentId
        || activeTableNumbers.has(Number(d.config?.table_number));
    });

    const readiness = evaluateRoomReadiness({
      tournament,
      displays,
      tablets: tournamentTablets,
      nowMs: Date.now(),
    });

    return res.status(200).json({
      success: true,
      data: { ...readiness, assigned_tables: activeTables.length },
    });
  } catch (err) {
    reportApiError(err, req);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
    return undefined;
  }
}

export default withApiErrorHandler(handler);
