/**
 * Single Award API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * PUT / PATCH /api/commander/promotions/[id]/awards/[awardId] - Update award (approve/pay/void)
 */
import { awardPaysCageCash, refusePromoPayoutIfIdExpired } from '../../../../../src/lib/commander/promoPayoutIdStop';
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { recomputePromotionTotals } from '../../../../../src/lib/commander/promotionTotals';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../../../src/lib/commander/promotionRoles';
import { createSignedReceiptVerification } from '../../../../../src/lib/commander/receiptVerification';
import { evaluatePromoPayout1099Gate } from '../../../../../src/lib/commander/promo1099MiscAggregator';
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  draftPromoW2gTaxEvent,
  buildPromoPayoutSlipPayload,
  resolveMemberUserId,
  resolvePromoTaxContext,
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

    let updatedAward = null;
    let w2gEvent = null;
    let w2gReportable = false;
    let printJobId = null;
    let verificationToken = null;
    let verificationUrl = null;
    let winnerReceipt = null;
    let roomAlert = null;
    let taxVoidedCount = 0;
    let cageTxId = null;
    let linkedHighHandId = null;
    let linkedHighHandVoided = false;

    if (action === 'approve') {
      if (award.status !== 'pending') {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Can Only Approve Pending Awards' });
      }
      updates.status = 'approved';
      updates.approved_by = staff.id || null;
      updates.approved_at = nowIso;
      if (notes) {
        updates.notes = notes;
      }
      const { data: approvedRow, error } = await getSupabase()
        .from('commander_promotion_awards')
        .update(updates)
        .eq('id', awardId)
        .eq('venue_id', award.venue_id)
        .select(`
          *,
          profiles:player_id (id, display_name, avatar_url),
          commander_staff:approved_by (id, display_name)
        `)
        .maybeSingle();
      if (error) throw error;
      updatedAward = approvedRow;
    } else if (action === 'pay') {
      if (!['approved', 'pending'].includes(award.status)) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Can Only Pay Pending Or Approved Awards' });
      }
      // Whether this payout writes cage cash: a promotion that cannot be read
      // refuses (it used to pay with no cage row, so a cash award could leave
      // the drawer and Title 31 without a ledger row).
      let promotionReceiptName = 'Promotion Award';
      let shouldRecordCage = awardPaysCageCash(award.award_type, null);
      if (shouldRecordCage) {
        const { data: promoRow, error: promoErr } = await getSupabase()
          .from('commander_promotions')
          .select('name, prize_type')
          .eq('id', award.promotion_id || promotionId)
          .maybeSingle();
        if (promoErr) {
          console.error('[awards] promotion lookup for cage payout failed:', promoErr.message || promoErr);
          await idem.fail();
          return res.status(503).json({ success: false, code: 'PROMOTION_UNAVAILABLE', error: 'Could Not Read The Promotion For This Payout, Try Again' });
        }
        if (promoRow) {
          promotionReceiptName = promoRow.name || promotionReceiptName;
          shouldRecordCage = awardPaysCageCash(award.award_type, promoRow.prize_type);
        }
      }

      // Expired-ID stop on the cash prize (promoPayoutIdStop.js), before dual custody and any write.
      const idStop = await refusePromoPayoutIfIdExpired(getSupabase(), req, res, {
        venueId: award.venue_id, actorStaff: staff, route: 'promotion_award_payout',
        winners: shouldRecordCage
          ? [{ memberId: existingMeta.member_id || body.member_id || null, playerId: award.player_id || null, amount: Number(award.prize_value || 0) }] : [],
        recordedKey: `promo-payout:award:${award.id}`,
      });
      if (!idStop.ok) {
        await idem.fail();
        return;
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
      updates.metadata.receipt_paid_by_name = staff.display_name || staff.name || null;
      if (dualCustodyApprover) {
        updates.metadata = { ...updates.metadata, dual_custody: dualCustodyApprover };
      }

      const resolvedPlayerId = eligibilityVerdict?.resolved_user_id
        || await resolveMemberUserId(getSupabase(), award.venue_id, existingMeta.member_id || body.member_id || null, award.player_id || null)
        || award.player_id
        || null;
      const awardAmount = Math.round(((Number(award.prize_value || 0)) + Number.EPSILON) * 100) / 100;
      const awardTaxType = award.award_type === 'high_hand'
        ? 'high_hand'
        : (award.award_type === 'bad_beat' ? 'bad_beat_jackpot' : 'promotion');
      const taxCtx = await resolvePromoTaxContext(getSupabase(), {
        venueId: award.venue_id,
        amount: awardAmount,
        paidAt: nowIso,
      });
      w2gReportable = Boolean(taxCtx.reportable);

      if (shouldRecordCage && awardAmount > 0 && (!w2gReportable || body.enforce_1099_misc_gate === true)) {
        const w9Gate = await evaluatePromoPayout1099Gate(getSupabase(), {
          venueId: award.venue_id,
          memberId: existingMeta.member_id || body.member_id || null,
          playerId: resolvedPlayerId || award.player_id || null,
          playerName: award.player_name || 'Winner',
          proposedAmountUsd: awardAmount,
          rawTin: body.w9_tin || body.tin || null,
          overrideReason: body.w9_override_reason || null,
          staffId: staff.id || null,
          staffName: staff.display_name || staff.name || null,
          staffRole: staff.role || null,
          targetId: award.id,
        });
        if (w9Gate.blocked) {
          await idem.fail();
          return res.status(w9Gate.status).json({
            success: false,
            code: w9Gate.code,
            error: w9Gate.error,
            summary: w9Gate.summary,
          });
        }
        if (w9Gate.override_applied) {
          updates.metadata = {
            ...updates.metadata,
            w9_override_audit_sha256: w9Gate.audit_witness_digest,
          };
        }
      }

      const signedReceipt = createSignedReceiptVerification({
        kind: 'award',
        id: award.id,
        venueId: award.venue_id,
        amount: awardAmount,
      });
      verificationToken = signedReceipt?.token || null;
      verificationUrl = signedReceipt?.url || null;

      const printPayload = buildPromoPayoutSlipPayload({
        kind: award.award_type || 'promotion',
        winnerName: award.player_name || 'Winner',
        amount: awardAmount,
        promotionName: promotionReceiptName,
        handDescription: award.prize_description || notes || '',
        paidAt: nowIso,
        paidBy: staff.display_name || staff.name || 'Manager',
        dualCustodyApprover,
        w2gRequired: w2gReportable,
        referenceId: `AW-${award.id}`,
      });
      if (printPayload && signedReceipt) {
        if (Array.isArray(printPayload.receipts) && printPayload.receipts[0]) {
          printPayload.receipts[0].verification_token = signedReceipt.token;
          printPayload.receipts[0].verification_url = signedReceipt.url;
        }
        printPayload.meta = {
          ...(printPayload.meta || {}),
          verification_token: signedReceipt.token,
          verification_url: signedReceipt.url,
        };
      }

      const { data: rpcData, error } = await getSupabase().rpc('fn_commander_promo_payout_atomic', {
        p_venue_id: Number(award.venue_id),
        p_source_kind: 'award',
        p_record_id: award.id,
        p_action: 'pay',
        p_prize_amount: awardAmount,
        p_player_name: award.player_name || 'Winner',
        p_player_id: resolvedPlayerId || null,
        p_table_number: null,
        p_promotion_id: award.promotion_id || promotionId,
        p_staff_id: staff.id || null,
        p_staff_name: staff.display_name || staff.name || null,
        p_notes: notes || null,
        p_metadata: updates.metadata,
        p_cage_idempotency_key: shouldRecordCage ? `promo-payout:award:${award.id}` : null,
        p_tax_event_type: awardTaxType,
        p_tax_event_date: taxCtx.eventDate,
        p_tax_threshold: taxCtx.threshold,
        p_print_payload: printPayload,
        p_now: nowIso,
        p_linked_promotion_id: null,
      });

      if (error) {
        await idem.fail();
        const errCode = String(error.code || '');
        if (errCode === 'P0002') {
          return res.status(404).json({ success: false, error: 'Award Not Found' });
        }
        if (errCode === '23505') {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: 'Idempotency Key Conflict',
          });
        }
        if (errCode === 'P0001') {
          return res.status(409).json({ success: false, error: 'Award Already Paid Or Updated' });
        }
        if (errCode === '22023') {
          return res.status(400).json({ success: false, error: error.message || 'Invalid Award Payout' });
        }
        throw error;
      }

      updatedAward = rpcData?.record || null;
      if (!updatedAward) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'Award Already Paid Or Updated' });
      }
      cageTxId = rpcData?.cage_tx_id || null;
      printJobId = rpcData?.print_job_id || null;

      if (rpcData?.tax_event_id) {
        const { data: taxRow, error: taxRowErr } = await getSupabase()
          .from('commander_tax_events')
          .select('*')
          .eq('id', rpcData.tax_event_id)
          .maybeSingle();
        if (taxRowErr) {
          console.warn('[awards/awardId] tax_event readback warning:', taxRowErr.message || taxRowErr);
        }
        w2gEvent = taxRow || {
          id: rpcData.tax_event_id,
          venue_id: Number(award.venue_id),
          player_id: resolvedPlayerId,
          event_type: awardTaxType,
          event_date: taxCtx.eventDate,
          gross_amount: awardAmount,
          w2g_generated: false,
        };
      } else if (!resolvedPlayerId && w2gReportable) {
        const walkInDraft = await draftPromoW2gTaxEvent(getSupabase(), {
          venueId: award.venue_id,
          eventType: awardTaxType,
          amount: awardAmount,
          playerId: null,
          memberId: existingMeta.member_id || body.member_id || null,
          playerName: award.player_name || 'Winner',
          sourceKey: `award:${award.id}`,
          description: award.prize_description || 'Promotion Award',
          paidAt: nowIso,
        });
        w2gEvent = walkInDraft.event;
      }

      [winnerReceipt, roomAlert] = await Promise.all([
        sendWinnerDigitalReceipt(getSupabase(), {
          venueId: award.venue_id,
          playerId: resolvedPlayerId || award.player_id || null,
          memberId: existingMeta.member_id || body.member_id || null,
          winnerName: award.player_name || 'Winner',
          kind: award.award_type || 'promotion',
          amount: awardAmount,
          promotionName: award.prize_description || 'Promotion Award',
          referenceId: String(award.id),
          paidAt: nowIso,
        }),
        sendOptedInBigWinRoomAlerts(getSupabase(), {
          venueId: award.venue_id,
          winnerUserId: resolvedPlayerId || award.player_id || null,
          winnerName: award.player_name || '',
          kind: award.award_type || 'promotion',
          amount: awardAmount,
          promotionName: award.prize_description || 'Promotion Award',
          referenceId: String(award.id),
        }),
      ]);
    } else if (action === 'void') {
      if (award.status === 'void') {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Award Already Voided' });
      }
      const { data: rpcData, error } = await getSupabase().rpc('fn_commander_promo_payout_atomic', {
        p_venue_id: Number(award.venue_id),
        p_source_kind: 'award',
        p_record_id: award.id,
        p_action: 'void',
        p_prize_amount: null,
        p_player_name: award.player_name || null,
        p_player_id: award.player_id || null,
        p_table_number: null,
        p_promotion_id: award.promotion_id || promotionId,
        p_staff_id: staff.id || null,
        p_staff_name: staff.display_name || staff.name || null,
        p_notes: notes || null,
        p_metadata: updates.metadata,
        p_cage_idempotency_key: `promo-payout:award:${award.id}`,
        p_tax_event_type: null,
        p_tax_event_date: null,
        p_tax_threshold: 600,
        p_print_payload: null,
        p_now: nowIso,
        p_linked_promotion_id: null,
      });
      if (error) {
        await idem.fail();
        const errCode = String(error.code || '');
        if (errCode === 'P0002') {
          return res.status(404).json({ success: false, error: 'Award Not Found' });
        }
        if (errCode === '23505') {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: 'Idempotency Key Conflict',
          });
        }
        if (errCode === 'P0001') {
          return res.status(400).json({ success: false, error: 'Award Already Voided' });
        }
        throw error;
      }
      updatedAward = rpcData?.record || null;
      if (!updatedAward) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'Award Could Not Be Voided' });
      }
      cageTxId = rpcData?.cage_tx_id || null;
      taxVoidedCount = Number(rpcData?.tax_voided_count) || 0;
      linkedHighHandId = rpcData?.linked_high_hand_id || null;
      linkedHighHandVoided = Boolean(rpcData?.linked_high_hand_voided);
    }

    // Counters come from the award rows: the database trigger also adds on
    // pay, so adjusting them here by hand double counted (promotionTotals.js).
    await recomputePromotionTotals(getSupabase(), promotionId, 'promotions/[id]/awards/[awardId]', award.venue_id);

    const payload = {
      success: true,
      award: updatedAward,
      dual_custody: dualCustodyApprover,
      w2g_event: w2gEvent,
      w2g_reportable: w2gReportable,
      print_job_id: printJobId,
      verification_token: verificationToken,
      verification_url: verificationUrl,
      cage_tx_id: cageTxId,
      tax_voided_count: taxVoidedCount,
      linked_high_hand_id: linkedHighHandId,
      linked_high_hand_voided: linkedHighHandVoided,
      winner_receipt: winnerReceipt,
      room_alert: roomAlert,
      data: {
        award: updatedAward,
        dual_custody: dualCustodyApprover,
        w2g_event: w2gEvent,
        w2g_reportable: w2gReportable,
        print_job_id: printJobId,
        verification_token: verificationToken,
        verification_url: verificationUrl,
        cage_tx_id: cageTxId,
        tax_voided_count: taxVoidedCount,
        linked_high_hand_id: linkedHighHandId,
        linked_high_hand_voided: linkedHighHandVoided,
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
