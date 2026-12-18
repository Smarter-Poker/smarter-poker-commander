/** Denomination counting, the blind-count check and the Title 31 tiers. No React, no network. */

export const CHIP_DENOMINATIONS = [
  { key: 'chip_1', value: 1, label: '$1 Chip' },
  { key: 'chip_5', value: 5, label: '$5 Chip' },
  { key: 'chip_25', value: 25, label: '$25 Chip' },
  { key: 'chip_100', value: 100, label: '$100 Chip' },
  { key: 'chip_500', value: 500, label: '$500 Chip' },
  { key: 'chip_1000', value: 1000, label: '$1,000 Chip' },
  { key: 'chip_5000', value: 5000, label: '$5,000 Chip' },
];

export const BILL_DENOMINATIONS = [
  { key: 'bill_1', value: 1, label: '$1 Bill' },
  { key: 'bill_5', value: 5, label: '$5 Bill' },
  { key: 'bill_10', value: 10, label: '$10 Bill' },
  { key: 'bill_20', value: 20, label: '$20 Bill' },
  { key: 'bill_50', value: 50, label: '$50 Bill' },
  { key: 'bill_100', value: 100, label: '$100 Bill' },
];

export const WATCH_THRESHOLD = 2000;
export const MTL_THRESHOLD = 3000;
export const CTR_THRESHOLD = 10000;

/**
 * Pure helper: calculate total dollar value from chip & bill denomination counts.
 * Accepts keys like `chip_25`, `bill_100`, `25`, or `$500`.
 */
export function calculateDenominationTotal(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  let total = 0;
  for (const [rawKey, rawQty] of Object.entries(counts)) {
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const cleanedKey = String(rawKey)
      .replace(/^(?:chip_|bill_)/i, '')
      .replace(/[$,\s]/g, '');
    const denom = Number(cleanedKey);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    total += denom * qty;
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

/**
 * Pure helper: evaluate a casino blind cage count against the expected cage balance.
 * Returns normalized totals, exact signed variance (physical - expected),
 * status ('balanced' | 'over' | 'short'), and whether Manager PIN Co-Sign is required.
 */
export function evaluateBlindCageCount({
  physicalTotal = 0,
  expectedTotal = 0,
  toleranceDollars = 0,
} = {}) {
  const physical = Number.isFinite(Number(physicalTotal))
    ? Math.round((Number(physicalTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const expected = Number.isFinite(Number(expectedTotal))
    ? Math.round((Number(expectedTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const tolerance = Number.isFinite(Number(toleranceDollars))
    ? Math.max(0, Math.round((Number(toleranceDollars) + Number.EPSILON) * 100) / 100)
    : 0;

  const rawVariance = Math.round((physical - expected + Number.EPSILON) * 100) / 100;
  const variance = Object.is(rawVariance, -0) ? 0 : rawVariance;
  const absVariance = Math.abs(variance);

  let status = 'balanced';
  if (absVariance > tolerance) {
    status = variance > 0 ? 'over' : 'short';
  }

  return {
    physicalTotal: physical,
    expectedTotal: expected,
    variance,
    status,
    requiresManagerSignoff: absVariance > tolerance,
  };
}

/**
 * Pure helper: classify FinCEN Title 31 compliance tier from cash-in & cash-out totals.
 * Each side is judged on its own (31 CFR 1021.313); in and out are never added.
 * Returns 'ctr' (a side > $10,000), 'mtl' (a side >= $3,000), 'watch' (a side >= $2,000), or 'none'.
 */
export function classifyTitle31Tier(cashIn, cashOut) {
  const inAmt = Number.isFinite(Number(cashIn)) ? Math.max(0, Math.round((Number(cashIn) + Number.EPSILON) * 100) / 100) : 0;
  const outAmt = Number.isFinite(Number(cashOut)) ? Math.max(0, Math.round((Number(cashOut) + Number.EPSILON) * 100) / 100) : 0;
  if (inAmt > CTR_THRESHOLD || outAmt > CTR_THRESHOLD) return 'ctr';
  if (inAmt >= MTL_THRESHOLD || outAmt >= MTL_THRESHOLD) return 'mtl';
  if (inAmt >= WATCH_THRESHOLD || outAmt >= WATCH_THRESHOLD) return 'watch';
  return 'none';
}

export function getTierBadgeMeta(tier) {
  if (tier === 'ctr') {
    return {
      label: 'CTR Required',
      classes: 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40',
    };
  }
  if (tier === 'mtl') {
    return {
      label: 'MTL Log',
      classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  if (tier === 'watch') {
    return {
      label: 'Watch List',
      classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  return {
    label: 'Monitored',
    classes: 'bg-[#132A42] text-[#BDD0E2] border border-[#445E77]',
  };
}
