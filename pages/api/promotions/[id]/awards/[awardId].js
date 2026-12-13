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
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  draftPromoW2gTaxEvent,
  voidPromoW2gTaxEvents,
  enqueuePromoPayoutSlip,
  sendWinnerDigitalReceipt,
  sendOptedInBigWinRoomAlerts,
} from '../../../../../src/lib/commander/promotionCompliance';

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
  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
  try {
    const { data: award, error: awardErr } = await getSupabase()
      .from('commander_promotion_awards')
      .select('id, venue_id, status, prize_value, prize_description, approved_at, approved_by, metadata, award_type, player_id, player_name, promotion_id')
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

    idem = await beginPromoIdempotency(getSupabase(), req, res, {
      venueId: award.venue_id,
      operation: `promo.award.${action}`,
      intent: { promotion_id: String(promotionId), award_id: String(awardId), action },
    });
    if (idem.handled) return;

    const actorId = staff.id || staff.user_id || null;
    const nowIso = new Date().toISOString();
    const existingMeta = award.metadata && typeof award.metadata === 'object' ? award.metadata : {};
    const updates = { metadata: { ...existingMeta, updated_by: actorId, updated_at: nowIso } };

    let dualCustodyApprover = null;
    let eligibilityVerdict = null;

    if (action === 'approve' || action === 'pay') {
      const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
        venueId: award.venue_id,
        memberId: existingMeta.member_id || body.member_id || null,
        playerId: award.player_id || null,
      });
      if (eligibility.refused) {
        await idem.fail();
        return;
      }
      eligibilityVerdict = eligibility.verdict;
    }

    if (action === 'approve') {
      if (award.status !== 'pending') {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Can Only Approve Pending Awards' });
      }
      updates.status = 'approved';
      updates.approved_by = staff.id || null;
      updates.approved_at = nowIso;
    } else if (action === 'pay') {
      if (!['approved', 'pending'].includes(award.status)) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Can Only Pay Pending Or Approved Awards' });
      }
      const dual = await enforcePromoDualCustody(getSupabase(), req, res, {
        venueId: award.venue_id,
        amount: award.prize_value,
        actorStaff: staff,
        what: 'Promotion Award Payout',
      });
      if (!dual.ok) {
        await idem.fail();
        return;
      }
      dualCustodyApprover = dual.approver;
      if (dualCustodyApprover) {
        updates.metadata = { ...updates.metadata, dual_custody: dualCustodyApprover };
      }
      updates.status = 'paid';
      updates.paid_at = nowIso;
      if (!award.approved_at) {
        updates.approved_by = staff.id || null;
        updates.approved_at = nowIso;
      }
    } else if (action === 'void') {
      if (award.status === 'void') {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Award Already Voided' });
      }
      updates.status = 'void';
    }

    if (notes) {
      updates.notes = notes;
    }

    let updateQuery = getSupabase()
      .from('commander_promotion_awards')
      .update(updates)
      .eq('id', awardId)
      .eq('venue_id', award.venue_id);
    if (action === 'pay') {
      updateQuery = updateQuery.in('status', ['approved', 'pending']);
    }
    const { data: updatedAward, error } = await updateQuery
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:approved_by (id, display_name)
      `)
      .maybeSingle();

    if (error) throw error;
    if (!updatedAward && action === 'pay') {
      await idem.fail();
      return res.status(409).json({ success: false, error: 'Award Already Paid Or Updated' });
    }

    let w2gDraft = { event: null, reportable: false };
    let printJob = null;
    let winnerReceipt = null;
    let roomAlert = null;

    if (action === 'pay') {
      await recordAwardCagePayout(getSupabase(), { ...award, staffId: staff.id || null });
      w2gDraft = await draftPromoW2gTaxEvent(getSupabase(), {
        venueId: award.venue_id,
        eventType: award.award_type === 'high_hand' ? 'high_hand' : (award.award_type === 'bad_beat' ? 'bad_beat_jackpot' : 'promotion'),
        amount: award.prize_value,
        playerId: award.player_id || null,
        memberId: existingMeta.member_id || body.member_id || null,
        playerName: award.player_name || 'Winner',
        sourceKey: `award:${award.id}`,
        description: award.prize_description || 'Promotion Award',
        paidAt: nowIso,
      });
      [printJob, winnerReceipt, roomAlert] = await Promise.all([
        enqueuePromoPayoutSlip(getSupabase(), {
          venueId: award.venue_id,
          kind: award.award_type || 'promotion',
          winnerName: award.player_name || 'Winner',
          amount: award.prize_value,
          promotionName: award.prize_description || 'Promotion Award',
          paidAt: nowIso,
          paidBy: staff.display_name || staff.name || 'Manager',
          paidById: staff.id || null,
          dualCustodyApprover,
          w2gRequired: Boolean(w2gDraft.reportable),
          referenceId: `AW-${String(award.id).slice(0, 8)}`,
        }),
        sendWinnerDigitalReceipt(getSupabase(), {
          venueId: award.venue_id,
          playerId: award.player_id || null,
          memberId: existingMeta.member_id || body.member_id || null,
          winnerName: award.player_name || 'Winner',
          kind: award.award_type || 'promotion',
          amount: award.prize_value,
          promotionName: award.prize_description || 'Promotion Award',
          referenceId: String(award.id),
          paidAt: nowIso,
        }),
        sendOptedInBigWinRoomAlerts(getSupabase(), {
          venueId: award.venue_id,
          winnerUserId: eligibilityVerdict?.resolved_user_id || award.player_id || null,
          winnerName: award.player_name || '',
          kind: award.award_type || 'promotion',
          amount: award.prize_value,
          promotionName: award.prize_description || 'Promotion Award',
          referenceId: String(award.id),
        }),
      ]);
    } else if (action === 'void' && award.status === 'paid') {
      // Voiding a paid award voids its cage payout row too, so the drawer
      // expects the prize money back (it was not paid after all), and cleans
      // up any matching auto-drafted W-2G tax event.
      noteWrite(await getSupabase()
        .from('commander_cash_transactions')
        .update({ voided_at: nowIso, voided_by: staff.id || null, void_reason: 'Promotion Award Voided' })
        .eq('venue_id', award.venue_id)
        .eq('idempotency_key', `promo-payout:award:${award.id}`)
        .is('voided_at', null), 'awards:void-cage-payout', { venueId: award.venue_id });
      await voidPromoW2gTaxEvents(getSupabase(), {
        venueId: award.venue_id,
        sourceKey: `award:${award.id}`,
      });
    }

    // Counters come from the award rows: the database trigger also adds on
    // pay, so adjusting them here by hand double counted (promotionTotals.js).
    await recomputePromotionTotals(getSupabase(), promotionId, 'promotions/[id]/awards/[awardId]', award.venue_id);

    const payload = {
      success: true,
      award: updatedAward,
      dual_custody: dualCustodyApprover,
      w2g_event: w2gDraft.event,
      w2g_reportable: Boolean(w2gDraft.reportable),
      print_job_id: printJob?.id || null,
      winner_receipt: winnerReceipt,
      room_alert: roomAlert,
      data: {
        award: updatedAward,
        dual_custody: dualCustodyApprover,
        w2g_event: w2gDraft.event,
        w2g_reportable: Boolean(w2gDraft.reportable),
        print_job_id: printJob?.id || null,
        winner_receipt: winnerReceipt,
        room_alert: roomAlert,
      },
      message: ACTION_MESSAGES[action] || 'Award Updated',
    };
    await idem.commit(200, payload);
    return res.status(200).json(payload);
  } catch (error) {
    await idem.fail().catch(() => {});
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update award error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
