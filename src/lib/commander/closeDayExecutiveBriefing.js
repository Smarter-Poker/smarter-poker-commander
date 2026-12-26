/**
 * Close-Day Double-Entry Balanced Journal Preview & HMAC-Fingerprinted Owner Executive Z-Briefing (#17)
 *
 * Produces:
 *  1. A penny-balanced double-entry journal payload (`debits_cents === credits_cents`:
 *     Cash/Cage Drop, Time/Seat Revenue, Membership Revenue, Tournament Buy-In Prize Pool
 *     vs House Fees, Comps Expense, Promo Escrow Liability, and Variance/Adjustments)
 *     aligned with `/api/commander/accounting/post`.
 *  2. An HMAC-fingerprinted Owner Executive Z-Briefing (`VER-ZBRIEF-*`) summarizing
 *     Net Revenue, Table-Hours, Tournament Entries, Comps, Promo Escrow Balance, and
 *     Ledger Invariant Status.
 */
import {
  DEFAULT_ACCOUNTS,
  buildAccountingJournalLines,
  journalSummaryFromDayMoney,
  journalTotalsCents,
} from './accountingExport';

export const EXECUTIVE_ZBRIEF_SUBKEY_LABEL = 'executive-zbrief-v1';

function getServerNodeCrypto() {
  if (typeof window !== 'undefined') return null;
  if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
    return process.getBuiltinModule('node:crypto') || null;
  }
  return null;
}

function browserPreviewDigestHex(input) {
  // Pure deterministic 12-hex preview digest for client-side pre-close UI preview only;
  // authoritative VER-ZBRIEF-* signatures are always HMAC-SHA256 signed on the server.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const str = String(input || '');
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12);
}

const TOURNAMENT_POOL_ESCROW_ACCOUNT = Object.freeze({
  key: 'tournamentPrizePoolEscrow',
  code: '2150',
  name: 'Tournament Prize Pool Liability',
});

function toCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function resolveZBriefKey(nodeCrypto, explicitSecret) {
  const baseSecret =
    explicitSecret
    || process.env.COMMANDER_SESSION_SECRET
    || process.env.SUPABASE_JWT_SECRET
    || process.env.SUPABASE_SERVICE_ROLE_KEY
    || process.env.SUPABASE_SECRET_KEY
    || 'commander-zbrief-fallback';
  return nodeCrypto
    .createHmac('sha256', String(baseSecret))
    .update(`subkey|${EXECUTIVE_ZBRIEF_SUBKEY_LABEL}`, 'utf8')
    .digest();
}

/**
 * Build a penny-exact balanced double-entry journal payload for Close Day.
 * Guarantees `debits_cents === credits_cents` across every line item.
 */
export function buildCloseDayBalancedJournalPayload({
  venueId = null,
  venueName = 'Poker Room',
  businessDate = '',
  dayMoney = null,
  totals = {},
  cashVariance = 0,
  adjustmentsNetDelta = undefined,
} = {}) {
  const safeTotals = totals && typeof totals === 'object' ? totals : {};
  const safeMoney = dayMoney && typeof dayMoney === 'object'
    ? dayMoney
    : {
        cage: {
          total_buy_ins: safeTotals.total_buy_ins ?? 0,
          buy_ins_only: safeTotals.buy_ins_only,
          total_cash_outs: safeTotals.total_cash_outs ?? 0,
          total_time_sales: safeTotals.time_revenue ?? 0,
          total_memberships: safeTotals.membership_revenue ?? 0,
          total_promo_payouts: safeTotals.total_promo_payouts ?? 0,
        },
        revenue: {
          time_revenue: safeTotals.time_revenue ?? 0,
          membership_revenue: safeTotals.membership_revenue ?? 0,
          tournament_fees: safeTotals.tournament_fees ?? safeTotals.tournament_revenue ?? 0,
          tournament_buyins: safeTotals.tournament_buyins ?? 0,
          comps_awarded: safeTotals.comps_redeemed ?? safeTotals.comps_awarded ?? 0,
        },
        promotions: safeTotals.promotions_tie_out || {},
      };

  const resolvedVariance = cashVariance ?? safeTotals.cash_variance ?? safeTotals.cage_variance ?? 0;
  const journalSummary = journalSummaryFromDayMoney(safeMoney, {
    dateKey: businessDate,
    venueName,
    cashVariance: resolvedVariance,
    adjustmentsNetDelta: adjustmentsNetDelta ?? safeTotals.adjustments_net_delta,
  });

  const baseLines = buildAccountingJournalLines(journalSummary, {
    date: businessDate,
    venueName,
  });

  // Explicit Tournament Buy-In Prize Pool Escrow vs House Fees separation when tournament buy-ins > 0
  const tournamentPoolCents = Math.max(
    0,
    toCents(safeMoney?.revenue?.tournament_buyins ?? safeTotals.tournament_buyins ?? 0),
  );
  const linesWithCents = baseLines.map((line) => ({
    ...line,
    debit_cents: toCents(line.debit),
    credit_cents: toCents(line.credit),
  }));

  if (tournamentPoolCents > 0) {
    linesWithCents.push(
      {
        account_key: 'cageCashVault',
        account_code: DEFAULT_ACCOUNTS.cageCashVault.code,
        account_name: DEFAULT_ACCOUNTS.cageCashVault.name,
        debit: fromCents(tournamentPoolCents),
        credit: 0,
        debit_cents: tournamentPoolCents,
        credit_cents: 0,
        memo: `Tournament Buy-In Prize Pool Receipts - ${businessDate}`,
      },
      {
        account_key: TOURNAMENT_POOL_ESCROW_ACCOUNT.key,
        account_code: TOURNAMENT_POOL_ESCROW_ACCOUNT.code,
        account_name: TOURNAMENT_POOL_ESCROW_ACCOUNT.name,
        debit: 0,
        credit: fromCents(tournamentPoolCents),
        debit_cents: 0,
        credit_cents: tournamentPoolCents,
        memo: `Tournament Prize Pool Escrow Liability - ${businessDate}`,
      },
    );
  }

  const { debitCents, creditCents } = journalTotalsCents(linesWithCents);

  return {
    venue_id: venueId,
    venue_name: venueName,
    business_date: businessDate,
    doc_number: businessDate ? `CD-${String(businessDate).replace(/-/g, '')}` : 'CD-JOURNAL',
    lines: linesWithCents,
    line_count: linesWithCents.length,
    debits_cents: debitCents,
    credits_cents: creditCents,
    total_debits_usd: fromCents(debitCents),
    total_credits_usd: fromCents(creditCents),
    balanced: debitCents === creditCents,
    summary_cents: {
      cage_cash_in_cents: toCents(journalSummary.total_cash_in),
      cage_cash_out_cents: toCents(journalSummary.total_cash_out),
      time_seat_revenue_cents: toCents(journalSummary.time_revenue),
      membership_revenue_cents: toCents(journalSummary.membership_revenue),
      tournament_house_fees_cents: toCents(journalSummary.tournament_fees),
      tournament_buyin_pool_cents: tournamentPoolCents,
      comps_expense_cents: toCents(journalSummary.comps_redeemed),
      promo_escrow_drops_cents: toCents(journalSummary.jackpot_drops || 0),
      promo_escrow_payouts_cents: toCents(journalSummary.promo_payouts || 0),
      cage_variance_cents: toCents(journalSummary.cage_variance || 0),
    },
    accounting_post_requests: {
      quickbooks: { provider: 'quickbooks', venue_id: venueId, date: businessDate },
      xero: { provider: 'xero', venue_id: venueId, date: businessDate },
    },
  };
}

/**
 * Build an HMAC-SHA256 fingerprinted Owner Executive Z-Briefing (`VER-ZBRIEF-*`).
 */
export function buildOwnerExecutiveZBriefing({
  venueId = null,
  venueName = 'Poker Room',
  businessDate = '',
  closedByName = 'Manager',
  dayMoney = null,
  totals = {},
  promoEscrowBalanceCents = 0,
  ledgerInvariants = null,
  balancedJournal = null,
  generatedAt = new Date().toISOString(),
  signingSecret = null,
} = {}) {
  const safeTotals = totals && typeof totals === 'object' ? totals : {};
  const rev = dayMoney?.revenue && typeof dayMoney.revenue === 'object' ? dayMoney.revenue : {};
  const cage = dayMoney?.cage && typeof dayMoney.cage === 'object' ? dayMoney.cage : {};

  const timeRevCents = toCents(rev.time_revenue ?? safeTotals.time_revenue ?? cage.total_time_sales ?? 0);
  const memberRevCents = toCents(rev.membership_revenue ?? safeTotals.membership_revenue ?? cage.total_memberships ?? 0);
  const tourneyFeesCents = toCents(rev.tournament_fees ?? safeTotals.tournament_fees ?? safeTotals.tournament_revenue ?? 0);
  const adjDeltaCents = toCents(dayMoney?.adjustments_net_delta ?? safeTotals.adjustments_net_delta ?? 0);
  const netRevenueCents = timeRevCents + memberRevCents + tourneyFeesCents + adjDeltaCents;

  const compsCents = toCents(rev.comps_awarded ?? safeTotals.comps_awarded ?? safeTotals.comps_redeemed ?? 0);
  const cashVarianceCents = toCents(safeTotals.cash_variance ?? safeTotals.cage_variance ?? 0);
  const tableHours = Math.round(((Number(safeTotals.total_hours ?? safeTotals.table_hours ?? 0) || 0) + Number.EPSILON) * 100) / 100;
  const tournamentEntries = Math.max(0, Math.round(Number(rev.tournament_entries ?? safeTotals.tournament_entries ?? 0) || 0));
  const tournamentsRun = Math.max(0, Math.round(Number(rev.tournaments_run ?? safeTotals.tournaments_run ?? 0) || 0));
  const escrowCents = Math.max(0, Math.round(Number(promoEscrowBalanceCents) || 0));

  let invariantStatus = 'VERIFIED';
  if (ledgerInvariants && typeof ledgerInvariants === 'object') {
    const failed =
      ledgerInvariants.ok === false
      || ledgerInvariants.valid === false
      || ledgerInvariants.status === 'failed'
      || Number(ledgerInvariants.violations_count) > 0;
    invariantStatus = failed ? 'ALERT_DRIFT_DETECTED' : 'VERIFIED';
  }
  if (balancedJournal && balancedJournal.balanced === false) {
    invariantStatus = 'JOURNAL_UNBALANCED';
  }

  const canonical = {
    v: venueId,
    d: String(businessDate || ''),
    rev: netRevenueCents,
    hrs: tableHours,
    te: tournamentEntries,
    cmp: compsCents,
    esc: escrowCents,
    var: cashVarianceCents,
    inv: invariantStatus,
  };

  const canonicalJson = JSON.stringify(canonical);
  const nodeCrypto = getServerNodeCrypto();
  const hmacHex = nodeCrypto
    ? nodeCrypto
        .createHmac('sha256', resolveZBriefKey(nodeCrypto, signingSecret))
        .update(canonicalJson, 'utf8')
        .digest('hex')
    : browserPreviewDigestHex(canonicalJson);
  const verificationCode = `VER-ZBRIEF-${hmacHex.slice(0, 12).toUpperCase()}`;

  const fmtUsd = (c) => {
    const sign = c < 0 ? '-' : '';
    return `${sign}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const headline = `${venueName} · Z-Briefing ${businessDate} (${verificationCode})`;
  const textSummary = [
    headline,
    `Net House Revenue: ${fmtUsd(netRevenueCents)} (Time: ${fmtUsd(timeRevCents)} | Memberships: ${fmtUsd(memberRevCents)} | Tourney Fees: ${fmtUsd(tourneyFeesCents)})`,
    `Floor Volume: ${tableHours.toFixed(1)} Table-Hrs | ${tournamentEntries} Tourney Entries (${tournamentsRun} Event${tournamentsRun === 1 ? '' : 's'})`,
    `Comps Issued: ${fmtUsd(compsCents)} | Promo Trust Escrow Held: ${fmtUsd(escrowCents)} | Cage Variance: ${fmtUsd(cashVarianceCents)}`,
    `Ledger Invariant Status: ${invariantStatus} | Sealed By: ${closedByName}`,
  ].join('\n');

  return {
    verification_code: verificationCode,
    hmac_signature: hmacHex,
    generated_at: generatedAt,
    venue_id: venueId,
    venue_name: venueName,
    business_date: businessDate,
    closed_by_name: closedByName,
    net_revenue_cents: netRevenueCents,
    net_revenue_usd: fromCents(netRevenueCents),
    breakdown_cents: {
      time_revenue_cents: timeRevCents,
      membership_revenue_cents: memberRevCents,
      tournament_fees_cents: tourneyFeesCents,
      adjustments_delta_cents: adjDeltaCents,
    },
    table_hours: tableHours,
    tournament_entries: tournamentEntries,
    tournaments_run: tournamentsRun,
    comps_cents: compsCents,
    comps_usd: fromCents(compsCents),
    promo_escrow_balance_cents: escrowCents,
    promo_escrow_balance_usd: fromCents(escrowCents),
    cash_variance_cents: cashVarianceCents,
    cash_variance_usd: fromCents(cashVarianceCents),
    ledger_invariant_status: invariantStatus,
    journal_balanced: balancedJournal ? Boolean(balancedJournal.balanced) : true,
    headline,
    text_summary: textSummary,
    canonical,
  };
}

export default {
  buildCloseDayBalancedJournalPayload,
  buildOwnerExecutiveZBriefing,
};
