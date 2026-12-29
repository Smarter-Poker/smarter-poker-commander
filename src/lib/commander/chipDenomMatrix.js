/**
 * Per-Denomination Chip-Tray & Cash-Bill Reconciliation Matrix (P6-18)
 *
 * Validates and totals casino chip counts ($1, $5, $25, $100, $500, $1,000, $5,000)
 * and cash bill counts ($1, $5, $10, $20, $50, $100), computing exact per-denomination
 * variance so a missing $500 chip can never hide inside a flat dollar total.
 */

export const CHIP_DENOMS = Object.freeze([1, 5, 25, 100, 500, 1000, 5000]);
export const CASH_BILL_DENOMS = Object.freeze([1, 5, 10, 20, 50, 100]);

const MAX_DENOM_COUNT = 1_000_000;

/** @param {unknown} dollars */
function toCents(dollars) {
  return Math.round((Number(dollars) || 0) * 100);
}

/**
 * Validate a raw count map for a fixed denomination ladder.
 * Keys may be numeric strings ("500") or dollar-prefixed ("$500").
 *
 * @param {any} rawCounts
 * @param {readonly number[]} allowedDenoms
 * @param {string} [label]
 */
export function validateDenomCounts(rawCounts, allowedDenoms, label = 'Denomination') {
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {string[]} */
  const errors = [];
  const allowedSet = new Set(allowedDenoms.map((d) => String(d)));

  for (const denom of allowedDenoms) {
    counts[String(denom)] = 0;
  }

  if (rawCounts === undefined || rawCounts === null) {
    return { ok: true, counts, errors };
  }

  if (typeof rawCounts !== 'object' || Array.isArray(rawCounts)) {
    return {
      ok: false,
      counts,
      errors: [`${label} Counts Must Be A Key-Value Object`],
    };
  }

  for (const [rawKey, rawVal] of Object.entries(rawCounts)) {
    const normalizedKey = String(rawKey).trim().replace(/^\$/, '').replace(/,/g, '');
    if (!allowedSet.has(normalizedKey)) {
      errors.push(`Unsupported ${label} Denomination: ${rawKey}`);
      continue;
    }
    if (rawVal === '' || rawVal === null || rawVal === undefined) {
      counts[normalizedKey] = 0;
      continue;
    }
    const num = Number(rawVal);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > MAX_DENOM_COUNT) {
      errors.push(`Invalid ${label} Count For $${normalizedKey}: Must Be A Non-Negative Integer`);
      continue;
    }
    counts[normalizedKey] = num;
  }

  return { ok: errors.length === 0, counts, errors };
}

/**
 * @param {readonly number[]} denoms
 * @param {Record<string, number>} actualCounts
 * @param {Record<string, number> | null} expectedCounts
 * @param {'chip' | 'bill'} kind
 */
function buildLadderRows(denoms, actualCounts, expectedCounts, kind) {
  const rows = [];
  let totalDollars = 0;
  let expectedTotalDollars = 0;
  let varianceCountTotal = 0;
  let hasVariance = false;

  for (const denom of denoms) {
    const key = String(denom);
    const count = Number(actualCounts[key] || 0);
    const subtotalDollars = count * denom;
    totalDollars += subtotalDollars;

    const hasExpected = expectedCounts !== null;
    const expectedCount = expectedCounts !== null ? Number(expectedCounts[key] || 0) : null;
    const expectedDollars = expectedCount !== null ? expectedCount * denom : null;
    const varianceCount = expectedCount !== null ? count - expectedCount : 0;
    const varianceDollars = expectedDollars !== null ? subtotalDollars - expectedDollars : 0;

    if (expectedDollars !== null) {
      expectedTotalDollars += expectedDollars;
      if (varianceCount !== 0) {
        hasVariance = true;
        varianceCountTotal += Math.abs(varianceCount);
      }
    }

    rows.push({
      kind,
      denom,
      label: `$${denom.toLocaleString('en-US')}`,
      count,
      subtotal_dollars: subtotalDollars,
      subtotal_cents: toCents(subtotalDollars),
      expected_count: expectedCount,
      expected_dollars: expectedDollars,
      variance_count: varianceCount,
      variance_dollars: varianceDollars,
      variance_cents: toCents(varianceDollars),
    });
  }

  return {
    rows,
    totalDollars,
    expectedTotalDollars,
    hasVariance,
    varianceCountTotal,
  };
}

/**
 * Compute full chip-tray + cash-bill denomination matrix and exact per-denomination variance.
 *
 * @param {object} input
 * @param {Record<string, number>} [input.chips]
 * @param {Record<string, number>} [input.bills]
 * @param {Record<string, number>|null} [input.expected_chips]
 * @param {Record<string, number>|null} [input.expected_bills]
 * @param {Record<string, number>|null} [input.expectedChips]
 * @param {Record<string, number>|null} [input.expectedBills]
 */
export function computeChipDenomMatrix(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      errors: ['Denomination Breakdown Payload Must Be An Object'],
      chips: {},
      bills: {},
      chip_rows: [],
      bill_rows: [],
      chips_total_dollars: 0,
      chips_total_cents: 0,
      bills_total_dollars: 0,
      bills_total_cents: 0,
      grand_total_dollars: 0,
      grand_total_cents: 0,
      variance_by_denomination: [],
      has_denomination_variance: false,
      hidden_offset_variance: false,
      total_variance_dollars: 0,
      total_variance_cents: 0,
    };
  }

  const rawExpectedChips = input.expected_chips ?? input.expectedChips ?? null;
  const rawExpectedBills = input.expected_bills ?? input.expectedBills ?? null;

  const chipsCheck = validateDenomCounts(input.chips, CHIP_DENOMS, 'Chip');
  const billsCheck = validateDenomCounts(input.bills, CASH_BILL_DENOMS, 'Cash Bill');
  const expChipsCheck = rawExpectedChips !== null
    ? validateDenomCounts(rawExpectedChips, CHIP_DENOMS, 'Expected Chip')
    : { ok: true, counts: null, errors: [] };
  const expBillsCheck = rawExpectedBills !== null
    ? validateDenomCounts(rawExpectedBills, CASH_BILL_DENOMS, 'Expected Cash Bill')
    : { ok: true, counts: null, errors: [] };

  const errors = [
    ...chipsCheck.errors,
    ...billsCheck.errors,
    ...expChipsCheck.errors,
    ...expBillsCheck.errors,
  ];

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      chips: chipsCheck.counts,
      bills: billsCheck.counts,
      chip_rows: [],
      bill_rows: [],
      chips_total_dollars: 0,
      chips_total_cents: 0,
      bills_total_dollars: 0,
      bills_total_cents: 0,
      grand_total_dollars: 0,
      grand_total_cents: 0,
      variance_by_denomination: [],
      has_denomination_variance: false,
      hidden_offset_variance: false,
      total_variance_dollars: 0,
      total_variance_cents: 0,
    };
  }

  const chipSummary = buildLadderRows(CHIP_DENOMS, chipsCheck.counts, expChipsCheck.counts, 'chip');
  const billSummary = buildLadderRows(CASH_BILL_DENOMS, billsCheck.counts, expBillsCheck.counts, 'bill');

  const chipsTotalDollars = chipSummary.totalDollars;
  const billsTotalDollars = billSummary.totalDollars;
  const grandTotalDollars = chipsTotalDollars + billsTotalDollars;

  const varianceByDenomination = [...chipSummary.rows, ...billSummary.rows].filter(
    (r) => r.variance_count !== 0,
  );

  const hasExpectedAny = expChipsCheck.counts !== null || expBillsCheck.counts !== null;
  const expectedGrandTotalDollars =
    (expChipsCheck.counts !== null ? chipSummary.expectedTotalDollars : chipsTotalDollars)
    + (expBillsCheck.counts !== null ? billSummary.expectedTotalDollars : billsTotalDollars);
  const totalVarianceDollars = hasExpectedAny ? grandTotalDollars - expectedGrandTotalDollars : 0;
  const hasDenominationVariance = varianceByDenomination.length > 0;
  const hiddenOffsetVariance = hasDenominationVariance && totalVarianceDollars === 0;

  return {
    ok: true,
    errors: [],
    chips: chipsCheck.counts,
    bills: billsCheck.counts,
    chip_rows: chipSummary.rows,
    bill_rows: billSummary.rows,
    chips_total_dollars: chipsTotalDollars,
    chips_total_cents: toCents(chipsTotalDollars),
    bills_total_dollars: billsTotalDollars,
    bills_total_cents: toCents(billsTotalDollars),
    grand_total_dollars: grandTotalDollars,
    grand_total_cents: toCents(grandTotalDollars),
    variance_by_denomination: varianceByDenomination,
    has_denomination_variance: hasDenominationVariance,
    hidden_offset_variance: hiddenOffsetVariance,
    total_variance_dollars: totalVarianceDollars,
    total_variance_cents: toCents(totalVarianceDollars),
  };
}
