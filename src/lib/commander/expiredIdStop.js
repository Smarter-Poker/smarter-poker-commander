/**
 * Expired-ID hard stop for Title 31 cash, in ONE place (2026-12-22).
 *
 * WHY: "ID Expired" was only a warning (memberIdExpired.js on the screen,
 * `id_expired` from memberIdExpiry.js in the payloads). The owner approved a
 * hard stop: cash that counts toward Title 31 (the cash-in and cash-out ledger
 * types complianceGuard.evaluateTitle31DailyCash aggregates, paid in cash) is
 * refused for a member whose ID has expired until an updated ID is captured.
 * Everything else stays a warning.
 *
 * - The expiry is judged HERE, on the server, by the venue's calendar day
 *   (memberIdExpiry.venueTodayKey + isIdExpired), read fresh from
 *   commander_members.id_expiry on every attempt. A client flag is never
 *   consulted, and nothing is cached, so saving an updated ID (PUT
 *   /api/members/[id], the Scan Or Enter ID window) clears the stop for the
 *   very next attempt.
 * - A walk-up (no resolved member) is not affected: Title 31 identity rules
 *   for walk-ups already govern those.
 * - Refusal: 409, code ID_EXPIRED_UPDATE_REQUIRED.
 * - Override: the person who approved the request (the manager PIN override
 *   session, X-Staff-Override / override_staff_session, else the session on
 *   the device; resolveApprovingStaff in dualCustody.js) must hold a manager
 *   role (owner / manager / admin) and the request must carry a reason
 *   (`id_expired_override_reason`, at least 3 characters). The override is
 *   written to the audit log BEFORE any money row (fail closed: an override
 *   that cannot be recorded is refused), and the cash row's note carries
 *   ID_EXPIRED_OVERRIDE_MARKER. The override applies to that one request only:
 *   nothing is stored on the member.
 *
 * Every money route that writes a Title 31 counting row calls
 * checkExpiredIdStop at the point it decides the row, before any write.
 * tests/unit/expiredIdStop.law.test.js pins the list.
 */
import { isIdExpired, venueTodayKey } from './memberIdExpiry';
import { normalizeMemberId, memberTagOf, resolveMemberCashTag } from './cashMemberTag';
import { resolveApprovingStaff } from './dualCustody';
import { logAction } from './audit';
import {
  ID_EXPIRED_STOP_CODE, countsTowardTitle31, decideExpiredIdStop, readIdExpiredOverrideReason, withIdExpiredOverrideMarker,
} from './expiredIdRules';

// The decision itself is pure and lives in expiredIdRules.js, which the practice cashier shares.
export {
  ID_EXPIRED_OVERRIDE_MARKER, ID_EXPIRED_OVERRIDE_REASON_FIELD, ID_EXPIRED_OVERRIDE_REASON_MAX, ID_EXPIRED_OVERRIDE_REASON_MIN,
  ID_EXPIRED_STOP_CODE, ID_EXPIRED_STOP_MESSAGE, countsTowardTitle31, decideExpiredIdStop, readIdExpiredOverrideReason, withIdExpiredOverrideMarker,
} from './expiredIdRules';
export const ID_EXPIRED_OVERRIDE_AUDIT_ACTION = Object.freeze({ action: 'id_expired_override', category: 'cashier' });

/**
 * The expired-ID stop for one money request. Call it where the route decides
 * the Title 31 row, before any write.
 *
 * Params: venueId, memberId (any form; normalized here), type, paymentMethods
 * (one or a list), notes (only to classify chip fill / table credit), body
 * (the request body, for the override reason), approvingStaff (the PIN
 * override staff or the device session), now (tests).
 *
 * recordedKey (REQUIRED, may be null only where the route answers a repeat
 * before calling this): the commander_cash_transactions.idempotency_key the
 * route writes. A stop never refuses an operation that is already recorded:
 * an override send whose answer was lost is retried by the cashier without
 * the override, and refusing that retry made the cashier override again
 * under a new key, a second row for one payment (2026-12-22). When the key is
 * on file the stop steps aside ({ ok: true, alreadyRecorded: true }) and the
 * route's own replay answers.
 *
 * Returns { ok: true, override: null } to carry on,
 *         { ok: true, override: { reason, manager, memberId } } to carry on
 *           under a manager override (call recordExpiredIdOverride before the
 *           write and mark the row with withIdExpiredOverrideMarker),
 *         { ok: false, status, code, message } to refuse (nothing written).
 * A member record that cannot be read is a refusal (503), never a pass.
 */
/**
 * @param {any} supabase
 * @param {Record<string, any>} [opts]
 * @returns {Promise<{ ok: boolean, override?: { reason: string | undefined, manager: any, memberId: string } | null, alreadyRecorded?: boolean, status?: number, code?: string, message?: string }>}
 */
export async function checkExpiredIdStop(supabase, {
  venueId = null, memberId = null, type = '', paymentMethods = undefined, notes = null, body = null, approvingStaff = null, now = new Date(),
  recordedKey,
} = /** @type {any} */ ({})) {
  if (recordedKey === undefined) throw new Error('checkExpiredIdStop: recordedKey is required (null only where the route answers a repeat first)');
  const cleanMemberId = normalizeMemberId(typeof memberId === 'string' ? memberId : (memberId == null ? '' : String(memberId)));
  const counts = countsTowardTitle31({ type, paymentMethods, notes });
  if (!counts || !cleanMemberId) return { ok: true, override: null };

  let member = null;
  try {
    const { data, error } = await supabase
      .from('commander_members')
      .select('id, venue_id, id_expiry')
      .eq('id', cleanMemberId)
      .maybeSingle();
    if (error) throw error;
    member = data || null;
  } catch (err) {
    console.error('[expiredIdStop] member lookup failed:', /** @type {any} */ (err)?.message || err);
    return {
      ok: false, status: 503, code: 'ID_EXPIRY_CHECK_UNAVAILABLE',
      message: 'Could Not Check The Member\'s ID Expiry, Try Again',
    };
  }
  // A member of another room is not this room's member: the route's own
  // member checks answer for it.
  if (!member || (venueId !== undefined && venueId !== null && String(member.venue_id) !== String(venueId))) {
    return { ok: true, override: null };
  }
  if (!member.id_expiry) return { ok: true, override: null };

  const todayKey = await venueTodayKey(supabase, venueId ?? member.venue_id, now);
  const verdict = decideExpiredIdStop({
    counts,
    memberId: cleanMemberId,
    idExpired: isIdExpired(member.id_expiry, todayKey),
    approvingStaff,
    override: readIdExpiredOverrideReason(body),
  });
  if (verdict.action === 'allow') return { ok: true, override: null };
  if (verdict.action === 'override') {
    return { ok: true, override: { reason: verdict.reason, manager: verdict.manager, memberId: cleanMemberId } };
  }
  const refusal = {
    ok: /** @type {const} */ (false),
    status: verdict.status ?? 409,
    code: verdict.code ?? ID_EXPIRED_STOP_CODE,
    message: verdict.message ?? 'Expired ID',
  };
  if (!recordedKey) return refusal;
  try {
    let q = supabase.from('commander_cash_transactions').select('id').eq('idempotency_key', String(recordedKey));
    if (venueId !== undefined && venueId !== null) q = q.eq('venue_id', venueId);
    const { data, error } = await q.limit(1);
    if (error) throw error;
    if (Array.isArray(data) ? data.length > 0 : Boolean(data)) return { ok: true, override: null, alreadyRecorded: true };
  } catch (err) {
    console.error('[expiredIdStop] recorded-key lookup failed:', /** @type {any} */ (err)?.message || err);
    return {
      ok: false, status: 503, code: 'ID_EXPIRY_CHECK_UNAVAILABLE',
      message: 'Could Not Check Whether This Was Already Recorded, Try Again',
    };
  }
  return refusal;
}

/**
 * Writes the override to the audit log (member, amount, type, reason,
 * manager). Returns true when the audit row was written. The caller refuses
 * the transaction when this returns false: an override nobody can find later
 * is not an override.
 * @param {any} override
 * @param {Record<string, any>} [opts]
 */
export async function recordExpiredIdOverride(override, {
  venueId = null, amount = 0, type = '', operationKey = null, route = null, req = null,
} = /** @type {any} */ ({})) {
  if (!override || !override.memberId || !override.manager) return false;
  const manager = override.manager;
  try {
    const written = await logAction(ID_EXPIRED_OVERRIDE_AUDIT_ACTION, {
      venueId,
      staffId: manager.id || null,
      targetId: override.memberId,
      targetType: 'commander_members',
      metadata: {
        member_id: override.memberId,
        amount: Math.round((Number(amount) || 0) * 100) / 100,
        type,
        reason: override.reason,
        manager_id: manager.id || null,
        manager_name: manager.display_name || manager.name || null,
        manager_role: manager.role || null,
        ...(operationKey ? { operation_key: String(operationKey).slice(0, 200) } : {}),
        ...(route ? { route } : {}),
      },
      req,
    });
    return Boolean(written);
  } catch (err) {
    console.error('[expiredIdStop] override audit failed:', /** @type {any} */ (err)?.message || err);
    return false;
  }
}

/** The refusal body when the override could not be recorded. */
export const OVERRIDE_NOT_RECORDED = Object.freeze({
  status: 503,
  code: 'ID_EXPIRED_OVERRIDE_NOT_RECORDED',
  message: 'Could Not Record The Manager Override. Nothing Was Recorded, Try Again',
});

/**
 * The whole stop for a tournament charge written by a database function
 * (rebuy, add-on): the member the row will carry (resolveMemberCashTag, the
 * same rule the function applies: the entry's member, else the single member
 * on the player's account), the approving staff, the decision and the audit.
 * Answers on `res` in the tournament routes' { success, error: { code,
 * message } } shape and returns true when it refused; false to carry on.
 * The database function writes the note, so the override marker cannot be
 * placed on these rows; the audit row (with the operation key) records it.
 * @param {any} supabase
 * @param {any} req
 * @param {any} res
 * @param {Record<string, any>} [opts]
 */
export async function refuseTournamentChargeIfIdExpired(supabase, req, res, {
  venueId = null, entry = null, staff = null, type = '', amount = 0, paymentMethod = 'cash', operationKey = null, route = null,
} = /** @type {any} */ ({})) {
  if (!(Number(amount) > 0)) return false;
  const send = (/** @type {number} */ status, /** @type {string} */ code, /** @type {string} */ message) => {
    res.status(status).json({ success: false, error: { code, message } });
    return true;
  };
  let tag = '';
  try {
    tag = await resolveMemberCashTag(supabase, venueId, {
      memberId: entry?.metadata?.member_id ?? null,
      playerId: entry?.player_id ?? null,
    });
  } catch (err) {
    console.error('[expiredIdStop] member tag lookup failed:', /** @type {any} */ (err)?.message || err);
    return send(503, 'ID_EXPIRY_CHECK_UNAVAILABLE', 'Could Not Check The Member\'s ID Expiry, Try Again');
  }
  const memberId = memberTagOf(tag);
  if (!memberId) return false;
  const reason = readIdExpiredOverrideReason(req?.body);
  const approving = reason.supplied ? await resolveApprovingStaff(req, staff) : { staff };
  if (approving.error) return send(approving.error.status, 'MANAGER_APPROVAL_REQUIRED', approving.error.message);
  const stop = await checkExpiredIdStop(supabase, {
    venueId, memberId, type, paymentMethods: [paymentMethod], body: req?.body, approvingStaff: approving.staff,
    // Callers skip this on a replay too (isReplay); the charge key is the ledger key.
    recordedKey: operationKey,
  });
  if (!stop.ok) return send(stop.status || 409, stop.code || ID_EXPIRED_STOP_CODE, stop.message || 'Expired ID');
  if (stop.override && !(await recordExpiredIdOverride(stop.override, { venueId, amount, type, operationKey, route, req }))) {
    return send(OVERRIDE_NOT_RECORDED.status, OVERRIDE_NOT_RECORDED.code, OVERRIDE_NOT_RECORDED.message);
  }
  return false;
}

export default {
  ID_EXPIRED_STOP_CODE,
  countsTowardTitle31,
  readIdExpiredOverrideReason,
  decideExpiredIdStop,
  checkExpiredIdStop,
  recordExpiredIdOverride,
  withIdExpiredOverrideMarker,
  refuseTournamentChargeIfIdExpired,
};

/**
 * The cashier POST's use of the stop (pages/api/cashier.js), kept here with the
 * rule. Returns { refuse: { status, body } } to answer and write nothing, or
 * { notes, flag }: the row's notes (marked when a manager override was
 * recorded) and, for a row recorded after the fact (afterTheFact: a cage-down
 * slip row, money that already changed hands), ID_EXPIRED_STOP_CODE when the
 * stop would have refused, so the row is written with its member and flagged.
 * Any other refusal (a check that cannot run, a bad override) still refuses.
 * @param {any} supabase
 * @param {Record<string, any>} [opts]
 */
export async function gateCashierRowOnExpiredId(supabase, {
  req, venueId, memberId, type, notes, amount, approvingStaff, recordedKey, paymentMethods, afterTheFact = false, maxNotesLength,
} = /** @type {any} */ ({})) {
  const stop = await checkExpiredIdStop(supabase, {
    venueId, memberId, type, notes, body: req?.body, approvingStaff, paymentMethods,
    recordedKey,
  });
  const flag = afterTheFact && !stop.ok && stop.code === ID_EXPIRED_STOP_CODE ? ID_EXPIRED_STOP_CODE : null;
  if (!stop.ok && !flag) return { refuse: { status: stop.status ?? 409, body: { success: false, code: stop.code ?? ID_EXPIRED_STOP_CODE, error: stop.message ?? 'Expired ID' } } };
  if (stop.ok && stop.override && !(await recordExpiredIdOverride(stop.override, { venueId, amount, type, operationKey: recordedKey, route: 'cashier', req }))) {
    return { refuse: { status: OVERRIDE_NOT_RECORDED.status, body: { success: false, code: OVERRIDE_NOT_RECORDED.code, error: OVERRIDE_NOT_RECORDED.message } } };
  }
  return { notes: stop.ok && stop.override ? withIdExpiredOverrideMarker(notes, maxNotesLength) : notes, flag };
}
