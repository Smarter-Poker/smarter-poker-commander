import { leaderboardDateError } from '../../../src/lib/commander/leaderboardDateRange';
/**
 * Leaderboards API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/leaderboards - List leaderboards
 * POST /api/commander/leaderboards - Create leaderboard
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveTvOrStaffRead } from '../../../src/lib/commander/deviceCredential';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { rolesFor } from '../../../src/lib/commander/promotionRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leaderboards/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = req.method === 'GET'
      ? await resolveTvOrStaffRead(req, res, getSupabase())
      : await guardStaff(req, res);
    if (!_g) return;

    if (req.method === 'GET') {
      return listLeaderboards(req, res, _g);
    }

    if (req.method === 'POST') {
      // 2026-12-10 route audit (CMD-D): creating a leaderboard (name, dates,
      // prizes) answered any staff session. Only the Leaderboard Builder sends
      // this, and it is open to owner, manager, dual rate and floor.
      if (denyUnlessRole(res, _g, rolesFor('leaderboard.edit'), 'Creating A Leaderboard')) return;
      return createLeaderboard(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listLeaderboards(req, res, staff) {
  try {
    const { status = 'active', limit: rawLimit = '50' } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);

    if (req.query.venue_id && staff && staff !== true
        && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(req.query.venue_id)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }
    const venue_id = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : req.query.venue_id;

    let query = getSupabase()
      .from('commander_leaderboards')
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .order('start_date', { ascending: false })
      .limit(limit);

    if (venue_id) {
      query = query.eq('venue_id', venue_id);
    }

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) throw error;

    const leaderboards = data || [];
    return res.status(200).json({
      success: true,
      leaderboards,
      data: { leaderboards },
    });
  } catch (error) {
    console.warn('List leaderboards error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function createLeaderboard(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const resolvedVenueId = body.venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    // LB-P0-7: String-normalized venue ownership check (works for PIN staff + owners)
    if (!staff || staff === true || String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    const {
      name,
      description,
      leaderboard_type,
      period_type = 'monthly',
      start_date,
      end_date,
      prizes = [],
      min_hours,
      min_sessions,
      eligible_games,
      rules_description,
      status = 'upcoming',
      settings = {},
    } = body;

    if (!name || !leaderboard_type || !start_date || !end_date) {
      return res.status(400).json({
        success: false,
        error: 'Name, Type, Start Date, And End Date Are Required',
      });
    }

    const dateError = leaderboardDateError(start_date, end_date);
    if (dateError) return res.status(400).json({ success: false, error: dateError });

    const parsedMinHours = min_hours !== undefined && min_hours !== null && min_hours !== '' ? Number(min_hours) : null;
    const parsedMinSessions = min_sessions !== undefined && min_sessions !== null && min_sessions !== '' ? parseInt(min_sessions, 10) : null;

    const { data: leaderboard, error } = await getSupabase()
      .from('commander_leaderboards')
      .insert({
        venue_id: resolvedVenueId,
        name: String(name).trim(),
        description: description || null,
        leaderboard_type,
        period_type,
        start_date,
        end_date,
        prizes: Array.isArray(prizes) ? prizes : [],
        min_hours: Number.isFinite(parsedMinHours) && parsedMinHours >= 0 ? parsedMinHours : null,
        min_sessions: Number.isFinite(parsedMinSessions) && parsedMinSessions >= 0 ? parsedMinSessions : null,
        eligible_games: Array.isArray(eligible_games) && eligible_games.length > 0 ? eligible_games : null,
        rules_description: rules_description || null,
        status,
        settings: settings && typeof settings === 'object' ? settings : {},
      })
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .maybeSingle();

    if (error) throw error;
    if (!leaderboard) {
      return res.status(500).json({ success: false, error: 'Failed To Create Leaderboard' });
    }

    return res.status(201).json({
      success: true,
      leaderboard,
      data: { leaderboard },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create leaderboard error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
