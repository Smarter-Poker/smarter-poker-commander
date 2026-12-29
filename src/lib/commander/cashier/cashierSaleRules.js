// @ts-check
/**
 * What the cashier may sell or pay out, as decisions. Pure: no I/O, nothing
 * from the server. cashierInflowGuards.js reads the member, the limits and the
 * room's settings for the real route; the practice cashier (practice/) decides
 * with the same rules.
 */
import { BUY_IN_PAYMENT_TEXT, buyInPaymentMethod, isCashTxPaymentMethod, normalizeCashTxPaymentMethod } from '../paymentMethods';
import { memberTagFor, placeMemberTag, stripMemberTags } from '../cashMemberTag';
import { evaluateMemberSelfExclusionNotes } from '../selfExclusionGuard';

export const DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD = 5000;
export const INFLOW_RG_TYPES = new Set(['buy_in', 'add_on', 'time_purchase', 'membership']);
const COMP_DEDUCTED_TAG_GLOBAL_RE = /\[COMP_DEDUCTED:[^\]]*\]/gi;
const MEMBER_TAG_PARSE_RE = /\[MEMBER:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;

export function refusal(status, code, error) {
  return {
    ok: false,
    status,
    body: { success: false, ...(code ? { code } : {}), error },
  };
}

/**
 * A buy-in is cash or chips, never a card (owner, 2026-12-24). Null when it may go
 * on. A comp is not a payment method a screen offers: it draws down the member's
 * own balance, which redeemMemberComp checks and deducts.
 */
export function buyInPaymentRefusal(type, methods) {
  if (type !== 'buy_in' && type !== 'add_on') return null;
  const ok = methods.every((method) => String(method ?? '').toLowerCase() === 'comp' || buyInPaymentMethod(method));
  return ok ? null : refusal(400, 'INVALID_PAYMENT_METHOD', BUY_IN_PAYMENT_TEXT);
}

export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function stripForgedCompTags(notes) {
  if (typeof notes !== 'string') return null;
  const cleaned = notes.replace(COMP_DEDUCTED_TAG_GLOBAL_RE, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned || null;
}

export function attachCompDeductedTag(notes, deductedAmount) {
  const compTag = `[COMP_DEDUCTED:${roundMoney(deductedAmount).toFixed(2)}]`;
  const memberMatch = String(notes || '').match(MEMBER_TAG_PARSE_RE);
  const memberTag = memberMatch ? memberTagFor(memberMatch[1].toLowerCase()) : '';
  const baseBody = stripForgedCompTags(stripMemberTags(notes));
  const combinedBody = baseBody ? `${baseBody} ${compTag}` : compTag;
  return memberTag ? placeMemberTag(combinedBody, memberTag) : combinedBody;
}

export function resolvePayoutDualCustodyThreshold(settingsRow) {
  const raw = settingsRow?.desk_customization?.tc_config?.payout_dual_custody_threshold;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD;
  }
  const stored = Number(raw);
  return Number.isFinite(stored) && stored >= 0 ? stored : DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD;
}

/** The refusal of a cash-out at or above the room's threshold with no manager, or null. */
export function highDollarCashOutRefusal(amount, threshold = DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD) {
  const amt = Number(amount) || 0;
  const requiresApproval = threshold === 0 ? amt > 0 : amt >= threshold;
  if (!requiresApproval) return null;
  return refusal(403, 'MANAGER_APPROVAL_REQUIRED', `Manager Or Owner PIN Required For Cash-Out Payouts At Or Above $${threshold.toLocaleString('en-US')}`);
}

export function evaluateMemberStatusOrNotes(member, nowMs) {
  if (!member || typeof member !== 'object') return null;
  const status = String(member.membership_status || '').trim().toLowerCase();
  if (status === 'banned') return refusal(403, 'MEMBER_BANNED', 'Member Is Banned From This Venue');
  if (status === 'suspended') return refusal(403, 'MEMBER_SUSPENDED', 'Member Account Is Suspended');
  if (status === 'self_excluded' || status === 'excluded' || member.is_self_excluded === true) {
    return refusal(403, 'SELF_EXCLUDED', 'Active Self-Exclusion On File');
  }
  const noteVerdict = evaluateMemberSelfExclusionNotes(member, nowMs);
  if (noteVerdict.excluded) {
    return refusal(403, 'SELF_EXCLUDED', 'Active Self-Exclusion On File');
  }
  return null;
}

/**
 * Item 5: Validate an atomic two-leg split_tender on `buy_in` / `add_on`.
 */
export function validateSplitTenderInput(rawSplitTender, totalAmount, type, maxTxnAmount) {
  if (type !== 'buy_in' && type !== 'add_on') {
    return refusal(400, 'UNBALANCED_SPLIT_TENDER', 'Split Tender Is Supported Only For Buy-Ins And Add-Ons');
  }
  const splitErr = () => refusal(400, 'UNBALANCED_SPLIT_TENDER', 'Split Tender Amounts Must Match The Transaction Total');
  if (!Array.isArray(rawSplitTender) || rawSplitTender.length !== 2) return splitErr();

  const parsedLegs = [];
  for (const leg of rawSplitTender) {
    if (!leg || typeof leg !== 'object' || Array.isArray(leg)) return splitErr();
    if (!isCashTxPaymentMethod(leg.method)) return splitErr();
    const method = normalizeCashTxPaymentMethod(leg.method);
    const rawAmt = typeof leg.amount === 'number' || typeof leg.amount === 'string' ? Number(leg.amount) : NaN;
    const amt = roundMoney(rawAmt);
    if (!Number.isFinite(rawAmt) || amt <= 0 || amt > maxTxnAmount) return splitErr();
    parsedLegs.push({ method, amount: amt });
  }

  if (parsedLegs[0].method === parsedLegs[1].method) return splitErr();
  if (roundMoney(parsedLegs[0].amount + parsedLegs[1].amount) !== roundMoney(totalAmount)) return splitErr();
  return { ok: true, legs: parsedLegs };
}
