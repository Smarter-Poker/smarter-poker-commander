/**
 * Active Promotions API - GET /api/commander/promotions/active
 * Public endpoint for players to view active promotions at a venue
 * Reference: API_REFERENCE.md - Promotions section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { annotateRunningNow } from '../../../src/lib/commander/promotionSchedule';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/active');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: Public GET read-only (display columns only)
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    try {
      const { venue_id, promotion_type, limit = 20 } = req.query;

      if (!venue_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' },
        });
      }

      const now = new Date();

      let query = getSupabase()
        .from('commander_promotions')
        .select(`
          id,
          name,
          description,
          promotion_type,
          prize_type,
          prize_value,
          prize_description,
          start_date,
          end_date,
          days_of_week,
          start_time,
          end_time,
          is_recurring,
          min_stakes,
          min_hours_played,
          game_types,
          qualifying_hands,
          status,
          is_active,
          is_featured,
          image_url,
          terms_conditions,
          venue_id,
          poker_venues:venue_id (id, name, city, state, timezone, is_active, is_suppressed, canonical_venue_id)
        `)
        .eq('venue_id', venue_id)
        .eq('status', 'active')
        .order('is_featured', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(Math.min(Math.max(parseInt(limit, 10) || 20, 1), 500));

      if (promotion_type) {
        query = query.eq('promotion_type', promotion_type);
      }

      const { data: promotions, error } = await query;
      if (error) throw error;

      // Filter by public venue visibility and venue calendar date window (start_date through end_date inclusive)
      const hasHiddenVenue = (promotions || []).some((p) => (
        p.poker_venues && (
          p.poker_venues.is_active === false
          || p.poker_venues.is_suppressed === true
          || p.poker_venues.canonical_venue_id != null
        )
      ));
      const active = (promotions || []).filter(p => {
        if (p.is_active === false) return false;
        if (p.poker_venues && (
          p.poker_venues.is_active === false
          || p.poker_venues.is_suppressed === true
          || p.poker_venues.canonical_venue_id != null
        )) return false;
        const today = businessDateKey(now, venueTimeZone(p.poker_venues));
        if (p.start_date && String(p.start_date).slice(0, 10) > today) return false;
        if (p.end_date && String(p.end_date).slice(0, 10) < today) return false;
        return true;
      });

      res.setHeader('Cache-Control', hasHiddenVenue ? 'private, no-store' : 'public, s-maxage=30, stale-while-revalidate=120');
      return res.status(200).json({
        success: true,
        // running_now / window: whether its hours and weekdays are open now
        // (promotionSchedule.js); players still see one that runs later.
        data: { promotions: annotateRunningNow(active, now, (p) => venueTimeZone(p.poker_venues)) },
      });
    } catch (error) {
      console.warn('Active promotions error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Active Promotions' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
