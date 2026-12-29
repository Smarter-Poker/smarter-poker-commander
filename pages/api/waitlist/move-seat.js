/**
 * POST /api/commander/waitlist/move-seat
 * A supervisor moves one seated player to an open seat at another table from
 * the desk's table view. The move itself is the room's one atomic cash-to-cash
 * transfer (commander_floor_table_change_seat): game seat, physical seat and
 * live session move together or not at all, against the snapshot staff saw.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, denyUnlessRole, SUPERVISOR_ROLES, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { requireDeskGameSigner } from '../../../src/lib/commander/deskGameSigner';
import { floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const seatNumber = value => (Number.isInteger(value) && value >= 1 && value <= 10 ? value : null);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Moving A Seated Player')) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    const fromSeat = seatNumber(body.source_seat_number);
    const toSeat = seatNumber(body.target_seat_number);
    const expected = body.expected && typeof body.expected === 'object' ? body.expected : null;
    if (!UUID.test(String(body.source_game_id || '')) || !UUID.test(String(body.target_game_id || ''))
        || String(body.source_game_id) === String(body.target_game_id)
        || !UUID.test(String(body.seat_id || '')) || fromSeat === null || toSeat === null
        || !expected || typeof expected.player_name !== 'string') {
      return res.status(400).json({ success: false, error: 'Choose A Player And An Open Seat At Another Table' });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('waitlist/move-seat'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    if (denyUnlessRole(res, signer, SUPERVISOR_ROLES, 'Moving A Seated Player')) return;
    const change = {
      source_game_id: body.source_game_id, target_game_id: body.target_game_id, seat_id: body.seat_id,
      source_seat_number: fromSeat, target_seat_number: toSeat, actor: signer.id,
      // The snapshot staff reviewed: the transfer refuses when the player or the time they sat down changed.
      expected: { player_name: expected.player_name,
        ...(expected.player_id ? { player_id: String(expected.player_id) } : {}),
        ...(expected.seated_at ? { seated_at: String(expected.seated_at) } : {}) },
    };
    return await floorTransaction(res, body.request_id, key => db.rpc('commander_floor_table_change_seat', {
      p_venue: Number(venueId), p_key: key, p_change: change,
    }), 200, async moved => {
      noteWrite(await db.from('commander_audit_logs').insert({
        venue_id: Number(venueId), staff_id: signer.id, actor_type: 'staff', actor_name: signer.display_name || signer.role,
        action: 'waitlist_manual_seat_move', action_category: 'waitlist', target_type: 'player', target_name: expected.player_name,
        metadata: { from_table: moved?.from_table ?? null, from_seat: moved?.from_seat ?? fromSeat,
          to_table: moved?.to_table ?? null, to_seat: moved?.to_seat ?? toSeat, request_id: body.request_id },
      }), 'waitlist/move-seat:commander_audit_logs.insert');
      await rerouteOpenServiceRequestsOnSeatMove(db, {
        venueId: Number(venueId),
        moves: [{
          fromTableNumber: moved?.from_table ?? null,
          fromSeatNumber: moved?.from_seat ?? fromSeat,
          toTableNumber: moved?.to_table ?? null,
          toSeatNumber: moved?.to_seat ?? toSeat,
          playerId: expected.player_id || null,
          playerName: expected.player_name || null,
        }],
        reason: 'cash_move_seat',
      });
    });
  } catch (error) {
    console.warn('[Waitlist] Seat move failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'The Move Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
