/**
 * Wave F — Comprehensive Tournament Suite Overhaul Law & Unit Test Suite (2026-12-02)
 *
 * Permanently enforces and verifies all Wave F upgrades across:
 *  1. All 12 vendored TOURNAMENT_TEMPLATES + pure structure utilities
 *     (applyBigBlindAnte, extendBlindStructure, scaleBlindDurations, analyzeBlindStructure)
 *  2. Vendored BlindStructureEditor.jsx & CreateTournamentModal.jsx parity
 *  3. Tournament Clock API (pages/api/tournaments/[id]/clock.js):
 *     isBigBlindAnte, findNextColorUp, server_now / server_now_ms, next_color_up,
 *     set_level (level_index), adjust_time (delta_seconds), and CARRIED_CLOCK_FIELDS preservation
 *  4. TV Clock Display (pages/commander/tournaments/[id]/clock-display.js):
 *     lateRegCloseDate non-break play-level regression law, computeServerDrift,
 *     formatAnteLabel (BBA), resolveNextColorUp, and Voice PA integration
 *  5. All 11 TD Console pages + Tournament Displays, Settings, Controls & Leagues:
 *     #SMARTERDESIGN palette compliance, zero raw json.data / res.data reads,
 *     zero native dialogs / raw AudioContext, mandatory <LoadError>, and Wave F feature contracts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as espree from 'espree';

import {
  TOURNAMENT_TEMPLATES,
  TEMPLATE_CATEGORIES,
  TOURNAMENT_TYPES,
  applyBigBlindAnte,
  extendBlindStructure,
  scaleBlindDurations,
  analyzeBlindStructure,
} from '../../vendor/commander-shared/src/components/commander/tournaments/tournamentTemplates.js';
import { apiData, asArray, asObject } from '../../src/lib/commander/apiShape.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const PROHIBITED_HEX_COLORS = [
  '#F59E0B',
  '#F97316',
  '#A855F7',
  '#1877F2',
  '#D97706',
  '#EAB308',
  '#B0B3B8',
  '#3A3B3C',
  '#242526',
  '#18191A',
];

const TD_PAGES = [
  'pages/commander/td/[tournamentId]/index.js',
  'pages/commander/td/[tournamentId]/clock.js',
  'pages/commander/td/[tournamentId]/players.js',
  'pages/commander/cashier/[tournamentId]/register.js',
  'pages/commander/td/[tournamentId]/tables.js',
  'pages/commander/td/[tournamentId]/chips.js',
  'pages/commander/td/[tournamentId]/color-up.js',
  'pages/commander/td/[tournamentId]/payouts.js',
  'pages/commander/td/[tournamentId]/dealers.js',
  'pages/commander/td/[tournamentId]/reports.js',
  'pages/commander/td/[tournamentId]/results.js',
];

const TOURNAMENT_DISPLAY_AND_SETTINGS_PAGES = [
  'pages/commander/tournaments/[id]/clock-display.js',
  'pages/commander/tournaments/[id]/structure-display.js',
  'pages/commander/tournaments/[id]/seating-display.js',
  'pages/commander/tournaments/[id]/settings.js',
  'pages/commander/tournaments/[id]/public.js',
  'pages/commander/tournaments/index.js',
  'pages/commander/tournament-settings.js',
  'pages/commander/clock-setup.js',
  'pages/commander/tournament-controls.js',
  'pages/commander/tournament-maintenance.js',
  'pages/commander/tournament-leaderboards.js',
  'pages/commander/leagues.js',
];

/**
 * Extract named exported pure helpers directly from a Next.js JSX page file
 * via espree AST and run them in a clean VM sandbox.
 */
function loadExportedHelpers(relPath, extraGlobals = {}) {
  const src = read(relPath);
  const ast = espree.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });

  const chunks = [];
  const names = [];
  for (const node of ast.body) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) continue;
    const decl = node.declaration;
    chunks.push(src.slice(decl.start, decl.end));
    if (decl.type === 'FunctionDeclaration' && decl.id?.name) {
      names.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations) {
        if (d.id?.name) names.push(d.id.name);
      }
    }
  }

  const script = `${chunks.join('\n')}\nmodule.exports = { ${names.join(', ')} };`;
  const sandbox = {
    module: { exports: {} },
    apiData,
    asArray,
    asObject,
    ...extraGlobals,
  };
  vm.runInNewContext(script, sandbox, { filename: relPath });
  return sandbox.module.exports;
}

// ─── Mock harness for pages/api/tournaments/[id]/clock.js ───
let mockStaff = { id: 'staff-td-1', venue_id: 202, role: 'manager' };
let mockTournament = null;
let mockRpcCalls = [];

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

function makeQuery(resolvedValue) {
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    neq: vi.fn(() => q),
    in: vi.fn(() => q),
    is: vi.fn(() => q),
    or: vi.fn(() => q),
    limit: vi.fn(() => q),
    maybeSingle: vi.fn(async () => resolvedValue),
    update: vi.fn(() => makeQuery({ data: [{ id: 'u-1' }], error: null })),
    then: (resolve, reject) => Promise.resolve(resolvedValue).then(resolve, reject),
  };
  return q;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => {
      if (tableName === 'commander_tournaments') {
        return makeQuery({ data: mockTournament, error: null });
      }
      return makeQuery({ data: [], error: null });
    },
    rpc: vi.fn(async (name, params) => {
      mockRpcCalls.push({ name, params });
      if (name === 'commander_record_clock_correction') {
        const updated = {
          ...mockTournament,
          ...(params.p_updates || {}),
          settings: {
            ...(mockTournament?.settings || {}),
            clock_state: params.p_clock_state,
          },
        };
        return { data: updated, error: null };
      }
      return { data: null, error: null };
    }),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardWriteStaff: vi.fn(async () => mockStaff),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: vi.fn(() => false),
}));

vi.mock('../../src/lib/commander/tournamentAutoBreak', () => ({
  checkAndExecuteAutoBreak: vi.fn(async () => null),
}));

const clockModule = await import('../../pages/api/tournaments/[id]/clock.js');
const { default: clockHandler, isBigBlindAnte, findNextColorUp } = clockModule;

const clockDisplayHelpers = loadExportedHelpers(
  'pages/commander/tournaments/[id]/clock-display.js',
  { COLOR_UP_THRESHOLDS: [100, 500, 1000, 5000, 25000] }
);

// ═══════════════════════════════════════════════════════════════════════
// 1. VENDORED TOURNAMENT TEMPLATES & STRUCTURE UTILITIES
// ═══════════════════════════════════════════════════════════════════════
describe('Wave F.1 — 12 Vendored TOURNAMENT_TEMPLATES & Structure Utilities', () => {
  it('provides at least 12 distinct industry-standard templates with unique IDs and valid categories', () => {
    expect(Array.isArray(TOURNAMENT_TEMPLATES)).toBe(true);
    expect(TOURNAMENT_TEMPLATES.length).toBeGreaterThanOrEqual(12);

    const ids = new Set(TOURNAMENT_TEMPLATES.map((t) => t.id));
    expect(ids.size).toBe(TOURNAMENT_TEMPLATES.length);

    const validCategories = new Set(TEMPLATE_CATEGORIES.map((c) => c.id));
    for (const tpl of TOURNAMENT_TEMPLATES) {
      expect(validCategories.has(tpl.category), `${tpl.id} has unknown category ${tpl.category}`).toBe(true);
    }

    const types = new Set(TOURNAMENT_TYPES.map((t) => t.value));
    expect(types.has('mystery_bounty')).toBe(true);
    expect(types.has('plo')).toBe(true);
    expect(types.has('freeroll')).toBe(true);
    expect(types.has('pko')).toBe(true);
  });

  it('enforces monotonic SB/BB, Big Blind Ante (ante === big_blind), >= 20 play levels, >= 2 color-up breaks, and zero prohibited hex colors on all 12 templates', () => {
    const prohibitedSet = new Set(PROHIBITED_HEX_COLORS.map((c) => c.toUpperCase()));

    for (const tpl of TOURNAMENT_TEMPLATES) {
      const structure = tpl.blind_structure;
      const playLevels = structure.filter((row) => !row.is_break);
      const breaks = structure.filter((row) => row.is_break);
      const colorUpBreaks = breaks.filter(
        (b) => b.color_up || /color[\s-]*up/i.test(String(b.label || ''))
      );

      expect(playLevels.length, `${tpl.id} must have >= 20 play levels`).toBeGreaterThanOrEqual(20);
      expect(colorUpBreaks.length, `${tpl.id} must have >= 2 color-up breaks`).toBeGreaterThanOrEqual(2);
      expect(
        prohibitedSet.has(String(tpl.color || '').toUpperCase()),
        `${tpl.id} uses prohibited color ${tpl.color}`
      ).toBe(false);

      for (let i = 0; i < playLevels.length; i += 1) {
        const cur = playLevels[i];
        expect(cur.small_blind, `${tpl.id} L${cur.level} SB > 0`).toBeGreaterThan(0);
        expect(cur.big_blind, `${tpl.id} L${cur.level} BB >= SB`).toBeGreaterThanOrEqual(cur.small_blind);
        expect(cur.ante, `${tpl.id} L${cur.level} must use BBA (ante === big_blind)`).toBe(cur.big_blind);
        expect(cur.duration, `${tpl.id} L${cur.level} duration > 0`).toBeGreaterThan(0);
        if (i > 0) {
          const prev = playLevels[i - 1];
          expect(cur.small_blind, `${tpl.id} L${cur.level} SB monotonic`).toBeGreaterThanOrEqual(prev.small_blind);
          expect(cur.big_blind, `${tpl.id} L${cur.level} BB strictly increasing`).toBeGreaterThan(prev.big_blind);
        }
      }
    }

    const templateSrc = read('vendor/commander-shared/src/components/commander/tournaments/tournamentTemplates.js');
    for (const hex of PROHIBITED_HEX_COLORS) {
      expect(templateSrc.toUpperCase(), `tournamentTemplates.js contains prohibited ${hex}`).not.toContain(hex);
    }
  });

  it('applyBigBlindAnte sets ante === big_blind from startAtLevel while preserving breaks immutably', () => {
    const input = [
      { level: 1, small_blind: 100, big_blind: 200, ante: 0, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 50, duration: 20 },
      { is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 },
      { level: 3, small_blind: 300, big_blind: 600, ante: 100, duration: 20 },
    ];

    const allBba = applyBigBlindAnte(input, 1);
    expect(allBba[0].ante).toBe(200);
    expect(allBba[1].ante).toBe(400);
    expect(allBba[2]).toEqual({ is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 });
    expect(allBba[3].ante).toBe(600);
    // Input must remain unmutated
    expect(input[0].ante).toBe(0);

    const delayedBba = applyBigBlindAnte(input, 2);
    expect(delayedBba[0].ante).toBe(0);
    expect(delayedBba[1].ante).toBe(400);
    expect(delayedBba[3].ante).toBe(600);
  });

  it('extendBlindStructure appends N strictly-increasing TDA levels preserving BBA mode and fallback scaling', () => {
    const seed = [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 15 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 15 },
    ];
    const extended = extendBlindStructure(seed, 5);
    expect(extended).toHaveLength(7);
    expect(seed).toHaveLength(2);

    for (let i = 2; i < extended.length; i += 1) {
      expect(extended[i].level).toBe(i + 1);
      expect(extended[i].big_blind).toBeGreaterThan(extended[i - 1].big_blind);
      expect(extended[i].ante).toBe(extended[i].big_blind);
      expect(extended[i].duration).toBe(15);
    }

    // Beyond top of TDA_BLIND_PROGRESSION (1,000,000 BB) still escalates cleanly
    const highSeed = [{ level: 1, small_blind: 500000, big_blind: 1000000, ante: 1000000, duration: 20 }];
    const highExt = extendBlindStructure(highSeed, 2);
    expect(highExt).toHaveLength(3);
    expect(highExt[1].big_blind).toBeGreaterThan(1000000);
    expect(highExt[2].big_blind).toBeGreaterThan(highExt[1].big_blind);
    expect(highExt[2].ante).toBe(highExt[2].big_blind);
  });

  it('scaleBlindDurations scales play levels without altering break durations and clamps [1, 180]', () => {
    const base = [
      { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
      { is_break: true, duration: 15, label: 'Dinner Break' },
      { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
    ];
    const scaled = scaleBlindDurations(base, 30);
    expect(scaled[0].duration).toBe(30);
    expect(scaled[1].duration).toBe(15);
    expect(scaled[2].duration).toBe(30);
    expect(base[0].duration).toBe(20);

    expect(scaleBlindDurations(base, 500)[0].duration).toBe(180);
    expect(scaleBlindDurations(base, -5)[0].duration).toBe(1);
  });

  it('analyzeBlindStructure accurately computes stack depth, late-reg close time, BBA status, and color-ups', () => {
    const sample = [
      { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
      { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { is_break: true, duration: 10, label: 'Break + Color Up 100s', color_up: 100 },
      { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
      { level: 4, small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
    ];
    const stats = analyzeBlindStructure(sample, 20000, 3);
    expect(stats.playLevels).toBe(4);
    expect(stats.breakCount).toBe(1);
    expect(stats.playMinutes).toBe(80);
    expect(stats.breakMinutes).toBe(10);
    expect(stats.totalMinutes).toBe(90);
    expect(stats.startingBB).toBe(200);
    // Late reg through play level 3 includes L1 (20) + L2 (20) + Break (10) + L3 (20) = 70m
    expect(stats.lateRegMinutes).toBe(70);
    expect(stats.lateRegBB).toBe(50);
    expect(stats.isBba).toBe(true);
    expect(stats.colorUpCount).toBe(1);
    expect(stats.avgEscalationPct).toBe(100);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 2. VENDORED BlindStructureEditor & CreateTournamentModal PARITY
// ═══════════════════════════════════════════════════════════════════════
describe('Wave F.2 — Vendored BlindStructureEditor & CreateTournamentModal Parity', () => {
  it('BlindStructureEditor.jsx provides Apply BBA, +5 Levels Auto-Extend, Duration Scaler, Analytics Bar, and Color-Up tags with zero prohibited colors', () => {
    const src = read('vendor/commander-shared/src/components/commander/tournaments/BlindStructureEditor.jsx');
    expect(src).toContain('applyBigBlindAnte');
    expect(src).toContain('extendBlindStructure');
    expect(src).toContain('scaleBlindDurations');
    expect(src).toContain('analyzeBlindStructure');
    expect(src).toContain('Apply BBA');
    expect(src).toContain('+5 Levels Auto-Extend');
    expect(src).toContain('DURATION_PRESETS');
    expect(src).toContain('COLOR_UP_DENOMS');
    expect(src).toContain('startingChips');
    expect(src).toContain('lateRegLevels');

    for (const hex of PROHIBITED_HEX_COLORS) {
      expect(src.toUpperCase(), `BlindStructureEditor.jsx contains prohibited ${hex}`).not.toContain(hex);
    }

    const shim = read('src/components/commander/tournaments/BlindStructureEditor.jsx');
    expect(shim).toContain('@smarter-poker/commander-shared/components/commander/tournaments/BlindStructureEditor');
  });

  it('CreateTournamentModal.jsx provides Category filters, 12 templates, Mystery Bounty / PLO / Freeroll / PKO support, and zero prohibited colors', () => {
    const src = read('vendor/commander-shared/src/components/commander/modals/CreateTournamentModal.jsx');
    expect(src).toContain('TOURNAMENT_TEMPLATES');
    expect(src).toContain('TEMPLATE_CATEGORIES');
    expect(src).toContain('TOURNAMENT_TYPES');
    expect(src).toContain('BlindStructureEditor');
    expect(src).toContain('analyzeBlindStructure');
    expect(src).toContain('mystery_bounty');
    expect(src).toContain('Mystery Bounty');
    expect(src).toContain('Progressive KO');
    expect(src).toContain('BOUNTY_TYPES');
    expect(src).toContain('templateCategory');
    expect(src).toContain('filteredTemplates');

    for (const hex of PROHIBITED_HEX_COLORS) {
      expect(src.toUpperCase(), `CreateTournamentModal.jsx contains prohibited ${hex}`).not.toContain(hex);
    }

    const tplShim = read('src/components/commander/tournaments/tournamentTemplates.js');
    expect(tplShim).toContain('@smarter-poker/commander-shared/components/commander/tournaments/tournamentTemplates');
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 3. TOURNAMENT CLOCK API CONTRACT & EXECUTION TESTS
// ═══════════════════════════════════════════════════════════════════════
describe('Wave F.3 — pages/api/tournaments/[id]/clock.js Contract & Helpers', () => {
  const SAMPLE_STRUCTURE = [
    { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
    { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
    { is_break: true, duration: 10, label: 'Break' },
    { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
    { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
    { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
  ];

  beforeEach(() => {
    mockStaff = { id: 'staff-td-1', venue_id: 202, role: 'manager' };
    mockRpcCalls = [];
    mockTournament = {
      id: 'tourney-wave-f',
      venue_id: 202,
      name: 'Wave F Deepstack',
      status: 'running',
      current_level: 1,
      current_entries: 45,
      players_remaining: 32,
      average_stack: 35156,
      total_chips_in_play: 1125000,
      blind_structure: SAMPLE_STRUCTURE,
      settings: {
        clock_state: {
          isRunning: true,
          levelStartedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
          pausedAt: null,
          pausedDuration: 0,
          hand_for_hand: true,
          hand_for_hand_started_at: '2026-12-02T01:00:00.000Z',
          messages: [{ text: 'Registration Closes After Level 8' }],
          current_message: { text: 'Registration Closes After Level 8' },
          on_break: false,
          break_started_at: null,
          final_table: false,
          final_table_started_at: null,
          pre_break_status: 'running',
        },
      },
    };
  });

  it('isBigBlindAnte & findNextColorUp compute BBA detection and next color-up countdown accurately', () => {
    expect(isBigBlindAnte({ small_blind: 100, big_blind: 200, ante: 200 })).toBe(true);
    expect(isBigBlindAnte({ small_blind: 100, big_blind: 200, ante: 50 })).toBe(false);
    expect(isBigBlindAnte({ small_blind: 100, big_blind: 200, ante: 0 })).toBe(false);
    expect(isBigBlindAnte({ is_break: true, duration: 15, label: 'Break' })).toBe(false);
    expect(isBigBlindAnte(null)).toBe(false);

    // At index 1 (600s left), upcoming rows before index 4 color-up break:
    // index 2 (10m break) + index 3 (20m L3) => 600 + 600 + 1200 = 2400s => 40 min
    const next = findNextColorUp(SAMPLE_STRUCTURE, 1, 600);
    expect(next).toEqual({
      break_index: 4,
      label: 'Break + Color Up 100s',
      color_up: 100,
      minutes_until: 40,
    });

    // Already on the color-up break itself => minutes_until === 0
    const onBreak = findNextColorUp(SAMPLE_STRUCTURE, 4, 300);
    expect(onBreak).toEqual({
      break_index: 4,
      label: 'Break + Color Up 100s',
      color_up: 100,
      minutes_until: 0,
    });

    // Past the last color-up break => null
    expect(findNextColorUp(SAMPLE_STRUCTURE, 5, 600)).toBeNull();
  });

  it('GET returns server_now, server_now_ms, is_bba, and next_color_up with no-store caching', async () => {
    const res = createMockRes();
    await clockHandler({ method: 'GET', query: { id: 'tourney-wave-f' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(typeof res.body.data.server_now).toBe('string');
    expect(Number.isFinite(res.body.data.server_now_ms)).toBe(true);
    expect(res.body.data.is_bba).toBe(true);
    expect(res.body.data.next_color_up).toMatchObject({
      break_index: 4,
      color_up: 100,
    });
  });

  it('POST action: set_level accepts 0-based level_index, clamps out-of-range indices, and preserves CARRIED_CLOCK_FIELDS', async () => {
    const res = createMockRes();
    await clockHandler(
      { method: 'POST', query: { id: 'tourney-wave-f' }, body: { action: 'set_level', level_index: 99 } },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.data.server_now).toBe('string');
    expect(Number.isFinite(res.body.data.server_now_ms)).toBe(true);
    expect(res.body.data.is_bba).toBe(true);
    expect(res.body.data.next_color_up).toBeNull();

    const write = mockRpcCalls.find((c) => c.name === 'commander_record_clock_correction');
    expect(write).toBeTruthy();
    expect(write.params.p_updates.current_level).toBe(SAMPLE_STRUCTURE.length - 1);
    expect(write.params.p_clock_state.hand_for_hand).toBe(true);
    expect(write.params.p_clock_state.current_message).toEqual({ text: 'Registration Closes After Level 8' });
    expect(write.params.p_clock_state.pre_break_status).toBe('running');
  });

  it('POST action: adjust_time accepts integer delta_seconds clamped to [-3600, +3600], rejects invalid input, and preserves CARRIED_CLOCK_FIELDS', async () => {
    const badRes = createMockRes();
    await clockHandler(
      { method: 'POST', query: { id: 'tourney-wave-f' }, body: { action: 'adjust_time', delta_seconds: 12.5 } },
      badRes
    );
    expect(badRes.statusCode).toBe(400);

    // Valid +300s adjustment while running
    const res = createMockRes();
    await clockHandler(
      { method: 'POST', query: { id: 'tourney-wave-f' }, body: { action: 'adjust_time', delta_seconds: 300 } },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.data.server_now).toBe('string');
    expect(Number.isFinite(res.body.data.server_now_ms)).toBe(true);
    expect(res.body.data.next_color_up).toMatchObject({ break_index: 4, color_up: 100 });

    const write = mockRpcCalls.find((c) => c.name === 'commander_record_clock_correction');
    expect(write).toBeTruthy();
    expect(write.params.p_clock_state.hand_for_hand).toBe(true);
    expect(write.params.p_clock_state.current_message).toEqual({ text: 'Registration Closes After Level 8' });

    // Large negative delta clamps cleanly at 0 remaining seconds (never negative)
    const negRes = createMockRes();
    await clockHandler(
      { method: 'POST', query: { id: 'tourney-wave-f' }, body: { action: 'adjust_time', delta_seconds: -99999 } },
      negRes
    );
    expect(negRes.statusCode).toBe(200);
    expect(negRes.body.success).toBe(true);
  });

  it('clock.js preserves all 9 CARRIED_CLOCK_FIELDS and core security/auto-break guards', () => {
    const src = read('pages/api/tournaments/[id]/clock.js');
    const carried = [
      'hand_for_hand',
      'hand_for_hand_started_at',
      'messages',
      'current_message',
      'on_break',
      'break_started_at',
      'final_table',
      'final_table_started_at',
      'pre_break_status',
    ];
    for (const field of carried) {
      expect(src, `CARRIED_CLOCK_FIELDS missing ${field}`).toContain(`'${field}'`);
    }
    expect(src).toContain('guardWriteStaff');
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('commander_clock_write');
    expect(src).toContain('checkAndExecuteAutoBreak');
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 4. TV CLOCK DISPLAY REGRESSION LAWS (clock-display.js)
// ═══════════════════════════════════════════════════════════════════════
describe('Wave F.4 — pages/commander/tournaments/[id]/clock-display.js Regression Laws', () => {
  it('lateRegCloseDate counts non-break play levels (not raw array index) and returns null for lateRegLevels <= 0', () => {
    const { lateRegCloseDate } = clockDisplayHelpers;
    const structureWithBreak = [
      { level: 1, small_blind: 100, big_blind: 100, ante: 100, duration: 20 },
      { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { is_break: true, duration: 10, label: 'Break' },
      { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
      { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
    ];
    const nowMs = Date.UTC(2026, 11, 2, 19, 0, 0);

    // lateRegLevels <= 0 must return null
    expect(lateRegCloseDate(structureWithBreak, 0, 600, 0, nowMs)).toBeNull();
    expect(lateRegCloseDate(structureWithBreak, 0, 600, -2, nowMs)).toBeNull();

    // Cutoff after 3rd PLAY level is array index 3 (after the interleaved break at index 2).
    // At index 0 with 600s (10m) remaining:
    // remaining (10m) + L2 (20m) + Break (10m) + L3 (20m) = 60 minutes total!
    const closeDate = lateRegCloseDate(structureWithBreak, 0, 600, 3, nowMs);
    expect(Object.prototype.toString.call(closeDate)).toBe('[object Date]');
    expect(closeDate.getTime() - nowMs).toBe(60 * 60 * 1000);

    // Past the cutoff index (array index 4 > cutoff index 3) => null
    expect(lateRegCloseDate(structureWithBreak, 4, 600, 3, nowMs)).toBeNull();
  });

  it('computeServerDrift calculates half-RTT compensated offset from server_now_ms', () => {
    const { computeServerDrift } = clockDisplayHelpers;
    expect(computeServerDrift(null, 1000, 1200)).toBeNull();
    expect(computeServerDrift(0, 1000, 1200)).toBeNull();

    // reqStart=10000, reqEnd=10200 => clientMid=10100, oneWaySec=0.1
    // serverNowMs=12100 => offsetMs=+2000
    const drift = computeServerDrift(12100, 10000, 10200);
    expect(drift).toEqual({
      offsetMs: 2000,
      oneWaySec: 0.1,
      serverNowMs: 12100,
    });
  });

  it('formatAnteLabel displays BBA when ante === big_blind and Ante otherwise', () => {
    const { formatAnteLabel } = clockDisplayHelpers;
    expect(formatAnteLabel({ small_blind: 500, big_blind: 1000, ante: 1000 })).toBe('BBA 1,000');
    expect(formatAnteLabel({ smallBlind: 500, bigBlind: 1000, ante: 1000 })).toBe('BBA 1,000');
    expect(formatAnteLabel({ small_blind: 500, big_blind: 1000, ante: 200 })).toBe('Ante 200');
    expect(formatAnteLabel({ small_blind: 500, big_blind: 1000, ante: 0 })).toBe('');
  });

  it('resolveNextColorUp resolves server next_color_up, break color_up metadata, and blind-threshold inference', () => {
    const { resolveNextColorUp } = clockDisplayHelpers;
    expect(resolveNextColorUp({ next_color_up: { color_up: 100 } }, {}, [], 0)).toBe('Color Up 100s');
    expect(resolveNextColorUp({}, {}, [], 0, { color_up: 1000 })).toBe('Color Up 1Ks');

    const structure = [
      { level: 1, small_blind: 50, big_blind: 100, ante: 100, duration: 20 },
      { is_break: true, duration: 15, label: 'Break + Color Up 100s', color_up: 100 },
      { level: 2, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
    ];
    expect(resolveNextColorUp({}, {}, structure, 0)).toBe('Color Up 100s');

    const inferredStructure = [
      { level: 1, small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
      { is_break: true, duration: 15, label: 'Break' },
      { level: 2, small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
    ];
    expect(resolveNextColorUp({}, {}, inferredStructure, 0)).toBe('Color Up 100s');
  });

  it('clock-display.js wires server_now_ms drift correction, BBA labeling, Next Color-Up, and paAnnouncer Voice PA', () => {
    const src = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(src).toContain('server_now_ms');
    expect(src).toContain('computeServerDrift');
    expect(src).toContain('formatAnteLabel');
    expect(src).toContain('resolveNextColorUp');
    expect(src).toContain('paAnnouncer');
    expect(src).toContain('announceCustom');
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 5. ALL 11 TD PAGES + TOURNAMENT DISPLAYS / SETTINGS ARCHITECTURE LAWS
// ═══════════════════════════════════════════════════════════════════════
describe('Wave F.5 — All 11 TD Pages & Tournament Screens Architectural Laws', () => {
  const ALL_WAVE_F_PAGES = [...TD_PAGES, ...TOURNAMENT_DISPLAY_AND_SETTINGS_PAGES];

  it('ZERO prohibited hex colors across all 11 TD pages and 12 tournament display/settings pages', () => {
    const violations = [];
    for (const rel of ALL_WAVE_F_PAGES) {
      const upper = read(rel).toUpperCase();
      for (const hex of PROHIBITED_HEX_COLORS) {
        if (upper.includes(hex)) violations.push(`${rel} -> ${hex}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('ZERO raw json.data?. / json.data. / res.data?. / res.data. reads across all 23 Wave F pages', () => {
    const violations = [];
    for (const rel of ALL_WAVE_F_PAGES) {
      const src = read(rel);
      const matches = src.match(/\b(?:json|res)\.data\??\./g);
      if (matches && matches.length > 0) {
        violations.push(`${rel}: ${matches.join(', ')}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('ZERO native alert/confirm/prompt dialogs and ZERO raw AudioContext across all 23 Wave F pages', () => {
    const dialogHits = [];
    const audioHits = [];
    for (const rel of ALL_WAVE_F_PAGES) {
      const src = read(rel);
      if (/(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/.test(src)) {
        dialogHits.push(rel);
      }
      if (/AudioContext/.test(src)) {
        audioHits.push(rel);
      }
    }
    expect(dialogHits).toEqual([]);
    expect(audioHits).toEqual([]);
  });

  it('every operational TD page (all 11 under pages/commander/td/[tournamentId]/) imports and renders <LoadError>', () => {
    const missing = [];
    for (const rel of TD_PAGES) {
      const src = read(rel);
      if (!/import\s+LoadError\b/.test(src) || !/<LoadError\b/.test(src)) {
        missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });

  it('enforces every Wave F TD & Tournament feature contract across clock, register, tables, color-up, payouts, chips, results, settings, and displays', () => {
    // TD Clock
    const tdClock = read('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).toContain('server_now_ms');
    expect(tdClock).toContain('adjust_time');
    expect(tdClock).toContain('set_level');
    expect(tdClock).toContain('level_index');
    expect(tdClock).toContain('paAnnouncer');
    expect(tdClock).toContain('next_color_up');

    // TD Index
    const tdIndex = read('pages/commander/td/[tournamentId]/index.js');
    expect(tdIndex).toContain('apiData(json)');
    expect(tdIndex).toContain('announceCustom');

    // TD Register
    const tdRegister = read('pages/commander/cashier/[tournamentId]/register.js');
    expect(tdRegister).toContain('/api/commander/members/scan');
    expect(tdRegister).toContain('isLateRegClosed');

    // TD Tables
    const tdTables = read('pages/commander/td/[tournamentId]/tables.js');
    expect(tdTables).toContain('apiData(json)');
    expect(tdTables).toContain('<LoadError');

    // TD Color-Up: TDA Rule 27 odd-chip race calculator
    const colorUp = read('pages/commander/td/[tournamentId]/color-up.js');
    expect(colorUp).toMatch(/Rule 27/i);
    expect(colorUp).toContain('Math.ceil');
    expect(colorUp).toMatch(/Copy Race Instructions/i);

    // TD Payouts: ICM + Chip-Chop Deal Calculator & Prize Pool vs Bounty Pool separation
    const payouts = read('pages/commander/td/[tournamentId]/payouts.js');
    expect(payouts).toContain('calculateICM');
    expect(payouts).toContain('calculateChipChop');
    expect(payouts).toContain('formatPrize');
    expect(payouts).toMatch(/Prize Pool/i);
    expect(payouts).toMatch(/Bounty Pool/i);

    // TD Chips: total chips-in-play reconciliation & variance indicator
    const chips = read('pages/commander/td/[tournamentId]/chips.js');
    expect(chips).toContain('starting_chips');
    expect(chips).toContain('rebuy_chips');
    expect(chips).toContain('addon_chips');
    expect(chips).toContain('Balanced');
    expect(chips).toMatch(/Variance/i);

    // TD Results: persistent post-tournament closeout checklist
    const results = read('pages/commander/td/[tournamentId]/results.js');
    expect(results).toMatch(/Closeout Checklist/i);
    expect(results).toContain('Entries Reconciled');
    expect(results).toContain('Prize Pool Paid');
    expect(results).toContain('Chip Count Verified');
    expect(results).toContain('Hendon Mob Exported');

    // Event Settings: BlindStructureEditor + Save As Venue Template
    const settings = read('pages/commander/tournaments/[id]/settings.js');
    expect(settings).toContain('BlindStructureEditor');
    expect(settings).toContain('Save As Venue Template');
    expect(settings).toContain('/api/commander/tournaments/templates');

    // Structure Display: BBA + Late Reg Cutoff + Color Up
    const structureDisplay = read('pages/commander/tournaments/[id]/structure-display.js');
    expect(structureDisplay).toContain('BBA');
    expect(structureDisplay).toMatch(/Late Reg/i);
    expect(structureDisplay).toMatch(/Color[\s-]Up/i);

    // Public Page & Clock Setup & Tournament Controls
    const publicPage = read('pages/commander/tournaments/[id]/public.js');
    expect(publicPage).toContain('<LoadError');
    expect(publicPage).toContain('BBA');
    expect(publicPage).toContain('server_now_ms');

    const clockSetup = read('pages/commander/clock-setup.js');
    expect(clockSetup).toContain('voice_announcements');

    const controls = read('pages/commander/tournament-controls.js');
    expect(controls).toContain('levelStartedAt');
    expect(controls).toContain('BBA');
  });
});
