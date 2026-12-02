/**
 * Tamper-Evident Audit Hash Chain & Configurable Dual-Approval Thresholds
 *
 * Server-side deterministic cryptographic helper using Node crypto SHA-256.
 * Chains audit log entries from a fixed GENESIS anchor and evaluates
 * venue-configurable dollar thresholds for dual-custody sign-off.
 */
import { createHash } from 'crypto';

export const DEFAULT_DUAL_APPROVAL_THRESHOLDS = Object.freeze({
  cage_fill_usd: 1000,
  payout_usd: 5000,
  comp_award_usd: 250,
  void_adjustment_usd: 500,
  variance_tolerance_usd: 25,
});

const MAX_THRESHOLD_USD = 1000000;

const ACTION_THRESHOLD_MAP = Object.freeze({
  cage_fill: 'cage_fill_usd',
  cage_fill_usd: 'cage_fill_usd',
  fill: 'cage_fill_usd',
  chip_fill: 'cage_fill_usd',
  vault_fill: 'cage_fill_usd',
  payout: 'payout_usd',
  payout_usd: 'payout_usd',
  cash_out: 'payout_usd',
  cashout: 'payout_usd',
  tournament_payout: 'payout_usd',
  comp: 'comp_award_usd',
  comp_award: 'comp_award_usd',
  comp_award_usd: 'comp_award_usd',
  void: 'void_adjustment_usd',
  void_adjustment: 'void_adjustment_usd',
  void_adjustment_usd: 'void_adjustment_usd',
  adjustment: 'void_adjustment_usd',
  manual_adjustment: 'void_adjustment_usd',
  refund: 'void_adjustment_usd',
  variance: 'variance_tolerance_usd',
  cage_variance: 'variance_tolerance_usd',
  cash_variance: 'variance_tolerance_usd',
  variance_tolerance: 'variance_tolerance_usd',
  variance_tolerance_usd: 'variance_tolerance_usd',
});

function roundCurrency(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function clampThreshold(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return roundCurrency(Math.min(MAX_THRESHOLD_USD, n));
}

/**
 * Validates and clamps dual-approval dollar thresholds, falling back to
 * DEFAULT_DUAL_APPROVAL_THRESHOLDS for missing or invalid entries.
 */
export function normalizeDualApprovalThresholds(input = {}) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    cage_fill_usd: clampThreshold(src.cage_fill_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.cage_fill_usd),
    payout_usd: clampThreshold(src.payout_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.payout_usd),
    comp_award_usd: clampThreshold(src.comp_award_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.comp_award_usd),
    void_adjustment_usd: clampThreshold(src.void_adjustment_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.void_adjustment_usd),
    variance_tolerance_usd: clampThreshold(src.variance_tolerance_usd, DEFAULT_DUAL_APPROVAL_THRESHOLDS.variance_tolerance_usd),
  };
}

/**
 * Evaluates whether a financial action requires dual staff approval under the
 * venue's configured thresholds.
 */
export function requiresDualApproval(
  actionType,
  amountUsd,
  thresholds = DEFAULT_DUAL_APPROVAL_THRESHOLDS
) {
  const normalized = normalizeDualApprovalThresholds(thresholds);
  const rawAction = String(actionType || '').trim().toLowerCase();
  const key = ACTION_THRESHOLD_MAP[rawAction]
    || (Object.prototype.hasOwnProperty.call(normalized, rawAction) ? rawAction : 'void_adjustment_usd');

  const thresholdUsd = normalized[key];
  const parsedAmount = Number(amountUsd);
  const safeAmount = Number.isFinite(parsedAmount) ? roundCurrency(Math.abs(parsedAmount)) : 0;

  const required = thresholdUsd === 0 ? safeAmount > 0 : safeAmount >= thresholdUsd;
  const reason = required
    ? `Amount $${safeAmount.toFixed(2)} Meets Or Exceeds Dual-Approval Threshold ($${thresholdUsd.toFixed(2)})`
    : `Amount $${safeAmount.toFixed(2)} Is Below Dual-Approval Threshold ($${thresholdUsd.toFixed(2)})`;

  return {
    required,
    thresholdUsd,
    amountUsd: safeAmount,
    reason,
  };
}

/**
 * Recursively converts any value into a key-sorted deterministic structure for
 * canonical JSON hashing.
 */
function canonicalizeValue(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)));
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).sort();
    for (const k of keys) {
      if (value[k] === undefined) continue;
      out[k] = canonicalizeValue(value[k]);
    }
    return out;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 hex digest over previousHash + canonical
 * sorted-key JSON payload of an audit entry (excluding chain link fields).
 */
export function computeAuditEntryHash(entry, previousHash = 'GENESIS') {
  const prev = typeof previousHash === 'string' && previousHash.length > 0 ? previousHash : 'GENESIS';
  const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : { value: entry ?? null };
  const sanitized = {};
  for (const key of Object.keys(source)) {
    if (key === 'previous_hash' || key === 'entry_hash') continue;
    sanitized[key] = source[key];
  }
  const canonicalPayload = JSON.stringify(canonicalizeValue(sanitized));
  return createHash('sha256').update(`${prev}|${canonicalPayload}`, 'utf8').digest('hex');
}

/**
 * Builds a tamper-evident SHA-256 hash chain over an ordered list of audit
 * entries starting from the GENESIS anchor.
 */
export function buildAuditHashChain(entries = []) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  let previousHash = 'GENESIS';
  const chained = [];

  for (const entry of safeEntries) {
    const base = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : { value: entry ?? null };
    const entryHash = computeAuditEntryHash(base, previousHash);
    chained.push({
      ...base,
      previous_hash: previousHash,
      entry_hash: entryHash,
    });
    previousHash = entryHash;
  }

  return {
    entries: chained,
    head_hash: previousHash,
    count: chained.length,
  };
}

/**
 * Recomputes every link in a chained audit log and detects any modified field,
 * deleted link, or reordered entry.
 */
export function verifyAuditHashChain(chainedEntries = []) {
  if (!Array.isArray(chainedEntries) || chainedEntries.length === 0) {
    return {
      valid: true,
      brokenIndex: -1,
      checkedCount: 0,
      headHash: 'GENESIS',
    };
  }

  let expectedPrevious = 'GENESIS';
  for (let i = 0; i < chainedEntries.length; i += 1) {
    const item = chainedEntries[i];
    if (!item || typeof item !== 'object') {
      return {
        valid: false,
        brokenIndex: i,
        checkedCount: i + 1,
        headHash: expectedPrevious,
      };
    }

    if (item.previous_hash !== expectedPrevious) {
      return {
        valid: false,
        brokenIndex: i,
        checkedCount: i + 1,
        headHash: expectedPrevious,
      };
    }

    const expectedHash = computeAuditEntryHash(item, expectedPrevious);
    if (item.entry_hash !== expectedHash) {
      return {
        valid: false,
        brokenIndex: i,
        checkedCount: i + 1,
        headHash: expectedPrevious,
      };
    }

    expectedPrevious = expectedHash;
  }

  return {
    valid: true,
    brokenIndex: -1,
    checkedCount: chainedEntries.length,
    headHash: expectedPrevious,
  };
}
