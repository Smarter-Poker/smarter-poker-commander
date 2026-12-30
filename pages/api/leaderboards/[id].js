import { leaderboardDateError } from '../../../src/lib/commander/leaderboardDateRange';
/**
 * Single Leaderboard API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/leaderboards/[id] - Get leaderboard with entries
 * PUT / PATCH /api/commander/leaderboards/[id] - Update leaderboard
 * DELETE /api/commander/leaderboards/[id] - Delete leaderboard (manager/owner)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo, rolesFor } from '../../../src/lib/commander/promotionRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leaderboards/[id]');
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

    const _g = await guardStaff(req, res); if (!_g) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Leaderboard ID Required' });
    }

    if (req.method === 'GET') {
      return getLeaderboard(req, res, id, _g);
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      // 2026-12-10 route audit (CMD-D): changing a leaderboard (prizes, dates,
      // status, rules) answered any staff session. Only the Leaderboard
      // Builder sends this: owner, manager, dual rate and floor.
      if (denyUnlessRole(res, _g, rolesFor('leaderboard.edit'), 'Changing A Leaderboard')) return;
      return updateLeaderboard(req, res, id, _g);
    }

    if (req.method === 'DELETE') {
      return deleteLeaderboard(req, res, id, _g);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getLeaderboard(req, res, id, staff) {
  try {
    const { data: leaderboard, error } = await getSupabase()
      .from('commander_leaderboards')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state)
      `)
      .eq('id', id)
      .maybeSingle();

    if (error || !leaderboard) {
      return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    }

    if (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        && String(leaderboard.venue_id) !== String(staff.venue_id)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const { data: entries, error: entriesErr } = await getSupabase()
      .from('commander_leaderboard_entries')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url)
      `).neq('commander_unlisted', true)
      .eq('leaderboard_id', id)
      .order('rank', { ascending: true, nullsFirst: false })
      .order('score', { ascending: false })
      .limit(500);

    if (entriesErr) {
      console.error('[leaderboards/[id]] entries query error:', entriesErr.message || entriesErr);
      throw entriesErr;
    }

    const list = (entries || []).map((entry, index) => ({ ...entry, rank: index + 1 }));
    return res.status(200).json({
      success: true,
      leaderboard,
      entries: list,
      total_entries: list.length,
      data: {
        leaderboard,
        entries: list,
        total_entries: list.length,
      },
    });
  } catch (error) {
    console.warn('Get leaderboard error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateLeaderboard(req, res, id, staff) {
  try {
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_leaderboards')
      .select('id, venue_id, start_date, end_date')
      .eq('id', id)
      .maybeSingle();

    if (existingErr) {
      console.error('[leaderboards/[id]] update lookup error:', existingErr.message || existingErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Leaderboard' });
    }

    if (!existing) {
      return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    }

    // LB-P0-7: String-normalized venue ownership check
    if (!staff || staff === true || String(staff.venue_id) !== String(existing.venue_id)) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = {};
    const allowedFields = [
      'name', 'description', 'leaderboard_type', 'period_type', 'start_date', 'end_date',
      'prizes', 'min_hours', 'min_sessions', 'eligible_games',
      'rules_description', 'status', 'settings',
    ];

    allowedFields.forEach(field => {
      if (body[field] !== undefined) {
        updates[field] = body[field];
      }
    });

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, error: 'No Updates Provided' });
    }

    const changingStart = Object.hasOwn(updates, 'start_date');
    const changingEnd = Object.hasOwn(updates, 'end_date');
    if (changingStart || changingEnd) {
      const dateError = leaderboardDateError(
        changingStart ? updates.start_date : existing.start_date,
        changingEnd ? updates.end_date : existing.end_date
      );
      if (dateError) return res.status(400).json({ success: false, error: dateError });
    }

    let query = getSupabase()
      .from('commander_leaderboards')
      .update(updates)
      .eq('id', id)
      .eq('venue_id', existing.venue_id);
    if (changingStart && !changingEnd) query = query.gte('end_date', updates.start_date);
    if (changingEnd && !changingStart) query = query.lte('start_date', updates.end_date);
    const { data: leaderboard, error } = await query.select().maybeSingle();

    if (error) throw error;
    if (!leaderboard) return res.status(409).json({ success: false, error: 'Board Changed. Refresh And Review The Dates.' });

    return res.status(200).json({
      success: true,
      leaderboard,
      data: { leaderboard },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update leaderboard error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function deleteLeaderboard(req, res, id, staff) {
  try {
    const { data: existing, error: existingErr } = await getSupabase()
      .from('commander_leaderboards')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();

    if (existingErr) {
      console.error('[leaderboards/[id]] delete lookup error:', existingErr.message || existingErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Leaderboard' });
    }

    if (!existing) {
      return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    }

    if (!staff || staff === true || String(staff.venue_id) !== String(existing.venue_id)) {
      return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
    }

    if (!canDo(staff, 'leaderboard.delete')) {
      return res.status(403).json({ success: false, error: 'Only Owners And Managers Can Delete Leaderboards' });
    }

    // Delete child entries first to avoid FK constraint violations
    noteWrite(await getSupabase()
      .from('commander_leaderboard_entries')
      .delete()
      .eq('leaderboard_id', id), 'leaderboards/[id]:commander_leaderboard_entries.delete');

    const { error } = await getSupabase()
      .from('commander_leaderboards')
      .delete()
      .eq('id', id);

    if (error) throw error;

    return res.status(200).json({ success: true, message: 'Leaderboard Deleted' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete leaderboard error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
