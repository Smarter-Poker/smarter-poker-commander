/**
 * PHASE-5 LANE B FORENSIC REGRESSION LAWS (LAW-RC40 – LAW-RC46)
 *
 * Covers:
 *   - LAW-RC40: P5-10 Exact Malmuth-Harville ICM & Chip-Chop conservation,
 *               monotonicity, W-2G flagging, and chips-in-play reconciliation.
 *   - LAW-RC41: P5-10 ITM-only + Table-Tablet/TD-only surface visibility gate
 *               and API enforcement (409 NOT_IN_THE_MONEY, commit role gate).
 *   - LAW-RC42: P5-02 Unclaimed Prize Escrow Closeout Gate (reconciliation,
 *               tournament-watch, payout closeout gate, and escrow API).
 *   - LAW-RC43: P5-11 Cash-Game Chip-Runner 4-state custody pipeline & illegal
 *               transition rejection (409 INVALID_TRANSITION).
 *   - LAW-RC44: P5-12 Front-Money / Wire Sub-Ledgers & Multi-Currency FX Cage
 *               (USD/CAD/EUR/GBP, overdraft block, >=$10k dual custody, Title 31).
 *   - LAW-RC45: P5-14 IRS IRIS XML (W-2G + 1099-MISC >= $600) & Form 8027 /
 *               GITCA Dealer Toke Reporting (dual custody, TIN decryption, XML escape).
 *   - LAW-RC46: Security, rate-limit, cross-venue, and API hygiene floor across
 *               every Phase-5 Lane B API route.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeIcmPayouts,
  computeChipChopPayouts,
  validateChipsInPlay,
  isInTheMoneyForIcm,
  W2G_NET_WIN_THRESHOLD,
} from '../../src/lib/commander/icmCalculator';
import {
  summarizeEscrowLiability,
  reconcileCloseoutWithEscrow,
  evaluateCloseoutEscrowGate,
} from '../../src/lib/commander/unclaimedPrizeEscrow';
import {
  SUPPORTED_FX_CURRENCIES,
  validateFxRate,
  convertToUsd,
  aggregateTitle31Usd,
} from '../../src/lib/commander/fxRates';
import {
  escapeXml,
  generateIrsIrisW2gXml,
  generateIrsIris1099MiscXml,
  generateForm8027TokeReport,
  formatForm8027Csv,
  FORM_1099_MISC_THRESHOLD_USD,
} from '../../src/lib/commander/irsIrisGenerator';
import {
  ALLOWED_CHIP_RUNNER_TRANSITIONS,
  isValidChipRunnerTransition,
} from '../../src/lib/commander/chipRunnerRules';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('LAW-RC40: P5-10 Exact Malmuth-Harville ICM & Chip-Chop Conservation', () => {
  it('conserves exact prize pool (sum(payouts) + saveForFirst === sum(remainingPrizes)) for 2 to 10 players', () => {
    for (let n = 2; n <= 10; n += 1) {
      const players = Array.from({ length: n }, (_, i) => ({
        entryId: `e-${i + 1}`,
        playerName: `Player ${i + 1}`,
        chips: (n - i) * 17500 + 3333,
        buyIn: 500,
      }));
      const remainingPrizes = Array.from({ length: n }, (_, i) => (n - i) * 1500 + 777);
      const totalPrize = remainingPrizes.reduce((a, b) => a + b, 0);
      const saveForFirst = 500;

      const icm = computeIcmPayouts({ players, remainingPrizes, saveForFirst, precision: 'dollars' });
      const chipChop = computeChipChopPayouts({ players, remainingPrizes, saveForFirst, precision: 'dollars' });

      expect(icm.sumPayouts + icm.saveForFirst).toBe(totalPrize);
      expect(chipChop.sumPayouts + chipChop.saveForFirst).toBe(totalPrize);
      expect(icm.players).toHaveLength(n);

      // Strictly monotonic: larger chip stack receives >= smaller chip stack
      for (let i = 0; i < n - 1; i += 1) {
        expect(icm.players[i].payout).toBeGreaterThanOrEqual(icm.players[i + 1].payout);
        expect(chipChop.players[i].payout).toBeGreaterThanOrEqual(chipChop.players[i + 1].payout);
      }

      // Cent precision also conserves exact total
      const icmCents = computeIcmPayouts({ players, remainingPrizes, saveForFirst, precision: 'cents' });
      expect(Math.round((icmCents.sumPayouts + icmCents.saveForFirst) * 100)).toBe(Math.round(totalPrize * 100));
    }
  });

  it('matches known 3-player Malmuth-Harville textbook equity and flags W-2G >= $5,000 net', () => {
    const players = [
      { entryId: 'a', playerName: 'Alice', chips: 50000, buyIn: 500 },
      { entryId: 'b', playerName: 'Bob', chips: 30000, buyIn: 500 },
      { entryId: 'c', playerName: 'Carol', chips: 20000, buyIn: 1000 },
    ];
    const remainingPrizes = [10000, 6000, 4000];
    const res = computeIcmPayouts({ players, remainingPrizes, saveForFirst: 0 });
    expect(res.sumPayouts).toBe(20000);
    // Exact Malmuth-Harville:
    // P(1st) = 0.5, P(2nd) = 0.3*(5/7) + 0.2*(5/8) = 19/56, P(3rd) = 9/56
    // E[Alice] = 0.5*10000 + (19/56)*6000 + (9/56)*4000 = 7678.5714...
    expect(res.players[0].exactEquity).toBeCloseTo(7678.57, 2);
    expect(res.players[0].w2gRequired).toBe(true);
    expect(res.players[0].netWin).toBeGreaterThanOrEqual(W2G_NET_WIN_THRESHOLD);
    expect(res.players[2].w2gRequired).toBe(false);
  });

  it('flags chips-in-play discrepancies outside tolerance and requires TD override', () => {
    const clean = validateChipsInPlay({
      enteredStacks: [50000, 30000, 20000],
      expectedTotalChips: 100000,
      tolerancePct: 2,
    });
    expect(clean.ok).toBe(true);
    expect(clean.requiresTdOverride).toBe(false);

    // Typo: 450,000 instead of 45,000
    const typo = validateChipsInPlay({
      enteredStacks: [450000, 30000, 25000],
      expectedTotalChips: 100000,
      tolerancePct: 2,
    });
    expect(typo.ok).toBe(false);
    expect(typo.requiresTdOverride).toBe(true);
    expect(typo.diffPct).toBeGreaterThan(2);
  });
});

describe('LAW-RC41: P5-10 ITM-Only & Table-Tablet/TD-Only Surface Gate', () => {
  it('enforces isInTheMoneyForIcm strictly', () => {
    expect(isInTheMoneyForIcm({ remainingPlayers: 5, paidPlaces: 9, status: 'running' })).toBe(true);
    expect(isInTheMoneyForIcm({ remainingPlayers: 2, paidPlaces: 2, status: 'final_table' })).toBe(true);
    expect(isInTheMoneyForIcm({ remainingPlayers: 3, paidPlaces: 5, status: 'paused' })).toBe(true);
    // Bubble / not ITM
    expect(isInTheMoneyForIcm({ remainingPlayers: 10, paidPlaces: 9, status: 'running' })).toBe(false);
    // Heads-up finished (1 player left)
    expect(isInTheMoneyForIcm({ remainingPlayers: 1, paidPlaces: 9, status: 'running' })).toBe(false);
    // Completed or registering tournament
    expect(isInTheMoneyForIcm({ remainingPlayers: 4, paidPlaces: 9, status: 'completed' })).toBe(false);
    expect(isInTheMoneyForIcm({ remainingPlayers: 4, paidPlaces: 9, status: 'registering' })).toBe(false);
  });

  it('IcmChopButton renders ONLY on table-tablet and tournament-director surfaces and is wired to both pages', () => {
    const modalSrc = read('src/components/commander/tournaments/IcmChopModal.jsx');
    expect(modalSrc).toContain("export const ALLOWED_ICM_SURFACES = Object.freeze(['table-tablet', 'tournament-director']);");
    expect(modalSrc).toContain('if (!ALLOWED_ICM_SURFACES.includes(surface)) return null;');
    expect(modalSrc).toContain('if (!isInTheMoneyForIcm({ remainingPlayers, paidPlaces, status })) return null;');
    expect(modalSrc).toContain('<SatinDialog');
    expect(modalSrc).toContain('id="tournaments-icm-chop-modal"');

    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).toContain('surface="table-tablet"');
    const tdPayoutsSrc = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(tdPayoutsSrc).toContain('surface="tournament-director"');
  });

  it('API route rejects 409 NOT_IN_THE_MONEY and restricts commit to TD/Floor/Manager/Owner', () => {
    const apiSrc = read('pages/api/tournaments/[id]/icm-chop.js');
    expect(apiSrc).toContain("code: 'NOT_IN_THE_MONEY'");
    expect(apiSrc).toContain("const COMMIT_ROLES = ['owner', 'manager', 'floor', 'td', 'admin'];");
    expect(apiSrc).toContain("code: 'CHIP_VARIANCE_OVERRIDE_REQUIRED'");
    expect(apiSrc).toContain("from('commander_tournament_chop_agreements')");
  });
});

describe('LAW-RC42: P5-02 Unclaimed Prize Escrow Closeout Gate', () => {
  it('counts escrowed liability in closeout reconciliation to eliminate phantom CASH_OUT_VARIANCE', () => {
    const escrowRows = [
      { id: 'esc-1', entry_id: 'ent-3', amount: 1200, status: 'escrowed' },
      { id: 'esc-2', entry_id: 'ent-4', amount: 800, status: 'claimed' },
    ];
    const summary = summarizeEscrowLiability(escrowRows);
    expect(summary.escrowedTotal).toBe(1200);
    expect(summary.claimedTotal).toBe(800);

    // Total expected payouts = $5,000; cage paid $3,800; $1,200 formally escrowed
    const rec = reconcileCloseoutWithEscrow({
      expectedOut: 5000,
      actualOut: 3800,
      escrowedTotal: summary.escrowedTotal,
    });
    expect(rec.effectiveAccountedOut).toBe(5000);
    expect(rec.cashOutVariance).toBe(0);
    expect(rec.isBalanced).toBe(true);
    expect(rec.unescrowedUnpaid).toBe(0);
  });

  it('blocks closeout when unpaid winning entries are neither paid nor escrowed', () => {
    const entries = [
      { id: 'ent-1', player_name: 'Winner', payout_amount: 3000, payout_status: 'paid', paid_at: '2026-12-28T10:00:00Z' },
      { id: 'ent-2', player_name: 'Runner Up', payout_amount: 2000, payout_status: 'unpaid' },
      { id: 'ent-3', player_name: 'Third Place', payout_amount: 1200, payout_status: 'unpaid' },
    ];
    const gateBlocked = evaluateCloseoutEscrowGate({
      entries,
      escrowRows: [{ id: 'esc-1', entry_id: 'ent-3', amount: 1200, status: 'escrowed' }],
    });
    expect(gateBlocked.canComplete).toBe(false);
    expect(gateBlocked.unescrowedCount).toBe(1);
    expect(gateBlocked.unescrowedTotal).toBe(2000);

    const gateClear = evaluateCloseoutEscrowGate({
      entries,
      escrowRows: [
        { id: 'esc-1', entry_id: 'ent-3', amount: 1200, status: 'escrowed' },
        { id: 'esc-2', entry_id: 'ent-2', amount: 2000, status: 'escrowed' },
      ],
    });
    expect(gateClear.canComplete).toBe(true);
    expect(gateClear.unescrowedCount).toBe(0);
  });

  it('is wired into reconciliation.js, tournamentWatch.js, payout.js, and unclaimed-escrow.js', () => {
    expect(read('pages/api/tournaments/[id]/reconciliation.js')).toContain('reconcileCloseoutWithEscrow');
    expect(read('src/lib/commander/tournamentWatch.js')).toContain('unclaimed_prize_escrow');
    expect(read('pages/api/tournaments/[id]/payout.js')).toContain('UNESCROWED_UNPAID_PAYOUTS');
    expect(read('pages/api/tournaments/[id]/unclaimed-escrow.js')).toContain("from('commander_unclaimed_prize_escrow')");
  });
});

describe('LAW-RC43: P5-11 Cash-Game Chip-Runner 4-State Custody Machine', () => {
  it('permits only the exact custody sequence and rejects illegal transitions', () => {
    expect(isValidChipRunnerTransition('requested', 'picked_up')).toBe(true);
    expect(isValidChipRunnerTransition('picked_up', 'cage_filled')).toBe(true);
    expect(isValidChipRunnerTransition('cage_filled', 'delivered')).toBe(true);
    expect(isValidChipRunnerTransition('requested', 'cancelled')).toBe(true);
    expect(isValidChipRunnerTransition('picked_up', 'cancelled')).toBe(true);

    // Illegal jumps & terminal states
    expect(isValidChipRunnerTransition('requested', 'cage_filled')).toBe(false);
    expect(isValidChipRunnerTransition('requested', 'delivered')).toBe(false);
    expect(isValidChipRunnerTransition('picked_up', 'delivered')).toBe(false);
    expect(isValidChipRunnerTransition('cage_filled', 'cancelled')).toBe(false);
    expect(isValidChipRunnerTransition('delivered', 'cancelled')).toBe(false);
    expect(isValidChipRunnerTransition('cancelled', 'picked_up')).toBe(false);
    expect(ALLOWED_CHIP_RUNNER_TRANSITIONS.delivered).toEqual([]);
  });

  it('enforces Runner PIN, Cage Clerk role, cash_transaction_id, and idempotency key in API', () => {
    const src = read('pages/api/cashier/chip-runner.js');
    expect(src).toContain("code: 'INVALID_TRANSITION'");
    expect(src).toContain("code: 'RUNNER_PIN_REQUIRED'");
    expect(src).toContain("code: 'INVALID_RUNNER_PIN'");
    expect(src).toContain("code: 'IDEMPOTENCY_KEY_REQUIRED'");
    expect(src).toContain('cash_transaction_id');
  });
});

describe('LAW-RC44: P5-12 Front-Money Sub-Ledgers & Multi-Currency FX Cage', () => {
  it('validates supported FX currencies, rejects typo rates, and rounds USD to 2 decimals', () => {
    expect(SUPPORTED_FX_CURRENCIES).toEqual(['USD', 'CAD', 'EUR', 'GBP']);
    expect(validateFxRate('USD').ok).toBe(true);
    expect(validateFxRate('CAD', 0.725).ok).toBe(true);
    expect(validateFxRate('EUR', 1.085).ok).toBe(true);
    expect(validateFxRate('GBP', 1.27).ok).toBe(true);

    // Rejects unsupported currency and typo FX rates
    expect(validateFxRate('BTC', 65000).ok).toBe(false);
    expect(validateFxRate('CAD', 72.5).ok).toBe(false);
    expect(validateFxRate('USD', 1.5).ok).toBe(false);

    expect(convertToUsd(1000, 'CAD', 0.7234)).toBe(723.4);
    expect(convertToUsd(10000, 'EUR', 1.0845)).toBe(10845);
  });

  it('aggregates Title 31 USD equivalents and enforces overdraft + dual custody in API', () => {
    const t31 = aggregateTitle31Usd([
      { amount_usd: 6000, counts_toward_title31: true },
      { amount_usd: 4500, counts_toward_title31: true },
      { amount_usd: 20000, counts_toward_title31: false },
    ]);
    expect(t31.totalUsd).toBe(10500);
    expect(t31.requiresDualCustody).toBe(true);
    expect(t31.requiresCtr).toBe(true);

    const src = read('pages/api/cashier/front-money.js');
    expect(src).toContain("code: 'INSUFFICIENT_FRONT_MONEY'");
    expect(src).toContain('refuseWithoutDualCustody');
    expect(src).toContain('counts_toward_title31');
    expect(src).toContain('CASHIER_ROLES');
  });
});

describe('LAW-RC45: P5-14 IRS IRIS XML (W-2G & 1099-MISC) & Form 8027 / GITCA', () => {
  it('escapes XML special characters and generates valid IRIS W-2G and 1099-MISC (>= $600) XML', () => {
    expect(escapeXml(`O'Brien & <Sons> "VIP"`)).toBe('O&apos;Brien &amp; &lt;Sons&gt; &quot;VIP&quot;');

    const w2g = generateIrsIrisW2gXml({
      taxYear: 2026,
      payer: { name: 'Smarter & Poker Club', ein: '12-3456789', state: 'TX', zip: '78701' },
      records: [
        {
          id: 'w2g-1',
          recipientTin: '123-45-6789',
          recipientName: 'Jane <Winner>',
          grossAmount: 12500,
          netAmount: 12000,
          federalWithholding: 2880,
          eventDate: '2026-12-20',
        },
      ],
    });
    expect(w2g.recordCount).toBe(1);
    expect(w2g.xml).toContain('<IRIntakeTransmission');
    expect(w2g.xml).toContain('<FormW2G recordId="w2g-1">');
    expect(w2g.xml).toContain('Smarter &amp; Poker Club');
    expect(w2g.xml).toContain('Jane &lt;Winner&gt;');
    expect(w2g.xml).toContain('<ReportableWinningsAmt>12500.00</ReportableWinningsAmt>');

    const misc = generateIrsIris1099MiscXml({
      taxYear: 2026,
      payer: { name: 'Smarter Poker Club', ein: '123456789' },
      records: [
        { id: 'p-1', recipientTin: '111223333', recipientName: 'High Hand Winner', grossAmount: 600 },
        { id: 'p-2', recipientTin: '444556666', recipientName: 'Small Promo', grossAmount: 599.99 },
      ],
    });
    expect(FORM_1099_MISC_THRESHOLD_USD).toBe(600);
    expect(misc.recordCount).toBe(1);
    expect(misc.excludedBelowThreshold).toBe(1);
    expect(misc.xml).toContain('<Form1099MISC recordId="p-1">');
    expect(misc.xml).not.toContain('Small Promo');
  });

  it('computes Form 8027 / GITCA dealer toke report & CSV accurately', () => {
    const report = generateForm8027TokeReport({
      venue: { id: 1, name: 'Austin Card House', ein: '12-3456789' },
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      grossReceipts: 100000,
      gitcaHourlyRateUsd: 24.5,
      settlements: [
        { dealer_id: 'd1', dealer_name: 'Dealer One', gross_amount_cents: 600000, declared_tips_cents: 100000, downs_dealt: 200 },
        { dealer_id: 'd2', dealer_name: 'Dealer Two', gross_amount_cents: 250000, declared_tips_cents: 50000, downs_dealt: 100 },
      ],
      rotations: [
        { dealer_id: 'd1', dealer_name: 'Dealer One', started_at: '2026-05-01T10:00:00Z', ended_at: '2026-05-01T18:00:00Z' },
      ],
    });
    expect(report.eightPctAllocationThresholdUsd).toBe(8000);
    expect(report.totalReportedTokesUsd).toBe(10000);
    expect(report.meetsEightPctSafeHarbor).toBe(true);
    expect(report.dealers).toHaveLength(2);
    expect(report.dealers[0].hoursWorked).toBe(8);
    expect(report.dealers[0].gitcaAllocatedTokesUsd).toBe(196);

    const csv = formatForm8027Csv(report);
    expect(csv).toContain('Dealer ID,Dealer Name,Downs Dealt,Hours Worked');
    expect(csv).toContain('Dealer One');
  });

  it('iris-export.js enforces dual custody, MANAGER_ROLES, TIN_KEY_MISSING, and decryptTinV1', () => {
    const src = read('pages/api/tax/iris-export.js');
    expect(src).toContain('MANAGER_ROLES');
    expect(src).toContain("code: 'TIN_KEY_MISSING'");
    expect(src).toContain('refuseWithoutDualCustody');
    expect(src).toContain('decryptTinV1');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
  });
});

describe('LAW-RC46: Security, Rate-Limit, Cross-Venue & API Hygiene Floor', () => {
  const NEW_API_ROUTES = [
    'pages/api/tournaments/[id]/icm-chop.js',
    'pages/api/tournaments/[id]/unclaimed-escrow.js',
    'pages/api/cashier/chip-runner.js',
    'pages/api/cashier/front-money.js',
    'pages/api/tax/iris-export.js',
    'pages/api/tax/form-8027.js',
  ];

  it.each(NEW_API_ROUTES)('%s satisfies auth, role, cross-venue, rate-limit, and API hygiene laws', (rel) => {
    const src = read(rel);
    expect(src).toContain('guardStaff');
    expect(src).toContain('denyUnlessRole');
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('applyRateLimit');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(scanApiHygieneFile(src)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });
  });
});
