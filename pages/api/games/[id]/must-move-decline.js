/**
 * Must-Move Decline & Auto-Promote Enforcement API
 * POST /api/commander/games/:id/must-move-decline
 *
 * When the longest-seated player in a Must-Move feeder game declines an open
 * seat in the main game, this endpoint:
 *  1. Records the decline in `commander_audit_logs`
 *  2. Optionally flags/pauses the declining seat (`action: 'lock_seat' | 'back_of_queue' | 'cash_out'`)
 *  3. Computes and returns the auto-promoted NEXT longest-seated player in the feeder game
 *
 * A `request_id` (floorOperationKey on the Must-Move page) makes a double tap
 * or a retry after a timeout record ONE decline: the first request claims the
 * ID in commander_floor_operation_receipts and stores its answer there, and a
 * repeat gets that answer back without writing again.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue`)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { computeSessionBillableDuration } from '../../../../src/lib/commander/compRateEarning';
import { planSessionSettlement, returnUnusedPrepaidMinutes } from '../../../../src/lib/commander/sessionSettlement';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { closeDepartedPlayerSessions } from '../../../../src/lib/commander/playerSessionClose';
import { releaseTableSeatsForGameSeats } from '../../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  claimFloorReceipt, settleFloorReceipt, receiptConflict, isFloorRequestId, invalidRequestId,
} from '../../../../src/lib/commander/floorOperationServer';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/must-move-decline');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_POLICIES = new Set(['lock_seat', 'back_of_queue', 'cash_out']);

/**
 * Pure helper: orders seated players in a feeder table by `seated_at` ascending (longest seated first),
 * moves a declined seat to the back or excludes it if locked/cashed out, and returns the next candidate.
 */
export function resolveMustMoveDeclineQueue(seats = [], declinedSeatId, policy = 'lock_seat') {
  const active = (Array.isArray(seats) ? seats : [])
    // commander_seats stores a seated player as 'occupied'. ('seated' was never a
    // stored value, so this used to drop every real seat row.)
    .filter((s) => s && ['occupied', 'seated'].includes(String(s.status || 'occupied').toLowerCase()))
    .sort((a, b) => {
      const aMs = a.seated_at ? new Date(a.seated_at).getTime() : 0;
      const bMs = b.seated_at ? new Date(b.seated_at).getTime() : 0;
      if (aMs !== bMs) return aMs - bMs;
      return (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0);
    });

  const declined = active.find(
    (s) => String(s.id) === String(declinedSeatId) || Number(s.seat_number) === Number(declinedSeatId)
  ) || null;

  const remaining = active.filter((s) => s !== declined);
  const queue = policy === 'back_of_queue' && declined ? [...remaining, declined] : remaining;

  return {
    declined,
    next_candidate: queue[0] || null,
    ordered_queue: queue,
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  let receipt = null;

  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 route audit (CMD-F): this stopped at a staff session, while
    // opening, changing and closing a game need a supervisor role
    // (POST /api/games, PATCH and DELETE /api/games/[id]). Recording a
    // decline can empty the seat; the Must Move page sends it.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Recording A Must-Move Decline')) return;

    const gameId = req.query.id;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { seat_id, seat_number, player_name, policy: rawPolicy, reason, request_id } = body;
    if (request_id && !isFloorRequestId(request_id)) return invalidRequestId(res);

    if (!gameId) {
      return res.status(400).json({ success: false, error: 'Game ID Is Required' });
    }
    if (!seat_id && !seat_number) {
      return res.status(400).json({ success: false, error: 'Seat ID Or Seat Number Is Required' });
    }

    const policy = VALID_POLICIES.has(String(rawPolicy || '').toLowerCase())
      ? String(rawPolicy).toLowerCase()
      : 'lock_seat';

    const supabase = getSupabase();

    const { data: game, error: gameErr } = await supabase
      .from('commander_games')
      .select('id, venue_id, table_id, game_type, stakes, is_must_move, parent_game_id, status')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr) throw gameErr;
    if (!game) {
      return res.status(404).json({ success: false, error: 'Game Not Found' });
    }
    if (denyCrossVenue(res, staff, game, 'Must-Move Game')) return;

    if (request_id) {
      const intent = { game_id: String(game.id), seat_id: seat_id ? String(seat_id) : null,
        seat_number: seat_number ?? null, policy };
      const claim = await claimFloorReceipt(supabase, game.venue_id, request_id, 'must_move_decline', intent);
      if (claim.state === 'replay') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json({ success: true, data: claim.result });
      }
      if (claim.state !== 'claimed') return receiptConflict(res, claim);
      receipt = { venueId: game.venue_id, key: request_id };
    }

    const { data: seats, error: seatsErr } = await supabase
      .from('commander_seats')
      .select('id, game_id, seat_number, player_id, player_name, status, seated_at')
      .eq('game_id', game.id)
      // 'occupied' is the database value for a seated player ('seated' is never stored).
      .eq('status', 'occupied')
      .order('seated_at', { ascending: true })
      .limit(20);

    if (seatsErr) throw seatsErr;

    const targetKey = seat_id || seat_number;
    const { declined, next_candidate, ordered_queue } = resolveMustMoveDeclineQueue(
      seats || [],
      targetKey,
      policy
    );

    const nowIso = new Date().toISOString();

    if (!declined || !declined.id) {
      if (receipt) {
        try { await settleFloorReceipt(supabase, receipt.venueId, receipt.key, { status: 'failed' }); } catch { /* non-fatal */ }
        receipt = null;
      }
      return res.status(409).json({
        success: false,
        error: { code: 'SEAT_NOT_OCCUPIED', message: 'Player Is No Longer Seated At That Seat.' },
      });
    }

    if (policy === 'back_of_queue') {
      const seatUpd = await supabase
        .from('commander_seats')
        .update({ seated_at: nowIso })
        .eq('id', declined.id)
        .eq('game_id', game.id);
      noteWrite(seatUpd, 'games/[id]/must-move-decline:commander_seats.update');
      if (seatUpd?.error) throw seatUpd.error;
    } else if (policy === 'cash_out') {
      const seatUpd = await supabase
        .from('commander_seats')
        .update({ status: 'empty', away_since: null, player_id: null, player_name: null, buyin_amount: null, seated_at: null })
        .eq('id', declined.id)
        .eq('game_id', game.id);
      noteWrite(seatUpd, 'games/[id]/must-move-decline:commander_seats.update');
      if (seatUpd?.error) throw seatUpd.error;

      const mirrorUpd = await releaseTableSeatsForGameSeats(supabase, [{ game_id: game.id, seat_number: declined.seat_number }]);
      noteWrite(mirrorUpd, 'games/[id]/must-move-decline:commander_table_seats.update', { venueId: game.venue_id });
      if (mirrorUpd?.error) throw mirrorUpd.error;

      // End any live time session for this cashed-out seat and keep current_players in sync.
      const { data: tableRow, error: tableRowErr } = await supabase
        .from('commander_tables')
        .select('table_number')
        .eq('id', game.table_id)
        .maybeSingle();
      if (tableRowErr) throw tableRowErr;
      if (tableRow?.table_number != null) {
        const sessUpd = await supabase
          .from('commander_table_sessions')
          .update({ status: 'ended', ended_at: nowIso })
          .eq('venue_id', game.venue_id)
          .eq('table_number', tableRow.table_number)
          .eq('seat_number', declined.seat_number)
          .in('status', ['active', 'paused', 'meal_break'])
          .select('*');
        noteWrite(sessUpd, 'games/[id]/must-move-decline:commander_table_sessions.update');
        if (sessUpd?.error) throw sessUpd.error;
        // The rows this request ended: their unused prepaid minutes go back to the card.
        for (const ended of Array.isArray(sessUpd?.data) ? sessUpd.data : []) {
          const plan = await planSessionSettlement(supabase, ended, computeSessionBillableDuration(ended, new Date(nowIso)));
          if (plan.error) throw plan.error;
          await returnUnusedPrepaidMinutes(supabase, { session: ended, plan, route: 'games/must-move-decline' });
        }
      }
      await closeDepartedPlayerSessions(supabase, { venueId: game.venue_id, playerIds: [declined.player_id], nowIso });
      const nextCount = Math.max(0, (seats || []).length - 1);
      const countUpd = await supabase
        .from('commander_games')
        .update({ current_players: nextCount })
        .eq('id', game.id)
        .eq('venue_id', game.venue_id);
      noteWrite(countUpd, 'games/[id]/must-move-decline:commander_games.update');
      if (countUpd?.error) throw countUpd.error;
    } else if (policy === 'lock_seat') {
      const seatUpd = await supabase
        .from('commander_seats')
        .update({ status: 'away', away_since: nowIso })
        .eq('id', declined.id)
        .eq('game_id', game.id);
      noteWrite(seatUpd, 'games/[id]/must-move-decline:commander_seats.update');
      if (seatUpd?.error) throw seatUpd.error;
    }

    // Record immutable audit entry
    try {
      noteWrite(await supabase.from('commander_audit_logs').insert({
        venue_id: game.venue_id,
        staff_id: (staff && staff !== true && staff.id) || null,
        action: `must_move_declined_${policy}`,
        action_category: 'game',
        target_type: 'commander_games',
        target_id: String(game.id),
        target_name: declined?.player_name || player_name || `Seat ${seat_number || '?'}`,
        actor_type: 'staff',
        actor_name: (staff && staff !== true && staff.display_name) || 'Floor Staff',
        metadata: {
          game_id: game.id,
          parent_game_id: game.parent_game_id,
          declined_seat_id: declined?.id || seat_id || null,
          declined_seat_number: declined?.seat_number || seat_number || null,
          policy,
          reason: typeof reason === 'string' ? reason.trim().slice(0, 200) : '',
          next_candidate_seat_number: next_candidate?.seat_number || null,
          next_candidate_name: next_candidate?.player_name || null,
        },
      }), 'games/[id]/must-move-decline:commander_audit_logs.insert');
    } catch { /* non-fatal */ }

    const answer = {
      game_id: game.id,
      policy,
      declined_player: declined?.player_name || player_name || null,
      declined_seat_number: declined?.seat_number || seat_number || null,
      next_candidate: next_candidate
        ? {
            seat_id: next_candidate.id,
            seat_number: next_candidate.seat_number,
            player_name: next_candidate.player_name,
            seated_at: next_candidate.seated_at,
          }
        : null,
      remaining_queue_count: ordered_queue.length,
    };
    if (receipt) {
      const settled = await settleFloorReceipt(supabase, receipt.venueId, receipt.key, answer);
      if (settled.error) console.warn('[must-move-decline] Receipt not recorded:', settled.error.message || settled.error);
      receipt = null;
    }
    return res.status(200).json({ success: true, data: answer });
  } catch (err) {
    if (receipt) {
      // Let a retry of the same request run again instead of waiting on a dead claim.
      try { await settleFloorReceipt(getSupabase(), receipt.venueId, receipt.key, { status: 'failed' }); } catch { /* non-fatal */ }
    }
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /games/[id]/must-move-decline]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Record Must-Move Decline' });
    }
  }
}
