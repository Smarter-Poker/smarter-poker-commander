// @ts-check
/**
 * Smart Table-Starter Demand Advisor & Wait-Time Forecaster API
 * GET /api/commander/tables/demand-advisor?venue_id=...
 *
 * Analyzes live cash games, waitlist demand, and floor table availability
 * for the authenticated staff member's venue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { analyzeRoomDemand } from '../../../src/lib/commander/tableDemandEngine';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/demand-advisor');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF (GET via guardStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = req.query?.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Demand Advisor')) return;

    const supabase = getSupabase();

    const [
      { data: games, error: gamesErr },
      { data: waitlist, error: waitlistErr },
      { data: tables, error: tablesErr },
    ] = await Promise.all([
      supabase
        .from('commander_games')
        .select('id, venue_id, table_id, game_type, stakes, status, current_players, max_players, is_must_move, parent_game_id, started_at, created_at')
        .eq('venue_id', venueId)
        .in('status', ['running', 'waiting'])
        .limit(200),
      supabase
        .from('commander_waitlist')
        .select('id, venue_id, game_id, game_type, stakes, status, position, estimated_wait_minutes, created_at')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'called'])
        .limit(500),
      supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, table_name, status, max_seats, current_game_id, mode, table_purpose, tournament_id, game_type, stakes')
        .eq('venue_id', venueId)
        .order('table_number', { ascending: true })
        .limit(200),
    ]);

    if (gamesErr || waitlistErr || tablesErr) {
      console.error('[DemandAdvisor] Database query failed:', {
        gamesErr: gamesErr?.message || null,
        waitlistErr: waitlistErr?.message || null,
        tablesErr: tablesErr?.message || null,
      });
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    const analysis = analyzeRoomDemand({
      games: Array.isArray(games) ? games : [],
      waitlist: Array.isArray(waitlist) ? waitlist : [],
      tables: Array.isArray(tables) ? tables : [],
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        generated_at: new Date().toISOString(),
        ...analysis,
      },
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (/** @type {any} */ _loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.error('[DemandAdvisor] Unhandled API error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
