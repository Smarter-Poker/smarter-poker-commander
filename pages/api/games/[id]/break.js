import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { closeDepartedPlayerSessions } from '../../../../src/lib/commander/playerSessionClose';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { floorTransaction } from '../../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../../src/lib/commander/dealerRotationSync';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';
import {
  JAQK_SANDBOX_DRY_RUN_MESSAGE,
  isClubJaqkProtectedDemoMutation,
} from '../../../../src/lib/commander/clubJaqkDemo24x7';

const FEEDER_BREAK_UNAVAILABLE = 'Breaking A Feeder Into Its Main Game Is Not Ready Yet. Move The Players One At A Time.';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/break');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff) return;
    // 2026-12-10 route audit (CMD-F): this stopped at a staff session, while
    // opening, changing and closing a game need a supervisor role
    // (POST /api/games, PATCH and DELETE /api/games/[id]). Breaking a
    // table moves every player; Tables and Floor send it.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Breaking A Table')) return;

    const body = req.body || {};
    const gameId = req.query.id;
    if (typeof gameId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(gameId)) {
      return res.status(400).json({ success: false, error: { message: 'Invalid Game ID.' } });
    }
    if (staff.venue_id == null) return res.status(403).json({ success: false, error: { message: 'Room Staff Required' } });
    if (
      body.dry_run !== true
      && isClubJaqkProtectedDemoMutation(req, staff, staff.venue_id)
    ) {
      const { data: activeCashRows, error: activeCashErr } = await getSupabase()
        .from('commander_games')
        .select('id')
        .eq('venue_id', staff.venue_id)
        .in('status', ['running', 'waiting', 'breaking'])
        .limit(20);
      if (activeCashErr) {
        console.warn('[games/break] demo cash count warning:', activeCashErr.message || activeCashErr);
      }
      if (activeCashErr || (Array.isArray(activeCashRows) ? activeCashRows.length : 0) <= 6) {
        return res.status(200).json({
          success: true,
          data: {
            dry_run: true,
            demo_protected: true,
            message: JAQK_SANDBOX_DRY_RUN_MESSAGE,
          },
        });
      }
    }
    if (body.dry_run !== true && (!body.request_id || !body.expected)) {
      return res.status(409).json({ success: false, error: { message: 'Refresh And Review The Break Before Confirming.' } });
    }
    if (body.dry_run !== true && (typeof body.expected !== 'string' || !/^[a-f0-9]{32}$/.test(body.expected))) {
      return res.status(400).json({ success: false, error: { message: 'Invalid Table Break Preview.' } });
    }
    // "order":"feeder" breaks a feeder into the game it feeds: longest seated first, up the chain only.
    if (body.order !== undefined && body.order !== 'feeder') {
      return res.status(400).json({ success: false, error: { message: 'Invalid Table Break Order.' } });
    }
    const plan = { game_id: gameId, dry_run: body.dry_run === true };
    if (!plan.dry_run) plan.expected = body.expected;
    // Who is at the table, read before it empties: a player the break sends to
    // the list instead of a seat has left the game, so their visit ends.
    let seated = [];
    if (!plan.dry_run) {
      // A list that cannot be read never stops the break; Close Day ends those visits.
      try {
        const { data, error } = await getSupabase().from('commander_seats').select('player_id')
          .eq('game_id', gameId).in('status', ['occupied', 'away']).limit(30);
        if (error) throw error;
        seated = data || [];
      } catch (err) {
        console.warn('[games/break] seat read warning:', err?.message || err);
      }
    }
    if (body.order === 'feeder') plan.order = 'feeder';
    let committed = false;
    let breakOutcome = null;
    const result = await floorTransaction(res, body.request_id, async p_key => {
      const answer = await getSupabase().rpc('commander_floor_break', { p_venue: staff.venue_id, p_key, p_plan: plan });
      committed = !answer?.error && !plan.dry_run;
      if (committed) breakOutcome = answer?.data || null;
      // A database without the feeder order ignores it and plans an ordinary break. Its review is
      // refused here, so no hash of the wrong plan ever reaches the confirm step.
      if (plan.order === 'feeder' && plan.dry_run && !answer.error && answer.data?.order !== 'feeder') {
        return { data: null, error: { code: 'P0409', details: 'FEEDER_BREAK_UNAVAILABLE', message: FEEDER_BREAK_UNAVAILABLE } };
      }
      return answer;
    });
    if (committed) {
      if (breakOutcome?.table_number) {
        const breakMoves = [
          ...(Array.isArray(breakOutcome.moves)
            ? breakOutcome.moves.map((m) => ({
                fromTableNumber: breakOutcome.table_number,
                fromSeatNumber: m?.from_seat ?? null,
                toTableNumber: m?.to_table ?? null,
                toSeatNumber: m?.to_seat ?? null,
                playerName: m?.player_name || null,
              }))
            : []),
          ...(Array.isArray(breakOutcome.waitlist)
            ? breakOutcome.waitlist.map((w) => ({
                fromTableNumber: breakOutcome.table_number,
                fromSeatNumber: w?.from_seat ?? null,
                toTableNumber: null,
                toSeatNumber: null,
                playerName: w?.player_name || null,
              }))
            : []),
        ];
        if (breakMoves.length > 0) {
          await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
            venueId: staff.venue_id,
            moves: breakMoves,
            reason: 'cash_table_break',
          });
        }
      }
      await broadcastDealerRotationSync({ venueId: staff.venue_id, reason: 'table_broken' });
      await closeDepartedPlayerSessions(getSupabase(), { venueId: staff.venue_id, playerIds: seated.map((s) => s.player_id) });
    }
    return result;
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[games/break] report failed'); }
    console.warn('[games/break] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed To Break Table' } });
  }
}
