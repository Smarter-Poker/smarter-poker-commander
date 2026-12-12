/**
 * High Hand Detail API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/high-hands/:id - Get high hand details
 * PUT /api/commander/high-hands/:id - Update/verify/pay high hand
 * DELETE /api/commander/high-hands/:id - Delete high hand
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeHandRank, stripPaidTag } from '../../../src/lib/commander/handScore';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import { recordPromoPayout } from '../../../src/lib/commander/cageTags';
import { resolveHighHandIntervalStart, isPaidHighHand } from '../../../src/lib/commander/highHandInterval';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { recomputePromotionTotals } from '../../../src/lib/commander/promotionTotals';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo, rolesFor } from '../../../src/lib/commander/promotionRoles';
import { announceBigWin } from '../../../src/lib/commander/bigWinTakeover';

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
  const cleanNotes = stripPaidTag(rawNotes);
  return {
    ...row,
    notes: cleanNotes,
    hand_description: stripPaidTag(row.hand_description || '') || cleanNotes || '',
    hand_cards: row.hand_cards || row.cards || null,
    is_paid: isPaid,
  };
}

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardStaff(req, res); if (!_g) return;
    // Reading one high hand: the board roles. Verifying, paying, editing or
    // deleting one: floor and managers only (wave-2 QA D-4).
    if (req.method === 'GET'
      ? denyUnlessRole(res, _g, rolesFor('highhand.view'), 'The High-Hand Board')
      : denyUnlessRole(res, _g, rolesFor('highhand.edit'), 'Changing A High Hand')) return;

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'High Hand ID Required' });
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

async function updateHighHand(req, res, id, staff) {
  try {
    const { data: existing, error: getError } = await getSupabase()
      .from('commander_high_hands')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (getError) throw getError;
    if (!existing) {
      return res.status(404).json({ success: false, error: 'High Hand Not Found' });
    }

    if (denyCrossVenue(res, staff, existing, 'High Hand')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      action,
      player_id,
      player_name,
      hand_description,
      hand_cards,
      board_cards,
      hand_rank,
      table_number,
      prize_amount,
      promotion_id,
    } = body;

    let updates = {};
    let createdAward = null;
    const nowIso = new Date().toISOString();

    if (action === 'void') {
      return voidHighHand(res, existing, staff, nowIso);
    }

    if (action === 'verify') {
      if (existing.verified_at) {
        return res.status(400).json({ success: false, error: 'High Hand Already Verified' });
      }
      if (String(existing.status || '') === VOIDED_STATUS) {
        return res.status(409).json({ success: false, error: 'A Voided High Hand Cannot Be Verified' });
      }
      updates = {
        verified_by: staff.id || null,
        verified_at: nowIso,
        // Keep the status columns in step; other surfaces read them directly.
        verified: true,
        status: 'verified',
      };
      if (prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== '') {
        const parsedPrize = typeof prize_amount === 'boolean' || typeof prize_amount === 'object'
          ? NaN
          : Number(prize_amount);
        if (!Number.isFinite(parsedPrize) || parsedPrize < 0 || parsedPrize > 1000000) {
          return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
        }
        updates.prize_amount = parsedPrize;
      }
    } else if (action === 'pay') {
      if (!canDo(staff, 'highhand.pay')) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Mark High Hand Paid' });
      }

      const existingNotes = existing.notes || '';
      const alreadyPaid = Boolean(existing.paid_at || existingNotes.includes('[PAID'));
      if (alreadyPaid) {
        return res.status(400).json({ success: false, error: 'High Hand Already Marked Paid' });
      }
      if (String(existing.status || '') === VOIDED_STATUS) {
        return res.status(409).json({ success: false, error: 'A Voided High Hand Cannot Be Paid' });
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
          return res.status(404).json({ success: false, error: 'Promotion Not Found' });
        }
        if (denyCrossVenue(res, staff, promoRow, 'Promotion')) return;
      } else if (existing.promotion_id) {
        const { data: promoRow, error: promoErr } = await getSupabase()
          .from('commander_promotions')
          .select('id, venue_id')
          .eq('id', existing.promotion_id)
          .maybeSingle();
        if (promoErr) throw promoErr;
        if (promoRow && denyCrossVenue(res, staff, promoRow, 'Promotion')) return;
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
          return res.status(409).json({
            success: false,
            code: 'PERIOD_ALREADY_PAID',
            error: 'This Period Already Has A Paid Winner - Close The Period Without A Second Payout',
          });
        }
      }

      const hasExplicitPrize = prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== '';
      if (hasExplicitPrize) {
        const explicitPrize = typeof prize_amount === 'boolean' || typeof prize_amount === 'object'
          ? NaN
          : Number(prize_amount);
        if (!Number.isFinite(explicitPrize) || explicitPrize < 0 || explicitPrize > 1000000) {
          return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
        }
      }
      const finalPrize = hasExplicitPrize
        ? Number(prize_amount)
        : Number(existing.prize_amount || 0);
      if (!Number.isFinite(finalPrize) || finalPrize < 0 || finalPrize > 1000000) {
        return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
      }

      const baseUpdates = {
        verified_by: existing.verified_by || staff.id || null,
        verified_at: existing.verified_at || nowIso,
        verified: true,
        status: 'paid',
        prize_amount: finalPrize,
      };

      const paidTag = finalPrize > 0 ? `[PAID $${finalPrize}]` : '[PAID]';
      const taggedNotes = existingNotes ? `${existingNotes} ${paidTag}` : paidTag;

      // Atomic optimistic transition on notes (handles SQL NULL cleanly to prevent concurrent double-payout)
      let paidQuery = getSupabase()
        .from('commander_high_hands')
        .update({ ...baseUpdates, notes: taggedNotes, updated_at: nowIso })
        .eq('id', id)
        .eq('venue_id', existing.venue_id);
      if (existing.notes === null || existing.notes === undefined) {
        paidQuery = paidQuery.is('notes', null);
      } else {
        paidQuery = paidQuery.eq('notes', existing.notes);
      }
      const { data: finalRow, error: paidErr } = await paidQuery
        .select('*')
        .maybeSingle();
      if (paidErr) throw paidErr;
      if (!finalRow) {
        return res.status(409).json({ success: false, error: 'High Hand Already Marked Paid' });
      }

      // Log linked payout in commander_promotion_awards if a promotion_id is known (deduped by High Hand ID)
      if (targetPromoId) {
        const awardNoteKey = `High Hand ID ${existing.id}`;
        const { data: dupAward, error: dupAwardErr } = await getSupabase()
          .from('commander_promotion_awards')
          .select('id')
          .eq('venue_id', existing.venue_id)
          .eq('promotion_id', targetPromoId)
          .eq('notes', awardNoteKey)
          .maybeSingle();

        if (dupAwardErr) {
          console.error('[high-hands/id] dupAward lookup failed:', dupAwardErr.message || dupAwardErr);
        } else if (!dupAward) {
          const { data: awardRow, error: awardErr } = await getSupabase()
            .from('commander_promotion_awards')
            .insert({
              promotion_id: targetPromoId,
              venue_id: existing.venue_id,
              player_id: existing.player_id || null,
              player_name: existing.player_name || 'Walk-In Player',
              award_type: 'high_hand',
              prize_value: Number.isFinite(finalPrize) && finalPrize > 0 ? finalPrize : 0,
              prize_description: stripPaidTag(existingNotes) || 'High Hand Winner',
              status: 'paid',
              approved_by: staff.id || null,
              approved_at: nowIso,
              paid_at: nowIso,
              notes: awardNoteKey,
            })
            .select('*')
            .maybeSingle();
          if (awardErr) {
            console.warn('[high-hands/id] Linked award insert warning:', awardErr.message || awardErr);
          } else if (awardRow) {
            createdAward = awardRow;
          }
        }
        // Counters come from the award rows (promotionTotals.js).
        await recomputePromotionTotals(getSupabase(), targetPromoId, 'high-hands/[id]', existing.venue_id);
      }

      // The prize leaves the cage: record it so the drawer reconciles
      // (QA 2026-12-07: high hand payouts left no cage row).
      const cagePayout = await recordPromoPayout(getSupabase(), {
        venueId: existing.venue_id,
        amount: finalPrize,
        playerName: existing.player_name,
        label: `High Hand${existing.table_number ? ` Table ${existing.table_number}` : ''}`,
        sourceKey: `high-hand:${existing.id}`,
        staffId: staff.id || null,
        tableNumber: existing.table_number,
      });

      const enriched = enrichHighHandRow({ ...finalRow, paid_at: finalRow?.paid_at || nowIso });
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

      return res.status(200).json({
        success: true,
        high_hand: enriched,
        tv_takeover: tvTakeover,
        award: createdAward,
        social_post: socialPost,
        cage_recorded: cagePayout.recorded || cagePayout.duplicate,
        data: { high_hand: enriched, award: createdAward, social_post: socialPost, cage_recorded: cagePayout.recorded || cagePayout.duplicate },
        message: 'High Hand Marked Paid',
      });
    } else {
      // 2026-12-10 route audit (CMD-I): a plain edit could rewrite the
      // winner, the prize or the notes of a hand already paid, and the notes
      // carry the [PAID] marker the pay path checks, so an edit could also
      // clear it. A paid hand is a settled record: it is not edited here.
      const existingNotesText = typeof existing.notes === 'string' ? existing.notes : '';
      if (existing.paid_at || String(existing.status || '') === 'paid' || existingNotesText.includes('[PAID')) {
        return res.status(409).json({ success: false, error: 'A Paid High Hand Cannot Be Edited' });
      }
      if (player_id !== undefined) updates.player_id = player_id;
      if (player_name !== undefined) updates.player_name = player_name;
      if (hand_description !== undefined) updates.notes = hand_description;
      if (hand_cards !== undefined) updates.cards = hand_cards;
      if (board_cards !== undefined) updates.board_cards = board_cards;
      if (hand_rank !== undefined) {
        const normalizedRank = normalizeHandRank(hand_rank);
        updates.hand_rank = normalizedRank !== null ? String(normalizedRank) : null;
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
          return res.status(400).json({ success: false, error: 'Prize Must Be Between 0 And 1,000,000' });
        }
        updates.prize_amount = parsedPrize;
      }
    }

    if (Object.keys(updates).length === 0) {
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
    return res.status(200).json({
      success: true,
      high_hand: enriched,
      data: { high_hand: enriched },
    });
  } catch (error) {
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

async function voidHighHand(res, existing, staff, nowIso) {
  if (!canDo(staff, 'highhand.void')) {
    return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Void A High Hand' });
  }
  if (isPaidHighHand(existing)) {
    return res.status(409).json({ success: false, error: 'A Paid High Hand Cannot Be Voided' });
  }
  if (String(existing.status || '') === VOIDED_STATUS) {
    return res.status(400).json({ success: false, error: 'High Hand Already Voided' });
  }
  if (!existing.verified_at) {
    return res.status(400).json({ success: false, error: 'Only A Verified High Hand Is Voided. Delete An Unverified One.' });
  }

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
    .eq('venue_id', existing.venue_id);
  write = existing.notes === null || existing.notes === undefined ? write.is('notes', null) : write.eq('notes', existing.notes);
  write = existing.status === null || existing.status === undefined ? write.is('status', null) : write.eq('status', existing.status);
  const { data: rows, error } = await write.select('*');
  if (error) throw error;
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) {
    return res.status(409).json({ success: false, error: 'High Hand Changed While Voiding. Refresh And Try Again.' });
  }
  const enriched = enrichHighHandRow(row);
  return res.status(200).json({
    success: true,
    high_hand: enriched,
    data: { high_hand: enriched },
    message: 'High Hand Voided',
  });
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
