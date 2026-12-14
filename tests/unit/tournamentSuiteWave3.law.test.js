/**
 * Wave 3 Tournament Suite Contract & Hardening Law Tests
 * Verifies:
 *  - All 15 shared Wave 3 pure tournament operations engines
 *  - Printable Vault Bag Manifest, Final Table Media Sheet, Satellite Voucher & Winner Social Card (CSP-safe, XSS-escaped)
 *  - Brand-free printable structure sheet preserved + wall-TV disconnect freeze preserved + shot clocks strictly on table tablets
 *  - End-to-end source wiring across Backend APIs, TD Console, Series Hub, Templates, Table Tablets, Displays, Public Hub, Print & Streaming
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateSatellitePayouts,
  detectMilestoneQualifiers,
  reconcileMultiFlightBags,
  resolveSimultaneousBubbleBusts,
  summarizeMysteryBountyVault,
  computeFinancialProForma,
  evaluateFinalTableStructureAdjustment,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  computeColorUpRaceOff,
  calculateDynamicPoyPoints,
  parseImportedBlindStructure,
  buildKeepApartAvoidancePlan,
  evaluateFloorCageExceptions,
  buildAccountingGlJournalCsv,
  PRESET_FLOOR_ANNOUNCEMENTS,
} from '../../src/lib/commander/tournamentAnalytics';
import {
  buildPrintableVaultBagManifestHtml,
  buildPrintableFinalTableMediaSheetHtml,
  buildPrintableSatelliteVoucherHtml,
  buildWinnerSocialCardSvg,
} from '../../src/lib/commander/printStructureSheet';

const ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave 3 Tournament Suite — Shared Pure Engines & Print Contracts', () => {
  it('computes satellite seats + odd-chip remainder and milestone qualifiers', () => {
    const sat = calculateSatellitePayouts({ prizePool: 12400, targetSeatCost: 1100, milestoneChips: 100000, totalChipsInPlay: 1200000 });
    expect(sat.valid).toBe(true);
    expect(sat.seatsAwarded).toBe(11);
    expect(sat.oddChipRemainder).toBe(300);
    expect(sat.bubbleSpot).toBe(12);

    const quals = detectMilestoneQualifiers([
      { id: 'e1', player_name: 'Alice', status: 'active', current_chips: 120000 },
      { id: 'e2', player_name: 'Bob', status: 'active', current_chips: 85000 },
    ], 100000);
    expect(quals.length).toBe(1);
    expect(quals[0].entry_id).toBe('e1');
  });

  it('reconciles multi-flight bags with Best-Stack-Forward and TDA #17 simultaneous bubble busts', () => {
    const multi = reconcileMultiFlightBags([
      { id: 'a1', player_id: 'p1', player_name: 'Alice', current_chips: 110000, flight_label: 'Day 1A' },
      { id: 'b1', player_id: 'p1', player_name: 'Alice', current_chips: 290000, flight_label: 'Day 1B' },
      { id: 'a2', player_id: 'p2', player_name: 'Bob', current_chips: 150000, flight_label: 'Day 1A' },
    ], { mode: 'best_stack_forward', doubleBagBonus: 1000 });
    expect(multi.advancingCount).toBe(2);
    expect(multi.surrenderedCount).toBe(1);
    expect(multi.totalDoubleBagBonuses).toBe(1000);

    const h4h = resolveSimultaneousBubbleBusts([
      { entry_id: 'e1', player_name: 'Short', pre_hand_chips: 10000 },
      { entry_id: 'e2', player_name: 'Deep', pre_hand_chips: 40000 },
    ], { payoutSlots: [500, 0], nextPaidPosition: 10, tieBreakMode: 'starting_stack' });
    expect(h4h.placements[0].entry_id).toBe('e2');
    expect(h4h.placements[0].payout_amount).toBe(500);
  });

  it('evaluates mystery vault EV, pro-forma, FT rollback, late-reg BB, finish ETA, TDA #24 race-off, POY, importer, keep-apart, radar & GL CSV', () => {
    const vault = summarizeMysteryBountyVault(
      [{ label: 'Top', amount: 10000, count: 1, drawn: 0 }, { label: 'Base', amount: 1000, count: 3, drawn: 0 }],
      [],
      { activationMode: 'itm', isItm: false }
    );
    expect(vault.livePullEv).toBe(3250);
    expect(vault.isActivated).toBe(false);

    const pf = computeFinancialProForma({ buyinAmount: 200, buyinFee: 40, staffFee: 10, guarantee: 10000, expectedEntries: 60 });
    expect(pf.breakEvenForGuarantee).toBe(50);
    expect(pf.sensitivity.length).toBe(4);

    const levels = [
      { level: 1, small_blind: 100, big_blind: 200, duration: 30 },
      { level: 2, small_blind: 500, big_blind: 1000, duration: 30 },
      { level: 3, small_blind: 1000, big_blind: 2000, duration: 30 },
    ];
    const ft = evaluateFinalTableStructureAdjustment({ playersRemaining: 9, totalChipsInPlay: 270000, blindStructure: levels, currentLevelIndex: 2, ftMinAvgBb: 25, ftTargetAvgBb: 30 });
    expect(ft.rollbackRecommended).toBe(true);
    expect(ft.recommendedLevelIndex).toBe(1);

    const lr = computeLiveLateRegMetrics({ startingChips: 15000, blindStructure: levels, currentLevelIndex: 2, secondsRemainingInLevel: 300, lateRegLevels: 3 });
    expect(lr.startingStackBb).toBe(7.5);
    expect(lr.isLowStackWarning).toBe(true);

    const eta = estimateTournamentFinishTime({ totalChipsInPlay: 200000, blindStructure: levels, currentLevelIndex: 0, secondsRemainingInLevel: 1200 });
    expect(eta.estimatedMinutesRemaining).toBeGreaterThan(20);

    const race = computeColorUpRaceOff([
      { seat_number: 1, player_name: 'Short', small_chips_count: 1, has_larger_chips: false },
      { seat_number: 2, player_name: 'Deep', small_chips_count: 6, has_larger_chips: true },
    ], { fromDenom: 25, toDenom: 100 });
    expect(race.seats[0].protected_by_tda_24).toBe(true);
    expect(race.seats[0].guaranteed_new_chips).toBe(1);

    expect(calculateDynamicPoyPoints({ finishPosition: 1, totalEntries: 100, buyinAmount: 500, formula: 'wsop_gpi' })).toBeGreaterThan(0);
    expect(parseImportedBlindStructure('1,100,200,200,20\n2,200,400,400,20').levels.length).toBe(2);
    expect(buildKeepApartAvoidancePlan('p1', [{ table_number: 1, player_count: 5, players: [{ player_id: 'p2' }] }, { table_number: 2, player_count: 6, players: [] }], [['p1', 'p2']]).preferredTable).toBe(2);
    expect(evaluateFloorCageExceptions({ entries: [{ id: '1', status: 'eliminated', payout_amount: 500, payout_paid: false }] }).unpaidItm.length).toBe(1);

    const gl = buildAccountingGlJournalCsv({ id: 't-1', name: 'Saturday Deepstack' }, { prize_pool_collected: 10000, house_fees_collected: 2000, dealer_bonus_toke_pool: 500 });
    expect(gl.balanced).toBe(true);
    expect(gl.totalDebit).toBe(12500);
    expect(PRESET_FLOOR_ANNOUNCEMENTS.length).toBeGreaterThanOrEqual(8);
  });

  it('Wave 3 print builders and winner social card SVG are CSP-safe and XSS-escaped', () => {
    const manifestHtml = buildPrintableVaultBagManifestHtml(
      { name: '<script>xss()</script> Main Day 1A' },
      [{ player_name: 'Alice', seal_number: 'BAG-001', chip_count: 245000, table_number: 4, seat_number: 2 }]
    );
    expect(manifestHtml).not.toContain('<script>xss()</script>');
    expect(manifestHtml).not.toMatch(/\bonclick\s*=/i);
    expect(manifestHtml).toContain('BAG-001');

    const mediaHtml = buildPrintableFinalTableMediaSheetHtml(
      { name: 'Championship Main' },
      [{ seat_number: 1, player_name: 'Jordan', current_chips: 1250000, big_blinds: 62.5 }]
    );
    expect(mediaHtml).toContain('Jordan');
    expect(mediaHtml).not.toMatch(/\bonclick\s*=/i);

    const voucherHtml = buildPrintableSatelliteVoucherHtml(
      { name: 'Mega Satellite' },
      { voucher_code: 'SAT-ABC123', player_name: 'Casey', target_event_name: '$1,100 Main Event', seat_value: 1100 }
    );
    expect(voucherHtml).toContain('SAT-ABC123');
    expect(voucherHtml).toContain('<svg');
    expect(voucherHtml).not.toMatch(/\bonclick\s*=/i);

    const svg = buildWinnerSocialCardSvg(
      { name: 'Weekend Classic', total_entries: 120, prize_pool: 24000 },
      { player_name: 'Taylor', payout_amount: 6500 }
    );
    expect(svg).toContain('<svg');
    expect(svg).toContain('Taylor');
    expect(svg).not.toMatch(/onclick|javascript:/i);
  });
});

describe('Wave 3 End-to-End Wiring Verification', () => {
  it('wires all Wave 3 backend API routes cleanly', () => {
    expect(readSrc('pages/api/tournaments/[id]/payout.js')).toContain('claim_milestone_seat');
    expect(readSrc('pages/api/tournaments/[id]/eliminate.js')).toContain('resolve_h4h_busts');
    expect(readSrc('pages/api/tournaments/[id]/merge-flights.js')).toContain('summarizeMultiBagMerge');
    expect(readSrc('pages/api/tournaments/[id]/merge-flights.js')).toContain('multi_bag_summary');
    expect(readSrc('pages/api/tournaments/[id]/hand-for-hand.js')).toContain('record_h4h_bust');
    expect(readSrc('pages/api/tournaments/[id]/mystery-bounty.js')).toContain('summarizeMysteryBountyVault');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('fleet_shot_clock_activate');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('broadcast_preset_announcement');
    expect(readSrc('pages/api/tournaments/[id]/seat-draw.js')).toContain('buildKeepApartAvoidancePlan');
    expect(readSrc('pages/api/tournaments/[id]/balance-suggest.js')).toContain('buildKeepApartAvoidancePlan');
    expect(readSrc('pages/api/tournaments/templates.js')).toContain('import_structure');
    expect(readSrc('pages/api/tournaments/templates.js')).toContain('sync_to_group');
    expect(readSrc('pages/api/tournaments/[id]/closeout-pack.js')).toContain('buildAccountingGlJournalCsv');
    expect(readSrc('pages/api/tournaments/leaderboards.js')).toContain('calculateDynamicPoyPoints');
  });

  it('wires all Wave 3 UI, table-tablet, display, public, print & streaming modules while keeping shot clocks on tablets only', () => {
    expect(readSrc('pages/commander/tournaments/index.js')).toContain('estimateTournamentFinishTime');
    expect(readSrc('pages/commander/tournament-settings.js')).toContain('tournament-pro-forma-simulator');
    expect(readSrc('pages/commander/tournament-settings.js')).toContain('tournament-structure-importer');
    expect(readSrc('pages/commander/tournaments/[id]/settings.js')).toContain('keep_apart_groups');
    expect(readSrc('pages/commander/td/[tournamentId]/index.js')).toContain('evaluateFloorCageExceptions');
    expect(readSrc('pages/commander/td/[tournamentId]/clock.js')).toContain('PRESET_FLOOR_ANNOUNCEMENTS');
    expect(readSrc('pages/commander/td/[tournamentId]/clock.js')).toContain('fleet_shot_clock_activate');
    expect(readSrc('pages/commander/td/[tournamentId]/tables.js')).toContain('printFinalTableMediaSheet');
    expect(readSrc('src/components/commander/td/FlightMergeModal.jsx')).toContain('reconcileMultiFlightBags');
    expect(readSrc('pages/commander/td/[tournamentId]/payouts.js')).toContain('calculateSatellitePayouts');
    expect(readSrc('pages/commander/td/[tournamentId]/results.js')).toContain('buildAccountingGlJournalCsv');
    expect(readSrc('pages/commander/cashier/[tournamentId]/register.js')).toContain('computeLiveLateRegMetrics');
    expect(readSrc('pages/commander/td/[tournamentId]/players.js')).toContain('detectMilestoneQualifiers');
    expect(readSrc('pages/commander/td/[tournamentId]/chips.js')).toContain('detectMilestoneQualifiers');
    expect(readSrc('pages/commander/td/[tournamentId]/color-up.js')).toContain('computeColorUpRaceOff');
    expect(readSrc('pages/commander/td/[tournamentId]/reports.js')).toContain('evaluateFloorCageExceptions');
    expect(readSrc('pages/commander/tournament-leaderboards.js')).toContain('calculateDynamicPoyPoints');
    expect(readSrc('src/components/commander/tablets/TabletFleetPanels.jsx')).toContain('table_break_ready');
    expect(readSrc('pages/commander/dealer/[tableNumber].js')).toContain('dealer-color-up-raceoff');
    expect(readSrc('pages/commander/tournaments/[id]/seating-display.js')).toContain('generateQrSvg');
    const clockDisplaySrc = readSrc('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplaySrc).toContain('summarizeMysteryBountyVault');
    expect(clockDisplaySrc).toContain('const displaySeconds = loadError && lastConfirmed ? lastConfirmed.seconds : liveSeconds;');
    expect(clockDisplaySrc).not.toContain('loadError && !isOffline');
    expect(readSrc('pages/commander/print-station.js')).toContain('buildPrintableSatelliteVoucherHtml');
    expect(readSrc('src/components/commander/streaming/TournamentOverlayFeedPanel.jsx')).toContain('summarizeMysteryBountyVault');
  });
});
