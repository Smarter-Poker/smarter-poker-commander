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
import { recomputePromotionTotals } from '../../../../../src/lib/commander/promotionTotals';
import { recordAwardCagePayout } from '../../../../../src/lib/commander/cageTags';
import { noteWrite } from '../../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../../../src/lib/commander/promotionRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/[id]/awards/[awardId]');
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
      .select('id, venue_id, status, prize_value, approved_at, approved_by, metadata, award_type, player_name, promotion_id')
      .eq('id', awardId)
      .eq('promotion_id', promotionId)
      .maybeSingle();

    if (awardErr) throw awardErr;
    if (!award) {
      return res.status(404).json({ success: false, error: 'Award Not Found' });
    }

    if (denyCrossVenue(res, staff, award, 'Promotion Award')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action, notes } = body;

    // approve / pay / void each have their own rule in promotionRoles.js.
    if (!canDo(staff, ['approve', 'pay', 'void'].includes(action) ? `award.${action}` : 'award.pay')) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Update Awards' });
    }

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

    if (action === 'pay') {
      await recordAwardCagePayout(getSupabase(), { ...award, staffId: staff.id || null });
    } else if (action === 'void' && award.status === 'paid') {
      // Voiding a paid award voids its cage payout row too, so the drawer
      // expects the prize money back (it was not paid after all).
      noteWrite(await getSupabase()
        .from('commander_cash_transactions')
        .update({ voided_at: nowIso, voided_by: staff.id || null, void_reason: 'Promotion Award Voided' })
        .eq('venue_id', award.venue_id)
        .eq('idempotency_key', `promo-payout:award:${award.id}`)
        .is('voided_at', null), 'awards:void-cage-payout', { venueId: award.venue_id });
    }

    // Counters come from the award rows: the database trigger also adds on
    // pay, so adjusting them here by hand double counted (promotionTotals.js).
    await recomputePromotionTotals(getSupabase(), promotionId, 'promotions/[id]/awards/[awardId]', award.venue_id);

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
