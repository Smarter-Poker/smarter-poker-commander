// @ts-check
/**
 * Zero-Dependency Accounting Journal & Text Export Utility
 *
 * Converts Close Day / Daily Summary figures into balanced double-entry
 * general ledger journal lines (sum(debits) === sum(credits) to the exact cent)
 * and formats RFC-4180 + formula-injection-safe CSV files for:
 *  - QuickBooks Online Journal Entry Import
 *  - Xero Manual Journal Import
 *
 * Also provides triggerTextDownload() for safe browser Blob downloads.
 */
import { escapeCsvCell } from './reportExport';
import { businessDateKey, isDateKey } from './businessDate';

export const DEFAULT_ACCOUNTS = Object.freeze({
  cashClearing: { code: '1000', name: 'Cash & Merchant Clearing' },
  cageCashVault: { code: '1010', name: 'Cage Cash Vault' },
  playerChipLiability: { code: '2100', name: 'Player Chip Liability' },
  playerCompLiability: { code: '2200', name: 'Player Comp Liability' },
  promoFundLiability: { code: '2300', name: 'Promotional Jackpot Fund Liability' },
  timeBillingRevenue: { code: '4000', name: 'Time Billing Revenue' },
  membershipRevenue: { code: '4010', name: 'Membership Revenue' },
  tournamentFeeRevenue: { code: '4020', name: 'Tournament Fee Revenue' },
  compExpense: { code: '5100', name: 'Player Comps Expense' },
  promoPayoutExpense: { code: '5150', name: 'Promotions & Jackpot Payouts' },
  cashOverShort: { code: '5200', name: 'Cash Over / Short' },
});

/**
 * Formula-injection-safe RFC-4180 CSV cell escaper.
 * Prefixes leading `=`, `+`, `-`, `@`, tab, or CR with an apostrophe and quotes as needed.
 */
export function csvCell(value) {
  return escapeCsvCell(value);
}

function toCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(cents) / 100;
}

function resolveDateKey(summary, opts) {
  const candidate = opts?.date || summary?.date || summary?.close_date || '';
  if (candidate && isDateKey(String(candidate))) {
    return String(candidate);
  }
  return businessDateKey(new Date(), opts?.timeZone, opts?.rolloverHour) || '1970-01-01';
}

function resolveAccounts(opts) {
  const overrides = opts && typeof opts.accounts === 'object' && opts.accounts ? opts.accounts : {};
  const merged = {};
  for (const [key, def] of Object.entries(DEFAULT_ACCOUNTS)) {
    const custom = overrides[key];
    merged[key] = {
      key,
      code: custom?.code ? String(custom.code) : def.code,
      name: custom?.name ? String(custom.name) : def.name,
    };
  }
  return merged;
}

function pushLine(lines, account, debitCents, creditCents, memo) {
  if (debitCents === 0 && creditCents === 0) return;
  lines.push({
    account_key: account.key,
    account_code: account.code,
    account_name: account.name,
    debit: fromCents(debitCents),
    credit: fromCents(creditCents),
    memo,
  });
}

/**
 * Build balanced double-entry accounting journal lines from a Close Day / Daily Summary object.
 *
 * Guarantees sum(debits) === sum(credits) to the exact cent across all inputs.
 *
 * @param {Record<string, any>} [summary]
 * @param {Record<string, any>} [opts]
 * Each line also names `account_key`, the DEFAULT_ACCOUNTS key it books to,
 * which is what an owner maps to a QuickBooks or Xero account.
 *
 * @returns {Array<{ account_key: string, account_code: string, account_name: string, debit: number, credit: number, memo: string }>}
 */
export function buildAccountingJournalLines(summary = {}, opts = {}) {
  /** @type {Record<string, any>} */
  const src = summary && typeof summary === 'object' ? summary : {};
  const dateKey = resolveDateKey(src, opts);
  const accounts = resolveAccounts(opts);
  const lines = [];

  const timeCents = toCents(src.time_revenue ?? src.total_time_sales ?? 0);
  const membershipCents = toCents(src.membership_revenue ?? src.total_memberships ?? 0);
  const tournamentCents = toCents(src.tournament_fees ?? src.tournament_revenue ?? 0);
  const compsCents = toCents(src.comps_redeemed ?? src.comps_awarded ?? 0);
  const varianceCents = toCents(src.cage_variance ?? src.cash_variance ?? 0);
  const adjustmentsCents = toCents(src.adjustments_net_delta ?? src.manager_adjustments_delta ?? 0);
  const cashInCents = toCents(src.total_cash_in ?? src.total_buy_ins ?? src.cash_in ?? 0);
  const cashOutCents = toCents(src.total_cash_out ?? src.total_cash_outs ?? 0);
  const promoDropsCents = toCents(src.jackpot_drops ?? src.promotions?.jackpot_drops_total ?? 0);
  const promoPayoutsCents = toCents(src.promo_payouts ?? src.promotions?.total_promo_payouts ?? 0);
  const deferredMembershipCents = toCents(src.deferred_membership_revenue ?? 0);
  const rewardsStoreFmvCents = toCents(src.rewards_store_fmv ?? 0);

  if (deferredMembershipCents > 0) {
    const defAcct = accounts.deferredMembershipRevenue || { key: 'deferredMembershipRevenue', code: '2400', name: 'Deferred Membership Revenue' };
    pushLine(lines, accounts.cashClearing, deferredMembershipCents, 0, `Deferred Membership & Gift Pass Receipts - ${dateKey}`);
    pushLine(lines, defAcct, 0, deferredMembershipCents, `Deferred Membership Liability - ${dateKey}`);
  }
  if (rewardsStoreFmvCents > 0) {
    const storeAcct = accounts.rewardsStoreExpense || { key: 'rewardsStoreExpense', code: '5120', name: 'Rewards Store Redemptions Expense' };
    pushLine(lines, storeAcct, rewardsStoreFmvCents, 0, `Rewards Store Redemptions (FMV) - ${dateKey}`);
    pushLine(lines, accounts.playerCompLiability, 0, rewardsStoreFmvCents, `Rewards Store Liability Offset - ${dateKey}`);
  }

  // 1. House Revenue Recognition (Time Billing, Memberships, Tournament Fees)
  const netRevenueCents = timeCents + membershipCents + tournamentCents;
  if (netRevenueCents > 0) {
    pushLine(lines, accounts.cashClearing, netRevenueCents, 0, `Daily House Revenue Receipts - ${dateKey}`);
  } else if (netRevenueCents < 0) {
    pushLine(lines, accounts.cashClearing, 0, Math.abs(netRevenueCents), `Daily House Revenue Adjustments - ${dateKey}`);
  }

  if (timeCents > 0) {
    pushLine(lines, accounts.timeBillingRevenue, 0, timeCents, `Time Billing Revenue - ${dateKey}`);
  } else if (timeCents < 0) {
    pushLine(lines, accounts.timeBillingRevenue, Math.abs(timeCents), 0, `Time Billing Adjustment - ${dateKey}`);
  }

  if (membershipCents > 0) {
    pushLine(lines, accounts.membershipRevenue, 0, membershipCents, `Membership Revenue - ${dateKey}`);
  } else if (membershipCents < 0) {
    pushLine(lines, accounts.membershipRevenue, Math.abs(membershipCents), 0, `Membership Adjustment - ${dateKey}`);
  }

  if (tournamentCents > 0) {
    pushLine(lines, accounts.tournamentFeeRevenue, 0, tournamentCents, `Tournament Entry Fees - ${dateKey}`);
  } else if (tournamentCents < 0) {
    pushLine(lines, accounts.tournamentFeeRevenue, Math.abs(tournamentCents), 0, `Tournament Fee Adjustment - ${dateKey}`);
  }

  // 2. Comps Redeemed / Awarded
  if (compsCents > 0) {
    pushLine(lines, accounts.compExpense, compsCents, 0, `Daily Comps Redeemed - ${dateKey}`);
    pushLine(lines, accounts.playerCompLiability, 0, compsCents, `Player Comp Liability Clearing - ${dateKey}`);
  } else if (compsCents < 0) {
    const absComps = Math.abs(compsCents);
    pushLine(lines, accounts.playerCompLiability, absComps, 0, `Player Comp Reversal - ${dateKey}`);
    pushLine(lines, accounts.compExpense, 0, absComps, `Daily Comps Reversal - ${dateKey}`);
  }

  // 3. Cage Cash Flow & Player Chip Bank Movement
  if (cashInCents > 0) {
    pushLine(lines, accounts.cageCashVault, cashInCents, 0, `Daily Cage Cash In - ${dateKey}`);
    pushLine(lines, accounts.playerChipLiability, 0, cashInCents, `Daily Cage Chip Issuance - ${dateKey}`);
  } else if (cashInCents < 0) {
    const absIn = Math.abs(cashInCents);
    pushLine(lines, accounts.playerChipLiability, absIn, 0, `Cage Cash In Adjustment - ${dateKey}`);
    pushLine(lines, accounts.cageCashVault, 0, absIn, `Cage Cash In Adjustment - ${dateKey}`);
  }

  if (cashOutCents > 0) {
    pushLine(lines, accounts.playerChipLiability, cashOutCents, 0, `Daily Cage Chip Redemptions - ${dateKey}`);
    pushLine(lines, accounts.cageCashVault, 0, cashOutCents, `Daily Cage Cash Out - ${dateKey}`);
  } else if (cashOutCents < 0) {
    const absOut = Math.abs(cashOutCents);
    pushLine(lines, accounts.cageCashVault, absOut, 0, `Cage Cash Out Adjustment - ${dateKey}`);
    pushLine(lines, accounts.playerChipLiability, 0, absOut, `Cage Cash Out Adjustment - ${dateKey}`);
  }

  // 4. Cage Cash Over / Short Variance
  if (varianceCents > 0) {
    pushLine(lines, accounts.cageCashVault, varianceCents, 0, `Cage Cash Over Adjustment - ${dateKey}`);
    pushLine(lines, accounts.cashOverShort, 0, varianceCents, `Cage Cash Over Variance - ${dateKey}`);
  } else if (varianceCents < 0) {
    const absVar = Math.abs(varianceCents);
    pushLine(lines, accounts.cashOverShort, absVar, 0, `Cage Cash Short Variance - ${dateKey}`);
    pushLine(lines, accounts.cageCashVault, 0, absVar, `Cage Cash Short Adjustment - ${dateKey}`);
  }

  // 5. Post-Close Manager Adjusting Entries (booked across existing GL accounts so every existing mapping remains valid)
  if (adjustmentsCents > 0) {
    pushLine(lines, accounts.cashClearing, adjustmentsCents, 0, `Manager Adjusting Entries Net Credit - ${dateKey}`);
    pushLine(lines, accounts.cashOverShort, 0, adjustmentsCents, `Manager Adjusting Entries - ${dateKey}`);
  } else if (adjustmentsCents < 0) {
    const absAdj = Math.abs(adjustmentsCents);
    pushLine(lines, accounts.cashOverShort, absAdj, 0, `Manager Adjusting Entries - ${dateKey}`);
    pushLine(lines, accounts.cashClearing, 0, absAdj, `Manager Adjusting Entries Net Debit - ${dateKey}`);
  }

  // 6. Promotional Jackpot Drops & Promotion / High-Hand / Jackpot Payouts (symmetric reversals supported)
  if (promoDropsCents > 0) {
    pushLine(lines, accounts.cageCashVault, promoDropsCents, 0, `Daily Jackpot Drops Collected - ${dateKey}`);
    pushLine(lines, accounts.promoFundLiability, 0, promoDropsCents, `Promotional Jackpot Fund Liability - ${dateKey}`);
  } else if (promoDropsCents < 0) {
    const absDrops = Math.abs(promoDropsCents);
    pushLine(lines, accounts.promoFundLiability, absDrops, 0, `Promotional Jackpot Drop Reversal - ${dateKey}`);
    pushLine(lines, accounts.cageCashVault, 0, absDrops, `Cage Jackpot Drop Reversal - ${dateKey}`);
  }
  if (promoPayoutsCents > 0) {
    pushLine(lines, accounts.promoPayoutExpense, promoPayoutsCents, 0, `Daily Promotions & Jackpot Payouts - ${dateKey}`);
    pushLine(lines, accounts.cageCashVault, 0, promoPayoutsCents, `Cage Promotional Payout Disbursements - ${dateKey}`);
  } else if (promoPayoutsCents < 0) {
    const absPayouts = Math.abs(promoPayoutsCents);
    pushLine(lines, accounts.cageCashVault, absPayouts, 0, `Cage Promotional Payout Reversal - ${dateKey}`);
    pushLine(lines, accounts.promoPayoutExpense, 0, absPayouts, `Daily Promotions & Jackpot Payout Reversal - ${dateKey}`);
  }

  return lines;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * @param {any} value
 * @returns {Record<string, any>}
 */
function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * The journal summary for one business day, from the day's money figures as
 * GET /api/close-day?include_summary=1 returns them (payload.summary) or as
 * src/lib/commander/dayMoneySummary.js computes them on the server.
 *
 * One mapping for the CSV downloads on the Exports page and for the journal
 * the server posts to QuickBooks / Xero, so the two can never disagree.
 *
 * @param {Record<string, any>} [money]
 * @param {{ dateKey?: string, venueName?: string, cashVariance?: number, adjustmentsNetDelta?: number }} [opts]
 *   cashVariance: the recorded Close Day variance for that same date (0 when
 *   the day has not been closed).
 */
export function journalSummaryFromDayMoney(money, { dateKey = '', venueName = 'Poker Room', cashVariance = 0, adjustmentsNetDelta } = {}) {
  const src = plainObject(money);
  const cage = plainObject(src.cage);
  const revenue = plainObject(src.revenue);
  const promotions = plainObject(src.promotions);
  const timeRevenue = num(revenue.time_revenue ?? cage.total_time_sales);
  const membershipRevenue = num(revenue.membership_revenue ?? cage.total_memberships);
  const jackpotDrops = num(promotions.jackpot_drops_total);
  const promoPayouts = num(promotions.total_promo_payouts ?? cage.total_promo_payouts);
  const adjDelta = adjustmentsNetDelta !== undefined
    ? num(adjustmentsNetDelta)
    : num(src.adjustments_net_delta ?? revenue.adjustments_net_delta ?? 0);
  /** @type {Record<string, any>} */
  const out = {
    date: dateKey,
    venue_name: venueName,
    time_revenue: timeRevenue,
    membership_revenue: membershipRevenue,
    tournament_fees: num(revenue.tournament_fees),
    comps_redeemed: num(revenue.comps_awarded),
    cage_variance: num(cashVariance),
    ...(adjDelta !== 0 ? { adjustments_net_delta: adjDelta } : {}),
    // Chip buy-ins only: time and membership sales are booked as revenue above.
    total_cash_in: cage.buy_ins_only !== undefined && cage.buy_ins_only !== null
      ? num(cage.buy_ins_only)
      : Math.max(0, num(cage.total_buy_ins) - timeRevenue - membershipRevenue),
    total_cash_out: num(cage.total_cash_outs),
  };
  if (jackpotDrops > 0) out.jackpot_drops = jackpotDrops;
  if (promoPayouts > 0) out.promo_payouts = promoPayouts;
  return out;
}

/**
 * Builds the Close-Day QuickBooks / Xero journal summary so CSV downloads on
 * /commander/close-day match journalSummaryFromDayMoney (/commander/exports &
 * /api/accounting/post) byte-for-byte, including GL accounts 2300/5150 and
 * post-close manager adjustments.
 *
 * @param {Record<string, any>} [params]
 */
export function buildCloseDayAccountingSummary({
  record = null,
  todayKey = '',
  venueName = 'Poker Room',
  dayStats = {},
  cageStats = {},
  promotionsTieOut = null,
  adjustmentsNetDelta = 0,
  hasActualCash = false,
  cashVariance = 0,
  openTablesCount = 0,
} = {}) {
  const safeDayStats = plainObject(dayStats);
  const safeCageStats = plainObject(cageStats);
  const srcTotals = record ? plainObject(record.totals) : null;
  const srcSnapshot = record ? plainObject(record.report_snapshot) : null;
  const srcPromo = srcTotals
    ? plainObject(srcTotals.promotions_tie_out ?? srcSnapshot?.promotions_tie_out)
    : plainObject(promotionsTieOut);
  const dateKey = record?.close_date || todayKey || businessDateKey(new Date()) || '1970-01-01';
  const timeRev = srcTotals ? num(srcTotals.time_revenue) : num(safeDayStats.time_revenue);
  const membershipRev = srcTotals
    ? num(srcTotals.membership_revenue ?? srcTotals.total_memberships)
    : num(safeDayStats.membership_revenue ?? safeCageStats.total_memberships);
  const tourneyFees = srcTotals
    ? num(srcTotals.tournament_fees ?? srcTotals.tournament_revenue)
    : num(safeDayStats.tournament_revenue);
  const compsVal = srcTotals
    ? num(srcTotals.comps_redeemed ?? srcTotals.comps_awarded)
    : num(safeDayStats.comps_awarded);
  const varianceVal = srcTotals
    ? num(srcTotals.cage_variance ?? srcTotals.cash_variance)
    : (hasActualCash ? num(cashVariance) : 0);
  const adjDelta = srcTotals
    ? num(srcTotals.adjustments_net_delta)
    : num(adjustmentsNetDelta);
  const cageGrossIn = srcTotals
    ? num(srcTotals.total_cash_in ?? srcTotals.total_buy_ins)
    : num(safeCageStats.total_buy_ins);
  const chipBuyIns = srcTotals ? srcTotals.buy_ins_only : safeCageStats.buy_ins_only;
  const cashInVal = chipBuyIns !== undefined && chipBuyIns !== null
    ? num(chipBuyIns)
    : Math.max(0, Math.round((cageGrossIn - timeRev - membershipRev) * 100) / 100);
  const cashOutVal = srcTotals
    ? num(srcTotals.total_cash_out ?? srcTotals.total_cash_outs)
    : num(safeCageStats.total_cash_outs);
  const peakTablesVal = srcTotals
    ? num(srcTotals.peak_tables)
    : num(safeDayStats.peak_tables || openTablesCount);
  const cageNetVal = srcTotals
    ? num(srcTotals.net_drop ?? (cashInVal - cashOutVal))
    : num(safeCageStats.net_drop ?? (cashInVal - cashOutVal));
  const jackpotDrops = num(srcPromo.jackpot_drops_total);
  const promoPayouts = num(
    srcPromo.total_promo_payouts ?? (srcTotals ? srcTotals.total_promo_payouts : safeCageStats.total_promo_payouts)
  );

  /** @type {Record<string, any>} */
  const out = {
    date: dateKey,
    venue_name: venueName || 'Poker Room',
    time_revenue: timeRev,
    membership_revenue: membershipRev,
    tournament_fees: tourneyFees,
    comps_redeemed: compsVal,
    cage_variance: varianceVal,
    ...(adjDelta !== 0 ? { adjustments_net_delta: adjDelta } : {}),
    total_cash_in: cashInVal,
    total_cash_out: cashOutVal,
    peak_tables: peakTablesVal,
    cage_net: cageNetVal,
  };
  if (jackpotDrops > 0) out.jackpot_drops = jackpotDrops;
  if (promoPayouts > 0) out.promo_payouts = promoPayouts;
  return out;
}

/** Sum of debits and credits in whole cents. */
export function journalTotalsCents(lines) {
  let debitCents = 0;
  let creditCents = 0;
  for (const line of Array.isArray(lines) ? lines : []) {
    debitCents += toCents(line?.debit || 0);
    creditCents += toCents(line?.credit || 0);
  }
  return { debitCents, creditCents };
}

/**
 * Format Close Day / Daily Summary as a QuickBooks Online Journal Entry Import CSV.
 * Columns: *JournalNo,*JournalDate,AccountName,Debits,Credits,Description,Name
 *
 * @param {Record<string, any>} [summary]
 * @param {Record<string, any>} [opts]
 */
export function buildQuickBooksJournalCsv(summary = {}, opts = {}) {
  const src = plainObject(summary);
  const dateKey = resolveDateKey(src, opts);
  const journalNo = opts?.journalNo || `CD-${dateKey.replace(/-/g, '')}`;
  const venueName = opts?.venueName || src.venue_name || 'Poker Room';
  const lines = buildAccountingJournalLines(src, { ...opts, date: dateKey });

  const header = '*JournalNo,*JournalDate,AccountName,Debits,Credits,Description,Name';
  const rows = lines.map((line) => {
    const debitStr = line.debit > 0 ? line.debit.toFixed(2) : '';
    const creditStr = line.credit > 0 ? line.credit.toFixed(2) : '';
    return [
      csvCell(journalNo),
      csvCell(dateKey),
      csvCell(line.account_name),
      debitStr,
      creditStr,
      csvCell(line.memo),
      csvCell(venueName),
    ].join(',');
  });

  return [header, ...rows].join('\n');
}

/**
 * Format Close Day / Daily Summary as a Xero Manual Journal Import CSV.
 * Columns: *Narration,*Date,Description,*AccountCode,*TaxRate,*Amount
 * Debits are positive amounts; credits are negative amounts (net sum === 0.00).
 *
 * @param {Record<string, any>} [summary]
 * @param {Record<string, any>} [opts]
 */
export function buildXeroJournalCsv(summary = {}, opts = {}) {
  const src = plainObject(summary);
  const dateKey = resolveDateKey(src, opts);
  const venueName = opts?.venueName || src.venue_name || 'Poker Room';
  const narration = opts?.narration || `Close Day Journal - ${venueName} (${dateKey})`;
  const taxRate = opts?.taxRate || 'Tax Exempt (0%)';
  const lines = buildAccountingJournalLines(src, { ...opts, date: dateKey });

  const header = '*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount';
  const rows = lines.map((line) => {
    const signedCents = toCents(line.debit) - toCents(line.credit);
    const amountStr = (signedCents / 100).toFixed(2);
    return [
      csvCell(narration),
      csvCell(dateKey),
      csvCell(line.memo),
      csvCell(line.account_code),
      csvCell(taxRate),
      amountStr,
    ].join(',');
  });

  return [header, ...rows].join('\n');
}

/**
 * Safe browser Blob download helper for CSV, JSON, or plain text files.
 * No-ops cleanly in SSR / non-browser environments.
 */
export function triggerTextDownload(filename, content, mimeType = 'text/plain;charset=utf-8;') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const safeName = String(filename || 'export.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
  const raw = content == null ? '' : String(content);
  const isCsv = String(mimeType || '').toLowerCase().includes('csv');
  const payload = isCsv && !raw.startsWith('\uFEFF') ? `\uFEFF${raw}` : raw;
  const blob = new Blob([payload], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', safeName);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }, 1000);
  return true;
}

export default {
  DEFAULT_ACCOUNTS,
  csvCell,
  buildAccountingJournalLines,
  journalSummaryFromDayMoney,
  buildCloseDayAccountingSummary,
  journalTotalsCents,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  triggerTextDownload,
};
