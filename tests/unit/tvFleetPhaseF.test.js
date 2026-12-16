import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { mockState, mockGuardStaff, mockGuardManager, mockGuardStaffOrTvRead, mockSetDeskKey } = vi.hoisted(() => {
  const state = {
    settingsDesk: { tc_config: {} },
    roomOpen: true,
    displays: [],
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
  const q = {
    select() { return q; },
    eq(col, val) { filters.push({ op: 'eq', col, val }); return q; },
    neq(col, val) { filters.push({ op: 'neq', col, val }); return q; },
    order() { return q; },
    limit() { return q; },
    update(payload) { updatePayload = payload; return q; },
    maybeSingle() { return Promise.resolve(runQuery(true)); },
    then(resolve, reject) { return Promise.resolve(runQuery(false)).then(resolve, reject); },
  };
  function matchRows(rows) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.op === 'eq') return String(row[f.col]) === String(f.val);
        if (f.op === 'neq') return String(row[f.col]) !== String(f.val);
        return true;
      })
    );
  }
  function runQuery(single) {
    if (table === 'commander_venue_settings') {
      return { data: { room_open: mockState.roomOpen, desk_customization: mockState.settingsDesk }, error: null };
    }
    if (table === 'commander_table_displays') {
      const matched = matchRows(mockState.displays);
      if (updatePayload) {
        for (const row of matched) Object.assign(row, updatePayload);
      }
      return { data: single ? (matched[0] || null) : matched, error: null };
    }
    return { data: single ? null : [], error: null };
  }
  return q;
}

const mockSupabase = {
  from: (table) => buildQuery(table),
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
}));
vi.mock('../../src/lib/commander/deviceCredential', () => ({
  guardStaffOrTvRead: (...args) => mockGuardStaffOrTvRead(...args),
  extractPairingId: () => null,
  revokeSingleDeviceCredential: vi.fn(),
}));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({
  setDeskKey: (...args) => mockSetDeskKey(...args),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));
vi.mock('../../src/lib/commander/periodMetrics', () => ({
  computePeriodMetrics: vi.fn(async () => ({
    total_players: 10,
    cash_players: 8,
    tournament_entries: 2,
    table_hours: 12,
    seat_hours: 96,
    tournaments_run: 1,
    revenue: 500,
    revenue_breakdown: {},
  })),
  pctDelta: () => 0,
  mergeIntervalsMs: () => 0,
}));
vi.mock('../../src/lib/commander/accountingPeriodLock', () => ({
  readVenueAdjustmentsDelta: vi.fn(async () => ({ adjustments_net_delta: 0 })),
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
}));

import configHandler from '../../pages/api/displays/[deviceId]/config';
import slidesHandler from '../../pages/api/displays/slides';
import reportsSummaryHandler from '../../pages/api/reports/summary';
import {
  normalizeWallSlice,
  partitionItemsForWallSlice,
  normalizeFallbackScreen,
  normalizeTvAutomation,
} from '../../src/lib/commander/displayPrefs';
import {
  mergeDailySlideImpressions,
  mergeZoneSlideImpressions,
  sumRecentDailyImpressions,
  buildSlideProofOfPlayCsv,
} from '../../src/lib/commander/tvSlides';
import { exportWallTemplate, validateWallTemplate } from '../../src/lib/commander/tvWallTemplates';

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

describe('Phase F — Wall Spanning, Smart Fallback, Low-Bandwidth, Visual Tiles, Daily/Zone Proof-of-Play & Digest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.settingsDesk = { tc_config: {} };
    mockState.roomOpen = true;
    mockState.displays = [];
    const mgr = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Alice Manager' };
    mockGuardStaff.mockResolvedValue(mgr);
    mockGuardManager.mockResolvedValue(mgr);
    mockGuardStaffOrTvRead.mockResolvedValue(mgr);
    mockSetDeskKey.mockResolvedValue({ error: null });
  });

  it('deterministically partitions waitlist games across 2-screen and 3-screen walls with zero drops or duplicates', () => {
    expect(normalizeWallSlice('1/2')).toBe('1/2');
    expect(normalizeWallSlice('3/3')).toBe('3/3');
    expect(normalizeWallSlice('9/9')).toBeNull();
    expect(normalizeFallbackScreen('promotions')).toBe('promotions');
    expect(normalizeFallbackScreen('bogus')).toBeNull();

    const games = ['NLH 1/3', 'NLH 2/5', 'PLO 1/2', 'PLO 5/5', 'LHE 4/8'];
    const p1 = partitionItemsForWallSlice(games, '1/2');
    const p2 = partitionItemsForWallSlice(games, '2/2');
    expect(p1.active).toBe(true);
    expect(p1.items).toEqual(['NLH 1/3', 'NLH 2/5', 'PLO 1/2']);
    expect(p2.items).toEqual(['PLO 5/5', 'LHE 4/8']);
    expect([...p1.items, ...p2.items]).toEqual(games);

    const t1 = partitionItemsForWallSlice(games, '1/3');
    const t2 = partitionItemsForWallSlice(games, '2/3');
    const t3 = partitionItemsForWallSlice(games, '3/3');
    expect([...t1.items, ...t2.items, ...t3.items]).toEqual(games);
  });

  it('persists wall_slice & fallback_screen via /api/displays/[deviceId]/config, exports them in Wall Templates, and surfaces low_bandwidth_mode', async () => {
    mockState.settingsDesk = {
      tc_config: { tv_automation: { low_bandwidth_mode: true } },
    };
    mockState.displays = [
      {
        id: 'row-1',
        venue_id: 101,
        device_id: 'tv-wall-1',
        device_name: 'Waitlist Left',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        config: {},
        updated_at: '2026-12-13T10:00:00.000Z',
      },
    ];

    const resPatch = makeRes();
    await configHandler(
      {
        method: 'PATCH',
        query: { deviceId: 'tv-wall-1' },
        headers: {},
        body: { wall_slice: '1/2', fallback_screen: 'promotions' },
      },
      resPatch
    );
    expect(resPatch.statusCode).toBe(200);
    expect(mockState.displays[0].config.wall_slice).toBe('1/2');
    expect(mockState.displays[0].config.fallback_screen).toBe('promotions');

    const resGet = makeRes();
    await configHandler(
      { method: 'GET', query: { deviceId: 'tv-wall-1' }, headers: {} },
      resGet
    );
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.data.display.low_bandwidth_mode).toBe(true);

    const tpl = exportWallTemplate({ name: 'Test Wall', devices: mockState.displays });
    expect(tpl.slots[0].wall_slice).toBe('1/2');
    expect(tpl.slots[0].fallback_screen).toBe('promotions');
    const validated = validateWallTemplate(tpl);
    expect(validated.ok).toBe(true);
    expect(validated.template.slots[0].wall_slice).toBe('1/2');
    expect(validated.template.slots[0].fallback_screen).toBe('promotions');
    expect(normalizeTvAutomation({ low_bandwidth_mode: true }).low_bandwidth_mode).toBe(true);
  });

  it('merges rolling 60d daily & zone sponsor Proof-of-Play analytics and exports enriched CSV', async () => {
    const today = '2026-12-13';
    const daily = mergeDailySlideImpressions({}, { 's-1': 5 }, today, 60);
    const byZone = mergeZoneSlideImpressions({}, { 's-1': 5 }, 'cash_floor');
    const last7d = sumRecentDailyImpressions(daily, 7, new Date('2026-12-13T12:00:00Z'));
    expect(last7d['s-1']).toBe(5);

    const csv = buildSlideProofOfPlayCsv(
      [{ id: 's-1', title: 'Steak Night', category: 'sponsor', active: true, duration_seconds: 15 }],
      { 's-1': 12 },
      { last7dBySlide: last7d, impressionsByZone: byZone }
    );
    expect(csv).toContain('Last 7 Days,Zones');
    expect(csv).toContain('Steak Night');
    expect(csv).toContain('cash_floor:5');

    mockState.settingsDesk = {
      display_slides: [{ id: 's-1', title: 'Steak Night', category: 'sponsor', active: true }],
      tc_config: { slide_analytics: { daily, by_zone: byZone } },
    };
    mockState.displays = [
      {
        device_id: 'tv-1',
        device_type: 'tv',
        venue_id: 101,
        config: {
          zone: 'bar_lounge',
          slide_impressions: { 's-1': 7 },
          slide_impressions_daily: { [today]: { 's-1': 7 } },
        },
      },
    ];
    const resSlides = makeRes();
    await slidesHandler({ method: 'GET', query: { venue_id: 101 } }, resSlides);
    expect(resSlides.statusCode).toBe(200);
    expect(resSlides.body.data.impressions_by_slide['s-1']).toBe(7);
    expect(resSlides.body.data.impressions_by_zone.bar_lounge['s-1']).toBe(7);
    expect(resSlides.body.data.impressions_by_zone.cash_floor['s-1']).toBe(5);
    expect(resSlides.body.data.daily_impressions[today]['s-1']).toBe(12);
  });

  it('includes concise tv_fleet_digest inside GET /api/reports/summary without altering financial metrics', async () => {
    const nowIso = new Date().toISOString();
    mockState.settingsDesk = {
      display_slides: [{ id: 's-1', title: 'Steak Night' }],
    };
    mockState.displays = [
      {
        device_id: 'tv-1',
        device_name: 'Main Wall',
        device_type: 'tv',
        venue_id: 101,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          telemetry: { uptime_pct: 99.5, disconnect_count_7d: 1, hdmi_connected: true },
          slide_impressions: { 's-1': 24 },
        },
      },
      {
        device_id: 'tv-2',
        device_name: 'Bar TV',
        device_type: 'tv',
        venue_id: 101,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          telemetry: { uptime_pct: 95.5, disconnect_count_7d: 3, hdmi_connected: false },
          slide_impressions: { 's-1': 10 },
        },
      },
    ];

    const resSummary = makeRes();
    await reportsSummaryHandler({ method: 'GET', query: { venue_id: 101, range: 'week' } }, resSummary);
    expect(resSummary.statusCode).toBe(200);
    expect(resSummary.body.data.revenue).toBe(500);
    expect(resSummary.body.data.tv_fleet_digest).toEqual({
      total_tvs: 2,
      online_tvs: 2,
      offline_tvs: 0,
      degraded_tvs: 1,
      hdmi_off_tvs: 1,
      avg_uptime_pct: 97.5,
      total_drops_7d: 4,
      total_sponsor_impressions: 34,
      top_slide_title: 'Steak Night',
      top_slide_impressions: 34,
    });
  });

  it('locks Phase F UI & consumer wiring contracts against regression', () => {
    const root = process.cwd();
    const wlSrc = fs.readFileSync(path.join(root, 'pages/commander/displays/waitlist.js'), 'utf8');
    expect(wlSrc).toContain('partitionItemsForWallSlice');
    expect(wlSrc).toContain('data-tv-wall-slice');
    expect(wlSrc).toContain('data-tv-smart-fallback');

    const lcSrc = fs.readFileSync(path.join(root, 'pages/commander/displays/live-clock.js'), 'utf8');
    expect(lcSrc).toContain('normalizeFallbackScreen');
    expect(lcSrc).toContain('data-tv-smart-fallback');

    const hbSrc = fs.readFileSync(path.join(root, 'src/hooks/useDisplayHeartbeat.js'), 'utf8');
    expect(hbSrc).toContain('lowBandwidthMode');
    expect(hbSrc).toContain('__commanderLowBandwidth');
    expect(hbSrc).toContain('lowBandwidthMode ? HEARTBEAT_INTERVAL_MS * 2 : HEARTBEAT_INTERVAL_MS');

    const slideSrc = fs.readFileSync(path.join(root, 'src/components/commander/displays/TvSlideRotation.jsx'), 'utf8');
    expect(slideSrc).toContain('__commanderLowBandwidth');

    const gridSrc = fs.readFileSync(path.join(root, 'src/components/commander/displays/TvWallGridOverview.jsx'), 'utf8');
    expect(gridSrc).toContain('tv-toggle-visual-tiles-btn');
    expect(gridSrc).toContain('thumbnail_data_url');

    const cardSrc = fs.readFileSync(path.join(root, 'src/components/commander/displays/TvCardPhaseBControls.jsx'), 'utf8');
    expect(cardSrc).toContain('tv-wall-slice-select-');
    expect(cardSrc).toContain('tv-fallback-screen-select-');

    const hubSrc = fs.readFileSync(path.join(root, 'pages/commander/displays/index.js'), 'utf8');
    expect(hubSrc).toContain('tv-low-bandwidth-chip');
  });
});
