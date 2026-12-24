/**
 * Wave P — Cage Vault & Markers, Tournament Series POY Points Engine,
 * Player Table-Side QR Concierge & Live Room Economics / VIP Win-Back Law Suite (2026-12-02)
 *
 * Verifies every Wave P deliverable and pins permanent zero-regression laws:
 *  1. Wave P.1 (`cageVault.js` & Vault/Markers):
 *     - `calculateVaultBalance` (per-denomination racks, total chips, cash bills,
 *       marker receivables, total cage bankroll, NaN/Infinity safety)
 *     - `reconcileDropBox` (`balanced` / `over` / `short`, `netTableChipDelta`,
 *       tolerance check, Manager signoff threshold)
 *     - `evaluateMarkerRequest` (`INVALID_AMOUNT`, `CREDIT_LIMIT_EXCEEDED`,
 *       approved under threshold, approved requiring Manager PIN)
 *     - `computeMarkerAgeing` (all 4 ageing buckets, paid/zero-balance exclusion,
 *       totals and overdue counts)
 *     - Security & hash-chain audit contract on `pages/api/cashier/vault-markers.js`,
 *       lazy `next/dynamic(..., { ssr: false })` wiring of `CageVaultMarkersDrawer`
 *       in `cashier.js` and `close-day.js`
 *  2. Wave P.2 (`seriesPointsEngine.js` & Series POY):
 *     - `calculateEventPoints` across all 3 formulas (`wsop_weighted`, `hendon_log`,
 *       `linear_top10`) plus non-positive/NaN guards
 *     - `aggregateSeriesLeaderboard` deterministic tie-breaker ordering
 *       (`total_points DESC`, `wins DESC`, `final_tables DESC`, `cashes DESC`,
 *       `total_prizes DESC`, `player_name ASC`) and sequential `1..N` ranks
 *     - Formula-safe `formatLeaderboardCsv` (`=`, `+`, `-`, `@` neutralization)
 *     - Security & venue-timezone contract on `pages/api/tournaments/series-poy.js`,
 *       lazy wiring in `tournament-leaderboards.js` and `leaderboard-builder.js`,
 *       and POY display mode in `displays/leaderboard.js`
 *  3. Wave P.3 (`tableConcierge.js` & QR Concierge):
 *     - `CONCIERGE_REQUEST_TYPES`, `validateConciergeRequest`,
 *       `estimateConciergeEtaMinutes`, and `prioritizeConciergeQueue`
 *     - `Auth: PUBLIC` player leg + `guardStaff` / `denyCrossVenue` staff-mutation
 *       leg + `applyRateLimit` + `Cache-Control: private, no-store` contract on
 *       `pages/api/player/table-concierge.js`, wiring in `player/[tableNumber].js`,
 *       and lazy `TableConciergeQueuePanel` in `floor-calls.js` & `tablet/[tableNumber].js`
 *  4. Wave P.4 (`roomEconomics.js` & VIP Win-Back):
 *     - `computeRoomEconomics` (revenue per table/seat hour, dealer cost ratio,
 *       net margin, tonight projections, zero NaN)
 *     - `buildWinBackCampaign` (At-Risk VIP vs Lapsed Regular segmentation,
 *       budget cap enforcement, excluded-member filtering, PII stripping)
 *     - Security & venue-timezone contract on `pages/api/analytics/room-economics.js`,
 *       lazy `RoomEconomicsWinBackPanel` wiring in `analytics.js`,
 *       `churn-prediction.js`, and `promotions.js`
 *  5. Wave P.5 (Global Hygiene):
 *     - Zero prohibited #SMARTERDESIGN hex colors, zero emojis, zero native
 *       `alert()`/`confirm()`/`prompt()`, zero `desk_customization` in non-API UI
 *       files, zero bare UTC date bounds, and zero `scanAllApiHygiene()` findings
 *       across all Wave P and repository API routes
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  scanAllApiHygiene,
  scanApiHygieneFile,
} from '../../scripts/scan-api-hygiene.mjs';
import {
  DEFAULT_VAULT_DENOMINATIONS,
  CHIPS_PER_RACK,
  DEFAULT_DROP_TOLERANCE_USD,
  DEFAULT_MARKER_DUAL_SIGNOFF_USD,
  calculateVaultBalance,
  reconcileDropBox,
  evaluateMarkerRequest,
  computeMarkerAgeing,
} from '../../src/lib/commander/cageVault.js';
import {
  POY_FORMULAS,
  calculateEventPoints,
  aggregateSeriesLeaderboard,
  formatLeaderboardCsv,
} from '../../src/lib/commander/seriesPointsEngine.js';
import {
  CONCIERGE_REQUEST_TYPES,
  getConciergeRequestType,
  validateConciergeRequest,
  estimateConciergeEtaMinutes,
  prioritizeConciergeQueue,
} from '../../src/lib/commander/tableConcierge.js';
import {
  DEFAULT_ECONOMICS_ASSUMPTIONS,
  computeRoomEconomics,
  buildWinBackCampaign,
} from '../../src/lib/commander/roomEconomics.js';
import { CASHIER_WINDOWS } from './helpers/cashierSource.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_P_API_FILES = [
  'pages/api/cashier/vault-markers.js',
  'pages/api/tournaments/series-poy.js',
  'pages/api/player/table-concierge.js',
  'pages/api/analytics/room-economics.js',
];

const WAVE_P_NEW_UI_FILES = [
  ...CASHIER_WINDOWS.vault,
  'src/components/commander/tournaments/SeriesPoyPanel.jsx',
  'src/components/commander/floor/TableConciergeQueuePanel.jsx',
  'src/components/commander/analytics/RoomEconomicsWinBackPanel.jsx',
  'src/components/commander/analytics/AnalyticsVisuals.jsx',
];

const WAVE_P_MODIFIED_UI_PAGES = [
  ...CASHIER_WINDOWS.page,
  'pages/commander/close-day.js',
  'pages/commander/tournament-leaderboards.js',
  'pages/commander/leaderboard-builder.js',
  'pages/commander/displays/leaderboard.js',
  'pages/commander/player/[tableNumber].js',
  'pages/commander/floor-calls.js',
  'pages/commander/tablet/[tableNumber].js',
  'pages/commander/analytics.js',
  'pages/commander/churn-prediction.js',
  'pages/commander/promotions.js',
];

const WAVE_P_LIB_FILES = [
  'src/lib/commander/cageVault.js',
  'src/lib/commander/seriesPointsEngine.js',
  'src/lib/commander/tableConcierge.js',
  'src/lib/commander/roomEconomics.js',
];

const WAVE_P_UI_FILES = [
  ...WAVE_P_NEW_UI_FILES,
  ...WAVE_P_MODIFIED_UI_PAGES,
];

const WAVE_P_NEW_FILES = [
  ...WAVE_P_API_FILES,
  ...WAVE_P_NEW_UI_FILES,
  ...WAVE_P_LIB_FILES,
];

const WAVE_P_FILES = [
  ...WAVE_P_API_FILES,
  ...WAVE_P_UI_FILES,
  ...WAVE_P_LIB_FILES,
];

function assertAllNumbersFinite(obj, label) {
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'number') {
      expect(Number.isFinite(val), `${label}.${key} must be finite (got ${val})`).toBe(true);
      expect(Number.isNaN(val), `${label}.${key} must not be NaN`).toBe(false);
    } else if (Array.isArray(val)) {
      val.forEach((item, idx) => {
        if (item && typeof item === 'object') {
          assertAllNumbersFinite(item, `${label}.${key}[${idx}]`);
        } else if (typeof item === 'number') {
          expect(Number.isFinite(item), `${label}.${key}[${idx}] must be finite`).toBe(true);
        }
      });
    } else if (val && typeof val === 'object') {
      assertAllNumbersFinite(val, `${label}.${key}`);
    }
  }
}

// ============================================================================
// Wave P.1 — Cage Vault Chip Inventory, Drop-Box Reconciliation & VIP Markers
// ============================================================================
describe('Wave P.1 — Cage Vault Chip Inventory, Drop-Box Reconciliation & VIP Player Markers', () => {
  it('calculateVaultBalance computes per-denomination racks, chip totals, and total cage bankroll with zero NaN', () => {
    expect(CHIPS_PER_RACK).toBe(100);
    expect(DEFAULT_VAULT_DENOMINATIONS).toHaveLength(7);
    expect(DEFAULT_VAULT_DENOMINATIONS.map((d) => d.denom)).toEqual([
      1, 5, 25, 100, 500, 1000, 5000,
    ]);

    const balance = calculateVaultBalance({
      chipCounts: {
        1: 200,
        5: 300,
        chip_25: 100,
        $100: 50,
        500: 10,
        1000: 2,
        5000: 1,
      },
      cashBillsUsd: 15000,
      markerReceivablesUsd: 4500,
    });
    assertAllNumbersFinite(balance, 'vaultBalance');

    const redDenom = balance.denominations.find((d) => d.denom === 5);
    expect(redDenom).toEqual({
      denom: 5,
      colorName: 'Red',
      chips: 300,
      racks: 3,
      totalUsd: 1500,
    });
    const greenDenom = balance.denominations.find((d) => d.denom === 25);
    expect(greenDenom.chips).toBe(100);
    expect(greenDenom.racks).toBe(1);
    expect(greenDenom.totalUsd).toBe(2500);

    expect(balance.totalChipCount).toBe(663);
    expect(balance.totalChipsUsd).toBe(21200);
    expect(balance.cashBillsUsd).toBe(15000);
    expect(balance.markerReceivablesUsd).toBe(4500);
    expect(balance.totalCageBankrollUsd).toBe(40700);

    // Malformed / negative / NaN inputs remain finite and non-negative
    const safeMalformed = calculateVaultBalance({
      chipCounts: { 1: -50, 5: Number.NaN, 25: Number.POSITIVE_INFINITY },
      cashBillsUsd: -250,
      markerReceivablesUsd: Number.NaN,
    });
    assertAllNumbersFinite(safeMalformed, 'malformedVault');
    expect(safeMalformed.totalChipsUsd).toBe(0);
    expect(safeMalformed.cashBillsUsd).toBe(0);
    expect(safeMalformed.markerReceivablesUsd).toBe(0);
    expect(safeMalformed.totalCageBankrollUsd).toBe(0);
  });

  it('reconcileDropBox classifies balanced, over, short, netTableChipDelta, and Manager signoff threshold', () => {
    expect(DEFAULT_DROP_TOLERANCE_USD).toBe(25);

    const balanced = reconcileDropBox({
      expectedTableDropUsd: 1200,
      countedDropUsd: 1200,
      tableOpenersUsd: 5000,
      tableClosersUsd: 4800,
      fillsUsd: 500,
      creditsUsd: 700,
      toleranceUsd: 25,
    });
    assertAllNumbersFinite(balanced, 'balancedDrop');
    expect(balanced.netTableChipDelta).toBe(0);
    expect(balanced.varianceUsd).toBe(0);
    expect(balanced.absVarianceUsd).toBe(0);
    expect(balanced.status).toBe('balanced');
    expect(balanced.withinTolerance).toBe(true);
    expect(balanced.requiresManagerSignoff).toBe(false);

    const overWithin = reconcileDropBox({
      expectedTableDropUsd: 1000,
      countedDropUsd: 1020,
      toleranceUsd: 25,
    });
    expect(overWithin.varianceUsd).toBe(20);
    expect(overWithin.status).toBe('over');
    expect(overWithin.withinTolerance).toBe(true);
    expect(overWithin.requiresManagerSignoff).toBe(false);

    const overAbove = reconcileDropBox({
      expectedTableDropUsd: 1000,
      countedDropUsd: 1040,
      toleranceUsd: 25,
    });
    expect(overAbove.varianceUsd).toBe(40);
    expect(overAbove.absVarianceUsd).toBe(40);
    expect(overAbove.status).toBe('over');
    expect(overAbove.withinTolerance).toBe(false);
    expect(overAbove.requiresManagerSignoff).toBe(true);

    const shortAbove = reconcileDropBox({
      expectedTableDropUsd: 1500,
      countedDropUsd: 1420,
      tableOpenersUsd: 4000,
      tableClosersUsd: 4500,
      fillsUsd: 200,
      creditsUsd: 100,
      toleranceUsd: 25,
    });
    assertAllNumbersFinite(shortAbove, 'shortDrop');
    expect(shortAbove.netTableChipDelta).toBe(400);
    expect(shortAbove.varianceUsd).toBe(-80);
    expect(shortAbove.absVarianceUsd).toBe(80);
    expect(shortAbove.status).toBe('short');
    expect(shortAbove.withinTolerance).toBe(false);
    expect(shortAbove.requiresManagerSignoff).toBe(true);
  });

  it('evaluateMarkerRequest enforces invalid amounts, credit limits, and Manager PIN dual-signoff threshold', () => {
    expect(DEFAULT_MARKER_DUAL_SIGNOFF_USD).toBe(2500);

    const invalid = evaluateMarkerRequest({
      memberLimitUsd: 5000,
      currentOutstandingUsd: 0,
      requestedAmountUsd: 0,
    });
    expect(invalid.allowed).toBe(false);
    expect(invalid.code).toBe('INVALID_AMOUNT');
    expect(invalid.requiresManagerPin).toBe(false);

    const exceeded = evaluateMarkerRequest({
      memberLimitUsd: 5000,
      currentOutstandingUsd: 3500,
      requestedAmountUsd: 2000,
    });
    expect(exceeded.allowed).toBe(false);
    expect(exceeded.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(exceeded.availableCreditUsd).toBe(1500);
    expect(exceeded.requiresManagerPin).toBe(false);

    const underThreshold = evaluateMarkerRequest({
      memberLimitUsd: 10000,
      currentOutstandingUsd: 2000,
      requestedAmountUsd: 1500,
      dualSignoffThresholdUsd: 2500,
    });
    assertAllNumbersFinite(underThreshold, 'markerUnderThreshold');
    expect(underThreshold.allowed).toBe(true);
    expect(underThreshold.code).toBe('APPROVED');
    expect(underThreshold.newOutstandingUsd).toBe(3500);
    expect(underThreshold.remainingCreditUsd).toBe(6500);
    expect(underThreshold.requiresManagerPin).toBe(false);

    const requiresPin = evaluateMarkerRequest({
      memberLimitUsd: 10000,
      currentOutstandingUsd: 2000,
      requestedAmountUsd: 2500,
      dualSignoffThresholdUsd: 2500,
    });
    assertAllNumbersFinite(requiresPin, 'markerRequiresPin');
    expect(requiresPin.allowed).toBe(true);
    expect(requiresPin.code).toBe('APPROVED');
    expect(requiresPin.newOutstandingUsd).toBe(4500);
    expect(requiresPin.remainingCreditUsd).toBe(5500);
    expect(requiresPin.requiresManagerPin).toBe(true);
  });

  it('computeMarkerAgeing classifies active unpaid markers across all 4 ageing buckets and excludes settled markers', () => {
    const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
    const daysAgo = (d) => new Date(nowMs - d * 24 * 60 * 60 * 1000).toISOString();

    const ageing = computeMarkerAgeing(
      [
        { id: 'm-1', status: 'active', remaining_usd: 1000, issued_at: daysAgo(3) },
        { id: 'm-2', status: 'active', remaining_usd: 2000, issued_at: daysAgo(10) },
        { id: 'm-3', status: 'active', amount_usd: 3500, repaid_usd: 500, issued_at: daysAgo(20) },
        { id: 'm-4', status: 'active', remaining_usd: 4000, issued_at: daysAgo(45) },
        // Excluded: already paid or zero balance
        { id: 'm-paid', status: 'paid', remaining_usd: 9999, issued_at: daysAgo(50) },
        { id: 'm-zero', status: 'active', remaining_usd: 0, issued_at: daysAgo(4) },
      ],
      nowMs
    );
    assertAllNumbersFinite(ageing, 'markerAgeing');

    expect(ageing.current_0_7d).toEqual({ count: 1, amountUsd: 1000 });
    expect(ageing.watch_8_14d).toEqual({ count: 1, amountUsd: 2000 });
    expect(ageing.overdue_15_30d).toEqual({ count: 1, amountUsd: 3000 });
    expect(ageing.delinquent_30d_plus).toEqual({ count: 1, amountUsd: 4000 });
    expect(ageing.buckets.current_0_7d).toEqual({ count: 1, amountUsd: 1000 });
    expect(ageing.buckets.delinquent_30d_plus).toEqual({ count: 1, amountUsd: 4000 });
    expect(ageing.activeCount).toBe(4);
    expect(ageing.totalOutstandingUsd).toBe(10000);
    expect(ageing.overdueCount).toBe(2);
    expect(ageing.overdueAmountUsd).toBe(7000);
  });

  it('enforces security & hash-chain audit contract on vault-markers API and lazy wiring in cashier & close-day', () => {
    const apiSrc = read('pages/api/cashier/vault-markers.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('guardWriteStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toContain('computeAuditEntryHash');
    expect(apiSrc).toContain('commander_audit_logs');
    expect(apiSrc).toContain('fn_verify_staff_pin');
    expect(apiSrc).toMatch(/fetchVenue(?:TimeZone|BusinessContext)/);
    expect(apiSrc).toContain('businessDateKey');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    const drawerSrc = read('src/components/commander/cashier/CageVaultMarkersDrawer.jsx');
    expect(drawerSrc).toContain('/api/commander/cashier/vault-markers');
    expect(drawerSrc).toContain('Main Vault');
    expect(drawerSrc).toContain('Drop Reconciliation');
    expect(drawerSrc).toContain('Player Markers');

    for (const pagePath of ['pages/commander/cashier.js', 'pages/commander/close-day.js']) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load CageVaultMarkersDrawer with ssr: false`).toMatch(
        /const\s+CageVaultMarkersDrawer\s*=\s*dynamic\([\s\S]{0,200}CageVaultMarkersDrawer[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import CageVaultMarkersDrawer`).not.toMatch(
        /^import\s+CageVaultMarkersDrawer\b/m
      );
      expect(src, `${pagePath} must render <CageVaultMarkersDrawer`).toContain('<CageVaultMarkersDrawer');
    }
  });
});

// ============================================================================
// Wave P.2 — Multi-Event Tournament Series & POY Points Engine
// ============================================================================
describe('Wave P.2 — Multi-Event Tournament Series & Player-Of-The-Year (POY) Points Engine', () => {
  it('calculateEventPoints computes deterministic scores across wsop_weighted, hendon_log, and linear_top10 with zero NaN', () => {
    expect(Object.keys(POY_FORMULAS)).toEqual(['wsop_weighted', 'hendon_log', 'linear_top10']);

    // Non-positive / malformed inputs return 0
    expect(calculateEventPoints({ place: 0, entries: 100, buyin: 200 })).toBe(0);
    expect(calculateEventPoints({ place: 1, entries: 0, buyin: 200 })).toBe(0);
    expect(calculateEventPoints({ place: -2, entries: 50, buyin: 200 })).toBe(0);
    expect(calculateEventPoints({ place: Number.NaN, entries: 50, buyin: Number.NaN })).toBe(0);

    // 1. wsop_weighted: 100 * sqrt(100) * log10(1000) / 1^0.72 = 3000
    const wsopFirst = calculateEventPoints({
      place: 1,
      entries: 100,
      buyin: 1000,
      formula: 'wsop_weighted',
    });
    const wsopSecond = calculateEventPoints({
      place: 2,
      entries: 100,
      buyin: 1000,
      formula: 'wsop_weighted',
    });
    const wsopBiggerField = calculateEventPoints({
      place: 1,
      entries: 400,
      buyin: 1000,
      formula: 'wsop_weighted',
    });
    expect(wsopFirst).toBe(3000);
    expect(wsopFirst).toBeGreaterThan(wsopSecond);
    expect(wsopBiggerField).toBeGreaterThan(wsopFirst);

    // 2. hendon_log: 50 * log2(64) * (1 + sqrt(625)/25) / 1 = 50 * 6 * 2 = 600
    const hendonFirst = calculateEventPoints({
      place: 1,
      entries: 63,
      buyin: 625,
      formula: 'hendon_log',
    });
    const hendonFifth = calculateEventPoints({
      place: 5,
      entries: 63,
      buyin: 625,
      formula: 'hendon_log',
    });
    expect(hendonFirst).toBe(600);
    expect(hendonFirst).toBeGreaterThan(hendonFifth);
    expect(hendonFifth).toBeGreaterThanOrEqual(5);

    // 3. linear_top10
    expect(calculateEventPoints({ place: 1, entries: 50, formula: 'linear_top10' })).toBe(100);
    expect(calculateEventPoints({ place: 2, entries: 50, formula: 'linear_top10' })).toBe(80);
    expect(calculateEventPoints({ place: 10, entries: 50, formula: 'linear_top10' })).toBe(12);
    expect(calculateEventPoints({ place: 11, entries: 50, prize: 250, formula: 'linear_top10' })).toBe(5);
    expect(calculateEventPoints({ place: 11, entries: 50, prize: 0, formula: 'linear_top10' })).toBe(0);
  });

  it('aggregateSeriesLeaderboard enforces exact tie-breaker order (points -> wins -> final tables -> cashes -> prizes -> name)', () => {
    const events = [
      { id: 'ev-1', name: 'Event 1', entries: 60, buyin: 200 },
      { id: 'ev-2', name: 'Event 2', entries: 60, buyin: 200 },
      { id: 'ev-3', name: 'Event 3', entries: 60, buyin: 200 },
    ];

    const results = [
      // 100 pts tie -> broken by wins DESC (WinnerTie has 1 win vs NoWinMoreFt has 0 wins, 3 FTs)
      { event_id: 'ev-1', player_id: 'p-win', player_name: 'Winner Tie', place: 1, prize: 1000 },
      { event_id: 'ev-1', player_id: 'p-nowin', player_name: 'No Win More FT', place: 4, prize: 1000 },
      { event_id: 'ev-2', player_id: 'p-nowin', player_name: 'No Win More FT', place: 7, prize: 1000 },
      { event_id: 'ev-3', player_id: 'p-nowin', player_name: 'No Win More FT', place: 8, prize: 1000 },

      // 80 pts tie (0 wins) -> broken by final_tables DESC (TwoFT: 4th+9th+10th = 80 pts, 2 FTs vs OneFT: 2nd = 80 pts, 1 FT)
      { event_id: 'ev-1', player_id: 'p-2ft', player_name: 'Two FT Player', place: 4, prize: 400 },
      { event_id: 'ev-2', player_id: 'p-2ft', player_name: 'Two FT Player', place: 9, prize: 200 },
      { event_id: 'ev-3', player_id: 'p-2ft', player_name: 'Two FT Player', place: 10, prize: 100 },
      { event_id: 'ev-1', player_id: 'p-1ft', player_name: 'One FT Player', place: 2, prize: 2000 },

      // 24 pts tie (0 wins, 0 FTs) -> broken by cashes DESC (CashTwo has 2 cashes vs CashOne has 1 cash)
      { event_id: 'ev-1', player_id: 'p-c2', player_name: 'Cash Two', place: 10, prize: 150 },
      { event_id: 'ev-2', player_id: 'p-c2', player_name: 'Cash Two', place: 10, prize: 150 },
      { event_id: 'ev-1', player_id: 'p-c1', player_name: 'Cash One', place: 10, prize: 900 },
      { event_id: 'ev-2', player_id: 'p-c1', player_name: 'Cash One', place: 10, prize: 0 },

      // 12 pts tie (0 wins, 0 FTs, 1 cash) -> broken by total_prizes DESC, then player_name ASC
      { event_id: 'ev-1', player_id: 'p-ph', player_name: 'Prize High', place: 10, prize: 800 },
      { event_id: 'ev-1', player_id: 'p-z', player_name: 'Zeta Player', place: 10, prize: 300 },
      { event_id: 'ev-1', player_id: 'p-a', player_name: 'Alpha Player', place: 10, prize: 300 },

      // Cancelled result must be excluded
      { event_id: 'ev-1', player_id: 'p-cancel', player_name: 'Cancelled Entry', place: 1, prize: 5000, status: 'cancelled' },
    ];

    const board = aggregateSeriesLeaderboard({
      events,
      results,
      formula: 'linear_top10',
      limit: 50,
    });
    assertAllNumbersFinite(board, 'poyLeaderboard');

    expect(board.formula).toBe('linear_top10');
    expect(board.total_events).toBe(3);
    expect(board.total_players).toBe(9);
    expect(board.standings.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(board.standings.map((r) => r.player_name)).toEqual([
      'Winner Tie',
      'No Win More FT',
      'Two FT Player',
      'One FT Player',
      'Cash Two',
      'Cash One',
      'Prize High',
      'Alpha Player',
      'Zeta Player',
    ]);
  });

  it('formatLeaderboardCsv neutralizes spreadsheet formula injection characters (=, +, -, @)', () => {
    const csv = formatLeaderboardCsv([
      {
        rank: 1,
        player_name: '=CMD("calc")',
        total_points: 500,
        events_played: 3,
        wins: 1,
        final_tables: 2,
        cashes: 3,
        total_prizes: 4250.5,
        best_finish: 1,
      },
      {
        rank: 2,
        player_name: '+SUM(A1:A9)',
        total_points: 400,
        events_played: 2,
        wins: 0,
        final_tables: 1,
        cashes: 2,
        total_prizes: 1200,
        best_finish: 2,
      },
      {
        rank: 3,
        player_name: '-1+2',
        total_points: 300,
        events_played: 2,
        wins: 0,
        final_tables: 1,
        cashes: 1,
        total_prizes: 600,
        best_finish: 4,
      },
      {
        rank: 4,
        player_name: '@HYPERLINK("https://evil.test")',
        total_points: 200,
        events_played: 1,
        wins: 0,
        final_tables: 1,
        cashes: 1,
        total_prizes: 300,
        best_finish: 6,
      },
    ]);

    const lines = csv.split('\n');
    expect(lines[0]).toBe('Rank,Player,Points,Events Played,Wins,Final Tables,Cashes,Total Prizes,Best Finish');
    expect(lines[1]).toContain('"\'=CMD(""calc"")"');
    expect(lines[2]).toContain('"\'+SUM(A1:A9)"');
    expect(lines[3]).toContain('"\'-1+2"');
    expect(lines[4]).toContain('"\'@HYPERLINK(""https://evil.test"")"');
    // Ensure raw unescaped formula triggers never start a CSV column
    expect(csv).not.toMatch(/,(?:=|\+|-|@)/);
  });

  it('enforces security & venue-timezone contract on series-poy API, lazy UI wiring, and TV POY display mode', () => {
    const apiSrc = read('pages/api/tournaments/series-poy.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toMatch(/fetchVenue(?:TimeZone|BusinessContext)/);
    expect(apiSrc).toContain('businessDateKey');
    expect(apiSrc).toContain('yearOfKey');
    expect(apiSrc).toContain('zonedDayStart');
    expect(apiSrc).toContain('text/csv');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    const panelSrc = read('src/components/commander/tournaments/SeriesPoyPanel.jsx');
    expect(panelSrc).toContain('/api/commander/tournaments/series-poy');
    expect(panelSrc).toContain('Download POY CSV');
    expect(panelSrc).toContain('Print POY Certificate');

    for (const pagePath of [
      'pages/commander/tournament-leaderboards.js',
      'pages/commander/leaderboard-builder.js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load SeriesPoyPanel with ssr: false`).toMatch(
        /const\s+SeriesPoyPanel\s*=\s*dynamic\([\s\S]{0,200}SeriesPoyPanel[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import SeriesPoyPanel`).not.toMatch(
        /^import\s+SeriesPoyPanel\b/m
      );
      expect(src, `${pagePath} must render <SeriesPoyPanel`).toContain('<SeriesPoyPanel');
    }

    const displaySrc = read('pages/commander/displays/leaderboard.js');
    expect(displaySrc).toContain("mode === 'poy'");
    expect(displaySrc).toContain('/api/commander/tournaments/series-poy');
    expect(displaySrc).toContain('POY Standings');
    expect(displaySrc).toContain('final_tables');
  });
});

// ============================================================================
// Wave P.3 — Player Table-Side QR Food/Drink, Chip-Runner & Floor Concierge
// ============================================================================
describe('Wave P.3 — Player Table-Side QR Food/Drink, Chip-Runner & Floor Service Concierge', () => {
  it('CONCIERGE_REQUEST_TYPES defines all 5 frozen service types and validateConciergeRequest enforces strict validation', () => {
    expect(CONCIERGE_REQUEST_TYPES).toHaveLength(5);
    expect(CONCIERGE_REQUEST_TYPES.map((t) => t.key)).toEqual([
      'chip_runner',
      'floor_ruling',
      'drink_food',
      'table_change',
      'seat_lock_15m',
    ]);
    expect(getConciergeRequestType('chip_runner')?.label).toBe('Chip Runner');
    expect(getConciergeRequestType('unknown_type')).toBeNull();

    // Validation failures
    expect(validateConciergeRequest({ venue_id: 0, table_number: 4, request_type: 'chip_runner' }).valid).toBe(false);
    expect(validateConciergeRequest({ venue_id: 12, table_number: 0, request_type: 'chip_runner' }).valid).toBe(false);
    expect(validateConciergeRequest({ venue_id: 12, table_number: 501, request_type: 'chip_runner' }).valid).toBe(false);
    expect(validateConciergeRequest({ venue_id: 12, table_number: 4, request_type: 'invalid' }).valid).toBe(false);
    expect(validateConciergeRequest({ venue_id: 12, table_number: 4, seat_number: 11, request_type: 'chip_runner' }).valid).toBe(false);
    expect(validateConciergeRequest({ venue_id: 12, table_number: 4, request_type: 'chip_runner', amount_usd: -50 }).valid).toBe(false);

    // Valid request sanitizes control chars, truncates note <= 140, and rounds USD
    const longNote = '  Need   $500\tred chips\n' + 'x'.repeat(200);
    const ok = validateConciergeRequest({
      venue_id: '42',
      table_number: '7',
      seat_number: '3',
      request_type: 'chip_runner',
      note: longNote,
      amount_usd: 500.456,
    });
    expect(ok.valid).toBe(true);
    expect(ok.normalized.venue_id).toBe(42);
    expect(ok.normalized.table_number).toBe(7);
    expect(ok.normalized.seat_number).toBe(3);
    expect(ok.normalized.request_type).toBe('chip_runner');
    expect(ok.normalized.priority).toBe(1);
    expect(ok.normalized.amount_usd).toBe(500.46);
    expect(ok.normalized.note.length).toBeLessThanOrEqual(140);
    expect(ok.normalized.note).not.toMatch(/[\u0000-\u001F\u007F]/);

    // Optional seat_number omitted -> null
    const noSeat = validateConciergeRequest({
      venue_id: 42,
      table_number: 7,
      request_type: 'floor_ruling',
    });
    expect(noSeat.valid).toBe(true);
    expect(noSeat.normalized.seat_number).toBeNull();
  });

  it('estimateConciergeEtaMinutes and prioritizeConciergeQueue compute capped ETAs and deterministic priority/FIFO ordering', () => {
    expect(estimateConciergeEtaMinutes('chip_runner', 0)).toBe(4);
    expect(estimateConciergeEtaMinutes('chip_runner', 3)).toBe(10);
    // Backlog capped at +15 minutes (4 + 15 = 19)
    expect(estimateConciergeEtaMinutes('chip_runner', 25)).toBe(19);
    // Negative / NaN backlog safely clamped to 0
    expect(estimateConciergeEtaMinutes('floor_ruling', -5)).toBe(2);
    expect(estimateConciergeEtaMinutes('drink_food', Number.NaN)).toBe(7);

    const queue = prioritizeConciergeQueue([
      { id: 'c-drink', request_type: 'drink_food', status: 'pending', created_at: '2026-12-02T19:00:00Z' },
      { id: 'c-done', request_type: 'floor_ruling', status: 'completed', created_at: '2026-12-02T18:50:00Z' },
      { id: 'c-cancel', request_type: 'chip_runner', status: 'cancelled', created_at: '2026-12-02T18:51:00Z' },
      { id: 'c-lock', request_type: 'seat_lock_15m', status: 'acknowledged', created_at: '2026-12-02T19:02:00Z' },
      { id: 'c-chip-late', request_type: 'chip_runner', status: 'pending', created_at: '2026-12-02T19:05:00Z' },
      { id: 'c-floor-early', request_type: 'floor_ruling', status: 'pending', created_at: '2026-12-02T19:01:00Z' },
    ]);

    expect(queue.map((item) => item.id)).toEqual([
      'c-floor-early', // priority 1, 19:01
      'c-chip-late',   // priority 1, 19:05
      'c-lock',        // priority 2, acknowledged
      'c-drink',       // priority 3, pending
    ]);
  });

  it('enforces PUBLIC player leg + guardStaff mutation contract on table-concierge API and UI wiring across player, floor-calls & tablet', () => {
    const apiSrc = read('pages/api/player/table-concierge.js');
    expect(apiSrc).toMatch(/Auth:\s*PUBLIC/);
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toContain('commander_tables');
    expect(apiSrc).toContain('commander_audit_logs');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    const playerPageSrc = read('pages/commander/player/[tableNumber].js');
    expect(playerPageSrc).toContain('CONCIERGE_REQUEST_TYPES');
    expect(playerPageSrc).toContain('/api/commander/player/table-concierge');
    expect(playerPageSrc).toContain('Est. Arrival');

    const panelSrc = read('src/components/commander/floor/TableConciergeQueuePanel.jsx');
    expect(panelSrc).toContain('/api/commander/player/table-concierge');
    expect(panelSrc).toContain('Acknowledge');
    expect(panelSrc).toContain('Complete');
    expect(panelSrc).toContain('Cancel');

    // TableConciergeQueuePanel stays lazy-loaded on tablet/[tableNumber].js (removed from floor-calls.js per owner direction)
    for (const pagePath of [
      'pages/commander/tablet/[tableNumber].js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load TableConciergeQueuePanel with ssr: false`).toMatch(
        /const\s+TableConciergeQueuePanel\s*=\s*dynamic\([\s\S]{0,200}TableConciergeQueuePanel[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import TableConciergeQueuePanel`).not.toMatch(
        /^import\s+TableConciergeQueuePanel\b/m
      );
      expect(src, `${pagePath} must render <TableConciergeQueuePanel`).toContain('<TableConciergeQueuePanel');
    }
  });
});

// ============================================================================
// Wave P.4 — Live Room Profitability, Rake/Seat-Hour Economics & VIP Win-Back
// ============================================================================
describe('Wave P.4 — Live Room Profitability, Rake/Seat-Hour Economics & VIP Win-Back Engine', () => {
  it('computeRoomEconomics calculates revenue per table/seat hour, dealer cost ratio, net margin, and tonight projections with zero NaN', () => {
    expect(DEFAULT_ECONOMICS_ASSUMPTIONS).toEqual({
      avgRakePerTableHourUsd: 65,
      avgDealerHourlyCostUsd: 22,
      floorOverheadHourlyUsd: 45,
      plannedRemainingHours: 4,
    });

    const econ = computeRoomEconomics({
      games: [
        { id: 'g1', game_type: 'nlh', stakes: '$1/$3', status: 'running', current_players: 8 },
        { id: 'g2', game_type: 'NLHE', stakes: '$1/$3', status: 'running', current_players: 7 },
        {
          id: 'g3',
          game_type: 'PLO',
          stakes: '$2/$5',
          status: 'running',
          current_players: 6,
          settings: { hourly_rake_usd: 90 },
        },
        // Closed game must be excluded
        { id: 'g4', game_type: 'NLH', stakes: '$5/$10', status: 'closed', current_players: 9 },
      ],
      cashTransactions: [
        { id: 't1', type: 'buy_in', amount: 500 },
        { id: 't2', type: 'rebuy', amount: 300 },
        { id: 't3', type: 'cash_out', amount: 400 },
        { id: 't4', type: 'buy_in', amount: 999, voided_at: '2026-12-02T12:00:00Z' },
      ],
      activeDealersCount: 4,
      hoursElapsed: 5,
    });
    assertAllNumbersFinite(econ, 'roomEconomics');

    expect(econ.active_tables).toBe(3);
    expect(econ.total_seated_players).toBe(21);
    expect(econ.active_dealers_count).toBe(4);
    expect(econ.hourly_gross_revenue_usd).toBe(220);
    expect(econ.hourly_dealer_cost_usd).toBe(88);
    expect(econ.hourly_overhead_cost_usd).toBe(45);
    expect(econ.hourly_labor_cost_usd).toBe(133);
    expect(econ.hourly_net_margin_usd).toBe(87);
    expect(econ.net_margin_pct).toBe(39.55);
    expect(econ.dealer_cost_ratio_pct).toBe(40);
    expect(econ.revenue_per_table_hour_usd).toBe(73.33);
    expect(econ.revenue_per_seat_hour_usd).toBe(10.48);
    expect(econ.cashier_buyin_volume_usd).toBe(800);
    expect(econ.projected_tonight_gross_usd).toBe(1980);
    expect(econ.projected_tonight_net_usd).toBe(783);
    expect(econ.breakdown).toHaveLength(2);

    // Empty / malformed inputs stay finite with zero NaN
    const emptyEcon = computeRoomEconomics({
      games: [],
      cashTransactions: [],
      activeDealersCount: Number.NaN,
      hoursElapsed: Number.NaN,
    });
    assertAllNumbersFinite(emptyEcon, 'emptyEconomics');
    expect(emptyEcon.active_tables).toBe(0);
    expect(emptyEcon.revenue_per_table_hour_usd).toBe(0);
    expect(emptyEcon.revenue_per_seat_hour_usd).toBe(0);
    expect(emptyEcon.net_margin_pct).toBe(0);
    expect(emptyEcon.dealer_cost_ratio_pct).toBe(0);
  });

  it('buildWinBackCampaign segments VIPs vs lapsed regulars, enforces budget caps, filters excluded members, and strips PII', () => {
    const nowMs = Date.parse('2026-12-02T18:00:00.000Z');
    const daysAgo = (d) => new Date(nowMs - d * 24 * 60 * 60 * 1000).toISOString();

    const members = [
      // Eligible At-Risk VIP #1 (80 hrs, 20d inactive) -> Priority 1
      {
        id: 'mem-vip-1',
        first_name: 'Elena',
        last_name: 'Vance',
        email: 'elena@private.test',
        phone: '555-0101',
        membership_status: 'active',
        total_hours_played: 80,
        last_visit: daysAgo(20),
      },
      // Eligible At-Risk VIP #2 (45 hrs, 18d inactive) -> Priority 2
      {
        id: 'mem-vip-2',
        first_name: 'Marcus',
        last_name: 'Cole',
        membership_status: 'active',
        total_hours_played: 45,
        last_visit: daysAgo(18),
      },
      // Eligible Lapsed Regular #1 (30 hrs, 35d inactive) -> Priority 3
      {
        id: 'mem-lap-1',
        first_name: 'Dana',
        last_name: 'Kerr',
        membership_status: 'active',
        total_hours_played: 30,
        last_visit: daysAgo(35),
      },
      // Eligible Lapsed Regular #2 (12 hrs, 42d inactive) -> Priority 4 (capped out by $75 budget)
      {
        id: 'mem-lap-2',
        first_name: 'Sam',
        last_name: 'Reed',
        membership_status: 'active',
        total_hours_played: 12,
        last_visit: daysAgo(42),
      },
      // Not eligible: active recently (5d)
      {
        id: 'mem-recent',
        first_name: 'Recent',
        last_name: 'Player',
        membership_status: 'active',
        total_hours_played: 100,
        last_visit: daysAgo(5),
      },
      // Not eligible: inactive 18d but below vipMinHours & below lapsedDaysMin
      {
        id: 'mem-casual',
        first_name: 'Casual',
        last_name: 'Guest',
        membership_status: 'active',
        total_hours_played: 8,
        last_visit: daysAgo(18),
      },
      // Excluded members (opted out, banned, self-excluded, do-not-contact note)
      {
        id: 'mem-optout',
        first_name: 'Opted',
        last_name: 'Out',
        opted_out: true,
        total_hours_played: 120,
        last_visit: daysAgo(40),
      },
      {
        id: 'mem-banned',
        first_name: 'Banned',
        last_name: 'Player',
        membership_status: 'banned',
        total_hours_played: 90,
        last_visit: daysAgo(40),
      },
      {
        id: 'mem-selfex',
        first_name: 'Self',
        last_name: 'Excluded',
        is_self_excluded: true,
        total_hours_played: 95,
        last_visit: daysAgo(40),
      },
      {
        id: 'mem-dnc',
        first_name: 'Do Not',
        last_name: 'Contact',
        membership_status: 'active',
        notes: 'Do Not Contact per player request',
        total_hours_played: 75,
        last_visit: daysAgo(40),
      },
    ];

    const campaign = buildWinBackCampaign({
      members,
      inactiveDaysMin: 14,
      lapsedDaysMin: 30,
      vipMinHours: 20,
      compOfferUsd: 25,
      maxBudgetUsd: 75,
      nowMs,
    });
    assertAllNumbersFinite(campaign, 'winBackCampaign');

    expect(campaign.total_eligible).toBe(4);
    expect(campaign.total_targeted).toBe(3);
    expect(campaign.budget_capped).toBe(true);
    expect(campaign.estimated_budget_usd).toBe(75);
    expect(campaign.at_risk_vip_count).toBe(2);
    expect(campaign.lapsed_regular_count).toBe(1);
    expect(campaign.recipients.map((r) => r.member_id)).toEqual([
      'mem-vip-1',
      'mem-vip-2',
      'mem-lap-1',
    ]);
    expect(campaign.recipients[0].segment).toBe('at_risk_vips');
    expect(campaign.recipients[2].segment).toBe('lapsed_regulars');
    expect(campaign.message_template).toContain('$25');

    // Sensitive PII must be stripped from every recipient projection
    for (const recipient of campaign.recipients) {
      expect(Object.keys(recipient).sort()).toEqual([
        'days_inactive',
        'display_name',
        'lifetime_hours',
        'member_id',
        'offer_usd',
        'segment',
      ]);
      expect(recipient.email).toBeUndefined();
      expect(recipient.phone).toBeUndefined();
    }
  });

  it('enforces security & venue-timezone contract on room-economics API and lazy wiring in analytics, churn-prediction & promotions', () => {
    const apiSrc = read('pages/api/analytics/room-economics.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('guardWriteStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toMatch(/fetchVenue(?:TimeZone|BusinessContext)/);
    expect(apiSrc).toContain('businessDateKey');
    expect(apiSrc).toContain('businessDayStartISO');
    expect(apiSrc).toContain('commander_audit_logs');
    expect(apiSrc).toContain('queue_win_back_campaign');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    const panelSrc = read('src/components/commander/analytics/RoomEconomicsWinBackPanel.jsx');
    expect(panelSrc).toContain('/api/commander/analytics/room-economics');
    expect(panelSrc).toContain('Live Room Economics');
    expect(panelSrc).toContain('VIP Win-Back Engine');
    expect(panelSrc).toContain('Queue VIP Win-Back Campaign');

    for (const pagePath of [
      'pages/commander/analytics.js',
      'pages/commander/churn-prediction.js',
      'pages/commander/promotions.js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load RoomEconomicsWinBackPanel with ssr: false`).toMatch(
        /const\s+RoomEconomicsWinBackPanel\s*=\s*dynamic\([\s\S]{0,200}RoomEconomicsWinBackPanel[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import RoomEconomicsWinBackPanel`).not.toMatch(
        /^import\s+RoomEconomicsWinBackPanel\b/m
      );
      expect(src, `${pagePath} must render <RoomEconomicsWinBackPanel`).toContain('<RoomEconomicsWinBackPanel');
    }
  });
});

// ============================================================================
// Wave P.5 — Global #SMARTERDESIGN Palette, Zero-Emoji, Zero-Dialog,
// Desk-Customization, Timezone & 0/0/0 API Hygiene Laws
// ============================================================================
describe('Wave P.5 — Global Hygiene Across All Wave P Files & Repository API Routes', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' +
      [
        'F59E0B',
        'F97316',
        'A855F7',
        'D97706',
        'EAB308',
        '1877F2',
        'B0B3B8',
        '3A3B3C',
        '242526',
        '18191A',
        '8B5CF6',
        'EC4899',
        '6366F1',
        'FBBF24',
        'FFD700',
        'D4AF37',
        '00FF00',
      ].join('|') +
      ')\\b',
    'gi'
  );
  const NEW_FILE_EXTRA_PROHIBITED_HEX = new RegExp(
    '#(?:' + ['22C55E', '3B82F6', '10B981'].join('|') + ')\\b',
    'gi'
  );
  const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;
  const BARE_UTC_BOUND_RE = /T00:00:00|T23:59:59|toISOString\(\)\.split\(\s*['"]T['"]\s*\)\[0\]/g;

  it('all Wave P files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of WAVE_P_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    for (const file of WAVE_P_NEW_FILES) {
      const m = read(file).match(NEW_FILE_EXTRA_PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all Wave P files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of WAVE_P_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${[...new Set(em)].join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });

  it('Wave P non-API UI files contain ZERO desk_customization references and Wave P API routes contain ZERO bare UTC date bounds', () => {
    const deskHits = [];
    for (const file of WAVE_P_UI_FILES) {
      if (read(file).includes('desk_customization')) {
        deskHits.push(file);
      }
    }
    expect(deskHits).toEqual([]);

    const utcHits = [];
    for (const file of WAVE_P_API_FILES) {
      const m = read(file).match(BARE_UTC_BOUND_RE);
      if (m) utcHits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(utcHits).toEqual([]);
  });

  it('live scanAllApiHygiene() stays locked at 0/0/0 across ALL pages/api/** routes including Wave P', () => {
    const { byFile, totals } = scanAllApiHygiene(ROOT);
    expect(totals).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });
    expect(
      Object.keys(byFile),
      `Unexpected API hygiene findings:\n${JSON.stringify(byFile, null, 2)}`
    ).toEqual([]);
  });
});
