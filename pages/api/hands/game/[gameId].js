/**
 * Get Hands from Game API
 * GET /api/commander/hands/game/[gameId]
 * Per API_REFERENCE.md: /hands/:gameId
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  isRfidHandEmbargoCleared,
  extractEmbargoClearedShowdownCards,
} from '../../../../src/lib/commander/rfidHandEmbargo';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('hands/game/[gameId]');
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

    const { gameId } = req.query;
    const sourceFilter = String(req.query.source || '').trim().toLowerCase();
    const rfidOnly = sourceFilter === 'rfid' || sourceFilter === 'stream';
    // 2026-12-10 route audit (CMD-F): the page size came from the request with
    // no ceiling.
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = Math.min(100000, Math.max(0, parseInt(req.query.offset, 10) || 0));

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

      // Get game info
      const { data: game, error: gameError } = await getSupabase()
        .from('commander_games')
        .select('id, game_type, stakes')
        .eq('id', gameId)
        .maybeSingle();

      if (gameError || !game) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Game Not Found' }
        });
      }

      // Get hands from this game
      let handsQuery = getSupabase()
        .from('commander_hand_history')
        .select('*')
        .eq('game_id', gameId);
      if (rfidOnly) {
        handsQuery = handsQuery.eq('rfid_captured', true);
      }
      const { data: hands, error } = await handsQuery
        .order('hand_number', { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) {
        console.warn('Hands error:', error);
        throw error;
      }

      // 2026-07-25 audit fix: only participants of this game may read its hand
      // list - gate by presence in any hand's player_seat_map or a seat record.
      const inAnySeatMap = (hands || []).some(
        h => h.player_seat_map && typeof h.player_seat_map === 'object' && h.player_seat_map[user.id] != null
      );
      if (!inAnySeatMap) {
        const { count: seatCount, error: seatErr } = await getSupabase()
          .from('commander_seats')
          .select('id', { count: 'exact', head: true })
          .eq('game_id', gameId)
          .eq('player_id', user.id);
        if (seatErr) {
          console.error('[hands/game/[gameId]] seat verification error:', seatErr.message || seatErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Verify Game Participation' }
          });
        }
        if (!seatCount) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'You Did Not Play In This Game' }
          });
        }
      }

      // P6-17: Never leak RFID stream hands whose anti-cheating broadcast delay
      // (embargo_until <= now()) has not elapsed yet.
      const nowMs = Date.now();
      const visibleHands = (hands || []).filter((hand) => {
        if (!isRfidHandEmbargoCleared(hand, nowMs)) return false;
        if (rfidOnly && hand?.rfid_captured !== true) return false;
        return true;
      });

      // Format hands for player view
      const formattedHands = visibleHands.map(hand => {
        // Determine player's seat and cards strictly from player_seat_map.
        // 2026-07-25 audit fix: never fall back to the first seat's cards -
        // that leaked other players' hole cards.
        let playerSeat = null;
        let playerCards = [];

        if (
          hand.player_cards && typeof hand.player_cards === 'object' &&
          hand.player_seat_map && typeof hand.player_seat_map === 'object' &&
          hand.player_seat_map[user.id] != null
        ) {
          playerSeat = hand.player_seat_map[user.id];
          if (Array.isArray(hand.player_cards.seats)) {
            const matchedSeat = hand.player_cards.seats.find(
              (s) => Number(s?.seat ?? s?.seat_number) === Number(playerSeat)
            );
            playerCards = Array.isArray(matchedSeat?.cards)
              ? matchedSeat.cards
              : Array.isArray(matchedSeat?.hole_cards)
                ? matchedSeat.hole_cards
                : [];
          } else {
            playerCards = hand.player_cards[playerSeat] || [];
          }
        }

        const showdownCards = hand.rfid_captured === true
          ? extractEmbargoClearedShowdownCards(hand, nowMs)
          : [];
        const winners = Array.isArray(hand.winners) ? hand.winners : [];
        const isWinner = winners.some(
          w => (playerSeat != null && w.seat === playerSeat) || w.player_id === user.id
        );
        // 2026-07-25 audit fix: profit was fabricated (pot/2 or -pot/4) and
        // presented as real - actual per-player accounting is not available.
        const profit = null;

        return {
          id: hand.id,
          hand_number: hand.hand_number,
          game_type: `${game.stakes || ''} ${game.game_type || 'NLH'}`.trim(),
          player_seat: playerSeat,
          player_cards: playerCards,
          board: hand.board || [],
          pot_size: hand.pot_size || 0,
          profit: profit,
          result: isWinner ? 'won' : 'lost',
          rfid_captured: Boolean(hand.rfid_captured),
          embargo_cleared: true,
          has_showdown_cards: showdownCards.length > 0,
          showdown_cards: showdownCards,
          created_at: hand.created_at
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          hands: formattedHands,
          total: formattedHands.length
        }
      });

    } catch (error) {
      console.warn('Hands API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Hands' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
