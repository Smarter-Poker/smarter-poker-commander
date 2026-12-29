// @ts-check
/**
 * Promotion Awards API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions/[id]/awards - List awards for promotion
 * POST /api/commander/promotions/[id]/awards - Create award
 */
import { awardPaysCageCash, refusePromoPayoutIfIdExpired } from '../../../../src/lib/commander/promoPayoutIdStop';
import { refuseIfDayClosed } from '../../../../src/lib/commander/closedDayGuard';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../../src/lib/commander/auth';

const { guardStaff } = commanderAuth;
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { recomputePromotionTotals } from '../../../../src/lib/commander/promotionTotals';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { canDo } from '../../../../src/lib/commander/promotionRoles';
import { createSignedReceiptVerification } from '../../../../src/lib/commander/receiptVerification';
import { evaluatePromoPayout1099Gate } from '../../../../src/lib/commander/promo1099MiscAggregator';
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  validateFeltPhotoProof,
  draftPromoW2gTaxEvent,
  buildPromoPayoutSlipPayload,
  resolveMemberUserId,
  resolvePromoTaxContext,
  sendWinnerDigitalReceipt,
  sendOptedInBigWinRoomAlerts,
} from '../../../../src/lib/commander/promotionCompliance';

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
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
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

async function createAward(req, res, promotionId, terminalStaff) {
  /** @type {{ active: boolean, handled: boolean, commit: (httpStatus?: any, body?: any) => Promise<void>, fail: () => Promise<void>, [key: string]: any }} */
  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
  try {
    const resolvedActor = await resolveApprovingStaff(req, terminalStaff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
    }
    const staff = resolvedActor.staff;

    const { data: promotion, error: promoErr } = await getSupabase()
      .from('commander_promotions')
      .select('id, venue_id, name, promotion_type, prize_type, prize_value, total_awarded, total_value_awarded')
      .eq('id', promotionId)
      .maybeSingle();

    if (promoErr) throw promoErr;
    if (!promotion) {
      return res.status(404).json({ success: false, error: 'Promotion Not Found' });
    }

    if (denyCrossVenue(res, terminalStaff, promotion, 'Promotion')) return;

    if (!canDo(staff, 'award.record')) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Create Awards' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      player_id,
      member_id,
      player_name,
      prize_value = promotion.prize_value,
      prize_description,
      session_id,
      table_id,
      game_details,
      notes,
      auto_approve = false,
      mark_paid = false,
      photo_data_url,
      proof_photo_url,
    } = body;

    const trimmedName = player_name ? String(player_name).trim() : '';
    const rawNumericPrize = Number(prize_value);
    const numericPrize = Number.isFinite(rawNumericPrize)
      ? Math.round((rawNumericPrize + Number.EPSILON) * 100) / 100
      : NaN;

    idem = await beginPromoIdempotency(getSupabase(), req, res, {
      venueId: promotion.venue_id,
      operation: 'promo.award.create',
      intent: {
        promotion_id: String(promotionId),
        player_id: player_id || null,
        member_id: member_id || null,
        player_name: trimmedName,
        prize_value: Number.isFinite(numericPrize) ? numericPrize : null,
        mark_paid: Boolean(mark_paid),
      },
    });
    if (idem.handled) return;

    if (!trimmedName && !player_id && !member_id) {
      await idem.fail();
      return res.status(400).json({ success: false, error: 'Player Name Or ID Required' });
    }

    if (!Number.isFinite(numericPrize) || numericPrize <= 0) {
      await idem.fail();
      return res.status(400).json({ success: false, error: 'Valid Prize Value Required' });
    }

    const photoCheck = validateFeltPhotoProof(photo_data_url ?? proof_photo_url);
    if (!photoCheck.ok) {
      await idem.fail();
      return res.status(400).json({ success: false, code: 'INVALID_PROOF_PHOTO', error: photoCheck.error });
    }

    const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
      venueId: promotion.venue_id,
      memberId: member_id || null,
      playerId: player_id || null,
    });
    if (eligibility.refused) {
      await idem.fail();
      return;
    }

    let dualCustodyApprover = null;
    let w9OverrideAuditDigest = null;
    if (mark_paid) {
      const paysCage = awardPaysCageCash(promotion.promotion_type, promotion.prize_type);
      if (paysCage) {
        if ('guardCageSecondFactor' in commanderAuth
            && typeof commanderAuth.guardCageSecondFactor === 'function'
            && !(await commanderAuth.guardCageSecondFactor(req, res, staff))) {
          await idem.fail();
          return;
        }
        if (await refuseIfDayClosed(getSupabase(), res, promotion.venue_id)) {
          await idem.fail();
          return;
        }
      }
      const idStop = await refusePromoPayoutIfIdExpired(getSupabase(), req, res, {
        venueId: promotion.venue_id, actorStaff: staff, route: 'promotion_award_payout',
        winners: paysCage
          ? [{ memberId: member_id || null, playerId: player_id || null, amount: numericPrize }] : [],
        recordedKey: null,
      });
      if (!idStop.ok) {
        await idem.fail();
        return;
      }
      const dual = await enforcePromoDualCustody(getSupabase(), req, res, {
        venueId: promotion.venue_id,
        amount: numericPrize,
        actorStaff: staff,
        what: 'Promotion Award Payout',
      });
      if (!dual.ok) {
        await idem.fail();
        return;
      }
      dualCustodyApprover = dual.approver;

      const preTaxCtx = await resolvePromoTaxContext(getSupabase(), {
        venueId: promotion.venue_id,
        amount: numericPrize,
        paidAt: new Date().toISOString(),
      });
      const paysCashOrChips = !promotion.prize_type || ['cash', 'chips'].includes(String(promotion.prize_type).toLowerCase());
      if (paysCashOrChips && (!preTaxCtx.reportable || body.enforce_1099_misc_gate === true)) {
        const w9Gate = await evaluatePromoPayout1099Gate(getSupabase(), {
          venueId: promotion.venue_id,
          memberId: member_id || null,
          playerId: eligibility.verdict?.resolved_user_id || player_id || null,
          playerName: trimmedName || 'Winner',
          proposedAmountUsd: numericPrize,
          rawTin: body.w9_tin || body.tin || null,
          overrideReason: body.w9_override_reason || null,
          staffId: staff.id || null,
          staffName: staff.display_name || staff.name || null,
          staffRole: staff.role || null,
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
        if (w9Gate.override_applied && w9Gate.audit_witness_digest) {
          w9OverrideAuditDigest = w9Gate.audit_witness_digest;
        }
      }
    }

    const nowIso = new Date().toISOString();
    // When mark_paid is requested, insert as 'approved' first and route the
    // transition to 'paid' + cage payout + W-2G draft + print slip through the
    // single atomic fn_commander_promo_payout_atomic transaction.
    const initialStatus = mark_paid ? 'approved' : (auto_approve ? 'approved' : 'pending');
    const mergedGameDetails = photoCheck.url
      ? { ...(game_details && typeof game_details === 'object' ? game_details : {}), proof_photo_url: photoCheck.url }
      : (game_details || null);
    const metadata = {
      ...(member_id ? { member_id } : {}),
      ...(photoCheck.url ? { proof_photo_url: photoCheck.url } : {}),
      ...(dualCustodyApprover ? { dual_custody: dualCustodyApprover } : {}),
      ...(w9OverrideAuditDigest ? { w9_override_audit_sha256: w9OverrideAuditDigest } : {}),
    };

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
      game_details: mergedGameDetails,
      metadata: Object.keys(metadata).length > 0 ? metadata : null,
      status: initialStatus,
      approved_by: (auto_approve || mark_paid) ? (staff.id || null) : null,
      approved_at: (auto_approve || mark_paid) ? nowIso : null,
      paid_at: null,
      notes: notes || null,
    };

    const { data: insertedAward, error } = await getSupabase()
      .from('commander_promotion_awards')
      .insert(insertRow)
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url)
      `)
      .maybeSingle();

    if (error) throw error;

    let award = insertedAward;
    let w2gEvent = null;
    let w2gReportable = false;
    let cageTxId = null;
    let printJobId = null;
    let verificationToken = null;
    let verificationUrl = null;
    let winnerReceipt = null;
    let roomAlert = null;

    if (mark_paid && insertedAward) {
      const shouldRecordCage = awardPaysCageCash(promotion.promotion_type, promotion.prize_type);
      const resolvedPlayerId = eligibility.verdict?.resolved_user_id
        || await resolveMemberUserId(getSupabase(), promotion.venue_id, member_id || null, player_id || null)
        || player_id
        || null;
      const awardTaxType = promotion.promotion_type === 'high_hand'
        ? 'high_hand'
        : (promotion.promotion_type === 'bad_beat' ? 'bad_beat_jackpot' : 'promotion');
      const taxCtx = await resolvePromoTaxContext(getSupabase(), {
        venueId: promotion.venue_id,
        amount: numericPrize,
        paidAt: nowIso,
      });
      w2gReportable = Boolean(taxCtx.reportable);

      const signedReceipt = createSignedReceiptVerification({
        kind: 'award',
        id: insertedAward.id,
        venueId: promotion.venue_id,
        amount: numericPrize,
      });
      verificationToken = signedReceipt?.token || null;
      verificationUrl = signedReceipt?.url || null;

      const printPayload = buildPromoPayoutSlipPayload({
        kind: promotion.promotion_type || 'promotion',
        winnerName: trimmedName || insertedAward.player_name || 'Winner',
        amount: numericPrize,
        promotionName: promotion.name || 'Promotion Award',
        handDescription: prize_description || '',
        paidAt: nowIso,
        paidBy: staff.display_name || staff.name || 'Manager',
        dualCustodyApprover,
        w2gRequired: w2gReportable,
        referenceId: `AW-${insertedAward.id}`,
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

      const { data: rpcData, error: payErr } = await getSupabase().rpc('fn_commander_promo_payout_atomic', {
        p_venue_id: Number(promotion.venue_id),
        p_source_kind: 'award',
        p_record_id: insertedAward.id,
        p_action: 'pay',
        p_prize_amount: numericPrize,
        p_player_name: trimmedName || insertedAward.player_name || 'Winner',
        p_player_id: resolvedPlayerId || null,
        p_table_number: null,
        p_promotion_id: promotionId,
        p_staff_id: staff.id || null,
        p_staff_name: staff.display_name || staff.name || null,
        p_notes: notes || null,
        p_metadata: { ...metadata, receipt_paid_by_name: staff.display_name || staff.name || null },
        p_cage_idempotency_key: shouldRecordCage ? `promo-payout:award:${insertedAward.id}` : null,
        p_tax_event_type: awardTaxType,
        p_tax_event_date: taxCtx.eventDate,
        p_tax_threshold: taxCtx.threshold,
        p_print_payload: printPayload,
        p_now: nowIso,
        p_linked_promotion_id: null,
      });

      if (payErr) {
        await idem.fail();
        const errCode = String(payErr.code || '');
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
          return res.status(400).json({ success: false, error: payErr.message || 'Invalid Award Payout' });
        }
        throw payErr;
      }

      if (rpcData?.record && typeof rpcData.record === 'object') {
        award = { ...insertedAward, ...rpcData.record };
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
          console.warn('[promotions/[id]/awards] tax_event readback warning:', taxRowErr.message || taxRowErr);
        }
        w2gEvent = taxRow || {
          id: rpcData.tax_event_id,
          venue_id: Number(promotion.venue_id),
          player_id: resolvedPlayerId,
          event_type: awardTaxType,
          event_date: taxCtx.eventDate,
          gross_amount: numericPrize,
          w2g_generated: false,
        };
      } else if (!resolvedPlayerId && w2gReportable) {
        const walkInDraft = await draftPromoW2gTaxEvent(getSupabase(), {
          venueId: promotion.venue_id,
          eventType: awardTaxType,
          amount: numericPrize,
          playerId: null,
          memberId: member_id || null,
          playerName: trimmedName || award.player_name || 'Winner',
          sourceKey: `award:${award.id}`,
          description: prize_description || promotion.name || 'Promotion Award',
          paidAt: nowIso,
        });
        w2gEvent = walkInDraft.event;
      }

      [winnerReceipt, roomAlert] = await Promise.all([
        sendWinnerDigitalReceipt(getSupabase(), {
          venueId: promotion.venue_id,
          playerId: resolvedPlayerId || player_id || null,
          memberId: member_id || null,
          winnerName: trimmedName || award.player_name || 'Winner',
          kind: promotion.promotion_type || 'promotion',
          amount: numericPrize,
          promotionName: promotion.name || 'Promotion Award',
          referenceId: String(award.id),
          paidAt: nowIso,
        }),
        sendOptedInBigWinRoomAlerts(getSupabase(), {
          venueId: promotion.venue_id,
          winnerUserId: resolvedPlayerId || player_id || null,
          winnerName: trimmedName || award.player_name || '',
          kind: promotion.promotion_type || 'promotion',
          amount: numericPrize,
          promotionName: promotion.name || 'Promotion Award',
          referenceId: String(award.id),
        }),
      ]);
    }

    // Counters come from the award rows (see promotionTotals.js).
    await recomputePromotionTotals(getSupabase(), promotionId, 'promotions/[id]/awards', promotion.venue_id);

    let verification = null;
    try {
      if (award?.id && promotion?.venue_id) {
        verification = await createSignedReceiptVerification({
          kind: 'award',
          id: award.id,
          venueId: promotion.venue_id,
          amount: award.prize_value ?? award.amount ?? 0,
        });
      }
    } catch { /* non-fatal if signing secret unavailable in isolated test */ }
    const verifiedAward = verification
      ? {
          ...award,
          verification_token: verification.token,
          verification_url: verification.url,
          verification_qr_data_url: verification.verification_qr_data_url,
        }
      : award;
    const verifiedReceipt = winnerReceipt && verification
      ? {
          ...winnerReceipt,
          verification_token: verification.token,
          verification_url: verification.url,
          verification_qr_data_url: verification.verification_qr_data_url,
        }
      : winnerReceipt;

    const resolvedVerificationToken = verificationToken || verification?.token || null;
    const resolvedVerificationUrl = verificationUrl || verification?.url || null;
    const payload = {
      success: true,
      award: verifiedAward,
      dual_custody: dualCustodyApprover,
      cage_tx_id: cageTxId,
      w2g_event: w2gEvent,
      w2g_reportable: w2gReportable,
      print_job_id: printJobId,
      verification_token: resolvedVerificationToken,
      verification_url: resolvedVerificationUrl,
      winner_receipt: verifiedReceipt,
      room_alert: roomAlert,
      data: {
        award: verifiedAward,
        dual_custody: dualCustodyApprover,
        cage_tx_id: cageTxId,
        w2g_event: w2gEvent,
        w2g_reportable: w2gReportable,
        print_job_id: printJobId,
        verification_token: resolvedVerificationToken,
        verification_url: resolvedVerificationUrl,
        winner_receipt: verifiedReceipt,
        room_alert: roomAlert,
      },
      message: 'Promotion Award Recorded',
    };
    await idem.commit(201, payload);
    return res.status(201).json(payload);
  } catch (error) {
    await idem.fail().catch(() => {});
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create award error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
