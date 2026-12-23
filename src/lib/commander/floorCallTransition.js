/**
 * The one way a floor call changes status (2026-12-23).
 *
 * PUT /api/floor-calls had the rules (dispatch roles, the operator who claimed
 * the call, the allowed moves, and a write that only lands on the row it
 * read). PATCH /api/floor/requests changed the same rows with none of them,
 * so a dealer session could close or reopen anyone's call and two operators
 * could overwrite each other. Both routes call this; neither writes the row
 * itself (tests/unit/floorCallTransition.test.js).
 *
 * Server-only: it signs the Undo token.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEFAULT_UNDO_TTL_MS } from './undoBus';
import { deriveSessionSubkey } from './auth';
import { canRoleAccessRoute } from './roleAccess';
import { isSameVenue } from './venueScope';

export const FLOOR_CALL_STATUSES = Object.freeze(['pending', 'acknowledged', 'en_route', 'resolved', 'cancelled']);

// A finished call reopens only through the resolver's own Undo token.
const ALLOWED_MOVES = Object.freeze({
  pending: ['acknowledged', 'en_route', 'resolved', 'cancelled'],
  acknowledged: ['en_route', 'pending', 'resolved', 'cancelled'],
  en_route: ['pending', 'resolved', 'cancelled'],
});
const RELEASE_ROLES = ['owner', 'manager', 'admin'];

// Only the operator who just resolved this exact call may use its Undo action.
function undoSignature(call, expiresAt) {
  return createHmac('sha256', deriveSessionSubkey('floor-call-undo'))
    .update(JSON.stringify([call.id, call.venue_id, call.responded_by, call.responded_at, call.resolution, expiresAt]))
    .digest('hex');
}

function validUndo(token, call, actorId) {
  if (call.status !== 'resolved' || String(call.responded_by) !== String(actorId) || typeof token !== 'string') return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!match || Number(match[1]) <= Date.now()) return false;
  return timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(undoSignature(call, Number(match[1])), 'hex'));
}

const refuse = (status, code, message) => ({ refusal: { status, code, message } });

/**
 * @returns {Promise<{ call: object, undoToken?: string } | { foreign: object }
 *   | { refusal: { status: number, code: string, message: string } }>}
 *   `foreign` is a call of another room: the route answers it with
 *   denyCrossVenue. A database failure throws.
 */
export async function transitionFloorCall(db, { staff, id, status, resolution = null, undoToken }) {
  if (!canRoleAccessRoute(staff?.role, '/commander/floor-calls')) {
    return refuse(403, 'FORBIDDEN', 'Floor Dispatch Access Required');
  }
  if (!id || !status) return refuse(400, 'VALIDATION_ERROR', 'Call ID And Status Are Required');
  if (!FLOOR_CALL_STATUSES.includes(status)) return refuse(400, 'VALIDATION_ERROR', 'Invalid Floor Call Status');

  const { data: existing, error: fetchErr } = await db
    .from('commander_floor_calls')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (!existing) return refuse(404, 'NOT_FOUND', 'Floor Call Not Found');
  if (!isSameVenue(staff, existing)) return { foreign: existing };

  // The responder is always the signed-in operator, never a value from the request.
  const actorId = staff.id || staff.user_id || staff.linked_user_id || null;
  if (!actorId) return refuse(403, 'FORBIDDEN', 'Staff Identity Required');
  const managerRelease = status === 'pending' && RELEASE_ROLES.includes(staff.role);
  if (!managerRelease && existing.responded_by && String(existing.responded_by) !== String(actorId)) {
    return refuse(409, 'CALL_CLAIMED', 'Another Operator Has Claimed This Call');
  }
  const undo = undoToken !== undefined && status === 'pending' && validUndo(undoToken, existing, actorId);
  if (undoToken !== undefined && !undo) {
    return refuse(409, 'UNDO_UNAVAILABLE', 'This Undo Is No Longer Available. Refresh The Queue.');
  }
  if (status === existing.status) return { call: existing };
  if (!undo && !ALLOWED_MOVES[existing.status]?.includes(status)) {
    return refuse(409, 'CALL_CHANGED', 'This Call Has Already Changed. Refresh The Queue.');
  }

  const updates = { status };
  if (status === 'pending') {
    // Release / unclaim back to open floor queue
    if (undo) updates.resolution = null;
    updates.responded_by = null;
    updates.responded_at = null;
  } else if (status === 'cancelled') {
    updates.resolution = resolution || 'Cancelled';
  } else {
    if (status === 'resolved') updates.resolution = resolution || 'Resolved';
    if (!existing.responded_by) updates.responded_by = actorId;
    if (!existing.responded_at) updates.responded_at = new Date().toISOString();
  }

  // Compare-and-set: the write lands only on the status and claim read above.
  let update = db
    .from('commander_floor_calls')
    .update(updates)
    .eq('id', id)
    .eq('venue_id', existing.venue_id)
    .eq('status', existing.status);
  update = existing.responded_by ? update.eq('responded_by', existing.responded_by) : update.is('responded_by', null);
  if (undo) update = update.eq('resolution', existing.resolution).eq('responded_at', existing.responded_at);
  const { data: call, error } = await update.select().maybeSingle();
  if (error) throw error;
  if (!call) return refuse(409, 'CALL_CHANGED', 'Another Operator Updated This Call');

  if (status !== 'resolved') return { call };
  const expiresAt = Date.now() + DEFAULT_UNDO_TTL_MS;
  return { call, undoToken: `${expiresAt}.${undoSignature(call, expiresAt)}` };
}
