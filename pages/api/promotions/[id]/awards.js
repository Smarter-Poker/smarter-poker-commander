/**
 * Promotion Awards API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions/[id]/awards - List awards for promotion
 * POST /api/commander/promotions/[id]/awards - Create award
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { recomputePromotionTotals } from '../../../../src/lib/commander/promotionTotals';
import { recordAwardCagePayout } from '../../../../src/lib/commander/cageTags';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../../src/lib/commander/promotionRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/[id]/awards');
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

    const { id: promotionId } = req.query;
    if (!promotionId) {
      return res.status(400).json({ success: false, error: 'Promotion ID Required' });
    }

    if (req.method === 'GET') {
      return listAwards(req, res, promotionId, _g);
    }

    if (req.method === 'POST') {
      return createAward(req, res, promotionId, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listAwards(req, res, promotionId, staff) {
  try {
    const { status, limit: rawLimit = '50', offset: rawOffset = '0' } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 200);
    const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);

    const { data: promo, error: promoErr } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id')
      .eq('id', promotionId)
      .maybeSingle();
    if (promoErr) throw promoErr;
    if (!promo) return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    if (denyCrossVenue(res, staff, promo, 'Promotion')) return;

    let query = getSupabase()
      .from('commander_promotion_awards')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_promotions:promotion_id (id, name, promotion_type),
        commander_staff:approved_by (id, display_name)
      `, { count: 'exact' })
      .eq('promotion_id', promotionId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    const awards = data || [];
    return res.status(200).json({
      success: true,
      awards,
      total: count ?? awards.length,
      limit,
      offset,
      data: {
        awards,
        total: count ?? awards.length,
      },
    });
  } catch (error) {
    console.warn('List awards error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function createAward(req, res, promotionId, staff) {
  try {
    const { data: promotion, error: promoErr } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id, name, promotion_type, prize_type, prize_value, total_awarded, total_value_awarded')
      .eq('id', promotionId)
      .maybeSingle();

    if (promoErr) throw promoErr;
    if (!promotion) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (denyCrossVenue(res, staff, promotion, 'Promotion')) return;

    if (!canDo(staff, 'award.record')) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Create Awards' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      player_id,
      player_name,
      prize_value = promotion.prize_value,
      prize_description,
      session_id,
      table_id,
      game_details,
      notes,
      auto_approve = false,
      mark_paid = false,
    } = body;

    const trimmedName = player_name ? String(player_name).trim() : '';
    if (!trimmedName && !player_id) {
      return res.status(400).json({ success: false, error: 'Player Name Or ID Required' });
    }

    const numericPrize = Number(prize_value);
    if (!Number.isFinite(numericPrize) || numericPrize <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Prize Value Required' });
    }

    const nowIso = new Date().toISOString();
    const status = mark_paid ? 'paid' : (auto_approve ? 'approved' : 'pending');

    const insertRow = {
      promotion_id: promotionId,
      venue_id: promotion.venue_id,
      player_id: player_id || null,
      player_name: trimmedName || null,
      award_type: promotion.promotion_type,
      prize_value: numericPrize,
      prize_description: prize_description || `${promotion.name} Winner`,
      session_id: session_id || null,
      table_id: table_id || null,
      game_details: game_details || null,
      status,
      approved_by: (auto_approve || mark_paid) ? (staff.id || null) : null,
      approved_at: (auto_approve || mark_paid) ? nowIso : null,
      paid_at: mark_paid ? nowIso : null,
      notes: notes || null,
    };

    const { data: award, error } = await getSupabase()
      .from('commander_promotion_awards')
      .insert(insertRow)
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url)
      `)
      .maybeSingle();

    if (error) throw error;

    if (status === 'paid' && award) {
      await recordAwardCagePayout(getSupabase(), { ...award, staffId: staff.id || null });
    }

    // Counters come from the award rows (see promotionTotals.js).
    await recomputePromotionTotals(getSupabase(), promotionId, 'promotions/[id]/awards', promotion.venue_id);

    return res.status(201).json({
      success: true,
      award,
      data: { award },
      message: 'Promotion Award Recorded',
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create award error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
