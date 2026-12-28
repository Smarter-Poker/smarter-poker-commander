// @ts-check
/**
 * Cashier Cage Compliance (OFAC SDN Realtime Hold) & Pit Rathole Session Gates (Phase 4)
 *
 * Extracted from `pages/api/cashier.js` so `pages/api/cashier.js` remains well
 * below the 1,300-line readability ceiling while preserving all authoritative
 * cashier invariants and named exports.
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { PROMO_PAYOUT_PREFIX } from '../cageTags';
import { buildDailySummary } from './cashierInflowGuards';
import { enforceRealtimeOfacPayoutGate } from '../fincenSarAndOfac';
import {
  recordDepartureRatholeLock,
  enforceReentryRatholeLock,
} from '../ratholeSessionBridge';

/**
 * @typedef {object} CashierTxRow
 * @property {string} [type]
 * @property {string} [effective_type]
 * @property {string | null} [notes]
 * @property {number | string} [amount]
 * @property {string | null} [payment_method]
 * @property {string | null} [voided_at]
 */

/**
 * @typedef {object} CashierOfacGateContext
 * @property {string} type
 * @property {boolean} [cageDown]
 * @property {number} parsedAmount
 * @property {number | string} venueId
 * @property {string} playerName
 * @property {string | null} [memberId]
 * @property {string | null} [userId]
 * @property {Record<string, any> | null} [actorStaff]
 * @property {Record<string, any> | null} [reqBody]
 */

/**
 * @typedef {object} CashierRatholeBuyInContext
 * @property {string} type
 * @property {boolean} [cageDown]
 * @property {number | string} venueId
 * @property {string | null} [linkedMemberId]
 * @property {Record<string, any> | null} [reqBody]
 * @property {number} parsedAmount
 * @property {Record<string, any>} actorStaff
 */

/**
 * @typedef {object} CashierDepartureRatholeContext
 * @property {string} type
 * @property {boolean} [cageDown]
 * @property {number} parsedAmount
 * @property {number | string} venueId
 * @property {string | null} [linkedMemberId]
 * @property {Record<string, any> | null} [reqBody]
 * @property {string} playerName
 * @property {number | string | null} [tableNumber]
 */

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,200}$/;

/**
 * @param {Record<string, any> | null | undefined} req
 * @returns {string | null}
 */
export function readCashierIdempotencyKey(req) {
  const raw =
    req?.headers?.['x-idempotency-key'] ??
    req?.headers?.['idempotency-key'] ??
    req?.body?.idempotency_key;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return IDEMPOTENCY_KEY_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * @param {number | string} venueId
 * @param {string} clientKey
 * @returns {string}
 */
export function storedCashierIdempotencyKey(venueId, clientKey) {
  return `cashier:${venueId}:${clientKey}`;
}

/**
 * @param {CashierTxRow | null | undefined} tx
 * @returns {string}
 */
export function classifyCashTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

/**
 * @param {CashierTxRow & Record<string, any>} tx
 * @returns {CashierTxRow & Record<string, any> & { type: string, effective_type: string }}
 */
export function normalizeCashierRow(tx) {
  const effectiveType = classifyCashTxType(tx);
  return {
    ...tx,
    type: effectiveType,
    effective_type: effectiveType,
  };
}

/**
 * @param {ReadonlyArray<CashierTxRow & Record<string, any>> | null | undefined} rawTransactions
 * @returns {ReturnType<typeof buildDailySummary>}
 */
export function summarizeCashierDay(rawTransactions) {
  return buildDailySummary((rawTransactions || []).map(normalizeCashierRow));
}

/**
 * @param {any} sb
 * @param {any} res
 * @param {CashierOfacGateContext} context
 * @returns {Promise<boolean>}
 */
export async function gateCashierOfacPayout(
  sb,
  res,
  {
    type,
    cageDown,
    parsedAmount,
    venueId,
    playerName,
    memberId,
    userId,
    actorStaff,
    reqBody,
  },
) {
  if (type !== 'cash_out' || cageDown || parsedAmount < 10000) return false;
  const ofacGate = await enforceRealtimeOfacPayoutGate(sb, {
    venueId,
    fullName: playerName,
    amountDollars: parsedAmount,
    memberId,
    playerId: userId || null,
    actorStaff,
    reqBody,
    sourceContext: 'cashier_cash_out',
  });
  if (!ofacGate.allowed) {
    res.status(ofacGate.status).json(ofacGate.body);
    return true;
  }
  return false;
}

/**
 * @param {any} sb
 * @param {any} res
 * @param {CashierRatholeBuyInContext} context
 * @returns {Promise<boolean>}
 */
export async function gateCashierReentryRatholeBuyIn(
  sb,
  res,
  {
    type,
    cageDown,
    venueId,
    linkedMemberId,
    reqBody,
    parsedAmount,
    actorStaff,
  },
) {
  if (
    type !== 'buy_in' ||
    cageDown ||
    (!linkedMemberId && !reqBody?.user_id) ||
    !reqBody?.game_type ||
    !reqBody?.stakes
  ) {
    return false;
  }
  const ratholeGate = await enforceReentryRatholeLock(sb, {
    venueId,
    memberId: linkedMemberId,
    playerId: reqBody?.user_id || null,
    gameType: reqBody.game_type,
    stakes: reqBody.stakes,
    requestedBuyinCents: Math.round(parsedAmount * 100),
    overrideByStaffId: reqBody?.rathole_override_reason ? actorStaff.id : null,
    overrideReason: reqBody?.rathole_override_reason || null,
    overrideStaffRole: actorStaff.role || null,
  });
  if (!ratholeGate.allowed) {
    res.status(409).json({
      success: false,
      code: ratholeGate.code,
      error: ratholeGate.message,
      required_min_buyin_cents: ratholeGate.required_min_buyin_cents,
      lock_id: ratholeGate.lock_id,
      expires_at: ratholeGate.expires_at,
    });
    return true;
  }
  return false;
}

/**
 * @param {any} sb
 * @param {CashierDepartureRatholeContext} context
 * @returns {Promise<void>}
 */
export async function recordCashierDepartureRathole(
  sb,
  {
    type,
    cageDown,
    parsedAmount,
    venueId,
    linkedMemberId,
    reqBody,
    playerName,
    tableNumber,
  },
) {
  if (
    type !== 'cash_out' ||
    cageDown ||
    !(parsedAmount > 0) ||
    (!linkedMemberId && !reqBody?.user_id) ||
    (!reqBody?.game_type && !tableNumber)
  ) {
    return;
  }
  await recordDepartureRatholeLock(sb, {
    venueId,
    memberId: linkedMemberId,
    playerId: reqBody?.user_id || null,
    playerName,
    gameType: reqBody?.game_type || '',
    stakes: reqBody?.stakes || '',
    departedChipsCents: Math.round(parsedAmount * 100),
    tableNumber,
  });
}
