/**
 * High Hand Detail API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/high-hands/:id - Get high hand details
 * PUT /api/commander/high-hands/:id - Update/verify/pay high hand
 * DELETE /api/commander/high-hands/:id - Delete high hand
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';

const { guardStaff } = commanderAuth;
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeHandRank, stripPaidTag, extractProofPhotoTag, attachProofPhotoTag } from '../../../src/lib/commander/handScore';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { resolveHighHandIntervalStart, isPaidHighHand } from '../../../src/lib/commander/highHandInterval';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { recomputePromotionTotals } from '../../../src/lib/commander/promotionTotals';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo, rolesFor } from '../../../src/lib/commander/promotionRoles';
import { announceBigWin } from '../../../src/lib/commander/bigWinTakeover';
import { refusePromoPayoutIfIdExpired } from '../../../src/lib/commander/promoPayoutIdStop';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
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
} from '../../../src/lib/commander/promotionCompliance';
import { UUID_RE, isValidRouteUuid } from '../../../src/lib/commander/uuidGuard';

export { UUID_RE };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('high-hands/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function enrichHighHandRow(row) {
  if (!row) return null;
  const rawNotes = row.notes || '';
  const isPaid = Boolean(row.paid_at || (typeof rawNotes === 'string' && rawNotes.includes('[PAID')));
  const proofPhotoUrl = extractProofPhotoTag(rawNotes);
  const cleanNotes = stripPaidTag(rawNotes);
  return {
    ...row,
    notes: cleanNotes,
    hand_description: stripPaidTag(row.hand_description || '') || cleanNotes || '',
    hand_cards: row.hand_cards || row.cards || null,
    proof_photo_url: proofPhotoUrl,
    is_paid: isPaid,
  };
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
    // Reading one high hand: the board roles. Verifying, paying, editing or
    // deleting one: floor and managers only (wave-2 QA D-4).
    if (req.method === 'GET'
      ? denyUnlessRole(res, _g, rolesFor('highhand.view'), 'The High-Hand Board')
      : denyUnlessRole(res, _g, rolesFor('highhand.edit'), 'Changing A High Hand')) return;

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !isValidRouteUuid(id, { allowLegacyTestStub: true })) {
      return res.status(400).json({ success: false, error: 'Valid High Hand UUID Required' });
    }

    if (req.method === 'GET') {
      return getHighHand(req, res, id, _g);
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      return updateHighHand(req, res, id, _g);
    }

    if (req.method === 'DELETE') {
      return deleteHighHand(req, res, id, _g);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'PATCH', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.warn('[high-hands/id API Error]', err?.message || err, err?.code || '');
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}

async function getHighHand(req, res, id, staff) {
  try {
    const { data: highHand, error } = await getSupabase()
      .from('commander_high_hands')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;

    if (!highHand) {
      return res.status(404).json({ success: false, error: 'High Hand Not Found' });
    }

    if (denyCrossVenue(res, staff, highHand, 'High Hand')) return;

    const enriched = enrichHighHandRow(highHand);
    return res.status(200).json({
      success: true,
      high_hand: enriched,
      data: { high_hand: enriched },
    });
  } catch (error) {
    console.warn('Get high hand error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateHighHand(req, res, id, terminalStaff) {
  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
  try {
    const resolvedActor = await resolveApprovingStaff(req, terminalStaff);
    if (resolvedActor.error) {
      return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
    }
    const staff = resolvedActor.staff;

    const { data: existing, error: getError } = await getSupabase()
      .from('commander_high_hands')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (getError) throw getError;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'High Hand Not Found' });
    }

    if (denyCrossVenue(res, terminalStaff, existing, 'High Hand')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      action,
      player_id,
      member_id,
      player_name,
      hand_description,
      hand_cards,
      board_cards,
      hand_rank,
      table_number,
      prize_amount,
      promotion_id,
      photo_data_url,
      proof_photo_url,
    } = body;

    if (['verify', 'pay', 'void'].includes(action)) {
      idem = await beginPromoIdempotency(getSupabase(), req, res, {
        venueId: existing.venue_id,
        operation: `highhand.${action}`,
        intent: {
          high_hand_id: String(id),
          action,
          prize_amount: prize_amount ?? null,
          promotion_id: promotion_id || existing.promotion_id || null,
          close_period: Boolean(body.close_period),
        },
      });
      if (idem.handled) return;
    }

    const photoCheck = validateFeltPhotoProof(photo_data_url ?? proof_photo_url);
    if (!photoCheck.ok) {
      await idem.fail();
      return res.status(400).json({ success: false, code: 'INVALID_PROOF_PHOTO', error: photoCheck.error });
    }

    let updates = {};
    let createdAward = null;
    const nowIso = new Date().toISOString();

    if (action === 'void') {
      return voidHighHand(res, existing, staff, nowIso, idem);
    }

    if (action === 'verify') {
      if (existing.verified_at) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'High Hand Already Verified' });
      }
      if (String(existing.status || '') === VOIDED_STATUS) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'A Voided High Hand Cannot Be Verified' });
      }
      const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
        venueId: existing.venue_id,
        memberId: member_id || null,
        playerId: existing.player_id || player_id || null,
      });
      if (eligibility.refused) {
        await idem.fail();
        return;
      }
      updates = {
        verified_by: staff.id || null,
        verified_at: nowIso,
        // Keep the status columns in step; other surfaces read them directly.
        verified: true,
        status: 'verified',
      };
      if (photoCheck.url) {
        updates.notes = attachProofPhotoTag(existing.notes || '', photoCheck.url);
      }
      if (prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== '') {
        const parsedPrize = typeof prize_amount === 'boolean' || typeof prize_amount === 'object'
          ? NaN
          : Number(prize_amount);
        if (!Number.isFinite(parsedPrize) || parsedPrize < 0 || parsedPrize > 1000000) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
        }
        updates.prize_amount = parsedPrize;
      }
    } else if (action === 'pay') {
      if (!canDo(staff, 'highhand.pay')) {
        await idem.fail();
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Mark High Hand Paid' });
      }
      if ('guardCageSecondFactor' in commanderAuth
          && typeof commanderAuth.guardCageSecondFactor === 'function'
          && !(await commanderAuth.guardCageSecondFactor(req, res, staff))) {
        await idem.fail();
        return;
      }
      if (await refuseIfDayClosed(getSupabase(), res, existing.venue_id)) {
        await idem.fail();
        return;
      }

      const existingNotes = existing.notes || '';
      const alreadyPaid = Boolean(existing.paid_at || existingNotes.includes('[PAID'));
      if (alreadyPaid) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'High Hand Already Marked Paid' });
      }
      if (String(existing.status || '') === VOIDED_STATUS) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'A Voided High Hand Cannot Be Paid' });
      }

      const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
        venueId: existing.venue_id,
        memberId: member_id || null,
        playerId: existing.player_id || player_id || null,
      });
      if (eligibility.refused) {
        await idem.fail();
        return;
      }

      const targetPromoId = promotion_id || existing.promotion_id || null;
      // Validate promotion_id belongs to this venue before any write
      if (promotion_id) {
        const { data: promoRow, error: promoErr } = await getSupabase()
          .from('commander_promotions')
          .select('id, venue_id')
          .eq('id', promotion_id)
          .maybeSingle();
        if (promoErr) throw promoErr;
        if (!promoRow) {
          await idem.fail();
          return res.status(404).json({ success: false, error: 'Promotion Not Found' });
        }
        if (denyCrossVenue(res, staff, promoRow, 'Promotion')) {
          await idem.fail();
          return;
        }
      } else if (existing.promotion_id) {
        const { data: promoRow, error: promoErr } = await getSupabase()
          .from('commander_promotions')
          .select('id, venue_id')
          .eq('id', existing.promotion_id)
          .maybeSingle();
        if (promoErr) throw promoErr;
        if (promoRow && denyCrossVenue(res, staff, promoRow, 'Promotion')) {
          await idem.fail();
          return;
        }
      }

      const hasExplicitPrize = prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== '';
      if (hasExplicitPrize) {
        const explicitPrize = typeof prize_amount === 'boolean' || typeof prize_amount === 'object'
          ? NaN
          : Number(prize_amount);
        if (!Number.isFinite(explicitPrize) || explicitPrize < 0 || explicitPrize > 1000000) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
        }
      }
      const rawFinalPrize = hasExplicitPrize
        ? Number(prize_amount)
        : Number(existing.prize_amount || 0);
      if (!Number.isFinite(rawFinalPrize) || rawFinalPrize < 0 || rawFinalPrize > 1000000) {
        await idem.fail();
        return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
      }
      const finalPrize = Math.round((rawFinalPrize + Number.EPSILON) * 100) / 100;

      // Expired-ID stop on the cash prize (promoPayoutIdStop.js), before dual custody and any write.
      const idStop = await refusePromoPayoutIfIdExpired(getSupabase(), req, res, {
        venueId: existing.venue_id, actorStaff: staff, route: 'high_hand_payout',
        winners: [{ memberId: member_id || null, playerId: existing.player_id || null, amount: finalPrize }],
        recordedKey: `promo-payout:high-hand:${existing.id}`,
      });
      if (!idStop.ok) {
        await idem.fail();
        return;
      }

      // Dual-Custody Second-Staff PIN Check when payout meets/exceeds venue threshold
      const dualCustody = await enforcePromoDualCustody(getSupabase(), req, res, {
        venueId: existing.venue_id,
        amount: finalPrize,
        actorStaff: staff,
        what: 'High Hand Payout',
      });
      if (!dualCustody.ok) {
        await idem.fail();
        return;
      }

      // Close Period pays the interval's winner once. When a hand in this
      // interval was already paid (from its row), refuse a second payout (O-9).
      if (req.body?.close_period) {
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), existing.venue_id);
        const intervalStart = await resolveHighHandIntervalStart(getSupabase(), {
          venueId: existing.venue_id,
          promotionId: targetPromoId,
          timeZone,
          rolloverHour,
        });
        let paidQ = getSupabase()
          .from('commander_high_hands')
          .select('id, status, notes, verified_at')
          .eq('venue_id', existing.venue_id)
          .gte('created_at', intervalStart)
          .neq('id', existing.id)
          .limit(200);
        if (targetPromoId) paidQ = paidQ.eq('promotion_id', targetPromoId);
        const { data: intervalHands, error: intervalErr } = await paidQ;
        if (intervalErr) throw intervalErr;
        if ((intervalHands || []).some(isPaidHighHand)) {
          await idem.fail();
          return res.status(409).json({
            success: false,
            code: 'PERIOD_ALREADY_PAID',
            error: 'This Period Already Has A Paid Winner - Close The Period Without A Second Payout',
          });
        }
      }

      const resolvedProofUrl = photoCheck.url || extractProofPhotoTag(existingNotes);
      const paidTag = finalPrize > 0 ? `[PAID $${finalPrize}]` : '[PAID]';
      const notesWithProof = photoCheck.url
        ? attachProofPhotoTag(existingNotes, photoCheck.url)
        : existingNotes;
      const taggedNotes = notesWithProof ? `${notesWithProof} ${paidTag}` : paidTag;

      const awardMetadata = {
        high_hand_id: existing.id,
        ...(member_id ? { member_id } : {}),
        ...(resolvedProofUrl ? { proof_photo_url: resolvedProofUrl } : {}),
        ...(dualCustody.approver ? { dual_custody: dualCustody.approver } : {}),
      };

      const resolvedPlayerId = eligibility.verdict?.resolved_user_id
        || await resolveMemberUserId(getSupabase(), existing.venue_id, member_id || null, existing.player_id || null)
        || existing.player_id
        || null;
      const taxCtx = await resolvePromoTaxContext(getSupabase(), {
        venueId: existing.venue_id,
        amount: finalPrize,
        paidAt: nowIso,
      });
      if (finalPrize > 0 && (!taxCtx.reportable || req.body?.enforce_1099_misc_gate === true)) {
        const { evaluatePromoPayout1099Gate } = await import('../../../src/lib/commander/promo1099MiscAggregator');
        const w9Gate = await evaluatePromoPayout1099Gate(getSupabase(), {
          venueId: existing.venue_id,
          memberId: member_id || null,
          playerId: resolvedPlayerId || existing.player_id || null,
          playerName: existing.player_name || 'Winner',
          proposedAmountUsd: finalPrize,
          rawTin: req.body?.w9_tin || req.body?.tin || null,
          overrideReason: req.body?.w9_override_reason || null,
          staffId: staff.id || null,
          staffName: staff.display_name || staff.name || null,
          staffRole: staff.role || null,
          targetId: existing.id,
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
          awardMetadata.w9_override_audit_sha256 = w9Gate.audit_witness_digest;
        }
      }
      const signedReceipt = createSignedReceiptVerification({
        kind: 'hh',
        id: existing.id,
        venueId: existing.venue_id,
        amount: finalPrize,
      });
      const verificationToken = signedReceipt?.token || null;
      const verificationUrl = signedReceipt?.url || null;
      const printPayload = buildPromoPayoutSlipPayload({
        kind: 'high_hand',
        winnerName: existing.player_name || 'Winner',
        amount: finalPrize,
        promotionName: 'High Hand Promotion',
        tableNumber: existing.table_number || null,
        handDescription: stripPaidTag(existingNotes) || '',
        paidAt: nowIso,
        paidBy: staff.display_name || staff.name || 'Manager',
        dualCustodyApprover: dualCustody.approver,
        w2gRequired: Boolean(taxCtx.reportable),
        referenceId: `HH-${existing.id}`,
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

      // Single atomic DB transaction: status update + linked award + cage cash_out + W-2G draft + thermal print job.
      const { data: rpcData, error: paidErr } = await getSupabase().rpc('fn_commander_promo_payout_atomic', {
        p_venue_id: Number(existing.venue_id),
        p_source_kind: 'high_hand',
        p_record_id: existing.id,
        p_action: 'pay',
        p_prize_amount: finalPrize,
        p_player_name: existing.player_name || 'Winner',
        p_player_id: resolvedPlayerId || null,
        p_table_number: existing.table_number || null,
        p_promotion_id: targetPromoId || null,
        p_staff_id: staff.id || null,
        p_staff_name: staff.display_name || staff.name || null,
        p_notes: taggedNotes,
        p_metadata: awardMetadata,
        p_cage_idempotency_key: `promo-payout:high-hand:${existing.id}`,
        p_tax_event_type: 'high_hand',
        p_tax_event_date: taxCtx.eventDate,
        p_tax_threshold: taxCtx.threshold,
        p_print_payload: printPayload,
        p_now: nowIso,
        p_linked_promotion_id: targetPromoId || null,
      });

      if (paidErr) {
        await idem.fail();
        const errCode = String(paidErr.code || '');
        if (errCode === 'P0002') {
          return res.status(404).json({ success: false, error: 'High Hand Not Found' });
        }
        if (errCode === '23505') {
          return res.status(409).json({
            success: false,
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            error: 'Idempotency Key Conflict',
          });
        }
        if (errCode === 'P0001') {
          const msgLower = String(paidErr.message || '').toLowerCase();
          if (msgLower.includes('rejected') || msgLower.includes('void')) {
            return res.status(409).json({ success: false, error: 'Rejected High Hand Cannot Be Paid' });
          }
          return res.status(409).json({ success: false, error: 'High Hand Already Marked Paid' });
        }
        if (errCode === '22023') {
          return res.status(400).json({ success: false, error: paidErr.message || 'Invalid High Hand Payout' });
        }
        throw paidErr;
      }

      const finalRow = rpcData?.record || null;
      if (!finalRow) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'High Hand Already Marked Paid' });
      }

      // Linked promotion award is created atomically inside fn_commander_promo_payout_atomic.
      if (targetPromoId) {
        if (rpcData?.linked_award && typeof rpcData.linked_award === 'object') {
          createdAward = rpcData.linked_award;
        } else if (rpcData?.linked_award_id) {
          const { data: awardRow, error: awardReadErr } = await getSupabase()
            .from('commander_promotion_awards')
            .select('*')
            .eq('id', rpcData.linked_award_id)
            .maybeSingle();
          if (awardReadErr) {
            console.warn('[high-hands/id] Linked award readback warning:', awardReadErr.message || awardReadErr);
          } else if (awardRow) {
            createdAward = awardRow;
          }
        }
        // Counters come from the award rows (promotionTotals.js).
        await recomputePromotionTotals(getSupabase(), targetPromoId, 'high-hands/[id]', existing.venue_id);
      }

      const enriched = enrichHighHandRow({ ...finalRow, paid_at: finalRow?.paid_at || nowIso });
      const cageRecorded = Boolean(rpcData?.cage_tx_id);
      const printJobId = rpcData?.print_job_id || null;

      // Linked-player W-2G is drafted atomically inside fn_commander_promo_payout_atomic;
      // walk-in winners (no linked player_id) still receive an idempotent W-2G draft.
      let w2gEvent = null;
      if (rpcData?.tax_event_id) {
        const { data: taxRow, error: taxRowErr } = await getSupabase()
          .from('commander_tax_events')
          .select('*')
          .eq('id', rpcData.tax_event_id)
          .maybeSingle();
        if (taxRowErr) {
          console.warn('[high-hands/id] tax_event readback warning:', taxRowErr.message || taxRowErr);
        }
        w2gEvent = taxRow || {
          id: rpcData.tax_event_id,
          venue_id: Number(existing.venue_id),
          player_id: resolvedPlayerId,
          event_type: 'high_hand',
          event_date: taxCtx.eventDate,
          gross_amount: finalPrize,
          w2g_generated: false,
        };
      } else if (!resolvedPlayerId && taxCtx.reportable) {
        const walkInDraft = await draftPromoW2gTaxEvent(getSupabase(), {
          venueId: existing.venue_id,
          eventType: 'high_hand',
          amount: finalPrize,
          playerId: null,
          memberId: member_id || null,
          playerName: enriched.player_name || existing.player_name || 'Winner',
          sourceKey: `high-hand:${existing.id}`,
          description: enriched.hand_description || 'High Hand Winner',
          paidAt: nowIso,
        });
        w2gEvent = walkInDraft.event;
      }

      // Digital winner receipt and opted-in big-win alerts (non-blocking)
      const [winnerReceipt, roomAlert] = await Promise.all([
        sendWinnerDigitalReceipt(getSupabase(), {
          venueId: existing.venue_id,
          playerId: resolvedPlayerId || existing.player_id || null,
          memberId: member_id || null,
          winnerName: enriched.player_name || existing.player_name || 'Winner',
          kind: 'high_hand',
          amount: finalPrize,
          promotionName: 'High Hand Promotion',
          referenceId: String(existing.id),
          paidAt: nowIso,
        }),
        sendOptedInBigWinRoomAlerts(getSupabase(), {
          venueId: existing.venue_id,
          winnerUserId: resolvedPlayerId || existing.player_id || null,
          winnerName: enriched.player_name || existing.player_name || '',
          kind: 'high_hand',
          amount: finalPrize,
          promotionName: 'High Hand Promotion',
          referenceId: String(existing.id),
        }),
      ]);

      // Non-blocking PII-redacted social feed auto-publish
      let socialPost = null;
      try {
        socialPost = await publishVenueSocialEvent(getSupabase(), {
          venueId: existing.venue_id,
          eventType: 'high_hand_winner',
          data: {
            high_hand_id: existing.id,
            player_name: enriched.player_name || existing.player_name || 'Player',
            prize_amount: Number.isFinite(finalPrize) ? finalPrize : 0,
            hand_description: enriched.hand_description || enriched.hand_rank || 'High Hand',
            table_number: enriched.table_number || existing.table_number || null,
          },
        });
      } catch (spErr) {
        console.warn('[high-hands/id] social auto-post warning:', spErr?.message || spErr);
      }

      // A period winner (Close Period And Award Winner) is shown on the room
      // TVs (bigWinTakeover.js; per room, on by default). A plain Mark Paid
      // of one hand is not a period winner and is not announced.
      const tvTakeover = req.body?.close_period
        ? await announceBigWin(req, getSupabase(), {
          venueId: existing.venue_id,
          kind: 'high_hand',
          winnerName: enriched.player_name || existing.player_name || '',
          amount: Number.isFinite(finalPrize) ? finalPrize : 0,
          detail: enriched.hand_description || '',
        })
        : null;

      const responsePayload = {
        success: true,
        high_hand: enriched,
        tv_takeover: tvTakeover,
        award: createdAward,
        linked_award_id: rpcData?.linked_award_id || createdAward?.id || null,
        social_post: socialPost,
        cage_recorded: cageRecorded,
        cage_tx_id: rpcData?.cage_tx_id || null,
        dual_custody: dualCustody.approver,
        w2g_event: w2gEvent,
        w2g_reportable: Boolean(taxCtx.reportable),
        print_job_id: printJobId,
        verification_token: verificationToken,
        verification_url: verificationUrl,
        winner_receipt: winnerReceipt,
        room_alert: roomAlert,
        data: {
          high_hand: enriched,
          award: createdAward,
          linked_award_id: rpcData?.linked_award_id || createdAward?.id || null,
          social_post: socialPost,
          cage_recorded: cageRecorded,
          cage_tx_id: rpcData?.cage_tx_id || null,
          dual_custody: dualCustody.approver,
          w2g_event: w2gEvent,
          w2g_reportable: Boolean(taxCtx.reportable),
          print_job_id: printJobId,
          verification_token: verificationToken,
          verification_url: verificationUrl,
          winner_receipt: winnerReceipt,
          room_alert: roomAlert,
        },
        message: 'High Hand Marked Paid',
      };
      await idem.commit(200, responsePayload);
      return res.status(200).json(responsePayload);
    } else {
      // 2026-12-10 route audit (CMD-I): a plain edit could rewrite the
      // winner, the prize or the notes of a hand already paid, and the notes
      // carry the [PAID] marker the pay path checks, so an edit could also
      // clear it. A paid hand is a settled record: it is not edited here.
      const existingNotesText = typeof existing.notes === 'string' ? existing.notes : '';
      if (existing.paid_at || String(existing.status || '') === 'paid' || existingNotesText.includes('[PAID')) {
        await idem.fail();
        return res.status(409).json({ success: false, error: 'A Paid High Hand Cannot Be Edited' });
      }
      if (player_id !== undefined) updates.player_id = player_id;
      if (player_name !== undefined) updates.player_name = player_name;
      if (hand_description !== undefined) {
        const keptPhoto = photoCheck.url || extractProofPhotoTag(existingNotesText);
        updates.notes = keptPhoto ? attachProofPhotoTag(hand_description, keptPhoto) : hand_description;
      } else if (photoCheck.url) {
        updates.notes = attachProofPhotoTag(existingNotesText, photoCheck.url);
      }
      if (hand_cards !== undefined) updates.cards = hand_cards;
      if (board_cards !== undefined) updates.board_cards = board_cards;
      if (hand_rank !== undefined) {
        const normalizedRank = normalizeHandRank(hand_rank);
        if (normalizedRank === null) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'A Recognized Hand Rank Is Required' });
        }
        updates.hand_rank = String(normalizedRank);
      }
      if (table_number !== undefined) {
        const parsedTable = table_number !== null && String(table_number).trim() !== ''
          ? parseInt(table_number, 10)
          : null;
        updates.table_number = Number.isFinite(parsedTable) && parsedTable > 0 ? parsedTable : null;
      }
      if (prize_amount !== undefined) {
        const parsedPrize = prize_amount !== null && String(prize_amount).trim() !== ''
          ? (typeof prize_amount === 'boolean' || typeof prize_amount === 'object' ? NaN : Number(prize_amount))
          : null;
        if (parsedPrize !== null && (!Number.isFinite(parsedPrize) || parsedPrize < 0 || parsedPrize > 1000000)) {
          await idem.fail();
          return res.status(400).json({ success: false, error: 'Prize Must Be Between 0 And 1,000,000' });
        }
        updates.prize_amount = parsedPrize;
      }
    }

    if (Object.keys(updates).length === 0) {
      await idem.fail();
      return res.status(400).json({ success: false, error: 'No Updates Provided' });
    }

    const { data: highHand, error } = await getSupabase()
      .from('commander_high_hands')
      .update(updates)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) throw error;

    const enriched = enrichHighHandRow(highHand);
    let tvTakeover = null;
    if (action === 'verify') {
      try {
        const { data: vSettings, error: vErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('desk_customization')
          .eq('venue_id', existing.venue_id)
          .maybeSingle();
        if (vErr) {
          console.warn('[high-hands/verify] tv_automation lookup warning:', vErr.message || vErr);
        } else {
          const tvAuto = vSettings?.desk_customization?.tc_config?.tv_automation;
          if (tvAuto && tvAuto.auto_high_hand_takeover === true) {
            const prizeVal = Number(enriched.prize_amount ?? existing.prize_amount);
            tvTakeover = await announceBigWin(req, getSupabase(), {
              venueId: existing.venue_id,
              kind: 'high_hand',
              winnerName: enriched.player_name || existing.player_name || '',
              amount: Number.isFinite(prizeVal) && prizeVal > 0 ? prizeVal : 0,
              detail: enriched.hand_description || existing.hand_description || '',
              targetZone: tvAuto.high_hand_takeover_zone || null,
              durationSeconds: 15,
            });
          }
        }
      } catch (tvErr) {
        console.warn('[high-hands/verify] auto TV takeover warning:', tvErr?.message || tvErr);
      }
    }
    const okPayload = {
      success: true,
      high_hand: enriched,
      data: {
        high_hand: enriched,
        ...(tvTakeover ? { tv_takeover: tvTakeover } : {}),
      },
    };
    await idem.commit(200, okPayload);
    return res.status(200).json(okPayload);
  } catch (error) {
    await idem.fail().catch(() => {});
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update high hand error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Void Hand (2026-12-11). A hand verified by mistake could not be removed:
 * Delete refuses verified hands and there was no un-verify, so it stayed the
 * leader on the board and every TV until the period closed. An owner or a
 * manager can now void a verified hand that has NOT been paid. The row is
 * kept (status 'rejected', one of the values the live CHECK on
 * commander_high_hands.status accepts, scripts/ci/commander-check-constraints.json)
 * and loses its verification. Every reader of the board, the TVs, the dealer
 * tablets, the period winner and the High Hand leaderboards counts only rows
 * with verified_at set, so the hand leaves all of them. A paid hand is a
 * settled record and is never voided here; the write only lands while the
 * row still holds the notes and status that were read, so a payout that
 * lands first wins and the void answers 409.
 */
const VOIDED_STATUS = 'rejected';

async function voidHighHand(res, existing, staff, nowIso, idem = { commit: async () => {}, fail: async () => {} }) {
  if (!canDo(staff, 'highhand.void')) {
    await idem.fail();
    return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Void A High Hand' });
  }
  if (isPaidHighHand(existing)) {
    await idem.fail();
    return res.status(409).json({ success: false, error: 'A Paid High Hand Cannot Be Voided' });
  }
  if (String(existing.status || '') === VOIDED_STATUS) {
    await idem.fail();
    return res.status(400).json({ success: false, error: 'High Hand Already Voided' });
  }
  if (!existing.verified_at) {
    await idem.fail();
    return res.status(400).json({ success: false, error: 'Only A Verified High Hand Is Voided. Delete An Unverified One.' });
  }

  // Single-statement atomic CAS transition: unpaid verified hands have no cage
  // or W-2G rows, and requiring status != 'paid' plus the read status/notes in
  // one UPDATE guarantees a concurrent payout can never be overwritten to
  // 'rejected' (zero TOCTOU window).
  let write = getSupabase()
    .from('commander_high_hands')
    .update({
      status: VOIDED_STATUS,
      verified: false,
      verified_at: null,
      verified_by: null,
      updated_at: nowIso,
    })
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id)
    .neq('status', 'paid');
  if (existing.notes === null || existing.notes === undefined) {
    write = write.is('notes', null);
  } else if (String(existing.notes).length <= 1024) {
    write = write.eq('notes', existing.notes);
  } else if (existing.updated_at) {
    write = write.eq('updated_at', existing.updated_at);
  }
  write = existing.status === null || existing.status === undefined
    ? write.is('status', null)
    : write.eq('status', existing.status);
  const { data: rows, error } = await write.select('*');
  if (error) throw error;
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) {
    await idem.fail();
    return res.status(409).json({ success: false, error: 'High Hand Changed While Voiding. Refresh And Try Again.' });
  }
  const enriched = enrichHighHandRow(row);
  const voidPayload = {
    success: true,
    high_hand: enriched,
    data: {
      high_hand: enriched,
    },
    message: 'High Hand Voided',
  };
  await idem.commit(200, voidPayload);
  return res.status(200).json(voidPayload);
}

async function deleteHighHand(req, res, id, staff) {
  try {
    const { data: existing, error: getError } = await getSupabase()
      .from('commander_high_hands')
      .select('venue_id, verified_at')
      .eq('id', id)
      .maybeSingle();

    if (getError) throw getError;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'High Hand Not Found' });
    }

    if (denyCrossVenue(res, staff, existing, 'High Hand')) return;

    if (!canDo(staff, 'highhand.delete')) {
      return res.status(403).json({ success: false, error: 'Only Managers Can Delete High Hands' });
    }

    if (existing.verified_at) {
      return res.status(400).json({ success: false, error: 'Cannot Delete Verified High Hands' });
    }

    const { error } = await getSupabase()
      .from('commander_high_hands')
      .delete()
      .eq('id', id);

    if (error) throw error;

    return res.status(200).json({ success: true, message: 'High Hand Deleted' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete high hand error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
