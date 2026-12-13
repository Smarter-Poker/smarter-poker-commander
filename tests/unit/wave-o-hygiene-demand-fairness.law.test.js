/**
 * Wave O — Zero-Debt API Hygiene Ratchet, Smart Table-Starter Demand Advisor,
 * Dashboard Bundle Diet & Dealer Fairness Optimizer Law Suite (2026-12-02)
 *
 * Verifies every Wave O deliverable and pins permanent zero-regression laws:
 *  1. Wave O.1 (Zero-Debt API Hygiene Ratchet):
 *     - `scripts/ci/api-hygiene-ratchet.json` locked at
 *       `totalsMax: { missing_no_store: 0, raw_error_leak: 0, soft_200_failure: 0 }`
 *       and `baselineByFile: {}`
 *     - Live `scanAllApiHygiene()` reports 0 findings across ALL `pages/api/**` routes
 *  2. Wave O.2 (`tableDemandEngine.js`, Demand Advisor & Dashboard Bundle Diet):
 *     - `estimateWaitTimeMinutes` (0 waiting, 1 vs 4 tables, bounds [3, 240], zero NaN)
 *     - `analyzeRoomDemand` (`launch_new_table`, `open_must_move_feeder`,
 *       `consolidate_short_handed`, `call_waitlist_burst`, idle table matching,
 *       no-idle-table fallback, stakes normalization, empty room safety)
 *     - Security contract (`guardStaff`, `denyCrossVenue`, `applyRateLimit`,
 *       `reportApiError`, `Cache-Control: private, no-store`) on
 *       `pages/api/tables/demand-advisor.js`
 *     - Lazy `next/dynamic(..., { ssr: false })` wiring of `TableDemandAdvisorPanel`
 *       in `floor.js`, `tables.js`, and `waitlist/desk.js`, plus lazy
 *       `DashboardUpgradeModal` extraction in `dashboard.js`
 *  3. Wave O.3 (`dealerFairness.js` & Dealer Fairness Optimizer):
 *     - `classifyTableTier` (`tournament`, `premium`, `standard`)
 *     - `computeDealerFairnessMetrics` (break overdue by consecutive downs & minutes,
 *       break reset, premium/down skew alerts, balanced room score > 85, zero NaN)
 *     - `computeOptimalDealerPush` (pulls overdue dealer off table for mandatory break,
 *       assigns under-allocated dealer to premium table, avoids repeating last table,
 *       unassigned table reporting, projected fairness score)
 *     - Security & venue-timezone contract on `pages/api/dealers/fairness.js`, plus
 *       lazy `next/dynamic(..., { ssr: false })` wiring of `DealerFairnessOptimizerPanel`
 *       in `dealer-rotation.js` and `dealers.js`
 *  4. Wave O.4 (Global Hygiene):
 *     - Zero prohibited #SMARTERDESIGN hex colors, zero emojis, zero native
 *       `alert()`/`confirm()`/`prompt()`, zero unauthorized `desk_customization` in
 *       non-API Wave O UI files, and zero bare UTC date bounds in Wave O API routes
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
  DEFAULT_DEMAND_THRESHOLDS,
  estimateWaitTimeMinutes,
  analyzeRoomDemand,
} from '../../src/lib/commander/tableDemandEngine.js';
import {
  DEFAULT_BREAK_POLICY,
  classifyTableTier,
  computeDealerFairnessMetrics,
  computeOptimalDealerPush,
} from '../../src/lib/commander/dealerFairness.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_O_API_FILES = [
  'pages/api/tables/demand-advisor.js',
  'pages/api/dealers/fairness.js',
];

const WAVE_O_NEW_UI_FILES = [
  'src/components/commander/floor/TableDemandAdvisorPanel.jsx',
  'src/components/commander/dashboard/DashboardUpgradeModal.jsx',
  'src/components/commander/dealers/DealerFairnessOptimizerPanel.jsx',
];

const WAVE_O_MODIFIED_UI_PAGES = [
  'pages/commander/floor.js',
  'pages/commander/tables.js',
  'pages/commander/waitlist/desk.js',
  'pages/commander/dashboard.js',
  'pages/commander/dealer-rotation.js',
  'pages/commander/dealers.js',
];

const WAVE_O_LIB_FILES = [
  'src/lib/commander/tableDemandEngine.js',
  'src/lib/commander/dealerFairness.js',
];

const WAVE_O_UI_FILES = [
  ...WAVE_O_NEW_UI_FILES,
  ...WAVE_O_MODIFIED_UI_PAGES,
];

const WAVE_O_FILES = [
  ...WAVE_O_API_FILES,
  ...WAVE_O_UI_FILES,
  ...WAVE_O_LIB_FILES,
];

// `pages/commander/waitlist/desk.js` is the approved SdSwatchPicker desk theme editor
// pinned by `tests/unit/sdColorPickers.law.test.js`. No other Wave O UI file may mention it.
const APPROVED_DESK_CUSTOMIZATION_UI = new Set([
  'pages/commander/waitlist/desk.js',
]);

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

describe('Wave O.1 — Zero-Debt API Hygiene Ratchet (0/0/0 Locked)', () => {
  it('locks scripts/ci/api-hygiene-ratchet.json at 0/0/0 totalsMax and empty baselineByFile', () => {
    const ratchetPath = join(ROOT, 'scripts', 'ci', 'api-hygiene-ratchet.json');
    expect(existsSync(ratchetPath)).toBe(true);

    const ratchet = JSON.parse(readFileSync(ratchetPath, 'utf8'));
    expect(ratchet.totalsMax).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });
    expect(ratchet.baselineByFile).toEqual({});
    expect(Object.keys(ratchet.baselineByFile)).toHaveLength(0);
    expect(Array.isArray(ratchet.zeroTolerancePaths)).toBe(true);
    expect(ratchet.zeroTolerancePaths.length).toBeGreaterThanOrEqual(5);
  });

  it('live scanAllApiHygiene() finds ZERO violations across ALL pages/api/** routes', () => {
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

describe('Wave O.2 — Smart Table-Starter Demand Advisor & Dashboard Bundle Diet', () => {
  it('estimateWaitTimeMinutes handles 0 waiting, 1 vs 4 tables, caps, and malformed inputs with zero NaN', () => {
    expect(estimateWaitTimeMinutes()).toBe(0);
    expect(estimateWaitTimeMinutes({ waitlistCount: 0, runningTables: 2 })).toBe(0);
    expect(estimateWaitTimeMinutes({ waitlistCount: -5, runningTables: 2 })).toBe(0);
    expect(estimateWaitTimeMinutes({ waitlistCount: Number.NaN, runningTables: 2 })).toBe(0);

    const oneTableWait = estimateWaitTimeMinutes({
      waitlistCount: 6,
      runningTables: 1,
      avgMinutesPerSeatTurn: 18,
    });
    const fourTableWait = estimateWaitTimeMinutes({
      waitlistCount: 6,
      runningTables: 4,
      avgMinutesPerSeatTurn: 18,
    });
    expect(oneTableWait).toBeGreaterThan(fourTableWait);
    expect(oneTableWait).toBe(54);
    expect(fourTableWait).toBe(14);

    // Lower cap (3 min) & upper cap (240 min)
    const minimalWait = estimateWaitTimeMinutes({ waitlistCount: 1, runningTables: 20 });
    expect(minimalWait).toBe(3);

    const extremeWait = estimateWaitTimeMinutes({ waitlistCount: 200, runningTables: 0 });
    expect(extremeWait).toBe(240);

    // Malformed runningTables / avgMinutesPerSeatTurn stay finite
    for (const sample of [
      { waitlistCount: 4, runningTables: Number.NaN, avgMinutesPerSeatTurn: -10 },
      { waitlistCount: 4, runningTables: Number.POSITIVE_INFINITY, avgMinutesPerSeatTurn: Number.NaN },
      { waitlistCount: '5', runningTables: null, avgMinutesPerSeatTurn: undefined },
    ]) {
      const minutes = estimateWaitTimeMinutes(sample);
      expect(Number.isFinite(minutes)).toBe(true);
      expect(minutes).toBeGreaterThanOrEqual(3);
      expect(minutes).toBeLessThanOrEqual(240);
    }
  });

  it('analyzeRoomDemand emits launch_new_table, open_must_move_feeder, consolidate_short_handed, and call_waitlist_burst with idle table matching', () => {
    expect(DEFAULT_DEMAND_THRESHOLDS.newTableWaitlistMin).toBeGreaterThanOrEqual(6);

    const games = [
      // $1/$3 NLH: 1 full table (9/9) + 8 waiting -> triggers launch_new_table AND open_must_move_feeder
      { id: 'g-13', table_id: 't-1', game_type: 'nlh', stakes: '1/3', status: 'running', current_players: 9, max_players: 9 },
      // $2/$5 NLH: 2 short-handed tables (3 + 4 = 7 <= 9) + 2 waiting -> triggers consolidate_short_handed AND call_waitlist_burst
      { id: 'g-25-a', table_id: 't-2', game_type: 'NLH', stakes: '$2/$5', status: 'running', current_players: 3, max_players: 9 },
      { id: 'g-25-b', table_id: 't-3', game_type: 'NLH', stakes: '$2/$5', status: 'running', current_players: 4, max_players: 9 },
      // Inactive game should be ignored
      { id: 'g-closed', table_id: 't-9', game_type: 'PLO', stakes: '$5/$10', status: 'closed', current_players: 9, max_players: 9 },
    ];

    const waitlist = [
      // 8 active waitlist entries for $1/$3 (mix of "$1/$3" and "1/3" to verify normalization)
      ...Array.from({ length: 8 }, (_, idx) => ({
        id: `wl-13-${idx}`,
        game_type: 'NLH',
        stakes: idx % 2 === 0 ? '$1/$3' : '1/3',
        status: idx === 0 ? 'called' : 'waiting',
      })),
      // Ignored seated entry
      { id: 'wl-13-seated', game_type: 'NLH', stakes: '$1/$3', status: 'seated' },
      // 2 waiting for $2/$5 (open seats = 11 -> triggers call_waitlist_burst)
      { id: 'wl-25-1', game_type: 'NLH', stakes: '$2/$5', status: 'waiting' },
      { id: 'wl-25-2', game_type: 'NLH', stakes: '$2/$5', status: 'waiting' },
    ];

    const tables = [
      { id: 't-1', table_number: 1, status: 'in_use', max_seats: 9, mode: 'cash' },
      { id: 't-2', table_number: 2, status: 'in_use', max_seats: 9, mode: 'cash' },
      { id: 't-3', table_number: 3, status: 'in_use', max_seats: 9, mode: 'cash' },
      // Should NOT be chosen as idle cash tables
      { id: 't-4', table_number: 4, status: 'available', max_seats: 9, mode: 'tournament', tournament_id: 'tour-1' },
      { id: 't-5', table_number: 5, status: 'maintenance', max_seats: 9, mode: 'cash' },
      // Lowest numbered idle cash table -> should be picked first (table 6, then table 8)
      { id: 't-8', table_number: 8, status: 'available', max_seats: 9, mode: 'cash', current_game_id: null },
      { id: 't-6', table_number: 6, status: 'available', max_seats: 9, mode: 'cash', current_game_id: null },
    ];

    const result = analyzeRoomDemand({ games, waitlist, tables });
    assertAllNumbersFinite(result, 'roomDemand');

    expect(result.summary.active_tables).toBe(3);
    expect(result.summary.idle_tables).toBe(2);
    expect(result.summary.total_seated).toBe(16);
    expect(result.summary.total_waiting).toBe(10);
    expect(result.summary.high_priority_count).toBe(1);

    // Stakes normalized cleanly into 2 groups ($1/$3 preferred over 1/3)
    expect(result.demand_by_game).toHaveLength(2);
    const nlh13 = result.demand_by_game.find((g) => g.key === 'NLH|1/3');
    expect(nlh13).toBeTruthy();
    expect(nlh13.stakes).toBe('$1/$3');
    expect(nlh13.waitlist_count).toBe(8);
    expect(nlh13.occupancy_pct).toBe(100);

    const launch = result.recommendations.find((r) => r.type === 'launch_new_table');
    expect(launch).toBeTruthy();
    expect(launch.priority).toBe('high');
    expect(launch.recommended_table_number).toBe(6);
    expect(launch.has_idle_table).toBe(true);
    expect(launch.estimated_fill_minutes).toBeGreaterThanOrEqual(2);

    const feeder = result.recommendations.find((r) => r.type === 'open_must_move_feeder');
    expect(feeder).toBeTruthy();
    expect(feeder.priority).toBe('medium');
    expect(feeder.parent_game_id).toBe('g-13');
    expect(feeder.recommended_table_number).toBe(8);

    const consolidate = result.recommendations.find((r) => r.type === 'consolidate_short_handed');
    expect(consolidate).toBeTruthy();
    expect(consolidate.priority).toBe('medium');
    expect(consolidate.source_table_numbers).toEqual([2, 3]);
    expect(consolidate.combined_seated).toBe(7);

    const burst = result.recommendations.find((r) => r.type === 'call_waitlist_burst');
    expect(burst).toBeTruthy();
    expect(burst.priority).toBe('low');
    expect(burst.seats_to_fill).toBe(2);

    // High-priority actions are ordered first
    expect(result.recommendations[0].priority).toBe('high');
  });

  it('analyzeRoomDemand handles zero idle tables and empty/malformed room inputs safely', () => {
    const noIdle = analyzeRoomDemand({
      games: [],
      waitlist: Array.from({ length: 7 }, (_, i) => ({
        id: `w-${i}`,
        game_type: 'PLO',
        stakes: '$1/$2',
        status: 'waiting',
      })),
      tables: [{ id: 't-busy', table_number: 1, status: 'in_use', mode: 'cash' }],
    });
    const launch = noIdle.recommendations.find((r) => r.type === 'launch_new_table');
    expect(launch).toBeTruthy();
    expect(launch.has_idle_table).toBe(false);
    expect(launch.recommended_table_number).toBeNull();
    expect(launch.action_label).toBe('No Idle Table Available');
    assertAllNumbersFinite(noIdle, 'noIdle');

    const empty = analyzeRoomDemand();
    expect(empty.summary).toEqual({
      active_tables: 0,
      idle_tables: 0,
      total_seated: 0,
      total_waiting: 0,
      overall_occupancy_pct: 0,
      recommendation_count: 0,
      high_priority_count: 0,
    });
    expect(empty.demand_by_game).toEqual([]);
    expect(empty.recommendations).toEqual([]);
    assertAllNumbersFinite(empty, 'emptyRoom');
  });

  it('enforces full security & hygiene contract on pages/api/tables/demand-advisor.js and lazy wiring in UI pages', () => {
    const apiSrc = read('pages/api/tables/demand-advisor.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    // Lazy next/dynamic({ ssr: false }) wiring of TableDemandAdvisorPanel in tables & waitlist/desk (Floor Map simplified)
    for (const pagePath of [
      'pages/commander/tables.js',
      'pages/commander/waitlist/desk.js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load TableDemandAdvisorPanel with ssr: false`).toMatch(
        /const\s+TableDemandAdvisorPanel\s*=\s*dynamic\([\s\S]{0,180}TableDemandAdvisorPanel[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import TableDemandAdvisorPanel`).not.toMatch(
        /^import\s+TableDemandAdvisorPanel\b/m
      );
      expect(src, `${pagePath} must render <TableDemandAdvisorPanel`).toContain('<TableDemandAdvisorPanel');
    }

    // Dashboard Bundle Diet: DashboardUpgradeModal lazily loaded via next/dynamic({ ssr: false })
    const dashSrc = read('pages/commander/dashboard.js');
    expect(dashSrc).toContain("from 'next/dynamic'");
    expect(dashSrc).toMatch(
      /const\s+DashboardUpgradeModal\s*=\s*dynamic\([\s\S]{0,180}DashboardUpgradeModal[\s\S]{0,80}ssr:\s*false/
    );
    expect(dashSrc).not.toMatch(/^import\s+DashboardUpgradeModal\b/m);
    expect(dashSrc).toContain('<DashboardUpgradeModal');

    const modalSrc = read('src/components/commander/dashboard/DashboardUpgradeModal.jsx');
    expect(modalSrc).toContain('Upgrade Required');
    expect(modalSrc).toContain('Maybe Later');
    expect(modalSrc).toContain('View Plans');
    expect(modalSrc).toContain("e.key === 'Escape'");
  });
});

describe('Wave O.3 — Dealer Push-Schedule & Down-Time Fairness Optimizer', () => {
  it('classifyTableTier classifies tournament, premium, and standard tables deterministically', () => {
    expect(classifyTableTier({ tournament_id: 'tour-99', stakes: '$5/$10' })).toBe('tournament');
    expect(classifyTableTier({ mode: 'tournament', game_type: 'NLH' })).toBe('tournament');
    expect(classifyTableTier({ table_purpose: 'tournament' })).toBe('tournament');
    expect(classifyTableTier({ game_type: 'MTT' })).toBe('tournament');

    expect(classifyTableTier({ is_premium: true, stakes: '$1/$2' })).toBe('premium');
    expect(classifyTableTier({ game_type: 'PLO', stakes: '$1/$2' })).toBe('premium');
    expect(classifyTableTier({ game_type: 'Big O', stakes: '$1/$3' })).toBe('premium');
    expect(classifyTableTier({ game_type: 'Mixed' })).toBe('premium');
    expect(classifyTableTier({ game_type: 'NLH', stakes: '$2/$5' })).toBe('premium');
    expect(classifyTableTier({ game_type: 'NLH', stakes: '$5/$10' })).toBe('premium');

    expect(classifyTableTier({ game_type: 'NLH', stakes: '$1/$2' })).toBe('standard');
    expect(classifyTableTier({ game_type: 'NLH', stakes: '$1/$3' })).toBe('standard');
    expect(classifyTableTier({})).toBe('standard');
  });

  it('computeDealerFairnessMetrics detects overdue breaks (downs & minutes), premium skew alerts, and balanced rooms (> 85)', () => {
    expect(DEFAULT_BREAK_POLICY.maxConsecutiveDowns).toBe(3);
    expect(DEFAULT_BREAK_POLICY.maxMinutesWithoutBreak).toBe(90);

    const nowMs = Date.parse('2026-12-02T20:00:00.000Z');
    const minAgo = (m) => new Date(nowMs - m * 60000).toISOString();

    const tables = [
      { id: 't-prem', table_number: 1, game_type: 'PLO', stakes: '$2/$5', status: 'in_use' },
      { id: 't-std', table_number: 2, game_type: 'NLH', stakes: '$1/$3', status: 'in_use' },
    ];

    // 1. Balanced room -> score > 85, zero alerts
    const balancedDealers = [
      { id: 'd-1', name: 'Alice Dealer', current_status: 'dealing', is_active: true },
      { id: 'd-2', name: 'Bob Dealer', current_status: 'dealing', is_active: true },
    ];
    const balancedRotations = [
      { dealer_id: 'd-1', table_id: 't-prem', table_number: 1, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-1', table_id: 't-std', table_number: 2, started_at: minAgo(30), ended_at: null },
      { dealer_id: 'd-2', table_id: 't-std', table_number: 2, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-2', table_id: 't-prem', table_number: 1, started_at: minAgo(30), ended_at: null },
    ];

    const balanced = computeDealerFairnessMetrics({
      dealers: balancedDealers,
      rotations: balancedRotations,
      tables,
      nowMs,
    });
    expect(balanced.fairness_score).toBeGreaterThan(85);
    expect(balanced.overdue_break_count).toBe(0);
    expect(balanced.imbalance_alerts).toEqual([]);
    assertAllNumbersFinite(balanced, 'balancedFairness');

    // 2. Unbalanced room:
    //    - d-1 has 3 consecutive downs (all premium -> break overdue by consecutive downs AND premium skew)
    //    - d-2 has 2 downs spanning 95 minutes without break -> break overdue by minutes
    //    - d-3 is available with 0 downs
    const skewedDealers = [
      { id: 'd-1', name: 'Alice Dealer', current_status: 'dealing', is_active: true },
      { id: 'd-2', name: 'Bob Dealer', current_status: 'dealing', is_active: true },
      { id: 'd-3', name: 'Cara Dealer', current_status: 'available', is_active: true },
    ];
    const skewedRotations = [
      { dealer_id: 'd-1', table_id: 't-prem', table_number: 1, started_at: minAgo(90), ended_at: minAgo(60) },
      { dealer_id: 'd-1', table_id: 't-prem', table_number: 1, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-1', table_id: 't-prem', table_number: 1, started_at: minAgo(30), ended_at: null },
      { dealer_id: 'd-2', table_id: 't-std', table_number: 2, started_at: minAgo(95), ended_at: minAgo(45) },
      { dealer_id: 'd-2', table_id: 't-std', table_number: 2, started_at: minAgo(45), ended_at: null },
    ];

    const skewed = computeDealerFairnessMetrics({
      dealers: skewedDealers,
      rotations: skewedRotations,
      tables,
      nowMs,
    });
    assertAllNumbersFinite(skewed, 'skewedFairness');

    const alice = skewed.dealer_metrics.find((m) => m.dealer_id === 'd-1');
    const bob = skewed.dealer_metrics.find((m) => m.dealer_id === 'd-2');
    expect(alice.consecutive_downs).toBe(3);
    expect(alice.break_overdue).toBe(true);
    expect(bob.consecutive_downs).toBe(2);
    expect(bob.minutes_since_break).toBeGreaterThanOrEqual(90);
    expect(bob.break_overdue).toBe(true);
    expect(skewed.overdue_break_count).toBe(2);
    expect(skewed.fairness_score).toBeLessThan(80);
    expect(skewed.imbalance_alerts.some((a) => a.type === 'break_overdue')).toBe(true);
    expect(skewed.imbalance_alerts.some((a) => a.type === 'premium_skew')).toBe(true);
  });

  it('computeOptimalDealerPush pulls overdue dealers for mandatory break, gives under-allocated dealer premium table, and avoids repeating last table', () => {
    const nowMs = Date.parse('2026-12-02T20:00:00.000Z');
    const minAgo = (m) => new Date(nowMs - m * 60000).toISOString();

    const activeTables = [
      { id: 't-prem', table_number: 1, game_type: 'PLO', stakes: '$5/$10', status: 'in_use' },
      { id: 't-std-2', table_number: 2, game_type: 'NLH', stakes: '$1/$3', status: 'in_use' },
      { id: 't-std-3', table_number: 3, game_type: 'NLH', stakes: '$1/$3', status: 'in_use' },
    ];

    const dealers = [
      // d-overdue: 3 consecutive downs -> MUST be pulled to breaks_required
      { id: 'd-overdue', name: 'Overdue Dealer', current_status: 'dealing', is_active: true },
      // d-under: 0 premium downs, 1 total down (last at table 2) -> MUST get premium table 1
      { id: 'd-under', name: 'Under Allocated', current_status: 'available', is_active: true },
      // d-last2: 1 premium, 2 total downs, last at table 2 -> MUST get table 3 (avoid repeating table 2)
      { id: 'd-last2', name: 'Repeat Guard A', current_status: 'dealing', is_active: true },
      // d-last3: 1 premium, 2 total downs, last at table 3 -> MUST get table 2 (avoid repeating table 3)
      { id: 'd-last3', name: 'Repeat Guard B', current_status: 'dealing', is_active: true },
    ];

    const rotations = [
      // Overdue dealer: 3 consecutive downs
      { dealer_id: 'd-overdue', table_id: 't-prem', table_number: 1, started_at: minAgo(90), ended_at: minAgo(60) },
      { dealer_id: 'd-overdue', table_id: 't-std-2', table_number: 2, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-overdue', table_id: 't-std-3', table_number: 3, started_at: minAgo(30), ended_at: null },
      // Under-allocated dealer: 1 standard down at table 2 (0 premium)
      { dealer_id: 'd-under', table_id: 't-std-2', table_number: 2, started_at: minAgo(70), ended_at: minAgo(40), break_after: true },
      // Repeat Guard A: 1 premium + 1 standard (ended at table 2)
      { dealer_id: 'd-last2', table_id: 't-prem', table_number: 1, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-last2', table_id: 't-std-2', table_number: 2, started_at: minAgo(30), ended_at: null },
      // Repeat Guard B: 1 premium + 1 standard (ended at table 3)
      { dealer_id: 'd-last3', table_id: 't-prem', table_number: 1, started_at: minAgo(60), ended_at: minAgo(30) },
      { dealer_id: 'd-last3', table_id: 't-std-3', table_number: 3, started_at: minAgo(30), ended_at: null },
    ];

    const plan = computeOptimalDealerPush({
      dealers,
      activeTables,
      rotations,
      nowMs,
    });
    assertAllNumbersFinite(plan, 'optimalPush');

    // Overdue dealer pulled off floor into breaks_required
    expect(plan.breaks_required.map((b) => b.dealer_id)).toEqual(['d-overdue']);
    expect(plan.assignments.some((a) => a.dealer_id === 'd-overdue')).toBe(false);

    // Under-allocated dealer receives the premium table
    const premAssign = plan.assignments.find((a) => a.table_number === 1);
    expect(premAssign).toBeTruthy();
    expect(premAssign.table_tier).toBe('premium');
    expect(premAssign.dealer_id).toBe('d-under');

    // Repeat-table avoidance: d-last2 avoids table 2 (gets 3), d-last3 avoids table 3 (gets 2)
    const table2Assign = plan.assignments.find((a) => a.table_number === 2);
    const table3Assign = plan.assignments.find((a) => a.table_number === 3);
    expect(table2Assign.dealer_id).toBe('d-last3');
    expect(table3Assign.dealer_id).toBe('d-last2');

    expect(plan.unassigned_tables).toEqual([]);
    expect(plan.projected_fairness_score).toBeGreaterThanOrEqual(plan.current_fairness_score);
  });

  it('enforces security, venue-timezone & audit contract on pages/api/dealers/fairness.js and lazy wiring in dealer pages', () => {
    const apiSrc = read('pages/api/dealers/fairness.js');
    expect(apiSrc).toContain('guardStaff');
    expect(apiSrc).toContain('denyCrossVenue');
    expect(apiSrc).toContain('applyRateLimit');
    expect(apiSrc).toContain('reportApiError');
    expect(apiSrc).toContain('fetchVenueBusinessContext');
    expect(apiSrc).toContain('businessDateKey');
    expect(apiSrc).toContain('businessDayStartISO');
    expect(apiSrc).toContain('commander_audit_logs');
    expect(apiSrc).toContain('preview_push');
    expect(apiSrc).toContain('apply_push');
    expect(apiSrc).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    // Lazy next/dynamic({ ssr: false }) wiring of DealerFairnessOptimizerPanel in dealers.js (dealer-rotation simplified)
    for (const pagePath of [
      'pages/commander/dealers.js',
    ]) {
      const src = read(pagePath);
      expect(src, `${pagePath} must use next/dynamic`).toContain("from 'next/dynamic'");
      expect(src, `${pagePath} must lazily load DealerFairnessOptimizerPanel with ssr: false`).toMatch(
        /const\s+DealerFairnessOptimizerPanel\s*=\s*dynamic\([\s\S]{0,180}DealerFairnessOptimizerPanel[\s\S]{0,80}ssr:\s*false/
      );
      expect(src, `${pagePath} must not eagerly import DealerFairnessOptimizerPanel`).not.toMatch(
        /^import\s+DealerFairnessOptimizerPanel\b/m
      );
      expect(src, `${pagePath} must render <DealerFairnessOptimizerPanel`).toContain('<DealerFairnessOptimizerPanel');
    }
  });
});

describe('Wave O.4 — Global #SMARTERDESIGN Palette, Zero-Emoji, Zero-Native-Dialog, Desk-Customization & Timezone Hygiene', () => {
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
  const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;
  const BARE_UTC_BOUND_RE = /T00:00:00|T23:59:59|toISOString\(\)\.split\(\s*['"]T['"]\s*\)\[0\]/g;

  it('all Wave O files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of WAVE_O_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all Wave O files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of WAVE_O_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${[...new Set(em)].join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });

  it('Wave O non-API UI files contain ZERO unauthorized desk_customization references and Wave O API routes contain ZERO bare UTC date bounds', () => {
    const deskHits = [];
    for (const file of WAVE_O_UI_FILES) {
      if (APPROVED_DESK_CUSTOMIZATION_UI.has(file)) continue;
      if (read(file).includes('desk_customization')) {
        deskHits.push(file);
      }
    }
    expect(deskHits).toEqual([]);

    const utcHits = [];
    for (const file of WAVE_O_API_FILES) {
      const m = read(file).match(BARE_UTC_BOUND_RE);
      if (m) utcHits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(utcHits).toEqual([]);
  });
});
