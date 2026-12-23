/**
 * All-Time Career Leaders for the room's own leaderboard TV (2026-12-23)
 * GET /api/commander/leagues/career?venue_id=<int>&limit=15
 *
 * The same rows as the public career board, plus each player's picture. The
 * public route stays picture-free; this one needs a staff session or a paired TV of the venue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { attachPlayerPhotos } from '../../../src/lib/commander/playerPhotos';
import { publicCareerRow, readVenueCareer } from '../public/league-career';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('leagues/career'));
  }
  return _supabase;
}

// Auth: STAFF, or a paired TV of this room (names are already shortened).
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    const staff = await guardStaffOrTvRead(req, res, getSupabase);
    if (!staff) return;
    const venueId = Number(req.query.venue_id || staff.venue_id);
    if (!Number.isFinite(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' } });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Career Leaders')) return;
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 15));

    const sb = getSupabase();
    const result = await readVenueCareer(sb, venueId, limit);
    if (result.unavailable) {
      return res.status(503).json({ success: false, error: { code: 'RG_CHECK_UNAVAILABLE', message: 'Career Leaderboard Temporarily Unavailable' } });
    }
    const rows = await attachPlayerPhotos(sb, result.rows);
    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        seasons_counted: result.seasonsCounted,
        leaders: rows.map((r) => ({ ...publicCareerRow(r), avatar_url: r.avatar_url || null })),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[leagues/career]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Career Leaderboard Unavailable' } });
    }
  }
}
