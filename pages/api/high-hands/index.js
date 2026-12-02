/**
 * High Hands API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/high-hands - List high hands for venue
 * POST /api/commander/high-hands - Record new high hand
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayRange, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const RANK_NAME_TO_SCORE = {
  'royal flush': 10,
  'straight flush': 9,
  'four of a kind': 8,
  'quads': 8,
  'full house': 7,
  'flush': 6,
  'straight': 5,
  'three of a kind': 4,
  'trips': 4,
  'set': 4,
  'two pair': 3,
  'one pair': 2,
  'pair': 2,
  'high card': 1,
};

/**
 * Normalize hand_rank (numeric score, numeric string, or category name like
 * "Four of a Kind") into a clean numeric score for storage and sorting.
 * Exact evaluator scores (> 10, e.g. 7_141_300 for Aces full of Kings) are
 * preserved verbatim; legacy 1..10 scores and category names map to 1..10.
 */
export function normalizeHandRank(rawRank) {
  if (rawRank === null || rawRank === undefined || rawRank === '') return null;
  const num = Number(rawRank);
  if (Number.isFinite(num) && num > 0) {
    return Math.round(num);
  }
  const key = String(rawRank).trim().toLowerCase();
  if (RANK_NAME_TO_SCORE[key]) {
    return RANK_NAME_TO_SCORE[key];
  }
  for (const [label, score] of Object.entries(RANK_NAME_TO_SCORE)) {
    if (key.startsWith(label)) return score;
  }
  return null;
}

/**
 * Convert stored hand_rank (legacy 1..10 OR 7-digit evaluator score like
 * category * 1_000_000 + tiebreakers) onto a single comparable integer scale.
 * This guarantees Aces Full of Kings (7_141_300) beats Tens Full of Twos
 * (7_100_200), while legacy Four of a Kind (8 -> 8_000_000) still beats any
 * Full House.
 */
export function comparableHandScore(rawRank) {
  const n = normalizeHandRank(rawRank);
  if (!n) return 0;
  return n <= 10 ? n * 1000000 : n;
}

function enrichHighHandRow(row) {
  if (!row) return null;
  const notesText = row.notes || '';
  const isPaid = Boolean(row.paid_at || (typeof notesText === 'string' && notesText.includes('[PAID')));
  return {
    ...row,
    hand_description: row.hand_description || notesText || '',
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
      return listHighHands(req, res, _g);
    }

    if (req.method === 'POST') {
      return createHighHand(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.warn('[high-hands API Error]', err?.message || err, err?.code || '', err?.details || '', err?.hint || '');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Internal Server Error',
        details: err?.details || null,
        hint: err?.hint || null,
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

    if (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
      });
    }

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

    // Get current high hand (highest exact comparable score today).
    // hand_rank is TEXT holding a numeric score, so ordering in SQL sorts
    // lexicographically ("10" < "2"). Fetch today's verified hands and pick
    // the max by exact comparable score in JS.
    const todayStart = businessDayStartISO(new Date(), timeZone);
    let verifiedQuery = getSupabase()
      .from('commander_high_hands')
      .select('*')
      .eq('venue_id', resolvedVenueId)
      .gte('created_at', todayStart)
      .not('verified_at', 'is', null);
    if (promotion_id) {
      verifiedQuery = verifiedQuery.eq('promotion_id', promotion_id);
    }
    const { data: verifiedToday } = await verifiedQuery;

    const currentHigh = (verifiedToday || []).reduce((best, h) => {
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
      total: count ?? enrichedList.length,
      limit,
      offset,
      data: {
        high_hands: enrichedList,
        current_high: enrichedCurrent,
        total: count ?? enrichedList.length,
      },
    });
  } catch (error) {
    console.warn('List high hands error:', error?.message || error, error?.code || '', error?.details || '', error?.hint || '');
    return res.status(500).json({
      success: false,
      error: error?.message || 'Internal Server Error',
      details: error?.details || null,
      hint: error?.hint || null,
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

    if (!staff || staff === true || String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Record High Hands For This Venue',
      });
    }

    const normalizedRank = normalizeHandRank(hand_rank);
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
    console.warn('Create high hand error:', error?.message || error, error?.code || '', error?.details || '');
    return res.status(500).json({ success: false, error: error?.message || 'Internal Server Error' });
  }
}
