import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockState, mockGuardStaff, mockGuardManager, mockGuardStaffOrTvRead, mockSetDeskKey } = vi.hoisted(() => {
  const state = {
    settingsDesk: {},
    displays: [],
    activityLogs: [],
    dedicatedRows: [],
    handoffs: [],
    tables: [],
    games: [],
    incidents: [],
    promos: [],
    floorCalls: [],
    members: [],
    staffRoster: [],
  };
  return {
    mockState: state,
    mockGuardStaff: vi.fn(),
    mockGuardManager: vi.fn(),
    mockGuardStaffOrTvRead: vi.fn(),
    mockSetDeskKey: vi.fn(),
  };
});

function buildQuery(table) {
  const filters = [];
  let updatePayload = null;
  let insertPayload = null;
  let isCountHead = false;
  const q = {
    select(_cols, opts) {
      if (opts && opts.head) isCountHead = true;
      return q;
    },
    eq(col, val) { filters.push({ op: 'eq', col, val }); return q; },
    neq(col, val) { filters.push({ op: 'neq', col, val }); return q; },
    in(col, vals) { filters.push({ op: 'in', col, val: vals }); return q; },
    gt(col, val) { filters.push({ op: 'gt', col, val }); return q; },
    or() { return q; },
    order() { return q; },
    limit() { return q; },
    range() { return q; },
    update(payload) { updatePayload = payload; return q; },
    insert(payload) { insertPayload = payload; return q; },
    maybeSingle() {
      return Promise.resolve(runQuery(true));
    },
    then(resolve, reject) {
      return Promise.resolve(runQuery(false)).then(resolve, reject);
    },
  };

  function matchRows(rows) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.op === 'eq') return String(row[f.col]) === String(f.val);
        if (f.op === 'neq') return String(row[f.col]) !== String(f.val);
        if (f.op === 'in') return Array.isArray(f.val) && f.val.map(String).includes(String(row[f.col]));
        if (f.op === 'gt') return Number(row[f.col] || 0) > Number(f.val);
        return true;
      })
    );
  }

  function runQuery(single) {
    if (table === 'commander_venue_settings') {
      return { data: { desk_customization: mockState.settingsDesk }, error: null };
    }
    if (table === 'commander_activity_log' && insertPayload) {
      mockState.activityLogs.push(insertPayload);
      return { data: insertPayload, error: null };
    }
    if (table === 'commander_table_displays') {
      if (updatePayload) {
        const matched = matchRows(mockState.displays);
        for (const r of matched) {
          Object.assign(r, updatePayload);
        }
        return { data: single ? (matched[0] || null) : matched, error: null };
      }
      const matched = matchRows(mockState.displays);
      return { data: single ? (matched[0] || null) : matched, error: null };
    }
    if (table === 'commander_waitlist') {
      if (isCountHead) return { count: 0, data: null, error: null };
      return { data: [], error: null };
    }
    if (table === 'commander_shift_handoffs') {
      if (insertPayload) {
        const created = { id: 'ho-1', status: 'pending', created_at: new Date().toISOString(), ...insertPayload };
        mockState.handoffs.unshift(created);
        return { data: single ? created : [created], error: null };
      }
      return { data: single ? (mockState.handoffs[0] || null) : mockState.handoffs, error: null };
    }
    if (table === 'commander_tables') return { data: mockState.tables, error: null };
    if (table === 'commander_games') return { data: mockState.games, error: null };
    if (table === 'commander_incidents') return { data: mockState.incidents, error: null };
    if (table === 'commander_promotions') return { data: mockState.promos, error: null };
    if (table === 'commander_floor_calls') return { data: mockState.floorCalls, error: null };
    if (table === 'commander_members') return { data: mockState.members, error: null };
    if (table === 'commander_staff') return { data: mockState.staffRoster, error: null };
    if (table === 'commander_cashier_drawers') return { data: mockState.drawers || [], error: null };
    if (table === 'commander_cage_transactions') return { data: [], error: null };
    return { data: single ? null : [], error: null };
  }

  return q;
}

const mockSupabase = {
  from: (table) => buildQuery(table),
  rpc: vi.fn(async () => ({ data: null, error: null })),
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockSupabase,
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-key',
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: (...args) => mockGuardStaff(...args),
  guardManager: (...args) => mockGuardManager(...args),
  verifyPin: vi.fn(),
}));
vi.mock('../../src/lib/commander/deviceCredential', () => ({
  guardStaffOrTvRead: (...args) => mockGuardStaffOrTvRead(...args),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: vi.fn(async () => ({ available: false, rows: [] })),
  insertDedicatedRow: vi.fn(async (_sb, _tbl, row) => {
    mockState.dedicatedRows.push(row);
    return { ok: true };
  }),
  updateDedicatedRow: vi.fn(async () => ({ ok: true })),
  toVenueIdInt: (v) => Number(v) || 1,
}));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({
  setDeskKey: (...args) => mockSetDeskKey(...args),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/cageReport', () => ({
  buildCageZReport: () => ({ total_buy_ins: 0, total_cash_outs: 0, net_drop: 0, expected_cash_drawer: 0, opening_bank: 0 }),
  openingBankForDay: () => null,
  readCageTransactions: async () => [],
  readSnapshotRows: async (fn) => {
    const res = await fn();
    return Array.isArray(res?.data) ? res.data : [];
  },
  roundMoney: (n) => Math.round((Number(n) || 0) * 100) / 100,
  classifyCashTxType: () => null,
}));

import takeoverHandler from '../../pages/api/displays/takeover';
import shiftHandoffHandler, { normalizeHandoff } from '../../pages/api/shift-handoff';
import {
  DEFAULT_TV_AUTOMATION,
  normalizeTvAutomation,
  maybeTriggerAutomatedTvTakeover,
} from '../../src/lib/commander/tvAutoTakeover';
import { playZonePaCallout } from '../../src/lib/commander/tvAudio';
import { TV_REALTIME_EVENTS } from '../../src/lib/commander/tvRealtime';

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

function setNestedDeskKey(pathArr, value) {
  let cursor = mockState.settingsDesk;
  for (let i = 0; i < pathArr.length - 1; i += 1) {
    const k = pathArr[i];
    if (!cursor[k] || typeof cursor[k] !== 'object') cursor[k] = {};
    cursor = cursor[k];
  }
  cursor[pathArr[pathArr.length - 1]] = value;
}

describe('Phase E — TV Ops Automation, Floor PA, Fleet Undo & Shift Handoff Health', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.settingsDesk = { tc_config: {} };
    mockState.displays = [];
    mockState.activityLogs = [];
    mockState.dedicatedRows = [];
    mockState.handoffs = [];
    mockState.tables = [];
    mockState.games = [];
    mockState.incidents = [];
    mockState.promos = [];
    mockState.floorCalls = [];
    mockState.members = [];
    mockState.staffRoster = [];

    const mgr = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Alice Manager' };
    mockGuardStaff.mockResolvedValue(mgr);
    mockGuardManager.mockResolvedValue(mgr);
    mockGuardStaffOrTvRead.mockResolvedValue(mgr);
    mockSetDeskKey.mockImplementation(async (_sb, { path: p, value }) => {
      setNestedDeskKey(p, value);
      return { error: null };
    });
  });

  it('normalizes all 5 TV automation flags and triggers automated takeovers strictly when enabled', async () => {
    expect(DEFAULT_TV_AUTOMATION).toMatchObject({
      auto_dim_when_room_closed: false,
      auto_high_hand_takeover: false,
      auto_bbj_takeover: false,
      auto_tournament_takeover: false,
      auto_new_game_takeover: false,
    });
    expect(normalizeTvAutomation({ auto_bbj_takeover: true, auto_new_game_takeover: true })).toMatchObject({
      auto_bbj_takeover: true,
      auto_new_game_takeover: true,
      auto_tournament_takeover: false,
    });

    // Disabled by default -> does not trigger
    const skipped = await maybeTriggerAutomatedTvTakeover(mockSupabase, {
      venueId: 101,
      flagKey: 'auto_bbj_takeover',
      kind: 'bbj',
      headline: 'Bad Beat Jackpot Hit!',
      amount: '$25,000',
    });
    expect(skipped.triggered).toBe(false);

    // Enable auto_bbj_takeover -> triggers and persists takeover cleanly
    mockState.settingsDesk.tc_config.tv_automation = { auto_bbj_takeover: true };
    const fired = await maybeTriggerAutomatedTvTakeover(mockSupabase, {
      venueId: 101,
      flagKey: 'auto_bbj_takeover',
      kind: 'bbj',
      headline: 'Bad Beat Jackpot Hit!',
      amount: '$25,000',
      durationSeconds: 30,
    });
    expect(fired.triggered).toBe(true);
    expect(fired.takeover.kind).toBe('bbj');
    expect(fired.takeover.automated_by).toBe('auto_bbj_takeover');
    expect(mockState.settingsDesk.tc_config.tv_takeover.headline).toBe('Bad Beat Jackpot Hit!');
    expect(mockState.dedicatedRows.length).toBe(1);
  });

  it('persists all 5 automation flags, Floor Voice PA, and persist_until_cleared emergency via /api/displays/takeover', async () => {
    const resAuto = makeRes();
    await takeoverHandler(
      {
        method: 'POST',
        body: {
          venue_id: 101,
          action: 'set_tv_automation',
          auto_bbj_takeover: true,
          auto_tournament_takeover: true,
          auto_new_game_takeover: true,
        },
        query: {},
      },
      resAuto
    );
    expect(resAuto.statusCode).toBe(200);
    expect(resAuto.body.data.tv_automation).toMatchObject({
      auto_bbj_takeover: true,
      auto_tournament_takeover: true,
      auto_new_game_takeover: true,
    });

    const resPa = makeRes();
    await takeoverHandler(
      {
        method: 'POST',
        body: {
          venue_id: 101,
          action: 'announce_audio',
          message: 'Waitlist Registration Is Now Open',
          target_zone: 'cash_floor',
          chime: true,
        },
        query: {},
      },
      resPa
    );
    expect(resPa.statusCode).toBe(200);
    expect(resPa.body.data.pa_callout.message).toBe('Waitlist Registration Is Now Open');
    expect(resPa.body.data.pa_callout.target_zone).toBe('cash_floor');

    const resEmerg = makeRes();
    await takeoverHandler(
      {
        method: 'POST',
        body: {
          venue_id: 101,
          priority: 'emergency',
          headline: 'Weather Shelter Advisory',
          subtext: 'Follow Floor Staff',
        },
        query: {},
      },
      resEmerg
    );
    expect(resEmerg.statusCode).toBe(200);
    expect(resEmerg.body.data.emergency_notice.persist_until_cleared).toBe(true);

    const resGet = makeRes();
    await takeoverHandler({ method: 'GET', query: { venue_id: 101 } }, resGet);
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.data.active_pa_callout.message).toBe('Waitlist Registration Is Now Open');
    expect(resGet.body.data.active_emergency.persist_until_cleared).toBe(true);
    expect(resGet.body.data.tv_automation.auto_bbj_takeover).toBe(true);
  });

  it('auto-snapshots TVs before reset_all_tvs and restores exact prior modes/zones on undo_last_fleet_action', async () => {
    mockState.displays = [
      {
        device_id: 'tv-main-1',
        device_name: 'Main Wall 1',
        device_type: 'tv',
        venue_id: 101,
        display_mode: 'promotions',
        rotation_screens: ['promotions', 'leaderboard'],
        rotation_interval: 45,
        clock_tournament_id: null,
        config: { zone: 'cash_floor', dim_mode: 'oled_black' },
      },
    ];

    const resReset = makeRes();
    await takeoverHandler(
      { method: 'POST', body: { venue_id: 101, action: 'reset_all_tvs' }, query: {} },
      resReset
    );
    expect(resReset.statusCode).toBe(200);
    expect(resReset.body.data.last_fleet_snapshot).toMatchObject({
      device_count: 1,
      label: 'Reset All TVs To Standard',
    });
    expect(mockState.displays[0].display_mode).toBe('rotation');

    const resUndo = makeRes();
    await takeoverHandler(
      { method: 'POST', body: { venue_id: 101, action: 'undo_last_fleet_action' }, query: {} },
      resUndo
    );
    expect(resUndo.statusCode).toBe(200);
    expect(resUndo.body.data.restored_count).toBe(1);
    expect(mockState.displays[0].display_mode).toBe('promotions');
    expect(mockState.displays[0].rotation_screens).toEqual(['promotions', 'leaderboard']);
    expect(mockState.displays[0].rotation_interval).toBe(45);
    expect(mockState.displays[0].config.zone).toBe('cash_floor');
    expect(mockState.displays[0].config.dim_mode).toBe('oled_black');
    expect(mockState.displays[0].config.force_reload_nonce).toBeTruthy();

    // Second undo returns 404 once snapshot is consumed
    const resUndoAgain = makeRes();
    await takeoverHandler(
      { method: 'POST', body: { venue_id: 101, action: 'undo_last_fleet_action' }, query: {} },
      resUndoAgain
    );
    expect(resUndoAgain.statusCode).toBe(404);
  });

  it('dedupes zone-targeted Floor PA callouts and enforces zone boundaries', () => {
    const claimed = new Set();
    const cashTv = { config: { zone: 'cash_floor', audio_chimes: false, voice_callouts: false } };
    const tournTv = { config: { zone: 'tournament_hall', audio_chimes: false, voice_callouts: false } };
    const payload = {
      id: 'pa-101',
      message: 'Seat Open On Table 4',
      target_zone: 'cash_floor',
      expires_at: new Date(Date.now() + 60000).toISOString(),
    };

    const wrongZone = playZonePaCallout(payload, tournTv, { claimedIds: claimed });
    expect(wrongZone).toEqual({ played: false, reason: 'zone_mismatch' });
    expect(claimed.has('pa-101')).toBe(false);

    const first = playZonePaCallout(payload, cashTv, { claimedIds: claimed });
    expect(claimed.has('pa-101')).toBe(true);
    expect(first.played).toBe(false); // audio prefs off in test env, still claimed once

    const duplicate = playZonePaCallout(payload, cashTv, { claimedIds: claimed });
    expect(duplicate).toEqual({ played: false, reason: 'duplicate' });
  });

  it('includes proactive TV fleet health in Shift Handoff live_preview, saved snapshot, and normalizeHandoff', async () => {
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    mockState.displays = [
      { device_id: 'tv-1', device_name: 'Waitlist Wall', device_type: 'tv', venue_id: 101, is_online: true, last_heartbeat: nowIso, config: { telemetry: { hdmi_connected: true } } },
      { device_id: 'tv-2', device_name: 'Bar TV', device_type: 'tv', venue_id: 101, is_online: true, last_heartbeat: nowIso, config: { telemetry: { hdmi_connected: false } } },
      { device_id: 'tv-3', device_name: 'Lobby TV', device_type: 'tv', venue_id: 101, is_online: true, last_heartbeat: staleIso, config: {} },
      { device_id: 'tv-pair-ABC123', device_name: 'Pending Beacon', device_type: 'tv_pending', venue_id: 101, is_online: true, last_heartbeat: nowIso, config: {} },
      { device_id: 'tab-1', device_name: 'Table 1 Tablet', device_type: 'tablet', venue_id: 101, is_online: false, last_heartbeat: staleIso, config: {} },
    ];

    mockState.drawers = [
      { id: 'd-1', staff_name: 'Sam', status: 'open', opening_cash: 300 },
      { id: 'd-2', staff_name: 'Kim', status: 'closed', opening_cash: 200, expected_cash: 450, counted_cash: 445, variance: -5 },
    ];
    const resGet = makeRes();
    await shiftHandoffHandler({ method: 'GET', query: { venue_id: 101, include_live: '1' } }, resGet);
    expect(resGet.statusCode).toBe(200);
    // The incoming shift sees each drawer; an open one keeps its count blind (2026-12-18).
    expect(resGet.body.data.live_preview.cage_summary.drawers).toEqual([
      { staff_name: 'Sam', status: 'open', opening_cash: 300, expected_cash: null, counted_cash: null, variance: null },
      { staff_name: 'Kim', status: 'closed', opening_cash: 200, expected_cash: 450, counted_cash: 445, variance: -5 },
    ]);
    expect(resGet.body.data.live_preview.tv_fleet).toEqual({
      total: 3,
      online: 2,
      offline: 1,
      degraded: 1,
      hdmi_off: 1,
      offline_names: ['Lobby TV'],
      degraded_names: ['Bar TV'],
    });

    const resPost = makeRes();
    await shiftHandoffHandler(
      { method: 'POST', body: { venue_id: 101, notes: 'Smooth shift' }, query: {} },
      resPost
    );
    expect(resPost.statusCode).toBe(201);
    expect(resPost.body.data.handoff.tv_fleet_snapshot).toMatchObject({
      total: 3,
      online: 2,
      offline: 1,
      hdmi_off: 1,
    });

    const norm = normalizeHandoff({ id: 'h-x', table_snapshot: { tables: [], tv_fleet: { total: 2, online: 2, offline: 0 } } });
    expect(norm.tv_fleet_snapshot).toEqual({ total: 2, online: 2, offline: 0 });
  });

  it('locks Phase E wiring contracts against accidental regression', () => {
    expect(TV_REALTIME_EVENTS).toContain('pa_callout');

    const root = process.cwd();
    const jackpotSrc = fs.readFileSync(path.join(root, 'pages/api/promotions/jackpot-ledger.js'), 'utf8');
    expect(jackpotSrc).toContain('maybeTriggerAutomatedTvTakeover');
    expect(jackpotSrc).toContain("flagKey: 'auto_bbj_takeover'");

    const ftSrc = fs.readFileSync(path.join(root, 'pages/api/tournaments/[id]/final-table.js'), 'utf8');
    expect(ftSrc).toContain('maybeTriggerAutomatedTvTakeover');
    expect(ftSrc).toContain("flagKey: 'auto_tournament_takeover'");

    const gamesSrc = fs.readFileSync(path.join(root, 'pages/api/games/index.js'), 'utf8');
    expect(gamesSrc).toContain('maybeTriggerAutomatedTvTakeover');
    expect(gamesSrc).toContain("flagKey: 'auto_new_game_takeover'");

    const tplSrc = fs.readFileSync(path.join(root, 'pages/api/displays/templates.js'), 'utf8');
    expect(tplSrc).toContain('tv_last_fleet_snapshot');

    const overlaySrc = fs.readFileSync(path.join(root, 'src/components/commander/displays/TvTakeoverOverlay.jsx'), 'utf8');
    expect(overlaySrc).toContain('setClosedHoursWakeLock(false)');
    expect(overlaySrc).toContain('playZonePaCallout');

    const hbSrc = fs.readFileSync(path.join(root, 'src/hooks/useDisplayHeartbeat.js'), 'utf8');
    expect(hbSrc).toContain("'pa_callout'");
    expect(hbSrc).toContain('playZonePaCallout');

    const hubSrc = fs.readFileSync(path.join(root, 'pages/commander/displays/index.js'), 'utf8');
    expect(hubSrc).toContain('tv-floor-pa-form');
    expect(hubSrc).toContain('tv-undo-last-fleet-action-btn');
    expect(hubSrc).toContain('tv-version-drift-banner');
    expect(hubSrc).toContain('auto_bbj_takeover');
    expect(hubSrc).toContain('auto_tournament_takeover');
    expect(hubSrc).toContain('auto_new_game_takeover');
  });
});
