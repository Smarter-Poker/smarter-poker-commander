import { randomUUID, createHash } from 'node:crypto';
import { floorErrorMessage } from './floorErrorMessage';

const REQUEST_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const RECEIPTS = 'commander_floor_operation_receipts';

export function isFloorRequestId(key) {
  return REQUEST_ID.test(String(key || ''));
}

export function invalidRequestId(res) {
  return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST_ID', message: 'Invalid Operation ID.' } });
}

/** The HTTP answer for a floor transaction error, in staff wording; null when it is not a floor rejection. */
export function floorRejection(error, fallbackCode = 'FLOOR_OPERATION_REJECTED') {
  if (!error) return null;
  if (error.code === '23514' && /game from this room/i.test(String(error.message || ''))) {
    return { status: 400, error: { code: 'VALIDATION_ERROR', message: floorErrorMessage(error.message) } };
  }
  if (!/^P04(00|03|04|09)$/.test(error.code || '')) return null;
  return { status: Number(error.code.slice(2)), error: { code: error.details || fallbackCode, message: floorErrorMessage(error.message) } };
}

// Legacy API callers without a request ID still receive the same transaction guarantees.
export async function floorTransaction(res, key, execute, status = 200, onSuccess = null) {
  if (key && !isFloorRequestId(key)) return invalidRequestId(res);
  const { data, error } = await execute(key || randomUUID());
  if (error) {
    const rejected = floorRejection(error);
    if (rejected) return res.status(rejected.status).json({ success: false, error: rejected.error });
    throw error;
  }
  if (typeof onSuccess === 'function') {
    try {
      await onSuccess(data);
    } catch (cbErr) {
      console.warn('[floorTransaction] post-commit hook warning:', cbErr?.message || cbErr);
    }
  }
  return res.status(status).json({ success: true, data });
}

/**
 * A stable request ID for one part of a larger floor operation (step 2 of a
 * whole must-move chain), so a retry of the whole replays each finished part
 * from its own receipt instead of running it again.
 */
export function floorStepKey(key, part) {
  const hex = createHash('sha256').update(`${String(key).toLowerCase()}:${part}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function sameIntent(a, b) {
  const canon = value => {
    if (Array.isArray(value)) return value.map(canon);
    if (value && typeof value === 'object') return Object.keys(value).sort().reduce((o, k) => ({ ...o, [k]: canon(value[k]) }), {});
    return value === undefined ? null : value;
  };
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

const STALE_CLAIM_MS = 60000;

/**
 * Claim a request ID in the floor receipts table for an operation whose
 * writes are made by the API rather than by one SQL function.
 *  - claimed:  this request runs the operation (first try, or a retry after a
 *              recorded failure or an abandoned claim).
 *  - replay:   the operation already finished; answer with `result`.
 *  - pending:  the same request is still running (a double tap).
 *  - changed:  the ID was used for a different operation or intent.
 */
export async function claimFloorReceipt(db, venueId, key, operation, intent) {
  const inserted = await db.from(RECEIPTS).insert({ venue_id: venueId, request_id: key, operation, intent });
  if (!inserted.error) return { state: 'claimed' };
  if (inserted.error.code !== '23505') throw inserted.error;
  const { data: row, error } = await db.from(RECEIPTS).select('operation, intent, result, created_at')
    .eq('venue_id', venueId).eq('request_id', key).maybeSingle();
  if (error) throw error;
  if (!row) return { state: 'pending' };
  if (row.operation !== operation || !sameIntent(row.intent, intent)) return { state: 'changed' };
  if (row.result && row.result.status !== 'failed') return { state: 'replay', result: row.result };
  const abandoned = !row.result && Date.now() - Date.parse(row.created_at) > STALE_CLAIM_MS;
  if (row.result?.status === 'failed' || abandoned) {
    // Compare-and-set on the claim time: only one retry takes the operation over.
    const { data: taken, error: takeError } = await db.from(RECEIPTS)
      .update({ result: null, created_at: new Date().toISOString() })
      .eq('venue_id', venueId).eq('request_id', key).eq('created_at', row.created_at)
      .select('request_id').maybeSingle();
    if (takeError) throw takeError;
    if (taken) return { state: 'claimed' };
  }
  return { state: 'pending' };
}

/** Record the answer of a claimed operation, or { status: 'failed' } so a retry may run it again. */
export async function settleFloorReceipt(db, venueId, key, result) {
  const { error } = await db.from(RECEIPTS).update({ result }).eq('venue_id', venueId).eq('request_id', key);
  return { error };
}

/** The usual answer for a claim that is not this request's to run. */
export function receiptConflict(res, claim) {
  if (claim.state === 'changed') {
    return res.status(409).json({ success: false, error: { code: 'REQUEST_CHANGED', message: 'Request Changed. Review The Operation Again.' } });
  }
  return res.status(409).json({ success: false, error: { code: 'REQUEST_IN_PROGRESS', message: 'This Request Is Already Being Recorded. Refresh In A Moment.' } });
}
