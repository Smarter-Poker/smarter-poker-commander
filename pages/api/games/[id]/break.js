import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { closeDepartedPlayerSessions } from '../../../../src/lib/commander/playerSessionClose';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { floorTransaction } from '../../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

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
    if (body.dry_run !== true && (!body.request_id || !body.expected)) {
      return res.status(409).json({ success: false, error: { message: 'Refresh And Review The Break Before Confirming.' } });
    }
    if (body.dry_run !== true && (typeof body.expected !== 'string' || !/^[a-f0-9]{32}$/.test(body.expected))) {
      return res.status(400).json({ success: false, error: { message: 'Invalid Table Break Preview.' } });
    }
    const plan = { game_id: gameId, dry_run: body.dry_run === true };
    if (!plan.dry_run) plan.expected = body.expected;
    // Who is at the table, read before it empties: a player the break sends to
    // the list instead of a seat has left the game, so their visit ends.
    let seated = [];
    if (!plan.dry_run) {
      const { data, error } = await getSupabase().from('commander_seats').select('player_id')
        .eq('game_id', gameId).in('status', ['occupied', 'away']).limit(30);
      if (error) console.warn('[games/break] seat read warning:', error.message || error);
      seated = data || [];
    }
    return await floorTransaction(res, body.request_id, p_key => getSupabase().rpc('commander_floor_break', {
      p_venue: staff.venue_id, p_key, p_plan: plan,
    }), 200, () => closeDepartedPlayerSessions(getSupabase(), {
      venueId: staff.venue_id, playerIds: seated.map((s) => s.player_id),
    }));
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[games/break] report failed'); }
    console.warn('[games/break] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed To Break Table' } });
  }
}
