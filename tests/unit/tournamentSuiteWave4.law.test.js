/**
 * Wave 4 Tournament Suite Contract & Hardening Law Tests
 * Verifies:
 *  - All 14 shared Wave 4 pure engines & penny-exact conservation laws
 *  - Bilingual (EN/ES) & brand-free printable structure sheets, IRS Form 5754 / 1042-S / W-2G tax sheet,
 *    Pocket Festival Guide, Festival Entry Wristband, and ITM Express Payout Pass (CSP-safe, XSS-escaped)
 *  - Wall-TV disconnect freeze & table-tablet-only shot clock invariants preserved
 *  - End-to-end source wiring across Backend APIs, TD Console, Festival Hub, Compliance, Tablets, Stream Widgets, Public Hub & Print Station
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildBustToCashConversionOffer,
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
  generateCrossVenueSatelliteVoucher,
  verifyCrossVenueSatelliteVoucher,
  computeDealerStringRotationAndTokes,
  reconcileSplitTenderSettlement,
  computeMultiDayEscrowLedger,
  buildTaxComplianceFormsSummary,
  evaluateFreerollQualification,
  reconcilePhysicalBountyTokens,
  computePostEventStructureAutoTune,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
  generateSandboxTrainingDrillFixture,
  translatePublicTournamentLabel,
} from '../../src/lib/commander/tournamentAnalytics';
import { TOURNAMENT_TEMPLATES } from '../../src/components/commander/tournaments/tournamentTemplates';
import {
  buildPrintableStructureSheetHtml,
  buildPrintableTaxForms5754Html,
  buildPrintablePocketFestivalGuideHtml,
  buildPrintableWristbandSlipHtml,
  buildPrintableExpressPayoutPassHtml,
} from '../../src/lib/commander/printStructureSheet';

const ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave 4 Tournament Suite - Shared Pure Engines & Financial Conservation', () => {
  it('computes bust-to-cash conversion, express reentry, and ITM express payout pass', () => {
    const offer = buildBustToCashConversionOffer({
      tournament: { id: 't-1', buyin_amount: 300, buyin_fee: 50 },
      bustedEntry: { id: 'e-1', player_id: 'p-1', player_name: 'Jordan', rebuy_count: 0 },
      cashGames: [{ id: 'g-1', game_type: 'NLH', stakes: '$1/$3', open_seats: 1, waitlist_count: 0 }],
      canReenter: true,
      lateRegOpen: true,
      payoutAmount: 6500,
      finishPosition: 1,
    });
    expect(offer.reentry_eligible).toBe(true);
    expect(offer.express_reentry_code).toMatch(/^REENTRY-/);
    expect(offer.recommended_cash_games[0].instant_seat_available).toBe(true);
    expect(offer.express_payout_pass.w2g_required).toBe(true);
  });

  it('detects festival table-capacity shortages and verifies cross-venue satellite vouchers', () => {
    const events = [
      { id: '1', name: 'Main 1A', scheduled_start: '2026-12-20T18:00:00Z', expected_entries: 130, buyin_amount: 400, buyin_fee: 60, guaranteed_pool: 50000 },
      { id: '2', name: 'Turbo', scheduled_start: '2026-12-20T19:00:00Z', expected_entries: 90, buyin_amount: 150, buyin_fee: 30, guaranteed_pool: 10000 },
    ];
    expect(summarizeFestivalSeries(events).totalGuarantee).toBe(60000);
    expect(detectFestivalTableCapacityConflicts({ events, totalRoomTables: 16, reservedCashTables: 6 }).hasConflicts).toBe(true);

    const voucher = generateCrossVenueSatelliteVoucher({ sourceVenueId: 10, targetVenueId: 20, playerName: 'Sam', seatValue: 1100, issuedAt: '2026-12-14T00:00:00Z' });
    expect(verifyCrossVenueSatelliteVoucher(voucher, 99).valid).toBe(false);
    expect(verifyCrossVenueSatelliteVoucher(voucher, 20).valid).toBe(true);
    expect(verifyCrossVenueSatelliteVoucher(voucher, 20).inter_venue_receivable).toBe(1100);
  });

  it('conserves dealer down-weighted toke pennies, split-tender amounts, multi-day escrow, and Form 5754 tax splits', () => {
    const dealers = computeDealerStringRotationAndTokes({
      dealers: [{ id: 'd1', name: 'A', downs_dealt: 7 }, { id: 'd2', name: 'B', downs_dealt: 4 }, { id: 'd3', name: 'C', downs_dealt: 2 }],
      activeTables: [1, 2, 3],
      brokenTables: [2],
      tokePool: 777.77,
    });
    expect(dealers.liveTables).toEqual([1, 3]);
    expect(dealers.totalDistributed).toBe(777.77);

    const split = reconcileSplitTenderSettlement({
      totalDue: 1000,
      tenders: [{ type: 'cash', amount: 500 }, { type: 'voucher', amount: 500 }],
    });
    expect(split.balanced).toBe(true);

    const escrow = computeMultiDayEscrowLedger({
      flights: [{ id: '1A', entries: 80, buyin_amount: 500, payouts_paid: 4000 }],
      day2PayoutsPaid: 36000,
      seriesGuarantee: 40000,
    });
    expect(escrow.settled).toBe(true);

    const tax = buildTaxComplianceFormsSummary({
      grossPayout: 20000,
      buyinCost: 1000,
      splitRecipients: [
        { recipient_name: 'Alice', share_pct: 55, tin_provided: true },
        { recipient_name: 'Bob', share_pct: 45, tin_provided: false },
      ],
    });
    expect(tax.requiresForm5754).toBe(true);
    expect(tax.totalWithholding + tax.totalNetDisbursed).toBe(20000);
  });

  it('evaluates freeroll cash-hours gate, bounty token audit, structure auto-tuner, pace drift, bubble protection, jurisdiction, drill & bilingual', () => {
    expect(evaluateFreerollQualification({ cashMinutesPlayed: 1200, baseBuyin: 150, rules: { min_cash_hours: 20 } }).effectiveBuyin).toBe(0);
    expect(reconcilePhysicalBountyTokens({ totalPaidBountyEntries: 50, redeemedTokensAtCage: 38, activeSurvivingPlayers: 10, bountyPerToken: 50 }).varianceTokens).toBe(-2);
    expect(computePostEventStructureAutoTune({ plannedMinutes: 300, actualMinutes: 420, finalTableAvgBb: 12, blindStructure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 25 }] }).needsTuning).toBe(true);
    expect(computeLivePaceDriftAndOverflow({ totalEntries: 90, activePlayers: 72, elapsedMinutes: 60, allocatedTables: 6, tableMax: 9, lateRegOpen: true, entriesPer30Min: 18, bustsPer30Min: 3 }).overflowAlert).toBe(true);
    expect(evaluateBubbleProtectionAndVipAlerts({ bustedPosition: 10, payingPlaces: 9, entryMeta: { early_bird_applied: true }, bubbleProtectionEnabled: true, buyinAmount: 250 }).bubbleVoucherValue).toBe(250);
    expect(JURISDICTION_COMPLIANCE_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(applyJurisdictionCompliancePreset('texas_social', {}).jurisdiction_code).toBe('TX');
    expect(generateSandboxTrainingDrillFixture({ venueId: 1, playerCount: 18 }).tournament.is_test_data).toBe(true);
    expect(translatePublicTournamentLabel('Blind Structure', 'es')).toBe('Estructura De Ciegas');
  });

  it('Wave 4 print builders are CSP-safe, XSS-escaped, and bilingual structure sheets stay 100% brand-free', () => {
    const wsopTpl = TOURNAMENT_TEMPLATES[0];
    const esSheet = buildPrintableStructureSheetHtml(wsopTpl, { lang: 'es' });
    expect(esSheet).not.toMatch(/wsop|wpt|mspt|rungood/i);
    expect(esSheet).not.toMatch(/\bonclick\s*=/i);
    expect(esSheet).toContain('lang="es"');
    expect(esSheet).toContain('DESCANSO');

    const taxSummary = buildTaxComplianceFormsSummary({
      grossPayout: 15000,
      buyinCost: 500,
      splitRecipients: [{ recipient_name: '<script>bad()</script> Alice', share_pct: 50 }, { recipient_name: 'Bob', share_pct: 50 }],
    });
    const taxHtml = buildPrintableTaxForms5754Html({ name: 'Main Event' }, taxSummary);
    expect(taxHtml).not.toContain('<script>bad()</script>');
    expect(taxHtml).not.toMatch(/\bonclick\s*=/i);
    expect(taxHtml).toContain('5754');

    const guideHtml = buildPrintablePocketFestivalGuideHtml('Winter Series', [{ name: 'Opener', buyin_amount: 300 }]);
    expect(guideHtml).toContain('Winter Series');
    expect(guideHtml).not.toMatch(/\bonclick\s*=/i);

    const bandHtml = buildPrintableWristbandSlipHtml({ name: 'Main Event' }, { player_name: 'Casey', table_number: 5, seat_number: 3 });
    expect(bandHtml).toContain('Casey');
    expect(bandHtml).not.toMatch(/\bonclick\s*=/i);

    const passHtml = buildPrintableExpressPayoutPassHtml({ name: 'Main Event' }, { pass_code: 'PAY-1234', player_name: 'Taylor', finish_position: 4, gross_payout: 2800 });
    expect(passHtml).toContain('PAY-1234');
    expect(passHtml).not.toMatch(/\bonclick\s*=/i);
  });
});

describe('Wave 4 End-to-End Source Wiring Verification', () => {
  it('wires all Wave 4 backend API capabilities', () => {
    expect(readSrc('pages/api/tournaments/[id]/eliminate.js')).toContain('buildBustToCashConversionOffer');
    expect(readSrc('pages/api/tournaments/[id]/eliminate.js')).toContain('evaluateBubbleProtectionAndVipAlerts');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('evaluateFreerollQualification');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('reconcileSplitTenderSettlement');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('readIssuedVoucher(');
    expect(readSrc('src/lib/commander/crossVenueVouchers.js')).toContain('verifyCrossVenueSatelliteVoucher(');
    expect(readSrc('pages/api/tournaments/[id]/closeout-pack.js')).toContain('buildTaxComplianceFormsSummary');
    expect(readSrc('pages/api/tournaments/[id]/reconciliation.js')).toContain('computeMultiDayEscrowLedger');
    expect(readSrc('pages/api/tournaments/[id]/reconciliation.js')).toContain('reconcilePhysicalBountyTokens');
    expect(readSrc('pages/api/tournaments/[id]/dealers.js')).toContain('computeDealerStringRotationAndTokes');
    expect(readSrc('pages/api/tournaments/[id]/bag-and-tag.js')).toContain('bag_photo_proof');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('tag_feature_moment');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('computeLivePaceDriftAndOverflow');
    expect(readSrc('pages/api/tournaments/index.js')).toContain('launch_sandbox_drill');
    expect(readSrc('pages/api/tournaments/index.js')).toContain('detectFestivalTableCapacityConflicts');
    expect(readSrc('pages/api/tournaments/templates.js')).toContain('auto_tune_template');
    expect(readSrc('pages/api/tournaments/templates.js')).toContain('issue_cross_venue_voucher');
    expect(readSrc('pages/api/tournaments/[id]/closeout-pack.js')).toContain('structure_debrief');
    expect(readSrc('pages/api/tournaments/player-results.js')).toContain('verified_career_profile');
  });

  it('wires all Wave 4 UI, tablet, stream widget, bilingual public & print modules while preserving wall-TV freeze & tablet-only shot clocks', () => {
    expect(readSrc('pages/commander/tournaments/index.js')).toContain('launch_sandbox_drill');
    expect(readSrc('src/components/commander/tournaments/Wave4FestivalComplianceModals.jsx')).toContain('tournament-jurisdiction-presets');
    expect(readSrc('src/components/commander/tournaments/Wave4FestivalComplianceModals.jsx')).toContain('tournament-cross-venue-voucher');
    expect(readSrc('src/components/commander/td/Wave4TdOperationsPanels.jsx')).toContain('td-tax-forms-5754');
    expect(readSrc('src/components/commander/td/Wave4TdOperationsPanels.jsx')).toContain('td-bust-cash-bridge');
    expect(readSrc('pages/commander/tournaments/[id]/settings.js')).toContain('bubble_protection_enabled');
    expect(readSrc('pages/commander/td/[tournamentId]/dealers.js')).toContain('Wave4TdOperationsPanels');
    expect(readSrc('pages/commander/td/[tournamentId]/payouts.js')).toContain('Wave4TdOperationsPanels');
    expect(readSrc('pages/commander/td/[tournamentId]/reports.js')).toContain('Wave4TdOperationsPanels');
    expect(readSrc('pages/commander/td/[tournamentId]/results.js')).toContain('Wave4TdOperationsPanels');
    expect(readSrc('pages/commander/td/[tournamentId]/register.js')).toContain('evaluateFreerollQualification');
    expect(readSrc('pages/commander/td/[tournamentId]/chips.js')).toContain('bag_photo_proof');
    for (const page of ['src/components/commander/tablets/TabletFleetPanels.jsx','pages/commander/dealer/[tableNumber].js']) {
      expect(readSrc(page)).not.toMatch(/tag_feature_moment|publish_media_update|Tag Moment|media-feed|sync-tournament-to-club/);
    }
    expect(readSrc('src/components/commander/td/Wave8TdOperationsPanels.jsx')).toContain('publish_media_update');
    expect(readSrc('pages/commander/dealer/[tableNumber].js')).toContain('dealer-bag-photo-proof');
    expect(readSrc('pages/commander/displays/stream-overlay.js')).toContain('mystery-vault');
    expect(readSrc('src/components/commander/streaming/TournamentOverlayFeedPanel.jsx')).toContain('obs-widget-row-');
    expect(readSrc('pages/commander/tournaments/[id]/public.js')).toContain('translatePublicTournamentLabel');
    expect(readSrc('pages/commander/print-station.js')).toContain('buildPrintableWristbandSlipHtml');
    const clockDisplaySrc = readSrc('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplaySrc).toContain('const displaySeconds = loadError && lastConfirmed ? lastConfirmed.seconds : liveSeconds;');
  });
});
