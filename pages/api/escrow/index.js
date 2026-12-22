/**
 * Escrow List API
 * GET /api/commander/escrow?home_game_id= - one game, for its host or a payer
 * GET /api/commander/escrow?group_id=     - every game of a group, for its owner
 *   or an approved owner/admin member (the World Hub Manage page)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveGroupMembershipAccess } from '../../../src/lib/home-games/membershipBoundary';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('escrow/index');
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

    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Authorization Required' }
        });
      }

      const token = authHeader.replace('Bearer ', '');
      const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
      const user = authData?.user;

      if (authError || !user) {
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_TOKEN', message: 'Invalid Token' }
        });
      }

      const { home_game_id, group_id, status, limit: rawLimit = '50', offset: rawOffset = '0' } = req.query;
      const limit = Math.min(parseInt(rawLimit) || 50, 500);
      const offset = parseInt(rawOffset) || 0;

      if (!home_game_id && !group_id) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_PARAMS', message: 'home_game_id Or group_id Required' }
        });
      }

      // Games this reader is the host of: full rows, and refundable by them.
      let gameIds;
      let hosted;
      if (group_id) {
        const [{ data: group, error: groupError }, { data: member, error: memberError }] = await Promise.all([
          getSupabase().from('commander_home_groups').select('id, owner_id').eq('id', group_id).maybeSingle(),
          getSupabase().from('commander_home_members').select('role, status').eq('group_id', group_id).eq('user_id', user.id).maybeSingle(),
        ]);
        if (groupError) throw groupError;
        if (memberError) throw memberError;
        if (!group) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Home Game Not Found' }
          });
        }
        if (!resolveGroupMembershipAccess({ ownerId: group.owner_id, userId: user.id, membership: member }).isManager) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Only The Owner Or A Co-Host Can View Group Escrow' }
          });
        }
        const { data: games, error: gamesError } = await getSupabase()
          .from('commander_home_games')
          .select('id, host_id')
          .eq('group_id', group_id)
          .order('scheduled_date', { ascending: false })
          .limit(500);
        if (gamesError) throw gamesError;
        gameIds = (games || []).map(g => g.id);
        hosted = new Set((games || []).filter(g => String(g.host_id) === String(user.id)).map(g => String(g.id)));
        if (gameIds.length === 0) {
          return res.status(200).json({ success: true, data: { transactions: [], total: 0, limit, offset } });
        }
      } else {
        // Verify user is host of the home game
        const { data: game, error: gameError } = await getSupabase()
          .from('commander_home_games')
          .select('id, host_id')
          .eq('id', home_game_id)
          .maybeSingle();

        if (gameError) throw gameError;
        if (!game) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Home Game Not Found' }
          });
        }
        gameIds = [game.id];
        hosted = new Set(String(game.host_id) === String(user.id) ? [String(game.id)] : []);
        if (!hosted.size) {
          // Also check if user is a player with transactions
          const { data: playerTxn, error: playerTxnErr } = await getSupabase()
            .from('commander_escrow_transactions')
            .select('id')
            .eq('home_game_id', home_game_id)
            .eq('player_id', user.id)
            .limit(1)
            .maybeSingle();
          if (playerTxnErr) throw playerTxnErr;

          if (!playerTxn) {
            return res.status(403).json({
              success: false,
              error: { code: 'FORBIDDEN', message: 'Only Host Or Participants Can View Escrow Transactions' }
            });
          }
        }
      }

      let query = getSupabase()
        .from('commander_escrow_transactions')
        .select('*', { count: 'exact' })
        .in('home_game_id', gameIds)
        .order('created_at', { ascending: false })
        .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

      if (status) {
        query = query.eq('status', status);
      }

      const { data, error, count } = await query;

      if (error) throw error;

      // 2026-07-29 schema-wiring fix: commander_escrow_transactions has no FK
      // player_id -> profiles, so a PostgREST embed (profiles:player_id) errored
      // PGRST200 and broke this entire list endpoint. Fetch the player profiles
      // separately and map them in - same output shape as the old embed.
      const playerIds = [...new Set((data || []).map(t => t.player_id).filter(Boolean))];
      let profileMap = {};
      if (playerIds.length > 0) {
        const { data: profiles, error: profilesErr } = await getSupabase()
          .from('profiles')
          .select('id, display_name, avatar_url')
          .in('id', playerIds)
          .limit(500);
        if (profilesErr) console.error('[escrow] profiles lookup failed:', profilesErr.message || profilesErr);
        (profiles || []).forEach(p => { profileMap[p.id] = p; });
      }

      // Map profile data to player_name for convenience
      // 2026-12-08 (wave 2): a participant who is not the host received every
      // other player's whole row, payment method, payment reference and
      // notes included. The host sees everything; a participant sees their
      // own rows in full and, for the others, only who has paid how much.
      const OTHERS_COLUMNS = ['id', 'home_game_id', 'player_id', 'amount', 'status', 'created_at'];
      const visibleTo = (t) => {
        if (hosted.has(String(t.home_game_id)) || String(t.player_id) === String(user.id)) return t;
        const out = {};
        for (const k of OTHERS_COLUMNS) if (k in t) out[k] = t[k];
        return out;
      };
      const transactions = (data || []).map(t => ({
        ...visibleTo(t),
        // What escrow/[id]/refund.js will accept from this reader. Releasing
        // is the depositing player's alone (escrow/[id]/release.js).
        can_refund: hosted.has(String(t.home_game_id)) && (t.status === 'held' || t.status === 'pending'),
        profiles: profileMap[t.player_id] || null,
        player_name: profileMap[t.player_id]?.display_name || 'Player'
      }));

      return res.status(200).json({
        success: true,
        data: {
          transactions,
          total: count,
          limit: parseInt(limit),
          offset: parseInt(offset)
        }
      });
    } catch (error) {
      console.warn('List escrow error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To List Transactions' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
