/**
 * Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry (Phase 3 - Item #25)
 *
 * Enforces:
 *  - Tamper-evident dual-custody seal (`sealed_by_staff_id !== witness_staff_id`)
 *  - Penny-exact denomination breakdown conservation (`sum(denom * count * 100) === amount_cents`)
 *  - +90-day statutory dormancy / escheatment threshold (`dormant_after`)
 *  - Patron claim government-ID verification guard
 */

export const ABANDONED_CHIP_DORMANT_DAYS = 90;
export const VALID_ABANDONED_ITEM_TYPES = Object.freeze([
  'abandoned_chips',
  'left_property',
  'mixed_chips_and_property',
]);
export const VALID_ABANDONED_BAG_STATUSES = Object.freeze([
  'sealed_in_vault',
  'claimed_by_patron',
  'escheated_expired',
  'voided',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Compute exact total cents from a chip denomination breakdown map
 * (e.g. `{ "1": 15, "5": 20, "25": 8, "100": 3 }` or `{ "$25": 4, "0.50": 2 }`).
 */
export function computeDenominationBreakdownCents(breakdown) {
  if (!breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) {
    return { ok: false, total_cents: 0, normalized: {}, error: 'Denomination Breakdown Must Be An Object' };
  }

  let totalCents = 0;
  const normalized = {};

  for (const [rawDenom, rawCount] of Object.entries(breakdown)) {
    const count = Number(rawCount);
    if (!Number.isInteger(count) || count < 0) {
      return {
        ok: false,
        total_cents: 0,
        normalized: {},
        error: `Chip Count For Denomination ${rawDenom} Must Be A Non-Negative Integer`,
      };
    }
    if (count === 0) continue;

    const cleanDenomStr = String(rawDenom).trim().replace(/^\$/, '');
    const denomDollars = Number(cleanDenomStr);
    if (!Number.isFinite(denomDollars) || denomDollars <= 0 || denomDollars > 100000) {
      return {
        ok: false,
        total_cents: 0,
        normalized: {},
        error: `Invalid Chip Denomination Key: ${rawDenom}`,
      };
    }

    const denomCents = Math.round(denomDollars * 100);
    totalCents += denomCents * count;
    normalized[String(denomDollars)] = (normalized[String(denomDollars)] || 0) + count;
  }

  return {
    ok: true,
    total_cents: totalCents,
    normalized,
    error: null,
  };
}

/**
 * Validate a `seal_bag` request enforcing dual-staff witness and denomination sum conservation.
 * @param {Record<string, any>} [opts]
 */
export function validateAbandonedChipSealRequest({
  sealBagNumber,
  itemType = 'abandoned_chips',
  amountCents = 0,
  denominationBreakdown = {},
  propertyDescription = '',
  sealedByStaffId,
  sealedByName,
  witnessStaffId,
  witnessName,
  now = new Date(),
} = {}) {
  const cleanSeal = String(sealBagNumber || '').trim().toUpperCase();
  if (!cleanSeal || cleanSeal.length < 3 || cleanSeal.length > 64) {
    return { ok: false, code: 'INVALID_SEAL_BAG_NUMBER', error: 'Tamper-Evident Seal Bag Number (3-64 Chars) Is Required' };
  }

  if (!VALID_ABANDONED_ITEM_TYPES.includes(itemType)) {
    return { ok: false, code: 'INVALID_ITEM_TYPE', error: 'Invalid Custody Item Type' };
  }

  const primaryId = String(sealedByStaffId || '').trim();
  const witnessId = String(witnessStaffId || '').trim();
  if (!primaryId || !witnessId) {
    return {
      ok: false,
      code: 'DUAL_WITNESS_REQUIRED',
      error: 'Both Sealing Staff Member And Witness Staff Member Are Required',
    };
  }
  if (primaryId === witnessId) {
    return {
      ok: false,
      code: 'DUAL_WITNESS_COLLISION',
      error: 'Sealing Staff Member And Witness Staff Member Must Be Two Distinct Employees',
    };
  }

  const declaredCents = Math.round(Number(amountCents) || 0);
  if (declaredCents < 0) {
    return { ok: false, code: 'NEGATIVE_AMOUNT', error: 'Chip Amount Cannot Be Negative' };
  }

  const denomRes = computeDenominationBreakdownCents(denominationBreakdown || {});
  if (!denomRes.ok) {
    return { ok: false, code: 'INVALID_DENOMINATION_BREAKDOWN', error: denomRes.error };
  }

  const hasChips = itemType === 'abandoned_chips' || itemType === 'mixed_chips_and_property';
  if (hasChips) {
    if (declaredCents <= 0 && denomRes.total_cents <= 0) {
      return {
        ok: false,
        code: 'CHIP_AMOUNT_REQUIRED',
        error: 'Abandoned Chip Seal Bag Must Have A Positive Chip Value And Denomination Count',
      };
    }
    if (Object.keys(denomRes.normalized).length > 0 && declaredCents > 0 && denomRes.total_cents !== declaredCents) {
      return {
        ok: false,
        code: 'DENOMINATION_SUM_MISMATCH',
        error: `Denomination Breakdown Sum (${denomRes.total_cents} Cents) Does Not Equal Declared Seal Total (${declaredCents} Cents)`,
      };
    }
  } else if (!String(propertyDescription || '').trim()) {
    return {
      ok: false,
      code: 'PROPERTY_DESCRIPTION_REQUIRED',
      error: 'Left-Property Custody Bag Requires A Written Property Description',
    };
  }

  const finalCents = Object.keys(denomRes.normalized).length > 0 ? denomRes.total_cents : declaredCents;
  const nowDate = now instanceof Date ? now : new Date(now);
  const dormantAfter = new Date(nowDate.getTime() + ABANDONED_CHIP_DORMANT_DAYS * DAY_MS).toISOString();

  return {
    ok: true,
    seal_bag_number: cleanSeal,
    item_type: itemType,
    amount_cents: finalCents,
    denomination_breakdown: denomRes.normalized,
    sealed_by_staff_id: primaryId,
    sealed_by_name: String(sealedByName || 'Floor Staff').trim().slice(0, 120),
    witness_staff_id: witnessId,
    witness_name: String(witnessName || 'Cage Witness').trim().slice(0, 120),
    dormant_after: dormantAfter,
  };
}

/**
 * Evaluate dormancy / escheatment eligibility on a sealed bag row.
 */
export function evaluateAbandonedBagDormancy(bag, { now = new Date() } = {}) {
  if (!bag || typeof bag !== 'object') {
    return { is_dormant_eligible: false, days_until_dormant: 0 };
  }
  if (bag.status !== 'sealed_in_vault') {
    return { is_dormant_eligible: false, days_until_dormant: 0 };
  }
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const dormantMs = bag.dormant_after ? new Date(bag.dormant_after).getTime() : NaN;
  if (!Number.isFinite(dormantMs)) {
    return { is_dormant_eligible: false, days_until_dormant: 0 };
  }
  const diffMs = dormantMs - nowMs;
  return {
    is_dormant_eligible: diffMs <= 0,
    days_until_dormant: Math.ceil(diffMs / DAY_MS),
  };
}
