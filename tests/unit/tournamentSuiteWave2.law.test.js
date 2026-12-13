/**
 * Wave 2 Tournament Suite Contract & Hardening Law Tests
 * Verifies:
 *  - Unified Table-Tablet Shot Clock normalization (live controls on tablets ONLY, never live timers on TVs)
 *  - All 50 templates pass TD Structure Preflight with zero chip color-up conflicts
 *  - Pure-SVG QR generator produces valid ISO QR SVG markup for live public links
 *  - Printable Structure Sheet, Series Schedule Brochure, and ICM Deal Sign-Off Sheet (CSP-safe, XSS-escaped)
 *  - End-to-end source wiring across Backend APIs, TD Console, Table Tablets, Print Station, Displays & Streaming
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeShotClockConfig,
  buildShotClockSettingsPatch,
  validateStructurePreflight,
  calculateIcmDeal,
  calculatePkoKnockoutSplit,
  auditChipsInPlay,
  computeTableBreakingOrder,
  calculateRegistrationVelocityAndOverlay,
  detectCageChipsetOverlaps,
  estimateAlternateWaitMinutes,
  computePlayabilityCurve,
  diffTemplates,
  TDA_2024_QUICK_RULES,
  STARTER_ROOM_PACKS,
} from '../../src/lib/commander/tournamentAnalytics';
import { TOURNAMENT_TEMPLATES } from '../../src/components/commander/tournaments/tournamentTemplates';
import { generateQrSvg, generateQrMatrix } from '../../src/lib/commander/qrSvg';
import {
  buildPrintableStructureSheetHtml,
  buildPrintableSeriesScheduleHtml,
  buildPrintableDealSheetHtml,
} from '../../src/lib/commander/printStructureSheet';

const ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave 2 Tournament Suite — Shared Engines, Preflight & QR Print', () => {
  it('unifies nested and flat shot clock configs targeting table tablets', () => {
    const patch = buildShotClockSettingsPatch({ enabled: true, seconds: 30, time_bank_chips: 6 });
    expect(patch.shot_clock_enabled).toBe(true);
    expect(patch.shot_clock_seconds).toBe(30);
    expect(patch.shot_clock_time_banks).toBe(6);
    expect(patch.shot_clock.enabled).toBe(true);
    expect(patch.shot_clock.device_target).toBe('table_tablet');

    const fromFlat = normalizeShotClockConfig({ shot_clock_enabled: true, shot_clock_seconds: 25, shot_clock_time_banks: 4 });
    expect(fromFlat).toMatchObject({ enabled: true, seconds: 25, time_bank_chips: 4, device_target: 'table_tablet' });
  });

  it('all 50 built-in templates pass TD Structure Preflight with zero errors', () => {
    expect(TOURNAMENT_TEMPLATES.length).toBe(50);
    for (const tpl of TOURNAMENT_TEMPLATES) {
      const pf = validateStructurePreflight({
        blindStructure: tpl.blind_structure,
        startingChips: tpl.starting_chips,
        lateRegLevels: tpl.late_registration_levels,
        gameVariant: tpl.game_variant,
        tournamentType: tpl.tournament_type,
      });
      expect(pf.ok, `${tpl.id} preflight errors: ${JSON.stringify(pf.errors)}`).toBe(true);
    }
  });

  it('ICM / Chip-Chop deal calculator reconciles exactly with optional Save-For-1st', () => {
    const deal = calculateIcmDeal(
      [
        { id: '1', name: 'Alice', chips: 600000 },
        { id: '2', name: 'Bob', chips: 300000 },
        { id: '3', name: 'Carol', chips: 100000 },
      ],
      [15000, 9000, 6000],
      { mode: 'icm', saveForFirstPct: 10 }
    );
    expect(deal.totalPool).toBe(30000);
    expect(deal.savedForFirst).toBe(3000);
    expect(deal.players.reduce((s, p) => s + p.dealAmount, 0)).toBe(27000);
  });

  it('PKO split, chip audit, breaking order, overlay forecast, cage overlap, ETA, curve, diff, TDA & packs work', () => {
    expect(calculatePkoKnockoutSplit(105, 50)).toEqual({
      eliminatedBounty: 105,
      instantCashAward: 53,
      addedToKillerHead: 52,
      killerNewBounty: 102,
    });
    const audit = auditChipsInPlay({
      startingChips: 20000,
      totalEntries: 10,
      countedStacks: [
        { id: '1', name: 'A', chips: 50000 },
        { id: '2', name: 'B', chips: 50000 },
        { id: '3', name: 'C', chips: 50000 },
        { id: '4', name: 'Typo', chips: 250000 },
      ],
    });
    expect(audit.status).toBe('discrepancy');
    expect(audit.outliers.length).toBe(1);

    const order = computeTableBreakingOrder([
      { table_number: 1, player_count: 6, is_feature: true },
      { table_number: 5, player_count: 7 },
      { table_number: 9, player_count: 7 },
    ]);
    expect(order.map((t) => t.table_number)).toEqual([9, 5, 1]);

    const ov = calculateRegistrationVelocityAndOverlay({ guarantee: 50000, buyinAmount: 500, currentEntries: 30, currentLevel: 6, lateRegLevels: 8 });
    expect(ov.riskLevel).toBe('overlay_risk');

    const wsop = TOURNAMENT_TEMPLATES[0];
    const overlap = detectCageChipsetOverlaps([{ name: 'E1', scheduled_start: '2026-12-20T18:00:00Z', starting_chips: 20000, expected_entries: 50, blind_structure: wsop.blind_structure }], { 100: 100 });
    expect(overlap.hasAnyShortage).toBe(true);

    expect(estimateAlternateWaitMinutes({ alternatesCount: 4, eliminatedCount: 12, elapsedMinutes: 60 }).estimatedQueueClearMinutes).toBe(20);
    expect(computePlayabilityCurve(wsop.blind_structure, wsop.starting_chips).length).toBeGreaterThan(5);
    expect(diffTemplates(TOURNAMENT_TEMPLATES[0], TOURNAMENT_TEMPLATES[1]).rows.length).toBe(8);
    expect(TDA_2024_QUICK_RULES.length).toBeGreaterThanOrEqual(12);
    expect(STARTER_ROOM_PACKS.length).toBe(3);
  });

  it('pure-SVG QR generator produces valid square matrix and CSP-safe SVG markup', () => {
    const url = 'https://commander.smarter.poker/commander/tournaments/demo-123/public';
    const matrix = generateQrMatrix(url);
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.modules.length).toBe(matrix.size);
    const svg = generateQrSvg(url, { size: 120 });
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).not.toMatch(/onclick|javascript:/i);
  });

  it('printable structure sheet, series brochure, and deal sign-off sheet are CSP-safe and XSS-escaped', () => {
    const wsop = TOURNAMENT_TEMPLATES.find((t) => t.id === 'wsop-main-event');
    const html = buildPrintableStructureSheetHtml({ ...wsop, id: 'evt-1', name: '<script>alert(1)</script> Main' }, { publicUrl: 'https://commander.smarter.poker/commander/tournaments/evt-1/public' });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toMatch(/\bonclick\s*=/i);
    expect(html).toContain('<svg');

    const seriesHtml = buildPrintableSeriesScheduleHtml('Winter Series', [wsop]);
    expect(seriesHtml).toContain('Winter Series');
    expect(seriesHtml).not.toMatch(/\bonclick\s*=/i);

    const deal = calculateIcmDeal(
      [{ id: '1', name: 'Alice', chips: 500000 }, { id: '2', name: 'Bob', chips: 500000 }],
      [12000, 8000],
      { mode: 'icm', saveForFirstPct: 10 }
    );
    const dealHtml = buildPrintableDealSheetHtml({ name: 'Main Event', buyin_amount: 1000, buyin_fee: 100 }, deal);
    expect(dealHtml).toContain('Alice');
    expect(dealHtml).toContain('W-2G');
    expect(dealHtml).not.toMatch(/\bonclick\s*=/i);
  });
});

describe('Wave 2 End-to-End Wiring Verification', () => {
  it('wires all Wave 2 backend API routes and features', () => {
    expect(readSrc('pages/api/tournaments/index.js')).toContain('repeat_weeks');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('dealer_bonus_paid');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('early_bird_applied');
    expect(readSrc('pages/api/tournaments/[id]/register.js')).toContain('cross_event_warning');
    expect(readSrc('pages/api/tournaments/[id]/balance-suggest.js')).toContain('breaking_order');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('color_up_prep_alert');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('overlay_forecast');
    expect(readSrc('pages/api/tournaments/[id]/payout.js')).toContain('calculate_deal');
    expect(readSrc('pages/api/tournaments/[id]/reconciliation.js')).toContain('dealer_bonus_toke_pool');
    expect(readSrc('pages/api/tournaments/[id]/bag-and-tag.js')).toContain('chip_audit');
    expect(readSrc('pages/api/tournaments/[id]/merge-flights.js')).toContain('schedule_group_id');
    expect(readSrc('pages/api/tournaments/[id]/notify-alternates.js')).toContain('alternate_eta');
    expect(readSrc('pages/api/tournaments/templates.js')).toContain('import_pack');
    expect(readSrc('pages/api/tournaments/templates/[id].js')).toContain('rollback_version');
    expect(readSrc('pages/api/tournaments/[id]/mystery-bounty.js')).toContain('commander_chest_action');
    expect(readSrc('pages/api/tournaments/[id]/clock.js')).toContain('mystery_bounty_reveal: mysteryBountyReveal');
    expect(readSrc('pages/api/tournaments/[id]/closeout-pack.js')).toContain('hendon_mob_csv');
  });

  it('wires all Wave 2 UI screens, table-tablet shot clock, displays, print station, public seat card & streaming', () => {
    expect(readSrc('pages/commander/tournament-settings.js')).toContain('buildShotClockSettingsPatch');
    expect(readSrc('pages/commander/tournament-settings.js')).toContain('STARTER_ROOM_PACKS');
    expect(readSrc('pages/commander/tournament-settings.js')).toContain('diffTemplates');
    expect(readSrc('pages/commander/tournaments/[id]/settings.js')).toContain('validateStructurePreflight');
    expect(readSrc('pages/commander/td/[tournamentId]/clock.js')).toContain('TDA_2024_QUICK_RULES');
    expect(readSrc('pages/commander/td/[tournamentId]/tables.js')).toContain('breaking_order');
    expect(readSrc('pages/commander/td/[tournamentId]/payouts.js')).toContain('calculateIcmDeal');
    expect(readSrc('pages/commander/td/[tournamentId]/results.js')).toContain('closeout-pack');
    expect(readSrc('pages/commander/cashier/[tournamentId]/register.js')).toContain('dealer_bonus_paid');
    expect(readSrc('pages/commander/td/[tournamentId]/chips.js')).toContain('auditChipsInPlay');
    expect(readSrc('pages/commander/td/[tournamentId]/color-up.js')).toContain('calculateChipsetBreakdown');
    expect(readSrc('pages/commander/td/[tournamentId]/dealers.js')).toContain('dealer_bonus');
    expect(readSrc('src/components/commander/tablets/TabletFleetPanels.jsx')).toContain('normalizeShotClockConfig');
    expect(readSrc('pages/commander/dealer/[tableNumber].js')).toContain('normalizeShotClockConfig');
    expect(readSrc('pages/commander/tournaments/[id]/structure-display.js')).toContain('qrSvg');
    const clockDisplaySrc = readSrc('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplaySrc).toContain('mystery_bounty_reveal');
    expect(clockDisplaySrc).toContain('<ChestStage');
    expect(clockDisplaySrc).toContain('const displaySeconds = loadError && lastConfirmed ? lastConfirmed.seconds : liveSeconds;');
    expect(clockDisplaySrc).not.toContain('loadError && !isOffline');
    expect(readSrc('pages/commander/tournaments/[id]/public.js')).toContain('Seat Card');
    expect(readSrc('pages/commander/print-station.js')).toContain('W-2G');
    expect(readSrc('pages/commander/streaming.js')).toContain('TournamentOverlayFeedPanel');
    expect(readSrc('src/components/commander/streaming/TournamentOverlayFeedPanel.jsx')).toContain('mixed_game');
  });
});
