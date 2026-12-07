/**
 * High Hands API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/high-hands - List high hands for venue
 * POST /api/commander/high-hands - Record new high hand
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, HIGH_HAND_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayRange, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { normalizeHandRank, comparableHandScore, stripPaidTag } from '../../../src/lib/commander/handScore';

export { normalizeHandRank, comparableHandScore };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

    if (req.method === 'GET') {
      // Dealers submit high hands from the table tablet (POST) but the board
      // itself is read by floor, desk and managers (wave-2 QA D-4).
      if (denyUnlessRole(res, _g, HIGH_HAND_VIEW_ROLES, 'The High-Hand Board')) return;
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
      .select('*', { count: 'exact' })
      .eq('venue_id', resolvedVenueId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (promotion_id) {
      query = query.eq('promotion_id', promotion_id);
    }

    const timeZone = await fetchVenueTimeZone(getSupabase(), resolvedVenueId);
    if (date) {
      // The venue's business day as instants, not UTC midnight to 23:59:59.
      const day = businessDayRange(String(date), timeZone);
      if (day) query = query.gte('created_at', day.start).lt('created_at', day.end);
    }

    if (search && String(search).trim()) {
      const term = String(search).trim().replace(/[%_,]/g, '');
      if (term) {
        query = query.or(`player_name.ilike.%${term}%,notes.ilike.%${term}%`);
      }
    }

    const { data, error, count } = await query;
    if (error) throw error;

    // Get current high hand scoped to the active interval (after last_period_closed_at / period_started_at,
    // floored at today's venue business day start) and excluding already-paid winning hands.
    const todayStart = businessDayStartISO(new Date(), timeZone);
    let intervalStart = todayStart;
    try {
      let promoQuery = getSupabase()
        .from('commander_promotions')
        .select('id, settings')
        .eq('venue_id', resolvedVenueId)
        .eq('promotion_type', 'high_hand')
        .eq('status', 'active')
        .limit(1);
      if (promotion_id) {
        promoQuery = getSupabase()
          .from('commander_promotions')
          .select('id, settings')
          .eq('venue_id', resolvedVenueId)
          .eq('id', promotion_id)
          .limit(1);
      }
      const { data: activePromoRows } = await promoQuery;
      const promoSettings = activePromoRows?.[0]?.settings;
      const periodCutoff = promoSettings?.period_started_at || promoSettings?.last_period_closed_at || null;
      if (periodCutoff && !Number.isNaN(new Date(periodCutoff).getTime()) && new Date(periodCutoff).getTime() > new Date(todayStart).getTime()) {
        intervalStart = new Date(periodCutoff).toISOString();
      }
    } catch { /* fallback to business day start */ }

    let verifiedQuery = getSupabase()
      .from('commander_high_hands')
      .select('*')
      .eq('venue_id', resolvedVenueId)
      .gte('created_at', intervalStart)
      .not('verified_at', 'is', null);
    if (promotion_id) {
      verifiedQuery = verifiedQuery.eq('promotion_id', promotion_id);
    }
    const { data: verifiedToday, error: verifiedErr } = await verifiedQuery;
    if (verifiedErr) throw verifiedErr;

    const currentHigh = (verifiedToday || [])
      .filter(h => !h.paid_at && !(typeof h.notes === 'string' && h.notes.includes('[PAID')))
      .reduce((best, h) => {
        if (!best) return h;
        const hScore = comparableHandScore(h.hand_rank);
        const bestScore = comparableHandScore(best.hand_rank);
        if (hScore > bestScore) return h;
        return best;
      }, null);

    const enrichedList = (data || []).map(enrichHighHandRow);
    const enrichedCurrent = enrichHighHandRow(currentHigh);

    return res.status(200).json({
      success: true,
      high_hands: enrichedList,
      current_high: enrichedCurrent,
      interval_start: intervalStart,
      total: count ?? enrichedList.length,
      limit,
      offset,
      data: {
        high_hands: enrichedList,
        current_high: enrichedCurrent,
        interval_start: intervalStart,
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

async function createHighHand(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      venue_id,
      promotion_id,
      player_id,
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

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'High Hand')) return;

    // Validate promotion_id belongs to this venue when supplied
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
    }

    const normalizedRank = normalizeHandRank(hand_rank);
    if (normalizedRank === null) {
      // hand_rank is NOT NULL in the database; reject here instead of a 500.
      return res.status(400).json({ success: false, error: 'A Recognized Hand Rank Is Required' });
    }
    const parsedTable = table_number !== undefined && table_number !== null && String(table_number).trim() !== ''
      ? parseInt(table_number, 10)
      : null;
    const parsedPrize = prize_amount !== undefined && prize_amount !== null && String(prize_amount).trim() !== ''
      ? Number(prize_amount)
      : null;

    const insertData = {
      venue_id: resolvedVenueId,
      promotion_id: promotion_id || null,
      player_id: player_id || null,
      player_name: trimmedName || null,
      notes: descriptionText,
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
    return res.status(201).json({
      success: true,
      high_hand: enriched,
      data: { high_hand: enriched },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create high hand error:', error?.message || error, error?.code || '');
    return res.status(500).json({ success: false, error: 'Failed To Record High Hand' });
  }
}
