/**
 * High Hands API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/high-hands - List high hands for venue
 * POST /api/commander/high-hands - Record new high hand
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead, shortDisplayName } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayRange } from '../../../src/lib/commander/businessDate';
import { resolveHighHandIntervalStart, periodWinner, isPaidHighHand } from '../../../src/lib/commander/highHandInterval';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { normalizeHandRank, comparableHandScore, stripPaidTag, extractProofPhotoTag, attachProofPhotoTag } from '../../../src/lib/commander/handScore';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { highHandPeriodState, intervalMinutesOf } from '../../../src/lib/commander/highHandPeriod';
import { canDo, rolesFor } from '../../../src/lib/commander/promotionRoles';
import {
  beginPromoIdempotency,
  refuseIneligiblePromoPlayer,
  validateFeltPhotoProof,
} from '../../../src/lib/commander/promotionCompliance';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';

export { normalizeHandRank, comparableHandScore };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('high-hands/index');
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

export async function memberNamesFor(supabase, rows) {
  const ids = [...new Set((rows || [])
    .filter((r) => r && r.player_id && !String(r.player_name || '').trim())
    .map((r) => r.player_id))];
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, display_name, username')
      .in('id', ids)
      .limit(500);
    if (error) throw error;
    return new Map((data || []).map((p) => [p.id, String(p.display_name || p.username || '').trim()]));
  } catch (err) {
    // The board still loads; those rows fall back to the page's own label.
    console.warn('[high-hands] member name lookup failed:', err?.message || err);
    return new Map();
  }
}

export function withMemberName(row, names) {
  if (!row || String(row.player_name || '').trim() || !row.player_id) return row;
  const name = names && names.get(row.player_id);
  return name ? { ...row, player_name: name } : row;
}

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!_g) return;

    if (req.method === 'GET') {
      // Dealers submit high hands from the table tablet (POST) but the board
      // itself is read by floor, desk, managers, and paired room TVs (wave-2 QA D-4).
      if (!_g.isTvDevice && denyUnlessRole(res, _g, rolesFor('highhand.view'), 'The High-Hand Board')) return;
      return listHighHands(req, res, _g);
    }

    if (req.method === 'POST') {
      return createHighHand(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.warn('[high-hands API Error]', err?.message || err, err?.code || '');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: 'Internal Server Error',
      });
    }
  }
}

async function listHighHands(req, res, staff) {
  try {
    const {
      venue_id,
      promotion_id,
      date,
      search,
      limit: rawLimit = '50',
      offset: rawOffset = '0',
    } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
    const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);

    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);
    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'High Hands')) return;

    let query = getSupabase()
      .from('commander_high_hands')
      .select('*', { count: 'exact' }).neq('commander_unlisted', true)
      .eq('venue_id', resolvedVenueId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (promotion_id) {
      query = query.eq('promotion_id', promotion_id);
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), resolvedVenueId);
    if (date) {
      // The venue's business day as instants, rollover hour included (r3
      // sweep 2026-12-11), not UTC midnight to 23:59:59.
      const day = businessDayRange(String(date), timeZone, rolloverHour);
      if (day) query = query.gte('created_at', day.start).lt('created_at', day.end);
    }

    if (search && String(search).trim()) {
      // Letters, digits, spaces, apostrophes and hyphens only: the term goes
      // inside an .or() filter string, where commas, dots and parentheses are
      // grammar (CMD-H, 2026-12-10).
      const term = String(search).trim().replace(/[^\p{L}\p{N}\s'-]/gu, '').slice(0, 60);
      if (term) {
        query = query.or(`player_name.ilike.%${term}%,notes.ilike.%${term}%`);
      }
    }

    const { data, error, count } = await query;
    if (error) throw error;

    // Get current high hand scoped to the active interval (after last_period_closed_at / period_started_at,
    // floored at today's venue business day start) and excluding already-paid winning hands.
    const intervalStart = await resolveHighHandIntervalStart(getSupabase(), {
      venueId: resolvedVenueId,
      promotionId: promotion_id || null,
      timeZone,
      rolloverHour,
    });

    let verifiedQuery = getSupabase()
      .from('commander_high_hands')
      .select('*').neq('commander_unlisted', true)
      .eq('venue_id', resolvedVenueId)
      .gte('created_at', intervalStart)
      .not('verified_at', 'is', null);
    if (promotion_id) {
      verifiedQuery = verifiedQuery.eq('promotion_id', promotion_id);
    }
    const { data: verifiedToday, error: verifiedErr } = await verifiedQuery;
    if (verifiedErr) throw verifiedErr;

    // Once a hand in this interval has been paid, the interval is awarded:
    // Close Period must not pay the next-best hand as well (O-9).
    const paidWinner = periodWinner(verifiedToday || []);
    const currentHigh = (verifiedToday || [])
      .filter(h => !isPaidHighHand(h))
      .reduce((best, h) => {
        if (!best) return h;
        const hScore = comparableHandScore(h.hand_rank);
        const bestScore = comparableHandScore(best.hand_rank);
        if (hScore > bestScore) return h;
        return best;
      }, null);

    // A hand recorded against a member account carries player_id and may
    // have no typed name; without this the board, the TVs and the export
    // all print "Unknown" for a known member.
    const names = await memberNamesFor(getSupabase(), [...(data || []), currentHigh, paidWinner]);
    const named = (row) => {
      const out = withMemberName(enrichHighHandRow(row), names);
      if (!out || !staff?.isTvDevice) return out;
      return { ...out, player_name: shortDisplayName(out.player_name) };
    };
    const enrichedList = (data || []).map(named);
    const enrichedCurrent = named(currentHigh);

    // Period end, evaluated on read (highHandPeriod.js). An ended period is
    // reported Ready To Award with its winner; it is not paid here.
    const period = await readPeriodState(getSupabase(), {
      venueId: resolvedVenueId, promotionId: promotion_id || null, timeZone, intervalStart, hands: verifiedToday || [],
    });
    if (period && period.winner) period.winner = named(period.winner);

    return res.status(200).json({
      success: true,
      high_hands: enrichedList,
      current_high: enrichedCurrent,
      interval_start: intervalStart,
      period_awarded: Boolean(paidWinner),
      period_winner: named(paidWinner),
      period,
      total: count ?? enrichedList.length,
      limit,
      offset,
      data: {
        high_hands: enrichedList,
        current_high: enrichedCurrent,
        interval_start: intervalStart,
        period_awarded: Boolean(paidWinner),
        period_winner: named(paidWinner),
        period,
        total: count ?? enrichedList.length,
      },
    });
  } catch (error) {
    console.warn('List high hands error:', error?.message || error, error?.code || '');
    return res.status(500).json({
      success: false,
      error: 'Failed To Load High Hands',
    });
  }
}

/**
 * The running period's end and, once it has ended, whether it is ready to
 * award. Reads the High Hand promotion; a failed read leaves the board
 * loading without it (period: null).
 */
export async function readPeriodState(supabase, { venueId, promotionId, timeZone, intervalStart, hands, now = new Date() }) {
  try {
    let q = supabase.from('commander_promotions')
      .select('id, name, promotion_type, status, prize_value, start_time, end_time, settings')
      .eq('venue_id', venueId)
      .limit(1);
    q = promotionId ? q.eq('id', promotionId) : q.eq('promotion_type', 'high_hand').eq('status', 'active');
    const { data, error } = await q;
    if (error) throw error;
    const promo = Array.isArray(data) ? data[0] : data;
    if (!promo) return null;
    const state = highHandPeriodState({ promo, now, timeZone, intervalStart, hands });
    const settings = promo.settings && typeof promo.settings === 'object' ? promo.settings : {};
    return {
      ...state,
      promotion_id: promo.id,
      interval_minutes: intervalMinutesOf(promo),
      prize_pool: Number(promo.prize_value || 0) + Number(settings.current_rollover || 0),
    };
  } catch (err) {
    console.warn('[high-hands] period state failed:', err?.message || err);
    return null;
  }
}

async function createHighHand(req, res, staff) {
  let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      venue_id,
      promotion_id,
      player_id,
      member_id,
      player_name,
      hand_description,
      notes,
      hand_cards,
      cards,
      board_cards,
      hand_rank,
      game_id,
      table_number,
      prize_amount,
      auto_verify = false,
      photo_data_url,
      proof_photo_url,
    } = body;

    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);
    const descriptionText = String(hand_description || notes || '').trim();
    const trimmedName = player_name ? String(player_name).trim() : '';

    if (!resolvedVenueId || !descriptionText) {
      return res.status(400).json({ success: false, error: 'Venue ID And Hand Description Required' });
    }

    if (!player_id && !trimmedName) {
      return res.status(400).json({ success: false, error: 'Player Name Or ID Required' });
    }

    if (trimmedName.length > 120 || descriptionText.length > 500) {
      return res.status(400).json({ success: false, error: 'Player Name Or Hand Description Is Too Long' });
    }

    // Validate explicit prize_amount up front so negative or non-finite values are
    // always rejected with HTTP 400 rather than silently coerced or skipped.
    const hasPrizeInput = prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== '';
    const parsedPrize = hasPrizeInput
      ? (typeof prize_amount === 'boolean' || typeof prize_amount === 'object' ? NaN : Number(prize_amount))
      : null;
    if (parsedPrize !== null && (!Number.isFinite(parsedPrize) || parsedPrize < 0 || parsedPrize > 1000000)) {
      return res.status(400).json({ success: false, error: 'Prize Amount Must Be Between 0 And 1,000,000' });
    }

    // CMD-H 2026-12-10: a dealer or brush tablet files a high-hand ALERT (no
    // prize, not verified) for the floor to confirm. Recording a hand already
    // verified, or with a prize, is the floor's call: the High Hands and
    // Promotions pages (owner, manager, admin, dual rate, floor). Any staff
    // session could record a verified hand with any prize, which then stands
    // as the period's leader on the room's TVs and in the pay flow.
    const wantsPrize = parsedPrize !== null && parsedPrize !== 0;
    if ((auto_verify || wantsPrize) && !canDo(staff, 'highhand.prize')) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Verifying A High Hand Or Setting Its Prize Is Not Available For Your Role',
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'High Hand')) return;

    idem = await beginPromoIdempotency(getSupabase(), req, res, {
      venueId: resolvedVenueId,
      operation: 'highhand.create',
      intent: {
        promotion_id: promotion_id || null,
        player_id: player_id || null,
        member_id: member_id || null,
        player_name: trimmedName || null,
        hand_description: descriptionText,
        hand_rank: hand_rank ?? null,
        table_number: table_number ?? null,
        prize_amount: parsedPrize,
      },
    });
    if (idem.handled) return;

    const photoCheck = validateFeltPhotoProof(photo_data_url ?? proof_photo_url);
    if (!photoCheck.ok) {
      await idem.fail();
      return res.status(400).json({ success: false, code: 'INVALID_PROOF_PHOTO', error: photoCheck.error });
    }

    const eligibility = await refuseIneligiblePromoPlayer(getSupabase(), res, {
      venueId: resolvedVenueId,
      memberId: member_id || null,
      playerId: player_id || null,
    });
    if (eligibility.refused) {
      await idem.fail();
      return;
    }

    // Validate promotion_id belongs to this venue when supplied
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
    }

    const normalizedRank = normalizeHandRank(hand_rank);
    if (normalizedRank === null) {
      // hand_rank is NOT NULL in the database; reject here instead of a 500.
      await idem.fail();
      return res.status(400).json({ success: false, error: 'A Recognized Hand Rank Is Required' });
    }
    const parsedTable = table_number !== undefined && table_number !== null && String(table_number).trim() !== ''
      ? parseInt(table_number, 10)
      : null;

    const storedNotes = photoCheck.url
      ? attachProofPhotoTag(descriptionText, photoCheck.url)
      : descriptionText;

    const insertData = {
      venue_id: resolvedVenueId,
      promotion_id: promotion_id || null,
      player_id: player_id || null,
      player_name: trimmedName || null,
      notes: storedNotes,
      cards: hand_cards || cards || null,
      board_cards: board_cards || null,
      hand_rank: normalizedRank !== null ? String(normalizedRank) : null,
      game_id: game_id || null,
      table_number: Number.isFinite(parsedTable) && parsedTable > 0 ? parsedTable : null,
      prize_amount: Number.isFinite(parsedPrize) && parsedPrize >= 0 ? parsedPrize : null,
    };

    if (auto_verify) {
      insertData.verified_by = staff.id || null;
      insertData.verified_at = new Date().toISOString();
      insertData.verified = true;
      insertData.status = 'verified';
    }

    const { data: highHand, error } = await getSupabase()
      .from('commander_high_hands')
      .insert(insertData)
      .select('*')
      .maybeSingle();

    if (error) throw error;

    const enriched = enrichHighHandRow(highHand);
    if (auto_verify && highHand?.id && highHand?.venue_id) {
      try {
        await publishVenueSocialEvent(getSupabase(), {
          venueId: highHand.venue_id,
          eventType: 'high_hand_winner',
          data: {
            high_hand_id: highHand.id,
            player_name: enriched.player_name || highHand.player_name || 'Player',
            prize_amount: Number.isFinite(Number(highHand.prize_amount)) ? Number(highHand.prize_amount) : 0,
            hand_description: enriched.hand_description || enriched.hand_rank || 'High Hand',
            table_number: enriched.table_number || highHand.table_number || null,
          },
        });
      } catch (spErr) {
        console.warn('[high-hands/index] social auto-post warning:', spErr?.message || spErr);
      }
    }
    let verification = null;
    try {
      if (highHand?.id && highHand?.venue_id) {
        verification = await createSignedReceiptVerification({
          kind: 'hh',
          id: highHand.id,
          venueId: highHand.venue_id,
          amount: highHand.prize_amount || 0,
        });
      }
    } catch { /* non-fatal if signing secret unavailable in isolated test */ }
    const enrichedWithVerify = verification
      ? {
          ...enriched,
          verification_token: verification.token,
          verification_url: verification.url,
          verification_qr_data_url: verification.verification_qr_data_url,
        }
      : enriched;
    const responsePayload = {
      success: true,
      high_hand: enrichedWithVerify,
      data: { high_hand: enrichedWithVerify },
    };
    await idem.commit(201, responsePayload);
    return res.status(201).json(responsePayload);
  } catch (error) {
    await idem.fail().catch(() => {});
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create high hand error:', error?.message || error, error?.code || '');
    return res.status(500).json({ success: false, error: 'Failed To Record High Hand' });
  }
}
