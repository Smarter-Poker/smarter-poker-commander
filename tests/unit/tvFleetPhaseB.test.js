/**
 * Phase B TV Fleet Operations, Zones, Lockstep Clock Sync, Calibration Grid,
 * Remote Audio Test, Clone Settings, Degraded Health Telemetry, Hard Repair,
 * Staggered Rolling Reloads & Canary-First Rollouts.
 *
 * Uses REAL route handlers, REAL auth.js, REAL deviceCredential.js, REAL
 * tvZones.js, tvClockSync.js, displayPrefs.js and the in-memory DB.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { deskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn(), captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const tvZones = await import('../../src/lib/commander/tvZones');
const tvClockSync = await import('../../src/lib/commander/tvClockSync');
const displayPrefs = await import('../../src/lib/commander/displayPrefs');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');

const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const MANAGER_B = staffRow('mgr-b', 34, 'manager');

function installDeskRpc(db) {
  db.rpcHandlers.fn_commander_patch_desk_key = (args) => {
    const table = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = table.find((r) => String(r.venue_id) === String(args.p_venue_id));
    if (!row) {
      row = { venue_id: args.p_venue_id, desk_customization: {}, updated_at: new Date().toISOString() };
      table.push(row);
    }
    const next = deskPatch(row.desk_customization || {}, args.p_path, args.p_value);
    row.desk_customization = next;
    row.updated_at = new Date().toISOString();
    return { data: [{ ok: true, desk_customization: next, updated_at: row.updated_at }], error: null };
  };
}

let currentDb = null;

beforeEach(() => {
  tvClockSync.resetServerClockOffset();
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    commander_staff: [MANAGER_A, MANAGER_B],
    poker_venues: [
      { id: 12, name: 'Club Twelve Poker', is_active: true },
      { id: 34, name: 'Other Poker Club', is_active: true },
    ],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: {}, updated_at: nowIso },
      { venue_id: 34, desk_customization: {}, updated_at: nowIso },
    ],
    commander_table_displays: [
      {
        id: 'disp-cash-1',
        venue_id: 12,
        device_id: 'tv-12-cash1',
        device_name: 'Cash Floor North',
        device_type: 'tv',
        display_mode: 'rotation',
        rotation_screens: ['waitlist', 'high_hand', 'promotions'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pairing_id: 'pair-cash-1',
          zone: 'cash_floor',
          is_canary: true,
          rotation_deg: 90,
          overscan_pct: 2,
          text_scale: 112,
          sync_playlist: true,
          playlist_offset: 0,
          standard: { display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30 },
          audio_chimes: true,
        },
      },
      {
        id: 'disp-cash-2',
        venue_id: 12,
        device_id: 'tv-12-cash2',
        device_name: 'Cash Floor South',
        device_type: 'tv',
        display_mode: 'promotions',
        rotation_screens: ['promotions'],
        rotation_interval: 45,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pairing_id: 'pair-cash-2',
          zone: 'cash_floor',
          telemetry: { viewport: '1920x1080' },
        },
      },
      {
        id: 'disp-tourn-1',
        venue_id: 12,
        device_id: 'tv-12-tourn1',
        device_name: 'Tournament Wall 1',
        device_type: 'tv',
        display_mode: 'live_clock',
        rotation_screens: ['live_clock'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pairing_id: 'pair-tourn-1',
          zone: 'tournament_wall',
          standard: { display_mode: 'live_clock', rotation_screens: ['live_clock'], rotation_interval: 30 },
        },
      },
      {
        id: 'disp-other-venue',
        venue_id: 34,
        device_id: 'tv-34-secret',
        device_name: 'Other Room TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: { zone: 'lobby' },
      },
    ],
    commander_activity_log: [],
  });
  installDeskRpc(db);
  currentDb = db;
});

describe('Phase B — Multi-TV Floor Command, Precision Calibration, Clock Sync & Self-Healing', () => {
  it('normalizes TV zones, enforces emergency zone bypass, and targets Takeovers, Resets & Reloads by zone', async () => {
    expect(tvZones.normalizeTvZone('Cash Floor')).toBe('cash_floor');
    expect(tvZones.normalizeTvZone('all')).toBe('');
    expect(tvZones.normalizeTvZone('!!!')).toBe(null);
    expect(tvZones.tvZoneLabel('high_limit')).toBe('High Limit');
    expect(tvZones.tvZoneLabel('vip_patio')).toBe('Vip Patio');
    expect(tvZones.matchesTvZone({ config: { zone: 'cash_floor' } }, 'tournament_wall')).toBe(false);
    expect(tvZones.matchesTvZone({ config: { zone: 'cash_floor' } }, 'tournament_wall', { isEmergency: true })).toBe(true);

    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Trigger a zone-targeted takeover for cash_floor
    const trig = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        action: 'trigger',
        kind: 'high_hand',
        headline: 'Aces Full Of Kings!',
        amount: '$500',
        duration_seconds: 20,
        target_zone: 'cash_floor',
      },
    });
    expect(trig.statusCode).toBe(200);
    expect(trig.body.data.active_takeover.target_zone).toBe('cash_floor');

    // Paired TV GET /takeover sees target_zone cleanly
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-cash1', version: 0 });
    const getTake = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { 'x-device-credential': tvTok },
    });
    expect(getTake.statusCode).toBe(200);
    expect(getTake.body.data.active_takeover.target_zone).toBe('cash_floor');

    // 2. Zone-targeted reset_all_tvs resets ONLY cash_floor TVs, leaving tournament_wall untouched
    const resetZone = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, action: 'reset_all_tvs', target_zone: 'cash_floor' },
    });
    expect(resetZone.statusCode).toBe(200);
    const resetIds = resetZone.body.data.devices.map((d) => d.device_id);
    expect(resetIds).toEqual(['tv-12-cash1', 'tv-12-cash2']);
    expect(currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-cash1').display_mode).toBe('waitlist');
    expect(currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-tourn1').display_mode).toBe('live_clock');
  });

  it('supports Canary-First reloads and Staggered Rolling Reloads with deterministic per-TV reload_delay_ms', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Canary-only reload targets ONLY tv-12-cash1 (is_canary: true)
    const canaryRes = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, action: 'reload_all', canary_only: true },
    });
    expect(canaryRes.statusCode).toBe(200);
    expect(canaryRes.body.data.canary_only).toBe(true);
    expect(canaryRes.body.data.devices.map((d) => d.device_id)).toEqual(['tv-12-cash1']);

    // 2. Staggered rolling reload (3s) assigns 0ms, 3000ms, 6000ms across all 3 venue TVs
    const rollingRes = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: 12, action: 'reload_all', stagger_seconds: 3 },
    });
    expect(rollingRes.statusCode).toBe(200);
    expect(rollingRes.body.data.stagger_seconds).toBe(3);
    expect(rollingRes.body.data.devices.map((d) => d.delay_ms)).toEqual([0, 3000, 6000]);

    const cash2 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-cash2');
    expect(cash2.config.reload_delay_ms).toBe(3000);
  });

  it('computes NTP-style lockstep clock offsets, synchronized phase-locked playlist slots, and returns server_now_ms on heartbeat', async () => {
    // NTP midpoint: client sent at 1000, received at 1040 (midpoint 1020), server was 1520 -> offset = +500ms
    expect(tvClockSync.updateServerClockOffset(1000, 1520, 1040)).toBe(500);
    expect(tvClockSync.getServerClockOffsetMs()).toBe(500);
    expect(tvClockSync.getSyncedServerNowMs(2000)).toBe(2500);
    // Rejects extreme >10s RTT outliers
    expect(tvClockSync.updateServerClockOffset(1000, 999999, 25000)).toBe(500);

    // Phase-locked playlist slots with complementary offsets
    const screens = ['waitlist', 'high_hand', 'promotions'];
    const s0 = tvClockSync.computePhaseLockedSlot(screens, 30, 90_500, 0);
    const s1 = tvClockSync.computePhaseLockedSlot(screens, 30, 90_500, 1);
    const s2 = tvClockSync.computePhaseLockedSlot(screens, 30, 90_500, 2);
    expect(new Set([s0.screen, s1.screen, s2.screen]).size).toBe(3);
    expect(tvClockSync.msUntilNextPhaseBoundary(30, 90_500)).toBe(29_500);

    // Heartbeat returns server_now_ms + sanitizes degraded health telemetry
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-cash2', version: 0 });
    const hb = await call(heartbeatHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tvTok },
      body: {
        device_id: 'tv-12-cash2',
        venue_id: 12,
        viewport: '1920x1080',
        is_fire_tv: true,
        is_fullscreen: false,
        fullscreen_recovery_required: true,
        wake_lock: 'none',
        text_scale: 125,
        data_age_sec: 195,
        last_error_code: 'HTTP_503',
        last_error_at: new Date().toISOString(),
      },
    });
    expect(hb.statusCode).toBe(200);
    expect(typeof hb.body.server_now_ms).toBe('number');

    const updated = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-cash2');
    expect(updated.config.telemetry).toMatchObject({
      data_age_sec: 195,
      last_error_code: 'HTTP_503',
      text_scale: 125,
      fullscreen_recovery_required: true,
    });

    const health = displayPrefs.classifyTvHealth(updated);
    expect(health.status).toBe('degraded');
    expect(health.warnings).toEqual(
      expect.arrayContaining(['Feed Stale (3m)', 'Feed Error (HTTP_503)', 'Windowed (Press OK)', 'Wake Lock Off'])
    );
  });

  it('supports Calibration Grid, Remote Audio Test, Hard Repair Cache, and Clone Settings while preserving target identity & credentials', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Calibration grid on/off + audio test + hard repair
    const calOn = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'calibration_grid' },
    });
    expect(calOn.statusCode).toBe(200);
    expect(calOn.body.data.display.config.calibration_until).toBeGreaterThan(Date.now());

    const calOff = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { calibration_grid: false },
    });
    expect(calOff.statusCode).toBe(200);
    expect(calOff.body.data.display.config.calibration_until).toBeUndefined();

    const audioRes = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'test_audio' },
    });
    expect(audioRes.statusCode).toBe(200);
    expect(typeof audioRes.body.data.display.config.audio_test_nonce).toBe('number');

    const repairRes = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'hard_repair' },
    });
    expect(repairRes.statusCode).toBe(200);
    expect(typeof repairRes.body.data.display.config.hard_repair_nonce).toBe('number');

    // Single-shot claimTvHardRepair guard
    const map = new Map();
    const fakeStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
    expect(displayPrefs.claimTvHardRepair(fakeStore, 'tv-12-cash2', '999')).toBe(true);
    expect(displayPrefs.claimTvHardRepair(fakeStore, 'tv-12-cash2', '999')).toBe(false);

    // 2. Clone settings from tv-12-cash1 -> tv-12-cash2 (preserves target device_id, device_name, pairing_id, telemetry, is_canary!)
    const cloneRes = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'clone_from', source_device_id: 'tv-12-cash1' },
    });
    expect(cloneRes.statusCode).toBe(200);
    expect(cloneRes.body.data.cloned_from).toBe('tv-12-cash1');
    const cloned = cloneRes.body.data.display;
    expect(cloned.device_id).toBe('tv-12-cash2');
    expect(cloned.device_name).toBe('Cash Floor South');
    expect(cloned.display_mode).toBe('rotation');
    expect(cloned.rotation_screens).toEqual(['waitlist', 'high_hand', 'promotions']);
    expect(cloned.config.rotation_deg).toBe(90);
    expect(cloned.config.overscan_pct).toBe(2);
    expect(cloned.config.text_scale).toBe(112);
    expect(cloned.config.sync_playlist).toBe(true);
    expect(cloned.config.pairing_id).toBe('pair-cash-2'); // target pairing preserved!
    expect(cloned.config.telemetry).toEqual({ viewport: '1920x1080' }); // target telemetry preserved!
    expect(cloned.config.is_canary).toBeUndefined(); // canary flag NOT cloned!

    // Security: cannot clone from another venue's TV (404) or self (400)
    const crossClone = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'clone_from', source_device_id: 'tv-34-secret' },
    });
    expect(crossClone.statusCode).toBe(404);

    const selfClone = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-cash2' },
      headers: mgrHeaders,
      body: { action: 'clone_from', source_device_id: 'tv-12-cash2' },
    });
    expect(selfClone.statusCode).toBe(400);
  });
});
