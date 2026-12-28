/**
 * Player Hand History Sessions API
 * GET /api/commander/hands/sessions
 * Returns sessions where player has hand history
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isRfidHandEmbargoCleared } from '../../../src/lib/commander/rfidHandEmbargo';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('hands/sessions');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    // Require authentication
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    try {
      const token = authHeader.replace('Bearer ', '');
      const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
      const user = authData?.user;

      if (authError || !user) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Invalid Token' }
        });
      }

      // Get games where player participated and has hand history
      // 2026-12-10 route audit (CMD-F): this listed the last closed games of
      // every room to any signed-in player as their own sessions. A player's
      // sessions are the games they held a seat in, the rule
      // /hands/game/[gameId] applies before it shows a game's hands.
      const { data: seatRows, error: seatErr } = await getSupabase()
        .from('commander_seats')
        .select('game_id')
        .eq('player_id', user.id)
        .limit(500);
      if (seatErr) {
        console.error('[hands/sessions] seat lookup error:', seatErr.message || seatErr);
        throw seatErr;
      }
      const playedGameIds = [...new Set((seatRows || []).map((r) => r.game_id).filter(Boolean))];
      if (playedGameIds.length === 0) {
        return res.status(200).json({ success: true, data: { sessions: [] } });
      }

      const { data: sessions, error } = await getSupabase()
        .from('commander_games')
        .select(`
          id,
          table_id,
          game_type,
          stakes,
          started_at,
          ended_at:closed_at,
          commander_tables!commander_games_table_id_fkey!inner(
            id,
            table_number,
            venue_id,
            poker_venues(id, name)
          )
        `)
        .eq('status', 'closed')
        .in('id', playedGameIds)
        .order('started_at', { ascending: false })
        .limit(20);

      if (error) {
        console.warn('Sessions error:', error);
        throw error;
      }

      // Get hand counts for each game (excluding un-elapsed RFID embargoed hands)
      const gameIds = sessions?.map(s => s.id) || [];
      const rfidOnly = String(req.query?.source || '').trim().toLowerCase() === 'rfid';

      const { data: handCounts, error: handCountsErr } = await getSupabase()
        .from('commander_hand_history')
        .select('game_id, rfid_captured, player_cards')
        .in('game_id', gameIds)
        .limit(500);
      if (handCountsErr) {
        console.error('[hands/sessions] hand counts query error:', handCountsErr.message || handCountsErr);
        throw handCountsErr;
      }

      const nowMs = Date.now();
      const countMap = {};
      const rfidCountMap = {};
      handCounts?.forEach(h => {
        if (!isRfidHandEmbargoCleared(h, nowMs)) return;
        countMap[h.game_id] = (countMap[h.game_id] || 0) + 1;
        if (h.rfid_captured === true) {
          rfidCountMap[h.game_id] = (rfidCountMap[h.game_id] || 0) + 1;
        }
      });

      // Format response
      const formattedSessions = sessions
        ?.filter(s => (rfidOnly ? (rfidCountMap[s.id] || 0) > 0 : (countMap[s.id] || 0) > 0))
        .map(session => {
          const duration = session.ended_at && session.started_at
            ? Math.round((new Date(session.ended_at) - new Date(session.started_at)) / 3600000)
            : 0;

          return {
            id: session.id,
            game_id: session.id,
            venue_name: session.commander_tables?.poker_venues?.name || 'Unknown Venue',
            game_type: `${session.stakes || ''} ${session.game_type || 'NLH'}`.trim(),
            hands_played: rfidOnly ? (rfidCountMap[session.id] || 0) : (countMap[session.id] || 0),
            rfid_hands_count: rfidCountMap[session.id] || 0,
            has_rfid_stream: (rfidCountMap[session.id] || 0) > 0,
            profit: 0, // Would need session tracking for actual profit
            duration_hours: duration,
            date: session.started_at
          };
        }) || [];

      return res.status(200).json({
        success: true,
        data: { sessions: formattedSessions }
      });

    } catch (error) {
      console.warn('Sessions API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Sessions' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
