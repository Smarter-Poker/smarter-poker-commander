/**
 * Single Promotion API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions/[id] - Get promotion details
 * PUT / PATCH /api/commander/promotions/[id] - Update promotion
 * DELETE /api/commander/promotions/[id] - Delete promotion
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizePromotionFields } from '../../../src/lib/commander/promotionFields';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../src/lib/commander/promotionRoles';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import {
  readExpectedUpdatedAt,
  timestampsMatch,
  nextUpdatedAt,
  sendConcurrentModification,
} from '../../../src/lib/commander/optimisticConcurrency';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/[id]');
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

    if (error) throw error;
    if (!promotion) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (denyCrossVenue(res, staff, promotion, 'Promotion')) return;

    const { data: recentAwards, error: awardsErr } = await getSupabase()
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
    if (awardsErr) console.error('[promotions/id] recentAwards lookup failed:', awardsErr.message || awardsErr);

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
    const { data: existing, error: existErr } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id, status, is_active, updated_at')
      .eq('id', id)
      .maybeSingle();

    if (existErr) throw existErr;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (denyCrossVenue(res, staff, existing, 'Promotion')) return;

    if (!canDo(staff, 'promotion.edit')) {
      return res.status(403).json({
        success: false,
        error: 'Owner Or Manager Role Required To Update Promotions',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const expectedUpdatedAt = readExpectedUpdatedAt(body, req.headers);
    if (expectedUpdatedAt && !timestampsMatch(existing.updated_at, expectedUpdatedAt)) {
      return sendConcurrentModification(res, existing.updated_at || null);
    }
    const updates = {};
    const allowedFields = [
      'name', 'description', 'promotion_type', 'prize_type', 'prize_value',
      'prize_description', 'start_date', 'end_date', 'days_of_week',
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
    // Map legacy payload aliases onto real commander_promotions columns so
    // PostgREST PGRST204 (nonexistent column) can never occur.
    if (updates.promotion_type === undefined && body.promo_type !== undefined) {
      updates.promotion_type = body.promo_type;
    }
    if (updates.prize_value === undefined && body.prize_amount !== undefined) {
      updates.prize_value = body.prize_amount;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, error: 'No Updates Provided' });
    }

    const normalizedUpdates = normalizePromotionFields(updates);
    if (normalizedUpdates.error) {
      return res.status(400).json({ success: false, error: normalizedUpdates.error });
    }
    const finalUpdates = { ...normalizedUpdates.value };

    // PR-P0-4: Keep status and is_active strictly synchronized
    if (finalUpdates.status !== undefined && finalUpdates.is_active === undefined) {
      finalUpdates.is_active = finalUpdates.status === 'active';
    } else if (finalUpdates.is_active !== undefined && finalUpdates.status === undefined) {
      finalUpdates.status = finalUpdates.is_active ? 'active' : 'paused';
    }

    if (
      (finalUpdates.is_active === false
        || (finalUpdates.status !== undefined && finalUpdates.status !== 'active'))
      && isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)
    ) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: 'Sample Floor Promotions Cannot Be Deactivated In Shared 24/7 Demo Mode.',
      });
    }

    finalUpdates.updated_at = nextUpdatedAt(existing.updated_at);

    let updateQuery = getSupabase()
      .from('commander_promotions')
      .update(finalUpdates)
      .eq('id', id)
      .eq('venue_id', existing.venue_id);
    if (expectedUpdatedAt) {
      updateQuery = updateQuery.eq('updated_at', existing.updated_at);
    }
    const { data: promotion, error } = await updateQuery
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .maybeSingle();

    if (error) throw error;
    if (!promotion && expectedUpdatedAt) {
      const { data: freshRow, error: freshErr } = await getSupabase()
        .from('commander_promotions')
        .select('updated_at')
        .eq('id', id)
        .eq('venue_id', existing.venue_id)
        .maybeSingle();
      if (freshErr) console.warn('[promotions/[id]] CAS readback failed:', freshErr.message || freshErr);
      return sendConcurrentModification(res, freshRow?.updated_at || null);
    }

    if (existing.status !== 'active' && promotion?.status === 'active' && promotion?.id) {
      try {
        await publishVenueSocialEvent(getSupabase(), {
          venueId: existing.venue_id,
          eventType: 'promotion_launched',
          data: {
            promotion_id: promotion.id,
            name: promotion.name,
            promotion_type: promotion.promotion_type,
            prize_value: promotion.prize_value,
            prize_description: promotion.prize_description,
            description: promotion.description,
            venue_name: promotion.poker_venues?.name || '',
          },
        });
      } catch (spErr) {
        console.warn('[promotions/[id]] social auto-post warning:', spErr?.message || spErr);
      }
    }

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
    const { data: existing, error: existErr } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();

    if (existErr) throw existErr;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (denyCrossVenue(res, staff, existing, 'Promotion')) return;
    if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: 'Sample Floor Promotions Cannot Be Deleted In Shared 24/7 Demo Mode.',
      });
    }

    if (!canDo(staff, 'promotion.delete')) {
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
