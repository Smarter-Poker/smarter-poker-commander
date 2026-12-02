/**
 * Promotions API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/promotions - List promotions (or ?resource=jackpots for progressive BBJ)
 * POST /api/commander/promotions - Create promotion (or resource='jackpot' for BBJ management)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

    if (req.method === 'GET') {
      if (req.query.resource === 'jackpots') {
        return listJackpots(req, res, _g);
      }
      return listPromotions(req, res, _g);
    }

    if (req.method === 'POST') {
      if (req.body && req.body.resource === 'jackpot') {
        return handleJackpotMutation(req, res, _g);
      }
      return createPromotion(req, res, _g);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listJackpots(req, res, staff) {
  try {
    const { venue_id } = req.query;
    if (venue_id && staff && staff !== true
        && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
      });
    }
    const resolvedVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : venue_id;

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    const { data, error } = await getSupabase()
      .from('commander_progressive_jackpots')
      .select('*')
      .eq('venue_id', resolvedVenueId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      // Graceful fallback if table is unavailable in an environment
      console.warn('List jackpots warning:', error.message || error);
      return res.status(200).json({
        success: true,
        jackpots: [],
        data: { jackpots: [] },
      });
    }

    const jackpots = data || [];
    return res.status(200).json({
      success: true,
      jackpots,
      data: { jackpots },
    });
  } catch (error) {
    console.warn('List jackpots error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleJackpotMutation(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action, venue_id, jackpot_id } = body;
    const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (!staff || staff === true || String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Manage Jackpots For This Venue',
      });
    }

    if (action === 'create_jackpot') {
      if (!['owner', 'manager'].includes(staff.role)) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required' });
      }
      const name = String(body.name || 'Bad Beat Jackpot').trim();
      const seedAmount = Math.max(0, Number(body.seed_amount || 0));
      const currentAmount = Math.max(0, Number(body.current_amount ?? seedAmount));
      const { data: jackpot, error } = await getSupabase()
        .from('commander_progressive_jackpots')
        .insert({
          venue_id: resolvedVenueId,
          name,
          current_amount: currentAmount,
          seed_amount: seedAmount,
          status: 'active',
        })
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return res.status(201).json({
        success: true,
        jackpot,
        data: { jackpot },
        message: 'Progressive Jackpot Created',
      });
    }

    if (!jackpot_id) {
      return res.status(400).json({ success: false, error: 'Jackpot ID Required' });
    }

    const { data: existing, error: fetchErr } = await getSupabase()
      .from('commander_progressive_jackpots')
      .select('*')
      .eq('id', jackpot_id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: 'Jackpot Not Found' });
    }
    if (String(existing.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    if (action === 'add_drop') {
      const dropAmount = Number(body.drop_amount);
      if (!Number.isFinite(dropAmount) || dropAmount <= 0) {
        return res.status(400).json({ success: false, error: 'Valid Drop Amount Required' });
      }
      const nextAmount = Number(existing.current_amount || 0) + dropAmount;
      const { data: updated, error } = await getSupabase()
        .from('commander_progressive_jackpots')
        .update({ current_amount: nextAmount })
        .eq('id', jackpot_id)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return res.status(200).json({
        success: true,
        jackpot: updated,
        data: { jackpot: updated },
        message: `Added $${dropAmount.toLocaleString()} Drop To Jackpot`,
      });
    }

    if (action === 'update_jackpot') {
      if (!['owner', 'manager'].includes(staff.role)) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required' });
      }
      const updates = {};
      if (body.name !== undefined) updates.name = String(body.name).trim();
      if (body.current_amount !== undefined) updates.current_amount = Math.max(0, Number(body.current_amount) || 0);
      if (body.seed_amount !== undefined) updates.seed_amount = Math.max(0, Number(body.seed_amount) || 0);
      if (body.status !== undefined) updates.status = body.status;
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, error: 'No Updates Provided' });
      }
      const { data: updated, error } = await getSupabase()
        .from('commander_progressive_jackpots')
        .update(updates)
        .eq('id', jackpot_id)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return res.status(200).json({
        success: true,
        jackpot: updated,
        data: { jackpot: updated },
        message: 'Jackpot Updated',
      });
    }

    if (action === 'payout_jackpot') {
      if (!['owner', 'manager'].includes(staff.role)) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required' });
      }
      const totalPayout = Number(body.payout_amount ?? existing.current_amount ?? 0);
      const loserPct = Number(body.loser_pct ?? 50);
      const winnerPct = Number(body.winner_pct ?? 25);
      const tablePct = Number(body.table_pct ?? 25);
      const tableSeats = Math.max(1, parseInt(body.table_seats, 10) || 6);
      const resetAmount = Math.max(0, Number(body.reset_amount ?? existing.seed_amount ?? 0));

      const loserShare = Math.round((totalPayout * loserPct) / 100);
      const winnerShare = Math.round((totalPayout * winnerPct) / 100);
      const tableShareTotal = Math.max(0, totalPayout - loserShare - winnerShare);
      const perSeatShare = Math.floor(tableShareTotal / tableSeats);

      const { data: updated, error } = await getSupabase()
        .from('commander_progressive_jackpots')
        .update({ current_amount: resetAmount })
        .eq('id', jackpot_id)
        .select('*')
        .maybeSingle();
      if (error) throw error;

      // Optionally record award under linked bad_beat promotion
      if (body.promotion_id) {
        const nowIso = new Date().toISOString();
        await getSupabase()
          .from('commander_promotion_awards')
          .insert({
            promotion_id: body.promotion_id,
            venue_id: resolvedVenueId,
            player_name: String(body.loser_name || 'Bad Beat Table').trim(),
            award_type: 'bad_beat',
            prize_value: totalPayout,
            prize_description: `BBJ Split: Loser $${loserShare.toLocaleString()} (${loserPct}%), Winner $${winnerShare.toLocaleString()} (${winnerPct}%), Table $${tableShareTotal.toLocaleString()} (${tablePct}% / ${tableSeats} Seats)`,
            status: 'paid',
            approved_by: staff.id || null,
            approved_at: nowIso,
            paid_at: nowIso,
            notes: body.notes || `Winner: ${body.winner_name || 'TBD'} | Table ${body.table_number || 'N/A'}`,
          });
      }

      const split = {
        total_payout: totalPayout,
        loser_share: loserShare,
        winner_share: winnerShare,
        table_share_total: tableShareTotal,
        per_seat_share: perSeatShare,
        table_seats: tableSeats,
        reset_amount: resetAmount,
      };

      return res.status(200).json({
        success: true,
        jackpot: updated,
        split,
        data: { jackpot: updated, split },
        message: `Jackpot Paid Out ($${totalPayout.toLocaleString()}) And Reset To $${resetAmount.toLocaleString()}`,
      });
    }

    return res.status(400).json({ success: false, error: 'Unsupported Jackpot Action' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Jackpot mutation error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listPromotions(req, res, staff) {
  try {
    const {
      venue_id,
      status = 'all',
      promotion_type,
      limit: rawLimit = '50',
      offset: rawOffset = '0',
    } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
    const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);

    if (venue_id && staff && staff !== true
        && staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' },
      });
    }

    const resolvedVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : venue_id;

    let query = getSupabase()
      .from('commander_promotions')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state, timezone)
      `, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (resolvedVenueId) {
      query = query.eq('venue_id', resolvedVenueId);
    }

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    if (promotion_type) {
      query = query.eq('promotion_type', promotion_type);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    // Auto-expire any active promos past their end_date in the venue's timezone,
    // keeping status and is_active strictly synchronized (PR-P0-4).
    const now = new Date();
    const expiredIds = (data || [])
      .filter(p => (p.status === 'active' || p.is_active) && p.end_date
        && String(p.end_date).slice(0, 10) < businessDateKey(now, venueTimeZone(p.poker_venues)))
      .map(p => p.id);

    if (expiredIds.length > 0) {
      await getSupabase()
        .from('commander_promotions')
        .update({ status: 'expired', is_active: false, updated_at: new Date().toISOString() })
        .in('id', expiredIds);
      data.forEach(p => {
        if (expiredIds.includes(p.id)) {
          p.status = 'expired';
          p.is_active = false;
        }
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        promotions: data || [],
        total: count ?? (data || []).length,
        limit,
        offset,
      },
    });
  } catch (error) {
    console.warn('List promotions error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function createPromotion(req, res, staff) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const resolvedVenueId = body.venue_id || (staff && staff !== true ? staff.venue_id : null);

    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    // PR-P0-2: Authorize directly from verified _g staff session (supports PIN staff + owners)
    if (!staff || staff === true || String(staff.venue_id) !== String(resolvedVenueId)) {
      return res.status(403).json({
        success: false,
        error: 'You Are Not Authorized To Create Promotions For This Venue',
      });
    }

    if (!['owner', 'manager'].includes(staff.role)) {
      return res.status(403).json({
        success: false,
        error: 'Owner Or Manager Role Required To Create Promotions',
      });
    }

    const {
      name,
      description,
      promotion_type,
      prize_type = 'cash',
      prize_value,
      prize_description,
      start_date,
      end_date,
      days_of_week,
      start_time,
      end_time,
      is_recurring = false,
      min_stakes,
      min_hours_played,
      min_buyin,
      game_types,
      qualifying_hands,
      status,
      is_active,
      is_featured = false,
      image_url,
      terms_conditions,
      settings = {},
    } = body;

    if (!name || !promotion_type) {
      return res.status(400).json({ success: false, error: 'Name And Promotion Type Are Required' });
    }

    // PR-P0-4: Keep status and is_active in lockstep on creation
    const resolvedStatus = status || (is_active === true ? 'active' : 'draft');
    const resolvedIsActive = resolvedStatus === 'active';

    const insertPayload = {
      venue_id: resolvedVenueId,
      name,
      description,
      promotion_type,
      prize_type,
      prize_value,
      prize_description,
      start_date,
      end_date,
      days_of_week,
      start_time,
      end_time,
      is_recurring,
      min_stakes,
      min_hours_played,
      min_buyin,
      game_types,
      qualifying_hands,
      status: resolvedStatus,
      is_active: resolvedIsActive,
      is_featured,
      image_url,
      terms_conditions,
      settings,
      created_by: staff.id || null,
    };

    const { data: promotion, error } = await getSupabase()
      .from('commander_promotions')
      .insert(insertPayload)
      .select(`
        *,
        poker_venues:venue_id (id, name)
      `)
      .maybeSingle();

    if (error) throw error;

    // Broadcast to realtime channel so TV displays auto-update (non-critical)
    try {
      const channel = getSupabase().channel('promotions-push');
      await channel.send({
        type: 'broadcast',
        event: 'new_promotion',
        payload: { id: promotion?.id, name: promotion?.name, venue_id: resolvedVenueId, promotion_type },
      });
      getSupabase().removeChannel(channel);
    } catch (broadcastErr) {
      console.warn('Broadcast notification failed (non-critical):', broadcastErr?.message || broadcastErr);
    }

    return res.status(201).json({
      success: true,
      promotion,
      data: { promotion },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create promotion error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
