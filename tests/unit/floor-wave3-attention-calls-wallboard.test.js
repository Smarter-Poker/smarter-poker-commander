// @vitest-environment jsdom
/**
 * Club Commander Tables & Floor Wave 3 - Lane 3 Comprehensive Tests
 *
 * Covers:
 *  1. Overdue Seat-Hold & Meal-Break Alerts + Overdue Chip Fills
 *     (floorAttention.js, floorAttentionServer.js, FloorAttention.jsx)
 *  2. Seat Hold Action API (Extend & Pick Up with active-player 409 guard & waitlist lookup)
 *     (pages/api/floor/seat-hold-action.js)
 *  3. Chip Runner Dispatch Assignment, Business-Day Workload & Overdue SLA
 *     (pages/api/floor/call-fill-status.js, FloorCallsSecondaryPanels.jsx, floor-calls.js)
 *  4. Loud-Room Visual Flash + Opt-In Web Audio Chime Hook
 *     (src/lib/commander/floorUrgentAlertCue.js)
 *  5. Pit Boss Wallboard TV Mode, Density, Urgent Alerts & Display Launch Links
 *     (displays/floor-wallboard.js, displays/tables.js, displays/dealers.js)
 *  6. Settings API & UI Persistence/Validation For Floor Alert Thresholds
 *     (pages/api/settings.js, pages/commander/settings.js)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import * as espree from 'espree';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { asArray } from '../../src/lib/commander/apiShape';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';
import { deskPatch } from './helpers/cmdRpcHarness';

const routerPushMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('next/router', () => ({
  default: { router: {}, push: routerPushMock },
  useRouter: () => ({ push: routerPushMock, query: {}, pathname: '/commander/dashboard', isReady: true }),
}));

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  useCommanderSync: () => {},
  broadcastChange: vi.fn(),
  default: () => {},
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => harness.client(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => harness.client(),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

const {
  floorAlertThresholds,
  overdueSeatHoldRows,
  overdueChipFillRows,
  floorAttentionRows,
} = await import('../../src/lib/commander/floorAttention');

const { buildFloorAttention } = await import('../../src/lib/commander/floorAttentionServer');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone');

const {
  default: seatHoldActionHandler,
  validateSeatHoldActionBody,
  selectNextWaitlistPlayer,
} = await import('../../pages/api/floor/seat-hold-action.js');

const {
  default: callFillStatusHandler,
  assignRunnerToCallFillRecord,
  computeRunnerWorkloadAndSla,
} = await import('../../pages/api/floor/call-fill-status.js');

const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: FloorAttention } = await import('../../src/components/commander/floor/FloorAttention.jsx');
const { default: FloorCallsSecondaryPanels } = await import('../../src/components/commander/floor/FloorCallsSecondaryPanels.jsx');
const {
  URGENT_FLASH_DURATION_MS,
  useUrgentAlertCue,
  playUrgentChime,
} = await import('../../src/lib/commander/floorUrgentAlertCue.js');

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function loadWallboardHelpers() {
  const src = readSrc('pages/commander/displays/floor-wallboard.js');
  const ast = espree.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  });
  const keepNames = new Set([
    'DOWN_DURATION_MIN',
    'WARN_DOWN_MIN',
    'WALLBOARD_DENSITY_MODES',
    'WALLBOARD_DENSITY_CONFIG',
    'normalizeWallboardDensity',
    'titleWords',
    'normalizeStakesKey',
    'buildWallboardModel',
  ]);
  const chunks = [];
  for (const node of ast.body) {
    if (node.type === 'ExportNamedDeclaration' && node.declaration) {
      const decl = node.declaration;
      const name = decl.type === 'FunctionDeclaration' ? decl.id?.name : decl.declarations?.[0]?.id?.name;
      if (keepNames.has(name)) chunks.push(src.slice(decl.start, decl.end));
    } else if (node.type === 'FunctionDeclaration' && keepNames.has(node.id?.name)) {
      chunks.push(src.slice(node.start, node.end));
    } else if (node.type === 'VariableDeclaration') {
      const name = node.declarations?.[0]?.id?.name;
      if (keepNames.has(name)) chunks.push(src.slice(node.start, node.end));
    }
  }
  const script = `${chunks.join('\n')}\nmodule.exports = { buildWallboardModel, normalizeWallboardDensity, WALLBOARD_DENSITY_MODES };`;
  const sandbox = { module: { exports: {} }, asArray };
  vm.runInNewContext(script, sandbox, { filename: 'pages/commander/displays/floor-wallboard.js' });
  return sandbox.module.exports;
}

const {
  buildWallboardModel,
  normalizeWallboardDensity,
  WALLBOARD_DENSITY_MODES,
} = loadWallboardHelpers();
const jsonResponse = (body, status = 200) => Promise.resolve(
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
);

const MIN = 60 * 1000;
const UUID_FLOOR = '11111111-1111-4111-8111-111111111101';
const UUID_MGR = '11111111-1111-4111-8111-111111111102';
const UUID_DEALER = '11111111-1111-4111-8111-111111111103';
const UUID_RUNNER = '11111111-1111-4111-8111-111111111104';
const UUID_OTHER_RUNNER = '11111111-1111-4111-8111-111111111199';
const UUID_CALL_1 = '22222222-2222-4222-8222-222222222201';
const UUID_CALL_2 = '22222222-2222-4222-8222-222222222202';
const UUID_SEAT_1 = '33333333-3333-4333-8333-333333333301';
const UUID_GAME_1 = '44444444-4444-4444-8444-444444444401';
const UUID_SESS_1 = '55555555-5555-4555-8555-555555555501';
const UUID_TBL_4 = '66666666-6666-4666-8666-666666666604';

function attachExtraBuilderMethods(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    b.not = (col, op, val) => (op === 'is' && val === null ? b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined')) : b);
    return b;
  };
  db.rpcHandlers.fn_commander_desk_patch = (args) => ({
    data: deskPatch(db, args),
    error: null,
  });
  return db;
}

beforeEach(() => {
  clearVenueSettingsCache();
  clearVenueTimeZoneCache();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

// ---------------------------------------------------------------------------
// 1. Overdue Seat-Hold & Meal-Break Alerts + Overdue Chip Fills
// ---------------------------------------------------------------------------
describe('1. Overdue seat-hold/meal-break & overdue chip-fill alerts', () => {
  const now = Date.parse('2026-12-12T20:00:00Z');
  const ago = (mins) => new Date(now - mins * MIN).toISOString();

  it('resolves floorAlertThresholds defaults and clamps invalid values safely', () => {
    expect(floorAlertThresholds(null)).toEqual({
      floor_alert_overdue_holds_enabled: true,
      seat_hold_alert_minutes: 15,
      meal_break_alert_minutes: 45,
      floor_alert_runner_sla_enabled: true,
      runner_sla_alert_minutes: 5,
    });
    expect(floorAlertThresholds({
      tc_config: {
        floor_alert_overdue_holds_enabled: false,
        seat_hold_alert_minutes: 25,
        meal_break_alert_minutes: 60,
        floor_alert_runner_sla_enabled: true,
        runner_sla_alert_minutes: 8,
      },
    })).toEqual({
      floor_alert_overdue_holds_enabled: false,
      seat_hold_alert_minutes: 25,
      meal_break_alert_minutes: 60,
      floor_alert_runner_sla_enabled: true,
      runner_sla_alert_minutes: 8,
    });
    // Out-of-range values fall back to safe defaults
    expect(floorAlertThresholds({
      seat_hold_alert_minutes: 2,
      meal_break_alert_minutes: 999,
      runner_sla_alert_minutes: 0,
    })).toMatchObject({
      seat_hold_alert_minutes: 15,
      meal_break_alert_minutes: 45,
      runner_sla_alert_minutes: 5,
    });
  });

  it('overdueSeatHoldRows flags overdue holds/breaks, deduplicates by table+seat, and prefers meal_break threshold when mirrored', () => {
    const rows = overdueSeatHoldRows({
      tables: [{ id: UUID_TBL_4, table_number: 4 }, { id: 'tbl-5', table_number: 5 }],
      games: [
        { id: UUID_GAME_1, table_id: UUID_TBL_4, status: 'running' },
        { id: 'game-5', table_id: 'tbl-5', status: 'running' },
      ],
      seats: [
        // Table 4 Seat 2 away 22 min -> overdue (15 min limit)
        { id: UUID_SEAT_1, game_id: UUID_GAME_1, seat_number: 2, status: 'away', player_name: 'Marcus', away_since: ago(22) },
        // Table 4 Seat 5 away 20 min, ALSO on meal_break session -> should use 45 min limit and NOT alert yet!
        { id: 'seat-5', game_id: UUID_GAME_1, seat_number: 5, status: 'away', player_name: 'Elena', away_since: ago(20) },
        // Table 5 Seat 1 occupied -> ignored
        { id: 'seat-occ', game_id: 'game-5', seat_number: 1, status: 'occupied', player_name: 'Sam', seated_at: ago(90) },
      ],
      sessions: [
        { id: 'sess-meal-ok', table_number: 4, seat_number: 5, player_name: 'Elena', status: 'meal_break', paused_at: ago(20) },
        // Table 5 Seat 3 meal break 52 min -> overdue (45 min limit)
        { id: UUID_SESS_1, table_number: 5, seat_number: 3, player_name: 'Priya', status: 'meal_break', paused_at: ago(52) },
      ],
    }, now, { seat_hold_alert_minutes: 15, meal_break_alert_minutes: 45 });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: 'overdue_seat_hold',
      tableNumber: 5,
      seatNumber: 3,
      sessionId: UUID_SESS_1,
      playerName: 'Priya',
      elapsedMinutes: 52,
      holdType: 'meal_break',
    });
    expect(rows[1]).toMatchObject({
      kind: 'overdue_seat_hold',
      tableNumber: 4,
      seatNumber: 2,
      seatId: UUID_SEAT_1,
      gameId: UUID_GAME_1,
      playerName: 'Marcus',
      elapsedMinutes: 22,
      holdType: 'seat_hold',
    });
    expect(rows[1].inlineActions.map((a) => a.label)).toEqual(['Extend 15 Min', 'Pick Up Seat']);
  });

  it('overdueChipFillRows flags active fills past runner_sla_alert_minutes, skips delivered, and links to Runner Queue', () => {
    const rows = overdueChipFillRows({
      fills: {
        [UUID_CALL_1]: {
          call_id: UUID_CALL_1,
          table_number: 8,
          stage: 'cage_counting',
          runner_name: 'Mike',
          created_at: ago(9),
        },
        [UUID_CALL_2]: {
          call_id: UUID_CALL_2,
          table_number: 3,
          stage: 'delivered',
          runner_name: 'Mike',
          created_at: ago(18),
        },
        'call-fresh': {
          call_id: 'call-fresh',
          table_number: 6,
          stage: 'requested',
          created_at: ago(2),
        },
      },
    }, now, { runner_sla_alert_minutes: 5 });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'overdue_chip_fill',
      callId: UUID_CALL_1,
      tableNumber: 8,
      stage: 'cage_counting',
      runnerName: 'Mike',
      elapsedMinutes: 9,
      href: `/commander/floor-calls?tab=runner&callId=${encodeURIComponent(UUID_CALL_1)}`,
    });
    expect(floorAttentionRows({ key: 'overdue_fills' }, { fills: [{ call_id: UUID_CALL_1, table_number: 8, stage: 'requested', created_at: ago(11) }] }, false, now, { runner_sla_alert_minutes: 5 })).toHaveLength(1);
  });

  it('buildFloorAttention delivers overdue_hold_alerts and overdue_fill_alerts obeying room switches and role visibility', async () => {
    const floor = staffRow(UUID_FLOOR, 12, 'floor');
    const dealer = staffRow(UUID_DEALER, 12, 'dealer');
    const db = attachExtraBuilderMethods(harness.reset({
      commander_staff: [floor, dealer],
      poker_venues: [{ id: 12, name: 'Room 12', commander_tier: 'club' }],
      commander_subscriptions: [{ venue_id: 12, tier: 'club', status: 'active', created_at: ago(1440) }],
      commander_venue_settings: [{
        venue_id: 12,
        desk_customization: {
          tc_config: {
            device_credential_version: 2,
            floor_alert_overdue_holds_enabled: true,
            seat_hold_alert_minutes: 15,
            meal_break_alert_minutes: 45,
            floor_alert_runner_sla_enabled: true,
            runner_sla_alert_minutes: 5,
          },
          floor_call_fills: {
            [UUID_CALL_1]: {
              call_id: UUID_CALL_1,
              table_number: 4,
              stage: 'runner_en_route',
              runner_name: 'Mike',
              created_at: ago(12),
            },
          },
        },
      }],
      commander_venue_reward_rules: [{ venue_id: 12, max_session_hours: 24 }],
      commander_floor_calls: [],
      commander_tables: [{ id: UUID_TBL_4, venue_id: 12, table_number: 4, status: 'in_use', features: {} }],
      commander_games: [{ id: UUID_GAME_1, venue_id: 12, table_id: UUID_TBL_4, status: 'running', game_type: 'NLH', stakes: '1/3' }],
      commander_seats: [{ id: UUID_SEAT_1, game_id: UUID_GAME_1, seat_number: 2, status: 'away', player_name: 'Marcus', away_since: ago(24) }],
      commander_table_seats: [],
      commander_table_sessions: [],
      commander_table_displays: [],
    }));
    const okRead = async (_req, res) => res.status(200).json({ success: true, data: { string_slots: [], move_alerts: [] } });

    const floorOut = await buildFloorAttention({ sb: db.client, staff: floor, now, reads: { pushString: okRead, mustMove: okRead } });
    expect(floorOut.overdue_hold_alerts.rows).toHaveLength(1);
    expect(floorOut.overdue_hold_alerts.rows[0]).toMatchObject({ kind: 'overdue_seat_hold', tableNumber: 4, seatNumber: 2 });
    expect(floorOut.overdue_fill_alerts.rows).toHaveLength(1);
    expect(floorOut.overdue_fill_alerts.rows[0]).toMatchObject({ kind: 'overdue_chip_fill', callId: UUID_CALL_1, tableNumber: 4 });

    // Turning switches off omits both alerts
    db.tables.commander_venue_settings[0].desk_customization.tc_config.floor_alert_overdue_holds_enabled = false;
    db.tables.commander_venue_settings[0].desk_customization.tc_config.floor_alert_runner_sla_enabled = false;
    clearVenueSettingsCache();
    const offOut = await buildFloorAttention({ sb: db.client, staff: floor, now, reads: { pushString: okRead, mustMove: okRead } });
    expect(offOut.overdue_hold_alerts).toBeUndefined();
    expect(offOut.overdue_fill_alerts).toBeUndefined();

    // Dealer gets neither
    const dealerOut = await buildFloorAttention({ sb: db.client, staff: dealer, now, reads: { pushString: okRead, mustMove: okRead } });
    expect(dealerOut.overdue_hold_alerts).toBeUndefined();
    expect(dealerOut.overdue_fill_alerts).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 2. Seat Hold Action API (pages/api/floor/seat-hold-action.js)
// ---------------------------------------------------------------------------
describe('2. Seat Hold Action API (/api/floor/seat-hold-action)', () => {
  const floor = staffRow(UUID_FLOOR, 12, 'floor', { display_name: 'Floor Pat' });
  const dealer = staffRow(UUID_DEALER, 12, 'dealer', { display_name: 'Dealer Ray' });

  function seedSeatHoldRoom({ seatStatus = 'away', sessionStatus = 'paused', roleOverrides = {} } = {}) {
    const ago30 = new Date(Date.now() - 30 * MIN).toISOString();
    return attachExtraBuilderMethods(harness.reset({
      commander_staff: [floor, dealer],
      commander_venue_settings: [{
        venue_id: 12,
        desk_customization: { tc_config: { floor_role_permissions: roleOverrides } },
      }],
      commander_tables: [{ id: UUID_TBL_4, venue_id: 12, table_number: 4, game_type: 'NLH', stakes: '$1/$3', status: 'in_use' }],
      commander_games: [{ id: UUID_GAME_1, venue_id: 12, table_id: UUID_TBL_4, game_type: 'NLH', stakes: '$1/$3', status: 'running', current_players: 2 }],
      commander_seats: [
        { id: UUID_SEAT_1, game_id: UUID_GAME_1, seat_number: 2, status: seatStatus, player_id: 'p-1', player_name: 'Marcus', away_since: ago30, seated_at: ago30 },
        { id: 'seat-other', game_id: UUID_GAME_1, seat_number: 3, status: 'occupied', player_id: 'p-2', player_name: 'Dana', seated_at: ago30 },
      ],
      commander_table_seats: [
        { venue_id: 12, table_number: 4, seat_number: 2, status: 'occupied', player_name: 'Marcus', member_id: 'm-1', away_status: sessionStatus === 'active' ? null : 'paused', away_since: sessionStatus === 'active' ? null : ago30 },
      ],
      commander_table_sessions: sessionStatus ? [{
        id: UUID_SESS_1,
        venue_id: 12,
        table_number: 4,
        seat_number: 2,
        player_name: 'Marcus',
        status: sessionStatus,
        paused_at: sessionStatus === 'active' ? null : ago30,
        total_paused_minutes: 5,
        started_at: ago30,
      }] : [],
      commander_waitlist: [
        { id: 'wl-plo', venue_id: 12, player_name: 'Wrong Game', game_type: 'PLO', stakes: '2/5', status: 'waiting', position: 1 },
        { id: 'wl-next', venue_id: 12, player_name: 'Sarah K.', game_type: 'nlh', stakes: '1/3', status: 'waiting', position: 2 },
      ],
      commander_audit_logs: [],
    }));
  }

  it('validates input fields strictly and selects matching waitlist player by game + normalized stakes', () => {
    expect(validateSeatHoldActionBody({ action: 'bad', table_number: 4, seat_number: 2 }).ok).toBe(false);
    expect(validateSeatHoldActionBody({ action: 'extend', table_number: 0, seat_number: 2 }).ok).toBe(false);
    expect(validateSeatHoldActionBody({ action: 'extend', table_number: 4, seat_number: 11 }).ok).toBe(false);
    expect(validateSeatHoldActionBody({ action: 'extend', table_number: 4, seat_number: 2, seat_id: 'not-a-uuid' }).ok).toBe(false);
    expect(validateSeatHoldActionBody({ action: 'extend', table_number: 4, seat_number: 2, extend_minutes: 99 }).ok).toBe(false);
    expect(validateSeatHoldActionBody({ action: 'extend', table_number: 4, seat_number: 2, seat_id: UUID_SEAT_1, extend_minutes: 20 })).toMatchObject({
      ok: true, action: 'extend', tableNumber: 4, seatNumber: 2, seatId: UUID_SEAT_1, extendMinutes: 20,
    });
    expect(selectNextWaitlistPlayer(
      [
        { id: 'w1', player_name: 'PLO Player', game_type: 'PLO', stakes: '2/5', status: 'waiting', position: 1 },
        { id: 'w2', player_name: 'Sarah K.', game_type: 'NLH', stakes: '1/3', status: 'waiting', position: 2 },
      ],
      { game_type: 'nlh', stakes: '$1/$3' }
    )).toMatchObject({ id: 'w2', player_name: 'Sarah K.' });
  });

  it('extends seat hold, folds elapsed pause credit into total_paused_minutes, resets away_since/paused_at, and logs seat_hold_extended', async () => {
    const db = seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused' });
    const res = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: {
        action: 'extend',
        venue_id: 12,
        table_number: 4,
        seat_number: 2,
        seat_id: UUID_SEAT_1,
        game_id: UUID_GAME_1,
        session_id: UUID_SESS_1,
        extend_minutes: 15,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, extended: true, table_number: 4, seat_number: 2, extend_minutes: 15 });
    // Session paused credit preserved (5 prior + ~30 elapsed >= 34)
    expect(db.tables.commander_table_sessions[0].total_paused_minutes).toBeGreaterThanOrEqual(34);
    expect(Date.now() - Date.parse(db.tables.commander_seats[0].away_since)).toBeLessThan(5000);
    expect(db.tables.commander_audit_logs.some((a) => a.action === 'seat_hold_extended')).toBe(true);
  });

  it('picks up held seat, empties both seat tables, safely recounts game players, returns next_waitlist_player, and logs seat_hold_picked_up', async () => {
    const db = seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused' });
    const res = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: {
        action: 'pickup',
        venue_id: 12,
        table_number: 4,
        seat_number: 2,
        seat_id: UUID_SEAT_1,
        game_id: UUID_GAME_1,
        session_id: UUID_SESS_1,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      released: true,
      table_number: 4,
      seat_number: 2,
      next_waitlist_player: { id: 'wl-next', player_name: 'Sarah K.' },
    });
    expect(db.tables.commander_seats[0]).toMatchObject({ status: 'empty', player_id: null, player_name: null, away_since: null });
    expect(db.tables.commander_table_seats[0]).toMatchObject({ status: 'empty', player_name: null, away_status: null, away_since: null });
    expect(db.tables.commander_table_sessions[0].status).toBe('ended');
    expect(db.tables.commander_games[0].current_players).toBe(1);
    expect(db.tables.commander_audit_logs.some((a) => a.action === 'seat_hold_picked_up')).toBe(true);
  });

  it('refuses pickup with 409 when player is back actively playing, and enforces role + cross-venue guards', async () => {
    seedSeatHoldRoom({ seatStatus: 'occupied', sessionStatus: 'active' });
    const activeRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2 },
    });
    expect(activeRes.statusCode).toBe(409);

    // Dealer denied (403)
    seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused' });
    const dealerRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(dealer),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2 },
    });
    expect(dealerRes.statusCode).toBe(403);

    // Floor tightened by venue override denied (403)
    seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused', roleOverrides: { floor: { seat_waitlist: false } } });
    const restrictedRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'extend', venue_id: 12, table_number: 4, seat_number: 2 },
    });
    expect(restrictedRes.statusCode).toBe(403);

    // Cross-venue denied (403)
    const crossRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'extend', venue_id: 99, table_number: 4, seat_number: 2 },
    });
    expect(crossRes.statusCode).toBe(403);
  });

  it('rejects mismatched session_id/seat_id/closed game, clears session_id on pickup, and fails closed 409 on unused prepaid time', async () => {
    // 1. Mismatched session_id from another table cannot bypass active-seat guard
    const db1 = seedSeatHoldRoom({ seatStatus: 'occupied', sessionStatus: 'active' });
    const otherSessId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    db1.tables.commander_table_sessions.push({
      id: otherSessId,
      venue_id: 12,
      table_number: 9,
      seat_number: 1,
      player_name: 'Other Player',
      status: 'paused',
      paused_at: new Date(Date.now() - 20 * MIN).toISOString(),
      total_paused_minutes: 0,
      started_at: new Date(Date.now() - 40 * MIN).toISOString(),
    });
    const wrongSessRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2, session_id: otherSessId },
    });
    expect(wrongSessRes.statusCode).toBe(400);
    expect(db1.tables.commander_seats[0].status).toBe('occupied');
    expect(db1.tables.commander_table_sessions[0].status).toBe('active');

    // 2. Mismatched seat_id (seat_number 3 passed for seat_number 2) rejected 400
    const seat3Uuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    db1.tables.commander_seats[1].id = seat3Uuid;
    const wrongSeatRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2, seat_id: seat3Uuid },
    });
    expect(wrongSeatRes.statusCode).toBe(400);

    // 3. Closed game rejected 409
    const closedGameId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    db1.tables.commander_games.push({
      id: closedGameId,
      venue_id: 12,
      table_id: UUID_TBL_4,
      game_type: 'NLH',
      stakes: '$1/$3',
      status: 'closed',
      current_players: 0,
    });
    const closedGameRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'extend', venue_id: 12, table_number: 4, seat_number: 2, game_id: closedGameId },
    });
    expect(closedGameRes.statusCode).toBe(409);

    // 4. Cash-game paused session with unused prepaid minutes fails closed 409 (no silent forfeiture)
    const db2 = seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused' });
    db2.tables.commander_table_sessions[0].member_id = 'm-1';
    db2.tables.commander_table_sessions[0].time_allocated_minutes = 120;
    db2.tables.commander_table_sessions[0].time_added_minutes = 0;
    const prepaidRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2, session_id: UUID_SESS_1 },
    });
    expect(prepaidRes.statusCode).toBe(409);
    expect(prepaidRes.body.error).toMatch(/Unused Prepaid Minutes/i);
    expect(db2.tables.commander_table_sessions[0].status).toBe('paused');

    // 5. Pickup clears stale session_id on commander_seats
    const db3 = seedSeatHoldRoom({ seatStatus: 'away', sessionStatus: 'paused' });
    db3.tables.commander_seats[0].session_id = UUID_SESS_1;
    const okPickup = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(floor),
      body: { action: 'pickup', venue_id: 12, table_number: 4, seat_number: 2, seat_id: UUID_SEAT_1, session_id: UUID_SESS_1 },
    });
    expect(okPickup.statusCode).toBe(200);
    expect(db3.tables.commander_seats[0].session_id).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 3. FloorAttention Component Inline Extend & Pick Up Seat Controls
// ---------------------------------------------------------------------------
describe('3. FloorAttention inline overdue seat-hold buttons & overdue chip-fill deep link', () => {
  const floorStaff = { id: UUID_FLOOR, venue_id: '12', role: 'floor' };

  beforeEach(() => {
    localStorage.setItem('commander_staff', JSON.stringify(floorStaff));
  });

  it('renders 44px+ Extend 15 Min & Pick Up Seat buttons, executes both with confirm + next waitlist toast, and links overdue fills to runner tab', async () => {
    const calls = [];
    let resolvedHold = false;
    vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
      const str = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      calls.push({ url: str, method, body: opts.body ? JSON.parse(opts.body) : null });

      if (str.includes('/api/commander/floor/attention')) {
        return jsonResponse({
          success: true,
          feeds: { calls: { rows: [] }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } },
          overdue_hold_alerts: {
            rows: resolvedHold ? [] : [{
              id: 'overdue-seat-hold:4:2',
              kind: 'overdue_seat_hold',
              href: '/commander/tables?table=4&seat=2&focus=seat-hold',
              label: 'Table 4 Seat 2 Hold Overdue (22 Min)',
              detail: 'Marcus · Seat Hold Limit 15 Min',
              severity: 'high',
              rank: 1,
              tableNumber: 4,
              seatNumber: 2,
              seatId: UUID_SEAT_1,
              gameId: UUID_GAME_1,
              inlineActions: [
                { type: 'extend_seat_hold', label: 'Extend 15 Min', extendMinutes: 15, tableNumber: 4, seatNumber: 2, seatId: UUID_SEAT_1, gameId: UUID_GAME_1 },
                { type: 'pickup_seat_hold', label: 'Pick Up Seat', tableNumber: 4, seatNumber: 2, seatId: UUID_SEAT_1, gameId: UUID_GAME_1 },
              ],
            }],
          },
          overdue_fill_alerts: {
            rows: [{
              id: `overdue-chip-fill:${UUID_CALL_1}`,
              kind: 'overdue_chip_fill',
              href: `/commander/floor-calls?tab=runner&callId=${encodeURIComponent(UUID_CALL_1)}`,
              label: 'Table 8 Chip Fill Overdue (9 Min)',
              detail: 'Cage Counting · Runner Mike',
              severity: 'high',
              rank: 0,
            }],
          },
          generated_at: new Date().toISOString(),
        });
      }
      if (str.includes('/api/commander/floor/seat-hold-action') && method === 'POST') {
        const body = JSON.parse(opts.body);
        if (body.action === 'pickup') {
          resolvedHold = true;
          return jsonResponse({
            success: true,
            ok: true,
            released: true,
            table_number: 4,
            seat_number: 2,
            next_waitlist_player: { id: 'wl-1', player_name: 'Sarah K.' },
          });
        }
        return jsonResponse({ success: true, ok: true, extended: true, table_number: 4, seat_number: 2, extend_minutes: 15 });
      }
      return jsonResponse({ success: false, error: 'Not Found' }, 404);
    }));

    render(h(FloorAttention, { staff: floorStaff, tier: 'club' }));

    const fillLink = (await screen.findByText('Table 8 Chip Fill Overdue (9 Min)')).closest('a');
    expect(fillLink?.getAttribute('href')).toBe(`/commander/floor-calls?tab=runner&callId=${encodeURIComponent(UUID_CALL_1)}`);

    const extendBtn = await screen.findByRole('button', { name: 'Extend 15 Min' });
    expect(extendBtn.className).toContain('cmd-satin-btn');
    expect(extendBtn.className).toContain('min-h-[44px]');
    fireEvent.click(extendBtn);
    await waitFor(() => expect(screen.getByText('Table 4 Seat 2 Extended 15 Min')).toBeTruthy());

    // Pick Up Seat uses 2-tap confirm
    const pickupBtn = await screen.findByRole('button', { name: 'Pick Up Seat' });
    fireEvent.click(pickupBtn);
    const confirmBtn = await screen.findByRole('button', { name: 'Confirm Pick Up' });
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(screen.getByText('Table 4 Seat 2 Released - Next Waitlist: Sarah K.')).toBeTruthy());

    const postCalls = calls.filter((c) => c.url.includes('/api/commander/floor/seat-hold-action'));
    expect(postCalls.map((c) => c.body.action)).toEqual(['extend', 'pickup']);
  });
});

// ---------------------------------------------------------------------------
// 4. Chip Runner Dispatch Assignment, Business-Day Workload & SLA
// ---------------------------------------------------------------------------
describe('4. Chip runner dispatch assignment, workload SLA & FloorCallsSecondaryPanels', () => {
  const floor = staffRow(UUID_FLOOR, 42, 'floor', { display_name: 'Elena Floor' });
  const runner = staffRow(UUID_RUNNER, 42, 'brush', { display_name: 'Mike Runner' });
  const otherRunner = staffRow(UUID_OTHER_RUNNER, 99, 'brush', { display_name: 'Rival Runner' });

  it('assignRunnerToCallFillRecord & computeRunnerWorkloadAndSla aggregate business-day deliveries and overdue counts accurately', () => {
    const now = Date.parse('2026-12-12T20:00:00Z');
    const dayStart = Date.parse('2026-12-12T10:00:00Z');
    const assigned = assignRunnerToCallFillRecord(null, {
      callId: UUID_CALL_1,
      tableNumber: 8,
      runnerId: UUID_RUNNER,
      runnerName: 'Mike',
      actorName: 'Elena',
      nowIso: new Date(now - 7 * MIN).toISOString(),
    });
    expect(assigned.ok).toBe(true);
    expect(assigned.record).toMatchObject({ runner_id: UUID_RUNNER, runner_name: 'Mike', stage: 'requested' });
    expect(assignRunnerToCallFillRecord({ stage: 'delivered' }, { runnerId: UUID_RUNNER }).ok).toBe(false);

    const { runner_workload, overdue_fills } = computeRunnerWorkloadAndSla([
      // Active + overdue (8m old >= 5m)
      { call_id: UUID_CALL_1, table_number: 8, stage: 'runner_en_route', runner_id: UUID_RUNNER, runner_name: 'Mike', created_at: new Date(now - 8 * MIN).toISOString() },
      // Active + within SLA (2m old)
      { call_id: 'call-ok', table_number: 2, stage: 'cage_counting', runner_id: UUID_RUNNER, runner_name: 'Mike', created_at: new Date(now - 2 * MIN).toISOString() },
      // Completed today in 190s
      {
        call_id: UUID_CALL_2,
        table_number: 4,
        stage: 'delivered',
        runner_id: UUID_RUNNER,
        runner_name: 'Mike',
        created_at: new Date(now - 60 * MIN).toISOString(),
        runner_assigned_at: new Date(now - 60 * MIN).toISOString(),
        delivered_at: new Date(now - 60 * MIN + 190_000).toISOString(),
      },
      // Completed yesterday (before dayStart -> excluded from completed_today)
      {
        call_id: 'call-old',
        table_number: 4,
        stage: 'delivered',
        runner_id: UUID_RUNNER,
        runner_name: 'Mike',
        created_at: new Date(dayStart - 60 * MIN).toISOString(),
        delivered_at: new Date(dayStart - 55 * MIN).toISOString(),
      },
    ], { businessDayStartMs: dayStart, nowMs: now, runnerSlaMinutes: 5 });

    expect(overdue_fills).toHaveLength(1);
    expect(overdue_fills[0]).toMatchObject({ call_id: UUID_CALL_1, age_minutes: 8 });
    expect(runner_workload).toEqual([{
      runner_id: UUID_RUNNER,
      runner_name: 'Mike',
      active_fills: 2,
      completed_today: 1,
      avg_delivery_seconds: 190,
      overdue_count: 1,
    }]);
  });

  it('PATCH assign_runner verifies venue staff, persists runner fields, writes chip_fill_runner_assigned audit, and GET returns workload + available_runners', async () => {
    const nowIso = new Date().toISOString();
    const tenMinAgo = new Date(Date.now() - 10 * MIN).toISOString();
    const db = attachExtraBuilderMethods(harness.reset({
      poker_venues: [{ id: 42, timezone: 'America/Chicago', state: 'TX' }],
      commander_staff: [floor, runner, otherRunner],
      commander_time_clock: [{ staff_id: UUID_RUNNER, venue_id: 42, clock_out: null }],
      commander_floor_calls: [
        { id: UUID_CALL_1, venue_id: 42, table_number: 8, reason: 'chip_fill', status: 'pending', created_at: tenMinAgo },
      ],
      commander_venue_settings: [{
        venue_id: 42,
        updated_at: nowIso,
        desk_customization: {
          tc_config: { business_day_rollover_hour: 4, runner_sla_alert_minutes: 5 },
          floor_call_fills: {
            [UUID_CALL_1]: {
              call_id: UUID_CALL_1,
              table_number: 8,
              stage: 'cage_counting',
              created_at: tenMinAgo,
              updated_at: tenMinAgo,
            },
          },
        },
      }],
      commander_audit_logs: [],
    }));

    // Cross-venue runner rejected with 403
    const badRunner = await call(callFillStatusHandler, {
      method: 'PATCH',
      headers: await staffHeader(floor),
      body: { action: 'assign_runner', call_id: UUID_CALL_1, runner_id: UUID_OTHER_RUNNER, runner_name: 'Rival' },
    });
    expect(badRunner.statusCode).toBe(403);

    // Malformed non-UUID call_id on stage advance fails closed 400 instead of 500
    const badCallId = await call(callFillStatusHandler, {
      method: 'PATCH',
      headers: await staffHeader(floor),
      body: { call_id: 'not-a-valid-uuid', stage: 'cage_counting' },
    });
    expect(badCallId.statusCode).toBe(400);

    // Valid runner assignment succeeds
    const okAssign = await call(callFillStatusHandler, {
      method: 'PATCH',
      headers: await staffHeader(floor),
      body: { action: 'assign_runner', call_id: UUID_CALL_1, runner_id: UUID_RUNNER, runner_name: 'Mike Runner' },
    });
    expect(okAssign.statusCode).toBe(200);
    expect(okAssign.body.data.fill_status).toMatchObject({
      call_id: UUID_CALL_1,
      stage: 'cage_counting',
      runner_id: UUID_RUNNER,
      runner_name: 'Mike Runner',
    });
    expect(okAssign.body.data.fill_status.runner_assigned_at).toBeTruthy();
    expect(db.tables.commander_audit_logs.some((a) => a.action === 'chip_fill_runner_assigned')).toBe(true);

    // GET returns runner_workload, overdue_fills, available_runners (clocked-in first)
    const getRes = await call(callFillStatusHandler, {
      method: 'GET',
      headers: await staffHeader(floor),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.overdue_fills).toHaveLength(1);
    expect(getRes.body.data.runner_workload[0]).toMatchObject({
      runner_id: UUID_RUNNER,
      runner_name: 'Mike Runner',
      active_fills: 1,
      overdue_count: 1,
    });
    expect(getRes.body.data.available_runners[0]).toMatchObject({
      id: UUID_RUNNER,
      display_name: 'Mike Runner',
      clocked_in: true,
    });
    // Ensure route uses fetchVenueBusinessContext (never raw fetchVenueTimeZone)
    const apiSrc = readSrc('pages/api/floor/call-fill-status.js');
    expect(apiSrc).toContain('fetchVenueBusinessContext');
    expect(apiSrc).not.toContain('fetchVenueTimeZone');
  });

  it('renders Runner Workload Strip, Assign Runner selector, and dynamic SLA badge in FloorCallsSecondaryPanels, and wires useFloorWriteRecovery in floor-calls.js', () => {
    const onAssign = vi.fn();
    const now = Date.parse('2026-12-12T20:00:00Z');
    const stubIcon = () => null;
    render(h(FloorCallsSecondaryPanels, {
      mode: 'runner',
      runnerCalls: [{
        id: UUID_CALL_1,
        table_number: 8,
        reason: 'chip_fill',
        priority: 'high',
        status: 'pending',
        created_at: new Date(now - 7 * MIN).toISOString(),
        fill_status: { call_id: UUID_CALL_1, stage: 'cage_counting', runner_id: null, runner_name: null, created_at: new Date(now - 7 * MIN).toISOString() },
      }],
      runnerWorkload: [{
        runner_id: UUID_RUNNER,
        runner_name: 'Mike',
        active_fills: 2,
        completed_today: 3,
        avg_delivery_seconds: 190,
        overdue_count: 1,
      }],
      availableRunners: [{ id: UUID_RUNNER, display_name: 'Mike', role: 'brush', clocked_in: true }],
      runnerSlaMinutes: 5,
      staff: floor,
      now,
      priorityConfig: { high: { label: 'High', bg: '#0A1829', color: '#22D3EE', border: '#22D3EE' } },
      statusConfig: { pending: { label: 'Pending', color: '#EF4444', icon: stubIcon } },
      reasonCfg: () => ({ label: 'Chip Fill', color: '#22D3EE', icon: stubIcon }),
      elapsedSeconds: (dt, n) => Math.floor((n - Date.parse(dt)) / 1000),
      formatElapsed: () => '7m 00s',
      getResponderDisplay: () => '',
      onUpdateCall: vi.fn(),
      onMarkDelivered: vi.fn(),
      onCancelCall: vi.fn(),
      onAdvanceFill: vi.fn(),
      onAssignRunner: onAssign,
    }));

    expect(screen.getByText(/Mike: 2 Active · Avg 3m 10s/)).toBeTruthy();
    expect(screen.getByText('SLA Over 5m')).toBeTruthy();
    const select = screen.getByLabelText('Assign Runner For Table 8');
    fireEvent.change(select, { target: { value: UUID_RUNNER } });
    expect(onAssign).toHaveBeenCalledWith(expect.objectContaining({ id: UUID_CALL_1 }), UUID_RUNNER, 'Mike');

    const pageSrc = readSrc('pages/commander/floor-calls.js');
    expect(pageSrc).toContain('useFloorWriteRecovery');
    expect(pageSrc).toContain('FloorWriteRecoveryBanner');
    expect(pageSrc).toContain('useUrgentAlertCue');
    expect(pageSrc).toContain('Sound Alerts On');
    expect(pageSrc).toContain('Sound Alerts Muted');
  });
});

// ---------------------------------------------------------------------------
// 5. Loud-Room Visual Flash + Opt-In Web Audio Chime
// ---------------------------------------------------------------------------
describe('5. Loud-Room Visual Flash & Opt-In Web Audio Chime (floorUrgentAlertCue.js)', () => {
  it('skips initial mount without false-flashing, flashes 3500ms on new urgent ID, and plays chime only when opted in', () => {
    vi.useFakeTimers();
    const oscStarts = [];
    class FakeAudioContext {
      constructor() {
        this.currentTime = 0;
        this.state = 'running';
        this.destination = {};
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: (t) => oscStarts.push(t),
          stop: vi.fn(),
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
      close() { return Promise.resolve(); }
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);

    let api;
    function Harness({ urgentIds }) {
      api = useUrgentAlertCue({ urgentIds, storageKey: 'test_sound_v12' });
      return h('div', { 'data-flashing': String(api.flashing), 'data-sound': String(api.soundEnabled) }, api.announcement);
    }

    const { rerender } = render(h(Harness, { urgentIds: ['call:initial'] }));
    // Initial mount MUST NOT false-flash or play chime
    expect(api.flashing).toBe(false);
    expect(api.soundEnabled).toBe(false);
    expect(oscStarts).toHaveLength(0);

    // New urgent ID arrives while muted -> flashes 3500ms, zero audio
    rerender(h(Harness, { urgentIds: ['call:initial', 'call:new-1'] }));
    expect(api.flashing).toBe(true);
    expect(oscStarts).toHaveLength(0);

    act(() => { vi.advanceTimersByTime(URGENT_FLASH_DURATION_MS + 50); });
    expect(api.flashing).toBe(false);

    // Opt in to sound alerts -> persisted in localStorage
    act(() => { api.toggleSound(); });
    expect(api.soundEnabled).toBe(true);
    expect(localStorage.getItem('test_sound_v12')).toBe('on');

    // Second brand-new urgent ID -> flashes AND plays 2-tone Web Audio chime
    rerender(h(Harness, { urgentIds: ['call:initial', 'call:new-1', 'fill:new-2'] }));
    expect(api.flashing).toBe(true);
    expect(oscStarts).toHaveLength(2);

    // Test cue works cleanly
    act(() => { api.triggerTestCue(); });
    expect(oscStarts.length).toBeGreaterThanOrEqual(4);
    expect(playUrgentChime()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Pit Boss Wallboard TV Display & Display Launch Links
// ---------------------------------------------------------------------------
describe('6. Pit Boss Wallboard TV integration & launch links', () => {
  it('buildWallboardModel surfaces overdueHolds, overdueFills, KPI counts, and normalizes density modes', () => {
    expect(WALLBOARD_DENSITY_MODES).toEqual(['compact', 'standard', 'large']);
    expect(normalizeWallboardDensity('LARGE')).toBe('large');
    expect(normalizeWallboardDensity('compact')).toBe('compact');
    expect(normalizeWallboardDensity('invalid')).toBe('standard');

    const model = buildWallboardModel({
      tables: [{ id: 't1', table_number: 1, status: 'in_use', max_seats: 9, current_players: 7 }],
      attention: {
        feeds: { calls: { rows: [] } },
        overdue_hold_alerts: { rows: [{ id: 'h1', tableNumber: 1, seatNumber: 4, playerName: 'Marcus', elapsedMinutes: 20, label: 'Table 1 Seat 4 Hold Overdue (20 Min)' }] },
        overdue_fill_alerts: { rows: [{ id: 'f1', callId: UUID_CALL_1, tableNumber: 1, stage: 'cage_counting', runnerName: 'Mike', elapsedMinutes: 8, label: 'Table 1 Chip Fill Overdue (8 Min)' }] },
      },
      waitlist: [],
      nowMs: Date.now(),
    });
    expect(model.kpis.overdue_holds).toBe(1);
    expect(model.kpis.overdue_fills).toBe(1);
    expect(model.overdueHolds).toHaveLength(1);
    expect(model.overdueFills).toHaveLength(1);
  });

  it('wires useTvScreen, ?tv=1 auto-hide bar, density selector, urgent chime/flash, and launch links in tables.js & dealers.js', () => {
    const wbSrc = readSrc('pages/commander/displays/floor-wallboard.js');
    expect(wbSrc).toContain('useTvScreen');
    expect(wbSrc).toContain('useUrgentAlertCue');
    expect(wbSrc).toContain('data-tv-control-bar="true"');
    expect(wbSrc).toContain('Wallboard Density');
    expect(wbSrc).toContain('Sound Alerts On');
    expect(wbSrc).toContain('Sound Alerts Muted');
    expect(wbSrc).toContain('Overdue Floor Alerts');
    expect(wbSrc).not.toMatch(/<button[\s>]/);

    const tablesSrc = readSrc('pages/commander/displays/tables.js');
    expect(tablesSrc).toContain('Pit Boss Wallboard');
    expect(tablesSrc).toContain('/commander/displays/floor-wallboard');
    expect(tablesSrc).toContain('!isTvMode');

    const dealersSrc = readSrc('pages/commander/displays/dealers.js');
    expect(dealersSrc).toContain('Pit Boss Wallboard');
    expect(dealersSrc).toContain('/commander/displays/floor-wallboard');
    expect(dealersSrc).toContain('!isTvMode');
    expect(dealersSrc).not.toMatch(/<button[\s>]/);
  });
});

// ---------------------------------------------------------------------------
// 7. Settings API & UI Thresholds Persistence & Validation
// ---------------------------------------------------------------------------
describe('7. Settings API & UI floor alert thresholds', () => {
  const mgr = staffRow(UUID_MGR, 12, 'manager', { display_name: 'Manager Pat' });

  it('persists, hydrates, and strictly validates overdue hold, meal break, and runner SLA settings', async () => {
    const db = attachExtraBuilderMethods(harness.reset({
      commander_staff: [mgr],
      poker_venues: [{ id: 12, name: 'Test Room', timezone: 'America/Chicago', state: 'TX' }],
      commander_venue_settings: [{
        venue_id: 12,
        room_open: true,
        updated_at: '2026-12-12T18:00:00Z',
        desk_customization: { tc_config: {} },
      }],
      commander_audit_logs: [],
    }));

    // Default hydration on GET
    const getDefaults = await call(settingsHandler, { method: 'GET', headers: await staffHeader(mgr) });
    expect(getDefaults.statusCode).toBe(200);
    expect(getDefaults.body.data).toMatchObject({
      floor_alert_overdue_holds_enabled: true,
      seat_hold_alert_minutes: 15,
      meal_break_alert_minutes: 45,
      floor_alert_runner_sla_enabled: true,
      runner_sla_alert_minutes: 5,
    });

    // Valid PUT saves all 5 settings into tc_config
    const putOk = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(mgr),
      body: {
        floor_alert_overdue_holds_enabled: false,
        seat_hold_alert_minutes: 20,
        meal_break_alert_minutes: 60,
        floor_alert_runner_sla_enabled: true,
        runner_sla_alert_minutes: 8,
      },
    });
    expect(putOk.statusCode).toBe(200);
    expect(putOk.body.data).toMatchObject({
      floor_alert_overdue_holds_enabled: false,
      seat_hold_alert_minutes: 20,
      meal_break_alert_minutes: 60,
      floor_alert_runner_sla_enabled: true,
      runner_sla_alert_minutes: 8,
    });
    expect(db.tables.commander_venue_settings[0].desk_customization.tc_config).toMatchObject({
      floor_alert_overdue_holds_enabled: false,
      seat_hold_alert_minutes: 20,
      meal_break_alert_minutes: 60,
      floor_alert_runner_sla_enabled: true,
      runner_sla_alert_minutes: 8,
    });

    // Out-of-bounds values rejected with 400
    for (const badBody of [
      { seat_hold_alert_minutes: 4 },
      { seat_hold_alert_minutes: 121 },
      { meal_break_alert_minutes: 9 },
      { meal_break_alert_minutes: 181 },
      { runner_sla_alert_minutes: 0 },
      { runner_sla_alert_minutes: 31 },
      { floor_alert_overdue_holds_enabled: 'yes' },
      { floor_alert_runner_sla_enabled: 'no' },
    ]) {
      const badRes = await call(settingsHandler, {
        method: 'PUT',
        headers: await staffHeader(mgr),
        body: badBody,
      });
      expect(badRes.statusCode, JSON.stringify(badBody)).toBe(400);
    }

    // Settings UI renders all 5 controls
    const settingsUi = readSrc('src/components/commander/settings/SettingsSecondarySections.jsx');
    expect(settingsUi).toContain('Overdue Seat Hold & Meal Break Alerts');
    expect(settingsUi).toContain('Seat Hold Alert Threshold (Minutes)');
    expect(settingsUi).toContain('Meal Break Alert Threshold (Minutes)');
    expect(settingsUi).toContain('Chip Runner SLA Overdue Alerts');
    expect(settingsUi).toContain('Runner SLA Alert Threshold (Minutes)');
  });
});
