/**
 * Phase C TV Fleet Hardware Integration, Reboot-Resilient Offline Cache,
 * Room-Close & Verified High-Hand Automation, Sponsor Slide Proof-of-Play,
 * Printable AV Rack Labels, Batch LAN Provisioning & Multi-Venue Group TV Health.
 *
 * Uses REAL route handlers, REAL auth.js, REAL deviceCredential.js, REAL
 * displayPrefs.js, tvOfflineCache.js, tvSlides.js, FireTvProControls helpers,
 * group-dashboard.js and the in-memory DB.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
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
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => {}) }));

const dc = await import('../../src/lib/commander/deviceCredential');
const displayPrefs = await import('../../src/lib/commander/displayPrefs');
const tvOfflineCache = await import('../../src/lib/commander/tvOfflineCache');
const tvSlides = await import('../../src/lib/commander/tvSlides');
const { buildAvRackLabelsHtml } = await import('../../src/components/commander/displays/FireTvProControls.jsx');
const { aggregateGroupMetrics } = await import('../../pages/api/admin/group-dashboard.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');
const { default: slidesHandler } = await import('../../pages/api/displays/slides.js');
const { default: highHandIdHandler } = await import('../../pages/api/high-hands/[id].js');

const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const MANAGER_B = staffRow('mgr-b', 34, 'manager');

function installDeskRpc(db) {
  db.rpcHandlers.fn_commander_patch_desk_key = (args) => {
    const table = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = table.find((r) => String(r.venue_id) === String(args.p_venue_id));
    if (!row) {
      row = { venue_id: args.p_venue_id, desk_customization: {}, room_open: true, updated_at: new Date().toISOString() };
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
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    commander_staff: [MANAGER_A, MANAGER_B],
    poker_venues: [
      { id: 12, name: 'Club Twelve Poker', city: 'Austin', state: 'TX', is_active: true },
      { id: 34, name: 'Other Poker Club', city: 'Dallas', state: 'TX', is_active: true },
    ],
    commander_venue_settings: [
      {
        venue_id: 12,
        room_open: true,
        desk_customization: {
          display_slides: [
            { id: 'slide-1', title: 'Friday $10K Freeroll', subtitle: '7 PM Start', active: true, duration_seconds: 12 },
            { id: 'slide-2', title: '=CMD("calc") Sponsor', subtitle: 'VIP Bar', active: true, duration_seconds: 10 },
          ],
        },
        updated_at: nowIso,
      },
      { venue_id: 34, room_open: true, desk_customization: {}, updated_at: nowIso },
    ],
    commander_table_displays: [
      {
        id: 'disp-1',
        venue_id: 12,
        device_id: 'tv-12-wall1',
        device_name: 'Lobby Waitlist TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: { pairing_id: 'pair-1', zone: 'cash_floor', dim_mode: 'branded' },
      },
      {
        id: 'disp-2',
        venue_id: 12,
        device_id: 'tv-12-wall2',
        device_name: 'Bar Promos TV',
        device_type: 'tv',
        display_mode: 'promotions',
        rotation_screens: ['promotions'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: { pairing_id: 'pair-2', zone: 'bar_lounge', dim_mode: 'branded' },
      },
    ],
    commander_high_hands: [
      {
        id: 'hh-101',
        venue_id: 12,
        player_name: 'Jordan Vega',
        hand_description: 'Quad Aces',
        hand_rank: 'four_of_a_kind',
        table_number: 7,
        prize_amount: 500,
        verified_by: null,
        verified_at: null,
        created_at: nowIso,
      },
    ],
    commander_activity_log: [],
  });
  installDeskRpc(db);
  currentDb = db;
});

describe('Phase C — Hardware APK Telemetry, OLED Burn-In Saver, Offline Cache, Room Automation, Proof-of-Play & Group Fleet Health', () => {
  it('persists OLED/blackout dim_mode, clones it, rejects invalid dim_mode, and sanitizes native APK LAN IP / Wi-Fi RSSI telemetry', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    // Invalid dim_mode rejected with 400
    const bad = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-wall1' },
      headers: mgrHeaders,
      body: { dim_mode: 'rainbow_strobe' },
    });
    expect(bad.statusCode).toBe(400);

    // Valid oled_black dim_mode saved
    const ok = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-wall1' },
      headers: mgrHeaders,
      body: { dim_mode: 'oled_black' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.display.config.dim_mode).toBe('oled_black');

    // Clone copies dim_mode cleanly to target TV
    const cloned = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-wall2' },
      headers: mgrHeaders,
      body: { action: 'clone_from', source_device_id: 'tv-12-wall1' },
    });
    expect(cloned.statusCode).toBe(200);
    expect(cloned.body.data.display.config.dim_mode).toBe('oled_black');

    // Native APK telemetry sanitization (valid LAN IP + clamped RSSI, rejects XSS IP)
    const cleanTel = displayPrefs.sanitizeTvTelemetry({
      lan_ip: '192.168.10.44',
      wifi_rssi: -58,
      native_app_version: '1.2.0',
      is_fire_tv: true,
    });
    expect(cleanTel.lan_ip).toBe('192.168.10.44');
    expect(cleanTel.wifi_rssi).toBe(-58);
    expect(cleanTel.native_app_version).toBe('1.2.0');

    const badTel = displayPrefs.sanitizeTvTelemetry({
      lan_ip: '<script>alert(1)</script>',
      wifi_rssi: 999,
    });
    expect(badTel).toBeNull();

    // Heartbeat persists valid LAN IP + Wi-Fi RSSI onto device config.telemetry
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });
    const hb = await call(heartbeatHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tvTok },
      body: {
        device_id: 'tv-12-wall1',
        venue_id: 12,
        screen: 'waitlist',
        lan_ip: '10.0.4.21',
        wifi_rssi: -61,
        native_app_version: '1.2.0',
        is_fire_tv: true,
      },
    });
    expect(hb.statusCode).toBe(200);
    const savedRow = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(savedRow.config.telemetry.lan_ip).toBe('10.0.4.21');
    expect(savedRow.config.telemetry.wifi_rssi).toBe(-61);
    expect(savedRow.config.telemetry.native_app_version).toBe('1.2.0');
  });

  it('auto-dims all venue TVs when room_open === false and auto-dim rule is enabled, and auto-triggers a targeted High-Hand takeover on verify', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });

    // Configure automation rules via /api/displays/takeover
    const setAuto = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        action: 'set_tv_automation',
        auto_dim_when_room_closed: true,
        auto_high_hand_takeover: true,
        high_hand_takeover_zone: 'cash_floor',
      },
    });
    expect(setAuto.statusCode).toBe(200);
    expect(setAuto.body.data.tv_automation).toMatchObject({
      auto_dim_when_room_closed: true,
      auto_high_hand_takeover: true,
      high_hand_takeover_zone: 'cash_floor',
    });

    // While room_open is true -> TV config is NOT dimmed
    const openCfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-12-wall1' },
      headers: { 'x-device-credential': tvTok },
    });
    expect(openCfg.statusCode).toBe(200);
    expect(openCfg.body.data.display.dimmed).toBe(false);
    expect(openCfg.body.data.display.auto_dimmed_by_room_close).toBe(false);

    // Close the room -> TV config immediately reports dimmed: true + auto_dimmed_by_room_close: true
    currentDb.tables.commander_venue_settings[0].room_open = false;
    const closedCfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-12-wall1' },
      headers: { 'x-device-credential': tvTok },
    });
    expect(closedCfg.statusCode).toBe(200);
    expect(closedCfg.body.data.display.dimmed).toBe(true);
    expect(closedCfg.body.data.display.auto_dimmed_by_room_close).toBe(true);

    // Verify a High Hand -> automatically triggers a cash_floor-targeted TV takeover!
    const verifyRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-101' },
      headers: mgrHeaders,
      body: { action: 'verify' },
    });
    expect(verifyRes.statusCode).toBe(200);

    const getTake = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { 'x-device-credential': tvTok },
    });
    expect(getTake.statusCode).toBe(200);
    expect(getTake.body.data.active_takeover).toBeTruthy();
    expect(getTake.body.data.active_takeover.kind).toBe('high_hand');
    expect(getTake.body.data.active_takeover.target_zone).toBe('cash_floor');
    expect(getTake.body.data.active_takeover.headline).toContain('High Hand');
    expect(getTake.body.data.active_takeover.subtext).toContain('Quad Aces');
  });

  it('persists, isolates by venue, expires, and selectively clears reboot-resilient offline TV board snapshots without touching credentials', () => {
    const store = new Map();
    const fakeStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(String(k), String(v)); },
      removeItem: (k) => { store.delete(String(k)); },
    };
    store.set('commander_tv_credential_v1', 'SIGNED_TV_CRED_KEEP_ME');
    expect(tvOfflineCache.saveTvBoardSnapshot('waitlist', 12, { games: [{ id: 1 }] }, { storage: fakeStorage })).toBe(true);

    // Venue 12 reads its snapshot; Venue 34 gets null (strict venue isolation)
    const snap12 = tvOfflineCache.loadTvBoardSnapshot('waitlist', 12, { storage: fakeStorage });
    expect(snap12?.payload?.games).toEqual([{ id: 1 }]);
    expect(tvOfflineCache.loadTvBoardSnapshot('waitlist', 34, { storage: fakeStorage })).toBeNull();

    // Expired snapshot returns null
    expect(tvOfflineCache.loadTvBoardSnapshot('waitlist', 12, { maxAgeMs: 0, nowMs: Date.now() + 1000, storage: fakeStorage })).toBeNull();

    // Clear removes ONLY board snapshots and preserves signed TV credential
    tvOfflineCache.clearTvBoardSnapshots({ storage: fakeStorage });
    expect(tvOfflineCache.loadTvBoardSnapshot('waitlist', 12, { storage: fakeStorage })).toBeNull();
    expect(store.get('commander_tv_credential_v1')).toBe('SIGNED_TV_CRED_KEEP_ME');
  });

  it('flushes Sponsor Slide Proof-of-Play impressions via heartbeat, aggregates on GET /displays/slides, and exports CSV-injection-safe reports', async () => {
    const tvTok1 = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });
    const tvTok2 = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall2', version: 0 });

    const hb1 = await call(heartbeatHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tvTok1 },
      body: {
        device_id: 'tv-12-wall1',
        venue_id: 12,
        slide_impressions: { 'slide-1': 5, 'slide-2': 2 },
      },
    });
    expect(hb1.statusCode).toBe(200);

    const hb2 = await call(heartbeatHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tvTok2 },
      body: {
        device_id: 'tv-12-wall2',
        venue_id: 12,
        slide_impressions: { 'slide-1': 7 },
      },
    });
    expect(hb2.statusCode).toBe(200);

    const slidesRes = await call(slidesHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: { 'x-device-credential': tvTok1 },
    });
    expect(slidesRes.statusCode).toBe(200);
    expect(slidesRes.body.data.impressions_by_slide).toEqual({ 'slide-1': 12, 'slide-2': 2 });
    expect(slidesRes.body.data.total_impressions).toBe(14);

    // Formula-injection safety on CSV export
    const csv = tvSlides.buildSlideProofOfPlayCsv(
      slidesRes.body.data.slides,
      slidesRes.body.data.impressions_by_slide,
      { venueName: 'Club Twelve Poker' }
    );
    expect(csv).toContain('Friday $10K Freeroll');
    expect(csv).toContain('12');
    // Leading '=' neutralized with single quote prefix to block Excel CSV injection
    expect(csv).toContain(`"'=CMD(""calc"") Sponsor"`);
  });

  it('builds XSS-safe printable AV Rack labels without em-dashes and validates batch provision-firetv.sh dry-run', () => {
    const html = buildAvRackLabelsHtml([
      {
        device_id: 'tv-12-wall1',
        device_name: '<script>alert("xss")</script> Main TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        config: { zone: 'cash_floor', telemetry: { lan_ip: '192.168.1.42' } },
      },
      {
        device_id: 'tv-pair-ABC123',
        device_name: 'Pending Beacon Should Be Excluded',
        device_type: 'tv_pending',
      },
    ], 'https://commander.smarter.poker');

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; Main TV');
    expect(html).toContain('IP: 192.168.1.42');
    expect(html).toContain('focus_device=tv-12-wall1');
    expect(html).not.toContain('tv-pair-ABC123');
    expect(html).not.toContain('—');

    // Batch LAN provisioning script dry-run supports --venue and comma-separated --ips
    const scriptPath = path.resolve(process.cwd(), 'scripts/ops/provision-firetv.sh');
    const out = execFileSync(
      'bash',
      [scriptPath, '--dry-run', '--venue', '12', '--ips', '192.168.1.50,192.168.1.51'],
      { encoding: 'utf8' }
    );
    expect(out).toContain('192.168.1.50');
    expect(out).toContain('192.168.1.51');
    expect(out).toContain('https://commander.smarter.poker/tv?v=12');
    expect(out).toContain('Batch Provisioning Summary (2 succeeded, 0 failed)');
  });

  it('aggregates multi-venue TV Fleet Health in group-dashboard.js and excludes internal pairing beacons and tablets', () => {
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const res = aggregateGroupMetrics(
      [
        { id: 12, name: 'Club Twelve', city: 'Austin', state: 'TX' },
        { id: 34, name: 'Club Thirty-Four', city: 'Dallas', state: 'TX' },
      ],
      {
        activeGames: [{ venue_id: 12, status: 'running', current_players: 8 }],
        displays: [
          // Venue 12: 1 healthy online TV + 1 degraded online TV (not fullscreen on Fire TV) + 1 offline TV
          { venue_id: 12, device_id: 'tv-12-a', device_type: 'tv', is_online: true, last_heartbeat: nowIso, config: { telemetry: { is_fullscreen: true, data_age_sec: 10 } } },
          { venue_id: 12, device_id: 'tv-12-b', device_type: 'tv', is_online: true, last_heartbeat: nowIso, config: { telemetry: { is_fire_tv: true, is_fullscreen: false, data_age_sec: 240 } } },
          { venue_id: 12, device_id: 'tv-12-c', device_type: 'tv', is_online: true, last_heartbeat: staleIso, config: {} },
          // Ignored: internal pairing beacon & non-TV table tablet
          { venue_id: 12, device_id: 'tv-pair-K7M4P2', device_type: 'tv_pending', is_online: true, last_heartbeat: nowIso },
          { venue_id: 12, device_id: 'table-1-tablet', device_type: 'tablet', is_online: true, last_heartbeat: nowIso },
          // Venue 34: 1 degraded online TV, 0 offline
          { venue_id: 34, device_id: 'tv-34-a', device_type: 'tv', is_online: true, last_heartbeat: nowIso, config: { telemetry: { data_age_sec: 300 } } },
        ],
      }
    );

    const v12 = res.properties.find((p) => p.venue_id === 12);
    const v34 = res.properties.find((p) => p.venue_id === 34);
    expect(v12.total_tvs).toBe(3);
    expect(v12.online_tvs).toBe(2);
    expect(v12.degraded_tvs).toBe(1);
    expect(v12.alerts.some((a) => a.code === 'tv_offline' && a.label === '1 TV Offline')).toBe(true);

    expect(v34.total_tvs).toBe(1);
    expect(v34.online_tvs).toBe(1);
    expect(v34.degraded_tvs).toBe(1);
    expect(v34.alerts.some((a) => a.code === 'tv_degraded' && a.label === '1 TV Degraded')).toBe(true);

    expect(res.totals.total_tvs).toBe(4);
    expect(res.totals.total_online_tvs).toBe(3);
    expect(res.totals.total_degraded_tvs).toBe(2);
  });
});
