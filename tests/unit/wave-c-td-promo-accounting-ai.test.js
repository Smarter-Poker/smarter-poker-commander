/**
 * Wave C Regression & Contract Tests
 * Covers:
 *  1. Double-entry accounting exports (`accountingExport.js`) — QuickBooks & Xero CSV + formula escaping
 *  2. Jackpot Pool Ledger state engine (`JackpotPoolLedgerPanel.jsx` -> `applyJackpotLedgerEntry`)
 *  3. API security & multi-tenant invariants (`merge-flights.js`, `satellite-tickets.js`, `jackpot-ledger.js`, `eod-digest.js`)
 *  4. UI integration & lazy-loading contracts across TD, High Hands, Close Day, Exports, Churn Prediction & Member Profile
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildAccountingJournalLines,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  csvCell,
} from '../../src/lib/commander/accountingExport.js';
import { applyJackpotLedgerEntry } from '../../src/components/commander/promotions/JackpotPoolLedgerPanel.jsx';
import { formatEodDigestText, parseRecipientPhones } from '../../pages/api/notifications/eod-digest.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ═══════════════════════════════════════════════════════════════════════════
// 1. Accounting Export Utility (Double-Entry Balance + QuickBooks / Xero CSV)
// ═══════════════════════════════════════════════════════════════════════════
describe('accountingExport.js — Double-Entry GL Balance & Formula-Safe CSVs', () => {
  const sampleSummary = {
    date: '2026-12-02',
    venue_name: 'Austin Card Club',
    time_revenue: 1845.5,
    membership_revenue: 420.0,
    tournament_fees: 975.25,
    comps_redeemed: 135.75,
    total_cash_in: 18500.0,
    total_cash_out: 14250.4,
    cage_variance: -12.35,
  };

  it('buildAccountingJournalLines guarantees totalDebits === totalCredits to the exact cent', () => {
    const lines = buildAccountingJournalLines(sampleSummary);
    expect(lines.length).toBeGreaterThanOrEqual(8);

    const totalDebitCents = Math.round(lines.reduce((s, l) => s + l.debit * 100, 0));
    const totalCreditCents = Math.round(lines.reduce((s, l) => s + l.credit * 100, 0));
    expect(totalDebitCents).toBe(totalCreditCents);
    expect(totalDebitCents).toBeGreaterThan(0);

    // Also test positive cash overage and negative revenue adjustments
    const overageLines = buildAccountingJournalLines({
      date: '2026-12-02',
      time_revenue: -50.1,
      membership_revenue: 120.25,
      tournament_fees: 0,
      comps_redeemed: -15.0,
      total_cash_in: 500,
      total_cash_out: 300,
      cage_variance: 22.85,
    });
    const overDebits = Math.round(overageLines.reduce((s, l) => s + l.debit * 100, 0));
    const overCredits = Math.round(overageLines.reduce((s, l) => s + l.credit * 100, 0));
    expect(overDebits).toBe(overCredits);
  });

  it('buildQuickBooksJournalCsv outputs QuickBooks Online headers and escapes formula injection (=SUM)', () => {
    const csv = buildQuickBooksJournalCsv(
      { ...sampleSummary, venue_name: '=SUM(A1:A10)' },
      { journalNo: '+EVIL-01', date: '2026-12-02' }
    );
    const rows = csv.split('\n');
    expect(rows[0]).toBe('*JournalNo,*JournalDate,AccountName,Debits,Credits,Description,Name');
    expect(rows.length).toBeGreaterThan(1);
    expect(csv).toContain(`"'=SUM(A1:A10)"`);
    expect(csv).toContain(`"'+EVIL-01"`);
    expect(csv).not.toMatch(/(?:^|,)=SUM\(/);
  });

  it('buildXeroJournalCsv outputs Xero Manual Journal headers, nets to $0.00, and escapes formula injection', () => {
    const csv = buildXeroJournalCsv(sampleSummary, {
      venueName: '=HYPERLINK("http://evil.test")',
      narration: '=SUM(B1:B9)',
      date: '2026-12-02',
    });
    const rows = csv.split('\n');
    expect(rows[0]).toBe('*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount');
    expect(rows.length).toBeGreaterThan(1);
    expect(csv).toContain(`"'=SUM(B1:B9)"`);

    // Signed amounts in the final column must sum to 0.00 cents
    const netCents = rows.slice(1).reduce((sum, line) => {
      const amount = Number(line.split(',').pop());
      return sum + Math.round(amount * 100);
    }, 0);
    expect(netCents).toBe(0);

    // Direct csvCell formula-injection checks
    expect(csvCell('=SUM(A1:A5)')).toBe(`"'=SUM(A1:A5)"`);
    expect(csvCell('@cmd')).toBe(`"'@cmd"`);
    expect(csvCell('-1+2')).toBe(`"'-1+2"`);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. JackpotPoolLedgerPanel.jsx — Pure Ledger State Engine
// ═══════════════════════════════════════════════════════════════════════════
describe('JackpotPoolLedgerPanel.jsx — applyJackpotLedgerEntry', () => {
  const initialPools = {
    primary_bbj: 25000,
    backup_bbj: 5000,
    high_hand_pool: 1200,
    splash_pot_pool: 400,
  };

  it('handles drop and seed entries without mutating input pools', () => {
    const snapshot = { ...initialPools };
    const dropRes = applyJackpotLedgerEntry(initialPools, {
      pool: 'primary_bbj',
      entry_type: 'drop',
      amount: 150.5,
    });
    expect(dropRes.ok).toBe(true);
    expect(dropRes.pools.primary_bbj).toBe(25150.5);
    expect(dropRes.balance_after).toBe(25150.5);
    expect(dropRes.total_promo_funds).toBe(31750.5);
    expect(initialPools).toEqual(snapshot);

    const seedRes = applyJackpotLedgerEntry(dropRes.pools, {
      pool: 'backup_bbj',
      entry_type: 'seed',
      amount: 1000,
    });
    expect(seedRes.ok).toBe(true);
    expect(seedRes.pools.backup_bbj).toBe(6000);
    expect(seedRes.total_promo_funds).toBe(32750.5);
  });

  it('handles payout and atomic pool transfer accurately', () => {
    const payoutRes = applyJackpotLedgerEntry(initialPools, {
      pool: 'high_hand_pool',
      entry_type: 'payout',
      amount: 500,
    });
    expect(payoutRes.ok).toBe(true);
    expect(payoutRes.pools.high_hand_pool).toBe(700);
    expect(payoutRes.total_promo_funds).toBe(31100);

    const transferRes = applyJackpotLedgerEntry(payoutRes.pools, {
      pool: 'backup_bbj',
      target_pool: 'primary_bbj',
      entry_type: 'transfer',
      amount: 2000,
    });
    expect(transferRes.ok).toBe(true);
    expect(transferRes.pools.backup_bbj).toBe(3000);
    expect(transferRes.pools.primary_bbj).toBe(27000);
    // Total reserves stay invariant across an internal transfer
    expect(transferRes.total_promo_funds).toBe(31100);
  });

  it('rejects insufficient balances on payout/transfer, same-pool transfers, and invalid amounts', () => {
    const overdraftPayout = applyJackpotLedgerEntry(initialPools, {
      pool: 'splash_pot_pool',
      entry_type: 'payout',
      amount: 500,
    });
    expect(overdraftPayout.ok).toBe(false);
    expect(overdraftPayout.error).toBe('Insufficient Pool Balance');

    const overdraftTransfer = applyJackpotLedgerEntry(initialPools, {
      pool: 'splash_pot_pool',
      target_pool: 'high_hand_pool',
      entry_type: 'transfer',
      amount: 999,
    });
    expect(overdraftTransfer.ok).toBe(false);
    expect(overdraftTransfer.error).toBe('Insufficient Pool Balance');

    const selfTransfer = applyJackpotLedgerEntry(initialPools, {
      pool: 'primary_bbj',
      target_pool: 'primary_bbj',
      entry_type: 'transfer',
      amount: 100,
    });
    expect(selfTransfer.ok).toBe(false);

    const zeroAmt = applyJackpotLedgerEntry(initialPools, {
      pool: 'primary_bbj',
      entry_type: 'drop',
      amount: 0,
    });
    expect(zeroAmt.ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Wave C API Security & Multi-Tenant Contract Invariants
// ═══════════════════════════════════════════════════════════════════════════
describe('Wave C API Security & Multi-Tenant Invariants', () => {
  const waveCApiRoutes = [
    {
      path: 'pages/api/tournaments/[id]/merge-flights.js',
      authPattern: /\bguardManager\s*\(/,
    },
    {
      path: 'pages/api/tournaments/[id]/satellite-tickets.js',
      authPattern: /\bguardManager\s*\([\s\S]*\bguardStaff\s*\(/,
    },
    {
      path: 'pages/api/promotions/jackpot-ledger.js',
      authPattern: /\bguardStaff\s*\([\s\S]*\bguardManager\s*\(/,
    },
    {
      path: 'pages/api/notifications/eod-digest.js',
      authPattern: /\bguardManager\s*\(/,
    },
  ];

  for (const route of waveCApiRoutes) {
    it(`${route.path} enforces guardManager/guardStaff, denyCrossVenue, Cache-Control private no-store & LIMITS.write`, () => {
      const src = read(route.path);
      expect(src).toMatch(route.authPattern);
      expect(src).toMatch(/\bdenyCrossVenue\s*\(/);
      expect(src).toContain("'Cache-Control', 'private, no-store'");
      expect(src).toMatch(/applyRateLimit\s*\(\s*req\s*,\s*res\s*,\s*LIMITS\.write\s*\)/);
    });
  }

  it('eod-digest.js formats concise EOD digest text and deduplicates normalized E.164 phones', () => {
    const text = formatEodDigestText(
      {
        time_revenue: 1200,
        membership_revenue: 300,
        tournament_fees: 450,
        comps_redeemed: 80,
        peak_tables: 12,
        cage_net: 4100,
      },
      { venueName: 'Lodge Card Club', businessDate: '2026-12-02' }
    );
    expect(text).toContain('Lodge Card Club EOD Digest (2026-12-02)');
    expect(text).toContain('$1,200.00');
    expect(text).toContain('$4,100.00');

    const phones = parseRecipientPhones(['(512) 555-0101', '+15125550101', '512-555-0199']);
    expect(phones).toEqual(['+15125550101', '+15125550199']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. UI Integration & Lazy-Loading Assertions Across Wave C Pages
// ═══════════════════════════════════════════════════════════════════════════
describe('Wave C UI Integration & Lazy-Loading Contracts', () => {
  it('td/[tournamentId]/tables.js lazy-loads FlightMergeModal with ssr: false', () => {
    const src = read('pages/commander/td/[tournamentId]/tables.js');
    expect(src).toMatch(/const\s+FlightMergeModal\s*=\s*dynamic\([\s\S]*?FlightMergeModal[\s\S]*?ssr:\s*false/);
    expect(src).toContain('<FlightMergeModal');
  });

  it('td/[tournamentId]/results.js wires direct Hendon Mob export endpoint', () => {
    const src = read('pages/commander/td/[tournamentId]/results.js');
    expect(src).toContain('/api/commander/exports/hendon-mob');
  });

  it('tournaments/[id]/public.js computes BB average stack and displays Money Bubble badge', () => {
    const src = read('pages/commander/tournaments/[id]/public.js');
    expect(src).toContain('computePublicAverageStackBB');
    expect(src).toContain('resolveTournamentStageBadge');
    expect(src).toContain('Money Bubble');
    expect(src).toContain('avgBB');
    expect(src).toMatch(/Math\.round\(avgStack\s*\/\s*bb\)/);
  });

  it('high-hands.js lazy-loads JackpotPoolLedgerPanel with ssr: false', () => {
    const src = read('pages/commander/high-hands.js');
    expect(src).toMatch(/const\s+JackpotPoolLedgerPanel\s*=\s*dynamic\([\s\S]*?JackpotPoolLedgerPanel[\s\S]*?ssr:\s*false/);
    expect(src).toContain('<JackpotPoolLedgerPanel');
  });

  it('close-day.js wires QuickBooks CSV, Xero CSV, and Executive EOD Digest dispatch', () => {
    const src = read('pages/commander/close-day.js');
    expect(src).toContain('buildQuickBooksJournalCsv');
    expect(src).toContain('buildXeroJournalCsv');
    expect(src).toContain('QuickBooks');
    expect(src).toContain('Xero');
    expect(src).toContain('/api/commander/notifications/eod-digest');
  });

  it('exports.js wires QuickBooks Online GL Journal & Xero Manual Journal exports', () => {
    const src = read('pages/commander/exports.js');
    expect(src).toContain('buildQuickBooksJournalCsv');
    expect(src).toContain('buildXeroJournalCsv');
    expect(src).toContain('QuickBooks');
    expect(src).toContain('Xero');
  });

  it('churn-prediction.js provides unified Send Win-Back Offer SatinDialog ($15/$25/$50), closed-loop churn-outreach & Offer Sent badge', () => {
    const src = read('pages/commander/churn-prediction.js');
    const dialogSrc = read('src/components/commander/churn/WinBackOfferDialog.jsx');
    expect(src).toContain('Send Win-Back Offer');
    expect(src).toContain('Offer Sent');
    expect(src).toContain('/api/commander/analytics/churn-outreach');
    expect(src).toContain('WinBackOfferDialog');
    expect(src).not.toContain('role="dialog"');
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(dialogSrc).toContain('0, 15, 25, 50');
    expect(dialogSrc).toContain('SatinDialog');
    expect(dialogSrc).toContain('id="churn-winback-offer"');
    expect(dialogSrc).toContain('/api/commander/ai/churn-winback');
    expect(dialogSrc).not.toMatch(/\bfetch\s*\(/);
  });

  it('members/[id].js lazy-loads PlayerAiInsightsCard with ssr: false in Overview tab', () => {
    const src = read('pages/commander/members/[id].js');
    expect(src).toMatch(/const\s+PlayerAiInsightsCard\s*=\s*dynamic\([\s\S]*?PlayerAiInsightsCard[\s\S]*?ssr:\s*false/);
    expect(src).toContain('<PlayerAiInsightsCard');
  });

  it('PlayerAiInsightsCard.jsx uses commanderFetchJSON + apiData + asArray, #SMARTERDESIGN badges, and Come-Back Offer endpoints', () => {
    const src = read('src/components/commander/members/PlayerAiInsightsCard.jsx');
    expect(src).toContain('commanderFetchJSON');
    expect(src).toContain('apiData');
    expect(src).toContain('asArray');
    expect(src).toContain('/api/commander/ai/recommendations/');
    expect(src).toContain('/api/commander/comps/transactions');
    expect(src).toContain('/api/commander/notifications/send');
    expect(src).toContain('Send Come-Back Offer');
    expect(src).toContain('Low Risk');
    expect(src).toContain('Watch');
    expect(src).toContain('At Risk');
    expect(src).toContain('#1054AE');
    expect(src).toContain('#F2F7FF');
    expect(src).toContain('#EF4444');
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/json\.data\./);
  });
});
