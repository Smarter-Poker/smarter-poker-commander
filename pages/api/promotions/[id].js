/**
 * Single Promotion API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions/[id] - Get promotion details
 * PUT / PATCH /api/commander/promotions/[id] - Update promotion
 * DELETE /api/commander/promotions/[id] - Delete promotion
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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
      return res.status(400).json({ success: false, error: 'Promotion ID Required' });
    }

    if (req.method === 'GET') {
      return getPromotion(req, res, id, _g);
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      return updatePromotion(req, res, id, _g);
    }

    if (req.method === 'DELETE') {
      return deletePromotion(req, res, id, _g);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getPromotion(req, res, id, staff) {
  try {
    const { data: promotion, error } = await getSupabase()
      .from('commander_promotions')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state, address)
      `)
      .eq('id', id)
      .maybeSingle();

    if (error || !promotion) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(promotion.venue_id)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    const { data: recentAwards } = await getSupabase()
      .from('commander_promotion_awards')
      .select(`
        id,
        player_name,
        prize_value,
        prize_description,
        status,
        created_at,
        profiles:player_id (id, display_name, avatar_url)
      `)
      .eq('promotion_id', id)
      .order('created_at', { ascending: false })
      .limit(10);

    return res.status(200).json({
      success: true,
      promotion,
      recent_awards: recentAwards || [],
      data: {
        promotion,
        recent_awards: recentAwards || [],
      },
    });
  } catch (error) {
    console.warn('Get promotion error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updatePromotion(req, res, id, staff) {
  try {
    const { data: existing } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id, status, is_active')
      .eq('id', id)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    // PR-P0-2: Authorize directly from verified _g staff session (supports PIN staff + owners)
    if (!staff || staff === true || String(staff.venue_id) !== String(existing.venue_id)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Update This Promotion',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = {};
    const allowedFields = [
      'name', 'description', 'promotion_type', 'promo_type', 'prize_type', 'prize_value',
      'prize_description', 'prize_amount', 'start_date', 'end_date', 'days_of_week',
      'days_active', 'start_time', 'end_time', 'frequency', 'is_recurring',
      'min_stakes', 'min_hours_played', 'min_buyin', 'game_types', 'qualifying_hands',
      'status', 'is_active', 'is_featured', 'image_url', 'terms_conditions',
      'settings', 'requirements',
    ];

    allowedFields.forEach(field => {
      if (body[field] !== undefined) {
        updates[field] = body[field];
      }
    });

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, error: 'No Updates Provided' });
    }

    // PR-P0-4: Keep status and is_active strictly synchronized
    if (updates.status !== undefined && updates.is_active === undefined) {
      updates.is_active = updates.status === 'active';
    } else if (updates.is_active !== undefined && updates.status === undefined) {
      updates.status = updates.is_active ? 'active' : 'paused';
    }

    updates.updated_at = new Date().toISOString();

    const { data: promotion, error } = await getSupabase()
      .from('commander_promotions')
      .update(updates)
      .eq('id', id)
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .maybeSingle();

    if (error) throw error;

    return res.status(200).json({
      success: true,
      promotion,
      data: { promotion },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update promotion error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function deletePromotion(req, res, id, staff) {
  try {
    const { data: existing } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    // PR-P0-2: Authorize directly from verified _g staff session (supports PIN staff + owners)
    if (!staff || staff === true || String(staff.venue_id) !== String(existing.venue_id)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Delete Promotions For This Venue',
      });
    }

    if (!['owner', 'manager'].includes(staff.role)) {
      return res.status(403).json({
        success: false,
        error: 'Only Owners And Managers Can Delete Promotions',
      });
    }

    const { error } = await getSupabase()
      .from('commander_promotions')
      .delete()
      .eq('id', id);

    if (error) throw error;

    return res.status(200).json({ success: true, message: 'Promotion Deleted' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete promotion error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
