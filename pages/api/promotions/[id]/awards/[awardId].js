/**
 * Single Award API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * PUT / PATCH /api/commander/promotions/[id]/awards/[awardId] - Update award (approve/pay/void)
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../../src/lib/commander/writeGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ACTION_MESSAGES = {
  approve: 'Award Approved',
  pay: 'Award Marked Paid',
  void: 'Award Voided',
};

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardStaff(req, res); if (!_g) return;

    const { id: promotionId, awardId } = req.query;
    if (!promotionId || !awardId) {
      return res.status(400).json({ success: false, error: 'Promotion ID And Award ID Required' });
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      return updateAward(req, res, promotionId, awardId, _g);
    }

    res.setHeader('Allow', ['PUT', 'PATCH']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateAward(req, res, promotionId, awardId, staff) {
  try {
    const { data: award, error: awardErr } = await getSupabase()
      .from('commander_promotion_awards')
      .select('id, venue_id, status, prize_value, approved_at, approved_by, metadata')
      .eq('id', awardId)
      .eq('promotion_id', promotionId)
      .maybeSingle();

    if (awardErr) throw awardErr;
    if (!award) {
      return res.status(404).json({ success: false, error: 'Award Not Found' });
    }

    if (denyCrossVenue(res, staff, award, 'Promotion Award')) return;

    if (!['owner', 'manager'].includes(staff.role)) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Update Awards' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action, notes } = body;

    if (!action || !['approve', 'pay', 'void'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Valid Action Required: Approve, Pay, Or Void' });
    }

    const actorId = staff.id || staff.user_id || null;
    const nowIso = new Date().toISOString();
    const existingMeta = award.metadata && typeof award.metadata === 'object' ? award.metadata : {};
    const updates = { metadata: { ...existingMeta, updated_by: actorId, updated_at: nowIso } };

    if (action === 'approve') {
      if (award.status !== 'pending') {
        return res.status(400).json({ success: false, error: 'Can Only Approve Pending Awards' });
      }
      updates.status = 'approved';
      updates.approved_by = staff.id || null;
      updates.approved_at = nowIso;
    } else if (action === 'pay') {
      if (!['approved', 'pending'].includes(award.status)) {
        return res.status(400).json({ success: false, error: 'Can Only Pay Pending Or Approved Awards' });
      }
      updates.status = 'paid';
      updates.paid_at = nowIso;
      if (!award.approved_at) {
        updates.approved_by = staff.id || null;
        updates.approved_at = nowIso;
      }
    } else if (action === 'void') {
      if (award.status === 'void') {
        return res.status(400).json({ success: false, error: 'Award Already Voided' });
      }
      updates.status = 'void';
    }

    if (notes) {
      updates.notes = notes;
    }

    const { data: updatedAward, error } = await getSupabase()
      .from('commander_promotion_awards')
      .update(updates)
      .eq('id', awardId)
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:approved_by (id, display_name)
      `)
      .maybeSingle();

    if (error) throw error;

    // Decrement parent totals when voiding an active award
    if (action === 'void' && award.status !== 'void') {
      const { data: promo, error: promoErr } = await getSupabase()
        .from('commander_promotions')
        .select('total_awarded, total_value_awarded')
        .eq('id', promotionId)
        .maybeSingle();
      if (promoErr) console.error('[promotions/awards] promo totals lookup failed:', promoErr.message || promoErr);
      if (promo) {
        noteWrite(await getSupabase()
          .from('commander_promotions')
          .update({
            total_awarded: Math.max(0, Number(promo.total_awarded || 0) - 1),
            total_value_awarded: Math.max(0, Number(promo.total_value_awarded || 0) - Number(award.prize_value || 0)),
            updated_at: nowIso,
          })
          .eq('id', promotionId), 'promotions/[id]/awards/[awardId]:commander_promotions.update');
      }
    }

    return res.status(200).json({
      success: true,
      award: updatedAward,
      data: { award: updatedAward },
      message: ACTION_MESSAGES[action] || 'Award Updated',
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update award error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
