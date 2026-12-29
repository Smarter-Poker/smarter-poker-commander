// @ts-check
/**
 * Balanced Double-Entry QuickBooks & Xero General-Ledger Journal Builder (P8-03)
 *
 * Aggregates integer-cent financial activity across:
 *   - Non-voided `commander_cash_transactions`
 *   - `commander_table_sessions` (seat/time rental charges not already booked via `time_purchase`)
 *   - `commander_dealer_toke_settlements` (pooled payroll & cash toke settlements)
 *   - Paid `commander_promotion_awards` (deduplicated against `[PROMO PAYOUT]` cage rows)
 *   - `commander_unclaimed_prize_escrow` (escrowed & claimed tournament prize liabilities)
 *
 * Invariants:
 *   - 100% integer cents arithmetic (`total_debits_cents === total_credits_cents`, `balanced: true`)
 *   - Standard Poker-Room Chart of Accounts:
 *       1010 Cage Cash Asset
 *       2100 Chip Liability In Play
 *       4000 Time/Seat Rental Revenue
 *       5150 Promotional Prize Expense
 *       2350 Tournament Prize Escrow Liability
 *       2250 Dealer Toke Pool Payable
 *   - Formula-injection-safe CSV escaping via `csvSafeCell` (`src/lib/commander/csvSafe.js`)
 *   - Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import { PROMO_PAYOUT_PREFIX } from './cageTags';
import { stripMemberTags } from './cashMemberTag';
import { csvSafeCell } from './csvSafe';

export const GL_CHART_OF_ACCOUNTS = Object.freeze({
  cageCashAsset: Object.freeze({ code: '1010', name: 'Cage Cash Asset' }),
  chipLiabilityInPlay: Object.freeze({ code: '2100', name: 'Chip Liability In Play' }),
  dealerTokePoolPayable: Object.freeze({ code: '2250', name: 'Dealer Toke Pool Payable' }),
  tournamentPrizeEscrowLiability: Object.freeze({ code: '2350', name: 'Tournament Prize Escrow Liability' }),
  timeSeatRentalRevenue: Object.freeze({ code: '4000', name: 'Time/Seat Rental Revenue' }),
  promotionalPrizeExpense: Object.freeze({ code: '5150', name: 'Promotional Prize Expense' }),
});

const PROMO_PAYOUT_UNDERSCORE_PREFIX = '[PROMO_PAYOUT]';
const AWARD_IDEM_RE = /(?:^|:)award:([A-Za-z0-9_-]+)$/i;
const NOTE_AWARD_RE = /(?:\[SRC:award:|\[IDEM:promo-payout:award:|\bAW-)([A-Za-z0-9_-]+)/i;

/**
 * Convert a dollar amount into non-negative integer cents.
 *
 * @param {unknown} usd
 * @returns {number}
 */
export function usdToIntegerCents(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(0, Math.round((n + Number.EPSILON) * 100));
}

/**
 * Format integer cents as fixed 2-decimal dollars (`"123.45"`).
 *
 * @param {number} cents
 * @returns {string}
 */
export function centsToDollarsFixed(cents) {
  const safe = Number.isFinite(cents) ? Math.max(0, Math.round(cents)) : 0;
  return (safe / 100).toFixed(2);
}

/**
 * @typedef {object} GlJournalLine
 * @property {string} journal_no
 * @property {string} journal_date
 * @property {string} account_code
 * @property {string} account_name
 * @property {number} debit_cents
 * @property {number} credit_cents
 * @property {number} debit_usd
 * @property {number} credit_usd
 * @property {string} description
 * @property {string} entity_name
 * @property {string} tax_type
 */

/**
 * Append a strictly balanced double-entry debit/credit pair in integer cents.
 *
 * @param {Array<GlJournalLine>} lines
 * @param {{
 *   journalNo: string,
 *   journalDate: string,
 *   debitAccount: { code: string, name: string },
 *   creditAccount: { code: string, name: string },
 *   amountCents: number,
 *   description: string,
 *   entityName: string,
 * }} entry
 */
function appendBalancedPair(lines, {
  journalNo,
  journalDate,
  debitAccount,
  creditAccount,
  amountCents,
  description,
  entityName,
}) {
  const cents = Number.isFinite(amountCents) ? Math.max(0, Math.round(amountCents)) : 0;
  if (cents <= 0) return;
  const usd = Math.round(cents) / 100;
  lines.push({
    journal_no: journalNo,
    journal_date: journalDate,
    account_code: debitAccount.code,
    account_name: debitAccount.name,
    debit_cents: cents,
    credit_cents: 0,
    debit_usd: usd,
    credit_usd: 0,
    description,
    entity_name: entityName,
    tax_type: 'Tax Exempt (0%)',
  });
  lines.push({
    journal_no: journalNo,
    journal_date: journalDate,
    account_code: creditAccount.code,
    account_name: creditAccount.name,
    debit_cents: 0,
    credit_cents: cents,
    debit_usd: 0,
    credit_usd: usd,
    description,
    entity_name: entityName,
    tax_type: 'Tax Exempt (0%)',
  });
}

/**
 * @param {Record<string, any> | null | undefined} tx
 * @returns {boolean}
 */
function isPromoCagePayout(tx) {
  if (!tx) return false;
  const notes = stripMemberTags(String(tx.notes || '')).trim();
  return notes.startsWith(PROMO_PAYOUT_PREFIX) || notes.startsWith(PROMO_PAYOUT_UNDERSCORE_PREFIX);
}

/**
 * @param {Record<string, any> | null | undefined} tx
 * @returns {boolean}
 */
function isTournamentCageTx(tx) {
  if (!tx) return false;
  if (tx.tournament_id) return true;
  const cleaned = stripMemberTags(String(tx.notes || '')).trim();
  return cleaned.toLowerCase().startsWith('tournament:') || /\[TOURNAMENT/i.test(cleaned);
}

/**
 * Build a strictly balanced double-entry accounting journal across all poker-room ledgers.
 *
 * @param {{
 *   venueId?: number | string,
 *   venueName?: string,
 *   startDate: string,
 *   endDate: string,
 *   journalNo?: string,
 *   cashTransactions?: Array<Record<string, any>>,
 *   timeSessions?: Array<Record<string, any>>,
 *   tokeSettlements?: Array<Record<string, any>>,
 *   promotionAwards?: Array<Record<string, any>>,
 *   unclaimedEscrow?: Array<Record<string, any>>,
 * }} params
 */
export function buildBalancedAccountingJournal({
  venueId = 0,
  venueName = 'Poker Room',
  startDate,
  endDate,
  journalNo,
  cashTransactions = [],
  timeSessions = [],
  tokeSettlements = [],
  promotionAwards = [],
  unclaimedEscrow = [],
}) {
  const safeStart = String(startDate || '1970-01-01').slice(0, 10);
  const safeEnd = String(endDate || safeStart).slice(0, 10);
  const periodLabel = safeStart === safeEnd ? safeStart : `${safeStart} To ${safeEnd}`;
  const resolvedJournalNo = journalNo
    || (safeStart === safeEnd
      ? `GL-${safeStart.replace(/-/g, '')}`
      : `GL-${safeStart.replace(/-/g, '')}-${safeEnd.replace(/-/g, '')}`);
  const entityName = String(venueName || 'Poker Room').trim() || 'Poker Room';

  let chipBuyInCents = 0;
  let chipCashOutCents = 0;
  let timeRentalCents = 0;
  let promoPayoutCents = 0;
  let tournamentBuyInEscrowCents = 0;
  let tournamentPayoutEscrowCents = 0;
  let unclaimedEscrowedCents = 0;
  let unclaimedClaimedCents = 0;
  let dealerTokePayableCents = 0;
  let dealerTokeCashDisbursedCents = 0;

  const billedSessionIds = new Set();
  const cageBookedAwardIds = new Set();

  for (const tx of Array.isArray(cashTransactions) ? cashTransactions : []) {
    if (!tx || tx.voided_at) continue;
    const rawType = String(tx.type || '').trim().toLowerCase();
    if (rawType === 'void' || rawType === 'chip_fill' || rawType === 'table_credit') continue;
    const notes = String(tx.notes || '');
    if (notes.startsWith('[CHIP FILL]') || notes.startsWith('[TABLE CREDIT]')) continue;

    const cents = usdToIntegerCents(tx.amount);
    if (cents <= 0) continue;

    if (tx.session_id) {
      billedSessionIds.add(String(tx.session_id));
    }

    if (isPromoCagePayout(tx)) {
      promoPayoutCents += cents;
      const idemMatch = String(tx.idempotency_key || '').match(AWARD_IDEM_RE);
      if (idemMatch?.[1]) cageBookedAwardIds.add(String(idemMatch[1]));
      const noteMatch = notes.match(NOTE_AWARD_RE);
      if (noteMatch?.[1]) cageBookedAwardIds.add(String(noteMatch[1]));
      continue;
    }

    if (rawType === 'time_purchase' || rawType === 'time' || rawType === 'membership' || rawType === 'membership_fee') {
      timeRentalCents += cents;
      continue;
    }

    if (isTournamentCageTx(tx)) {
      if (rawType === 'cash_out' || rawType === 'payout') {
        tournamentPayoutEscrowCents += cents;
      } else if (rawType === 'buy_in' || rawType === 'add_on' || rawType === 'rebuy') {
        tournamentBuyInEscrowCents += cents;
      }
      continue;
    }

    if (rawType === 'buy_in' || rawType === 'add_on') {
      chipBuyInCents += cents;
    } else if (rawType === 'cash_out' || rawType === 'payout') {
      chipCashOutCents += cents;
    }
  }

  // Standalone table time/seat sessions billed directly on commander_table_sessions without a linked cash transaction
  const hadCageTimeSales = timeRentalCents > 0;
  for (const sess of Array.isArray(timeSessions) ? timeSessions : []) {
    if (!sess) continue;
    const sid = sess.id ? String(sess.id) : '';
    if (sid && billedSessionIds.has(sid)) continue;
    // Avoid double-counting prepaid card time sessions when cage time_purchase rows exist unless explicitly unlinked
    if (hadCageTimeSales && !sess.direct_table_charge) continue;
    const chargeUsd = Number(sess.amount_paid) > 0
      ? Number(sess.amount_paid)
      : (Number(sess.total_charge) > 0 ? Number(sess.total_charge) : 0);
    const cents = usdToIntegerCents(chargeUsd);
    if (cents > 0) {
      timeRentalCents += cents;
    }
  }

  // Paid commander_promotion_awards not already represented by a [PROMO PAYOUT] cage row
  for (const aw of Array.isArray(promotionAwards) ? promotionAwards : []) {
    if (!aw) continue;
    const awId = aw.id ? String(aw.id) : '';
    if (awId && cageBookedAwardIds.has(awId)) continue;
    const st = String(aw.status || '').trim().toLowerCase();
    if (st === 'void' || (st !== 'paid' && !aw.paid_at)) continue;
    const cents = usdToIntegerCents(aw.prize_value);
    if (cents > 0) {
      promoPayoutCents += cents;
    }
  }

  // Unclaimed tournament prize escrow movements
  for (const esc of Array.isArray(unclaimedEscrow) ? unclaimedEscrow : []) {
    if (!esc) continue;
    const cents = usdToIntegerCents(esc.amount_dollars ?? esc.amount);
    if (cents <= 0) continue;
    const st = String(esc.status || '').trim().toLowerCase();
    if (st === 'claimed') {
      unclaimedClaimedCents += cents;
    } else if (st === 'escrowed') {
      unclaimedEscrowedCents += cents;
    }
  }

  // Dealer toke settlements (pooled payroll payable & direct cage cash tip-outs)
  for (const tk of Array.isArray(tokeSettlements) ? tokeSettlements : []) {
    if (!tk) continue;
    const grossCents = Math.max(0, Math.trunc(Number(tk.gross_amount_cents) || 0));
    const declaredCents = Math.max(0, Math.trunc(Number(tk.declared_tips_cents) || 0));
    const cents = grossCents > 0 ? grossCents : declaredCents;
    if (cents <= 0) continue;

    const method = String(tk.payment_method || '').trim().toLowerCase();
    dealerTokePayableCents += cents;
    if (method === 'cash') {
      dealerTokeCashDisbursedCents += cents;
    }
  }

  /** @type {Array<GlJournalLine>} */
  const lines = [];

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    creditAccount: GL_CHART_OF_ACCOUNTS.chipLiabilityInPlay,
    amountCents: chipBuyInCents,
    description: `Cash Game Chip Buy-Ins And Add-Ons (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.chipLiabilityInPlay,
    creditAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    amountCents: chipCashOutCents,
    description: `Cash Game Chip Redemptions And Cash-Outs (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    creditAccount: GL_CHART_OF_ACCOUNTS.timeSeatRentalRevenue,
    amountCents: timeRentalCents,
    description: `Time And Seat Rental Revenue Receipts (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.promotionalPrizeExpense,
    creditAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    amountCents: promoPayoutCents,
    description: `Promotional And High-Hand Prize Disbursements (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    creditAccount: GL_CHART_OF_ACCOUNTS.tournamentPrizeEscrowLiability,
    amountCents: tournamentBuyInEscrowCents + unclaimedEscrowedCents,
    description: `Tournament Prize Pool And Unclaimed Escrow Receipts (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.tournamentPrizeEscrowLiability,
    creditAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    amountCents: tournamentPayoutEscrowCents + unclaimedClaimedCents,
    description: `Tournament Prize And Claimed Escrow Disbursements (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.chipLiabilityInPlay,
    creditAccount: GL_CHART_OF_ACCOUNTS.dealerTokePoolPayable,
    amountCents: dealerTokePayableCents,
    description: `Dealer Toke Pool Settlements Accrued (${periodLabel})`,
    entityName,
  });

  appendBalancedPair(lines, {
    journalNo: resolvedJournalNo,
    journalDate: safeEnd,
    debitAccount: GL_CHART_OF_ACCOUNTS.dealerTokePoolPayable,
    creditAccount: GL_CHART_OF_ACCOUNTS.cageCashAsset,
    amountCents: dealerTokeCashDisbursedCents,
    description: `Dealer Toke Pool Cash Disbursements (${periodLabel})`,
    entityName,
  });

  const totalDebitsCents = lines.reduce((sum, l) => sum + l.debit_cents, 0);
  const totalCreditsCents = lines.reduce((sum, l) => sum + l.credit_cents, 0);

  return {
    venue_id: Number(venueId) || 0,
    venue_name: entityName,
    journal_no: resolvedJournalNo,
    start_date: safeStart,
    end_date: safeEnd,
    balanced: totalDebitsCents === totalCreditsCents,
    total_debits_cents: totalDebitsCents,
    total_credits_cents: totalCreditsCents,
    total_debits_usd: Math.round(totalDebitsCents) / 100,
    total_credits_usd: Math.round(totalCreditsCents) / 100,
    buckets_cents: {
      chip_buy_in_cents: chipBuyInCents,
      chip_cash_out_cents: chipCashOutCents,
      time_seat_rental_revenue_cents: timeRentalCents,
      promotional_prize_expense_cents: promoPayoutCents,
      tournament_prize_escrow_in_cents: tournamentBuyInEscrowCents + unclaimedEscrowedCents,
      tournament_prize_escrow_out_cents: tournamentPayoutEscrowCents + unclaimedClaimedCents,
      dealer_toke_pool_payable_cents: dealerTokePayableCents,
      dealer_toke_cash_disbursed_cents: dealerTokeCashDisbursedCents,
    },
    line_count: lines.length,
    lines,
  };
}

/**
 * Format balanced journal lines as QuickBooks Online Journal Entry Import CSV.
 * Columns: `JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name`
 *
 * @param {ReturnType<typeof buildBalancedAccountingJournal>} journal
 * @returns {string}
 */
export function formatQuickBooksJournalCsv(journal) {
  const header = ['JournalNo', 'JournalDate', 'AccountName', 'Debits', 'Credits', 'Description', 'Name'].join(',');
  const rows = (Array.isArray(journal?.lines) ? journal.lines : []).map((line) => [
    csvSafeCell(line.journal_no),
    csvSafeCell(line.journal_date),
    csvSafeCell(line.account_name),
    line.debit_cents > 0 ? centsToDollarsFixed(line.debit_cents) : '',
    line.credit_cents > 0 ? centsToDollarsFixed(line.credit_cents) : '',
    csvSafeCell(line.description),
    csvSafeCell(line.entity_name),
  ].join(','));
  return [header, ...rows].join('\r\n');
}

/**
 * Format balanced journal lines as Xero Manual Journal Import CSV.
 * Columns: `*Narration,*Date,*AccountCode,AccountName,*TaxType,Debit,Credit`
 *
 * @param {ReturnType<typeof buildBalancedAccountingJournal>} journal
 * @returns {string}
 */
export function formatXeroJournalCsv(journal) {
  const header = ['*Narration', '*Date', '*AccountCode', 'AccountName', '*TaxType', 'Debit', 'Credit'].join(',');
  const rows = (Array.isArray(journal?.lines) ? journal.lines : []).map((line) => [
    csvSafeCell(line.description),
    csvSafeCell(line.journal_date),
    csvSafeCell(line.account_code),
    csvSafeCell(line.account_name),
    csvSafeCell(line.tax_type || 'Tax Exempt (0%)'),
    line.debit_cents > 0 ? centsToDollarsFixed(line.debit_cents) : '0.00',
    line.credit_cents > 0 ? centsToDollarsFixed(line.credit_cents) : '0.00',
  ].join(','));
  return [header, ...rows].join('\r\n');
}
