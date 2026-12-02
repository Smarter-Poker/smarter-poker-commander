/**
 * Pure Deterministic Cage Vault, Drop-Box Reconciliation & VIP Player Marker Controls
 *
 * Zero side effects, zero I/O, zero NaN/Infinity outputs.
 * Used by:
 *   - pages/api/cashier/vault-markers.js (server validation & persistence)
 *   - src/components/commander/cashier/CageVaultMarkersDrawer.jsx (live UI preview)
 */

export const CHIPS_PER_RACK = 100;
export const DEFAULT_DROP_TOLERANCE_USD = 25;
export const DEFAULT_MARKER_DUAL_SIGNOFF_USD = 2500;

export const DEFAULT_VAULT_DENOMINATIONS = Object.freeze([
  Object.freeze({ denom: 1, colorName: 'White' }),
  Object.freeze({ denom: 5, colorName: 'Red' }),
  Object.freeze({ denom: 25, colorName: 'Green' }),
  Object.freeze({ denom: 100, colorName: 'Black' }),
  Object.freeze({ denom: 500, colorName: 'Purple' }),
  Object.freeze({ denom: 1000, colorName: 'Yellow' }),
  Object.freeze({ denom: 5000, colorName: 'Orange' }),
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const INACTIVE_MARKER_STATUSES = new Set(['paid', 'settled', 'void', 'cancelled']);

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeNonNegativeMoney(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return roundMoney(Math.max(0, Number(fallback) || 0));
  return roundMoney(n);
}

function safeSignedMoney(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return roundMoney(Number(fallback) || 0);
  return roundMoney(n);
}

function safeChipCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function resolveChipCount(chipCounts, denom) {
  if (!chipCounts || typeof chipCounts !== 'object' || Array.isArray(chipCounts)) {
    return 0;
  }
  const strKey = String(denom);
  if (Object.prototype.hasOwnProperty.call(chipCounts, strKey)) {
    return safeChipCount(chipCounts[strKey]);
  }
  const prefixedKey = `chip_${denom}`;
  if (Object.prototype.hasOwnProperty.call(chipCounts, prefixedKey)) {
    return safeChipCount(chipCounts[prefixedKey]);
  }
  const dollarKey = `$${denom}`;
  if (Object.prototype.hasOwnProperty.call(chipCounts, dollarKey)) {
    return safeChipCount(chipCounts[dollarKey]);
  }
  return 0;
}

/**
 * Calculates per-denomination chip inventory, racks (100 chips/rack),
 * total chips USD, cash bills USD, marker receivables USD, and total cage bankroll USD.
 */
export function calculateVaultBalance({
  chipCounts = {},
  cashBillsUsd = 0,
  markerReceivablesUsd = 0,
} = {}) {
  const denominations = DEFAULT_VAULT_DENOMINATIONS.map(({ denom, colorName }) => {
    const chips = resolveChipCount(chipCounts, denom);
    const racks = roundMoney(chips / CHIPS_PER_RACK);
    const totalUsd = roundMoney(chips * denom);
    return {
      denom,
      colorName,
      chips,
      racks,
      totalUsd,
    };
  });

  const totalChipsUsd = roundMoney(
    denominations.reduce((sum, entry) => sum + entry.totalUsd, 0)
  );
  const totalChipCount = denominations.reduce((sum, entry) => sum + entry.chips, 0);
  const safeCashBillsUsd = safeNonNegativeMoney(cashBillsUsd, 0);
  const safeMarkerReceivablesUsd = safeNonNegativeMoney(markerReceivablesUsd, 0);
  const totalCageBankrollUsd = roundMoney(
    totalChipsUsd + safeCashBillsUsd + safeMarkerReceivablesUsd
  );

  return {
    denominations,
    totalChipsUsd,
    totalChipCount,
    cashBillsUsd: safeCashBillsUsd,
    markerReceivablesUsd: safeMarkerReceivablesUsd,
    totalCageBankrollUsd,
  };
}

/**
 * Reconciles table drop-box counts against expected table drop and chip movement.
 * Computes netTableChipDelta = (closers - openers) + credits - fills,
 * varianceUsd = countedDropUsd - expectedTableDropUsd, absVarianceUsd,
 * status ('balanced' | 'over' | 'short'), withinTolerance, and requiresManagerSignoff.
 */
export function reconcileDropBox({
  expectedTableDropUsd = 0,
  countedDropUsd = 0,
  tableOpenersUsd = 0,
  tableClosersUsd = 0,
  fillsUsd = 0,
  creditsUsd = 0,
  toleranceUsd = DEFAULT_DROP_TOLERANCE_USD,
} = {}) {
  const expected = safeSignedMoney(expectedTableDropUsd, 0);
  const counted = safeSignedMoney(countedDropUsd, 0);
  const openers = safeSignedMoney(tableOpenersUsd, 0);
  const closers = safeSignedMoney(tableClosersUsd, 0);
  const fills = safeSignedMoney(fillsUsd, 0);
  const credits = safeSignedMoney(creditsUsd, 0);
  const tolerance = safeNonNegativeMoney(
    toleranceUsd === undefined || toleranceUsd === null || toleranceUsd === ''
      ? DEFAULT_DROP_TOLERANCE_USD
      : toleranceUsd,
    DEFAULT_DROP_TOLERANCE_USD
  );

  const netTableChipDelta = roundMoney((closers - openers) + credits - fills);
  const varianceUsd = roundMoney(counted - expected);
  const absVarianceUsd = roundMoney(Math.abs(varianceUsd));
  const withinTolerance = absVarianceUsd <= tolerance;
  const requiresManagerSignoff = absVarianceUsd > tolerance;

  let status = 'balanced';
  if (varianceUsd > 0) {
    status = 'over';
  } else if (varianceUsd < 0) {
    status = 'short';
  }

  return {
    expectedTableDropUsd: expected,
    countedDropUsd: counted,
    tableOpenersUsd: openers,
    tableClosersUsd: closers,
    fillsUsd: fills,
    creditsUsd: credits,
    toleranceUsd: tolerance,
    netTableChipDelta,
    varianceUsd,
    absVarianceUsd,
    status,
    withinTolerance,
    requiresManagerSignoff,
  };
}

/**
 * Evaluates a VIP player marker/credit issuance request against their credit limit
 * and dual-custody Manager PIN threshold.
 */
export function evaluateMarkerRequest({
  memberLimitUsd = 0,
  currentOutstandingUsd = 0,
  requestedAmountUsd = 0,
  dualSignoffThresholdUsd = DEFAULT_MARKER_DUAL_SIGNOFF_USD,
} = {}) {
  const limit = safeNonNegativeMoney(memberLimitUsd, 0);
  const outstanding = safeNonNegativeMoney(currentOutstandingUsd, 0);
  const rawRequested = Number(requestedAmountUsd);
  const threshold = safeNonNegativeMoney(
    dualSignoffThresholdUsd === undefined || dualSignoffThresholdUsd === null || dualSignoffThresholdUsd === ''
      ? DEFAULT_MARKER_DUAL_SIGNOFF_USD
      : dualSignoffThresholdUsd,
    DEFAULT_MARKER_DUAL_SIGNOFF_USD
  );
  const availableCreditUsd = roundMoney(Math.max(0, limit - outstanding));

  if (!Number.isFinite(rawRequested) || roundMoney(rawRequested) <= 0) {
    return {
      allowed: false,
      code: 'INVALID_AMOUNT',
      availableCreditUsd,
      memberLimitUsd: limit,
      currentOutstandingUsd: outstanding,
      requestedAmountUsd: 0,
      requiresManagerPin: false,
    };
  }

  const requested = roundMoney(rawRequested);
  const projectedOutstanding = roundMoney(outstanding + requested);

  if (projectedOutstanding > limit) {
    return {
      allowed: false,
      code: 'CREDIT_LIMIT_EXCEEDED',
      availableCreditUsd,
      memberLimitUsd: limit,
      currentOutstandingUsd: outstanding,
      requestedAmountUsd: requested,
      requiresManagerPin: false,
    };
  }

  const remainingCreditUsd = roundMoney(Math.max(0, limit - projectedOutstanding));
  const requiresManagerPin = requested >= threshold;

  return {
    allowed: true,
    code: 'APPROVED',
    availableCreditUsd,
    memberLimitUsd: limit,
    currentOutstandingUsd: outstanding,
    requestedAmountUsd: requested,
    newOutstandingUsd: projectedOutstanding,
    remainingCreditUsd,
    requiresManagerPin,
  };
}

function resolveMarkerRemainingUsd(marker) {
  if (!marker || typeof marker !== 'object') return 0;
  const directFields = [
    marker.remaining_usd,
    marker.remainingUsd,
    marker.balance_usd,
    marker.balanceUsd,
    marker.outstanding_usd,
    marker.outstandingUsd,
  ];
  for (const field of directFields) {
    if (field !== undefined && field !== null && field !== '') {
      return safeNonNegativeMoney(field, 0);
    }
  }
  const amount = safeNonNegativeMoney(
    marker.amount_usd ?? marker.amountUsd ?? marker.amount ?? 0,
    0
  );
  const repaid = safeNonNegativeMoney(
    marker.repaid_usd ?? marker.repaidUsd ?? marker.paid_usd ?? marker.paidUsd ?? 0,
    0
  );
  return roundMoney(Math.max(0, amount - repaid));
}

function resolveMarkerIssuedMs(marker, fallbackMs) {
  const raw = marker.issued_at ?? marker.issuedAt ?? marker.created_at ?? marker.createdAt;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.getTime();
  }
  return fallbackMs;
}

/**
 * Summarizes active unpaid markers into ageing buckets:
 *   - current_0_7d (0-7 days)
 *   - watch_8_14d (8-14 days)
 *   - overdue_15_30d (15-30 days)
 *   - delinquent_30d_plus (31+ days)
 * Returns bucket counts & amounts, totalOutstandingUsd, overdueCount, and activeCount.
 */
export function computeMarkerAgeing(markers = [], nowMs = Date.now()) {
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const list = Array.isArray(markers) ? markers : [];

  const current_0_7d = { count: 0, amountUsd: 0 };
  const watch_8_14d = { count: 0, amountUsd: 0 };
  const overdue_15_30d = { count: 0, amountUsd: 0 };
  const delinquent_30d_plus = { count: 0, amountUsd: 0 };

  let totalOutstandingUsd = 0;
  let overdueCount = 0;
  let overdueAmountUsd = 0;
  let activeCount = 0;

  for (const marker of list) {
    if (!marker || typeof marker !== 'object') continue;
    const status = String(marker.status || 'active').trim().toLowerCase();
    if (INACTIVE_MARKER_STATUSES.has(status)) continue;

    const remainingUsd = resolveMarkerRemainingUsd(marker);
    if (remainingUsd <= 0) continue;

    const issuedMs = resolveMarkerIssuedMs(marker, safeNowMs);
    const ageDays = Math.max(0, Math.floor((safeNowMs - issuedMs) / DAY_MS));

    let targetBucket = current_0_7d;
    if (ageDays > 30) {
      targetBucket = delinquent_30d_plus;
      overdueCount += 1;
      overdueAmountUsd = roundMoney(overdueAmountUsd + remainingUsd);
    } else if (ageDays >= 15) {
      targetBucket = overdue_15_30d;
      overdueCount += 1;
      overdueAmountUsd = roundMoney(overdueAmountUsd + remainingUsd);
    } else if (ageDays >= 8) {
      targetBucket = watch_8_14d;
    }

    targetBucket.count += 1;
    targetBucket.amountUsd = roundMoney(targetBucket.amountUsd + remainingUsd);
    totalOutstandingUsd = roundMoney(totalOutstandingUsd + remainingUsd);
    activeCount += 1;
  }

  return {
    buckets: {
      current_0_7d,
      watch_8_14d,
      overdue_15_30d,
      delinquent_30d_plus,
    },
    current_0_7d,
    watch_8_14d,
    overdue_15_30d,
    delinquent_30d_plus,
    totalOutstandingUsd,
    overdueCount,
    overdueAmountUsd,
    activeCount,
  };
}
