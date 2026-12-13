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
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  enforcePromoDualCustody,
  validateFeltPhotoProof,
  draftPromoW2gTaxEvent,
  enqueuePromoPayoutSlip,
  sendWinnerDigitalReceipt,
  sendOptedInBigWinRoomAlerts,
} from '../../../../src/lib/commander/promotionCompliance';
import { createSignedReceiptVerification } from '../../../../src/lib/commander/receiptVerification';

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
  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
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
    const numericPrize = Number(prize_value);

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
    if (mark_paid) {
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
    }

    const nowIso = new Date().toISOString();
    const status = mark_paid ? 'paid' : (auto_approve ? 'approved' : 'pending');
    const mergedGameDetails = photoCheck.url
      ? { ...(game_details && typeof game_details === 'object' ? game_details : {}), proof_photo_url: photoCheck.url }
      : (game_details || null);
    const metadata = {
      ...(member_id ? { member_id } : {}),
      ...(photoCheck.url ? { proof_photo_url: photoCheck.url } : {}),
      ...(dualCustodyApprover ? { dual_custody: dualCustodyApprover } : {}),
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

    let w2gDraft = { event: null, reportable: false };
    let printJob = null;
    let winnerReceipt = null;
    let roomAlert = null;

    if (status === 'paid' && award) {
      await recordAwardCagePayout(getSupabase(), { ...award, staffId: staff.id || null });
      w2gDraft = await draftPromoW2gTaxEvent(getSupabase(), {
        venueId: promotion.venue_id,
        eventType: promotion.promotion_type === 'high_hand' ? 'high_hand' : (promotion.promotion_type === 'bad_beat' ? 'bad_beat_jackpot' : 'promotion'),
        amount: numericPrize,
        playerId: player_id || null,
        memberId: member_id || null,
        playerName: trimmedName || award.player_name || 'Winner',
        sourceKey: `award:${award.id}`,
        description: prize_description || promotion.name || 'Promotion Award',
        paidAt: nowIso,
      });
      [printJob, winnerReceipt, roomAlert] = await Promise.all([
        enqueuePromoPayoutSlip(getSupabase(), {
          venueId: promotion.venue_id,
          kind: promotion.promotion_type || 'promotion',
          winnerName: trimmedName || award.player_name || 'Winner',
          amount: numericPrize,
          promotionName: promotion.name || 'Promotion Award',
          handDescription: prize_description || '',
          paidAt: nowIso,
          paidBy: staff.display_name || staff.name || 'Manager',
          paidById: staff.id || null,
          dualCustodyApprover,
          w2gRequired: Boolean(w2gDraft.reportable),
          referenceId: `AW-${String(award.id).slice(0, 8)}`,
        }),
        sendWinnerDigitalReceipt(getSupabase(), {
          venueId: promotion.venue_id,
          playerId: player_id || null,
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
          winnerUserId: eligibility.verdict?.resolved_user_id || player_id || null,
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

    const payload = {
      success: true,
      award: verifiedAward,
      dual_custody: dualCustodyApprover,
      w2g_event: w2gDraft.event,
      w2g_reportable: Boolean(w2gDraft.reportable),
      print_job_id: printJob?.id || null,
      winner_receipt: verifiedReceipt,
      room_alert: roomAlert,
      data: {
        award: verifiedAward,
        dual_custody: dualCustodyApprover,
        w2g_event: w2gDraft.event,
        w2g_reportable: Boolean(w2gDraft.reportable),
        print_job_id: printJob?.id || null,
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
