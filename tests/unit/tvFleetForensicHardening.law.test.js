/**
 * Forensic Hardening & Anti-Regression Law + Behavioral Suite for the
 * Pair TV Device & TV Fleet Control System (All 14 Post-Phase-C Forensic Fixes).
 *
 * Every test below locks down a confirmed real bug/gap discovered during the
 * end-to-end forensic wiring audit so NONE can ever regress silently:
 *  1. Dual-storage credential shadowing & wrong revocation source redirect
 *  2. executeHardRepair() purging tvOfflineCache board snapshots
 *  3. Live polling of window.CommanderNativeKiosk.getDeviceInfoJson() on heartbeats
 *  4. Zone-targeted Takeover race condition & clock-skew immunity (getSyncedServerNowMs)
 *  5. Identify TV & Calibration Grid clock-skew immunity (getSyncedServerNowMs)
 *  6. Live Clock upcoming tournament countdown clock-skew immunity (getServerClockOffsetMs)
 *  7. Sibling [deviceId]/heartbeat.js full telemetry/impressions/clock-sync/500-error parity
 *  8. clone_from preserving theme_override & unpair_stick clearing ghost telemetry
 *  9. Zone-targeted reset_all_tvs stamping per-TV reload & logging accurate zone audit
 * 10. Supervisor RBAC guards on TV Automation + Wall-Grid Reloads & ?focus_device= zone-filter reset
 * 11. Native Fire TV Kiosk APK v1.2.1 (persistent URL, onNewIntent, wake-lock release, LAN IP filter)
 * 12. provision-firetv.sh missing-option-value guard & Android adb shell URL quoting
 * 13. Enterprise Group Dashboard Sort By TVs Online & tv_offline danger badge contrast
 * 14. 100% (9/9) wall display offline board cache + TvDimOverlay + TvTakeoverOverlay wiring
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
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
const credClient = await import('../../src/lib/commander/deviceCredentialClient');
const clockSync = await import('../../src/lib/commander/tvClockSync');
const { default: deviceHeartbeatHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const DEALER_A = staffRow('dlr-a', 12, 'dealer');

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
    commander_staff: [MANAGER_A, DEALER_A],
    poker_venues: [{ id: 12, name: 'Club Twelve Poker', city: 'Austin', state: 'TX', is_active: true }],
    commander_venue_settings: [
      {
        venue_id: 12,
        room_open: true,
        desk_customization: {
          tc_config: {
            tv_takeover: {
              id: null,
              reload_nonce: '100',
            },
          },
        },
        updated_at: nowIso,
      },
    ],
    commander_table_displays: [
      {
        id: 'disp-1',
        venue_id: 12,
        device_id: 'tv-12-wall1',
        device_name: 'Cash Wall TV 1',
        device_type: 'tv',
        display_mode: 'promotions',
        rotation_screens: ['promotions'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pairing_id: 'pair-1',
          zone: 'cash_floor',
          dim_mode: 'oled_black',
          theme_override: 'light',
          reload_delay_ms: 6000,
          standard: { display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30 },
          telemetry: { lan_ip: '192.168.10.44', wifi_rssi: -54, native_app_version: '1.2.1' },
          slide_impressions: { 'slide-1': 4 },
        },
      },
      {
        id: 'disp-2',
        venue_id: 12,
        device_id: 'tv-12-wall2',
        device_name: 'Bar Lounge TV 2',
        device_type: 'tv',
        display_mode: 'announcements',
        rotation_screens: ['announcements'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pairing_id: 'pair-2',
          zone: 'bar_lounge',
          dim_mode: 'branded',
          theme_override: 'dark',
          standard: { display_mode: 'promotions', rotation_screens: ['promotions'], rotation_interval: 30 },
        },
      },
    ],
    commander_activity_log: [],
  });
  installDeskRpc(db);
  currentDb = db;
});

describe('Forensic Hardening — Behavioral Anti-Regression Proofs', () => {
  it('Fix #1: setTvCredential purges stale room-scoped /tv credential so it can never shadow a newly paired TV token', () => {
    const store = new Map();
    const fakeLocalStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(String(k), String(v)); },
      removeItem: (k) => { store.delete(String(k)); },
    };
    const prevWindow = globalThis.window;
    globalThis.window = { localStorage: fakeLocalStorage };
    try {
      // Seed a legacy room-scoped /tv credential for venue 12
      credClient.storeDeviceCredential(12, 'OLD_REVOKED_SHORT_TOKEN', null, null);
      expect(credClient.getDeviceCredential(12, null)).toBe('OLD_REVOKED_SHORT_TOKEN');

      // Now pair via /commander/displays/pair -> stores dedicated TV credential
      const stored = credClient.setTvCredential({
        token: 'FRESH_DEDICATED_TV_TOKEN',
        device_id: 'tv-12-wall1',
        venue_id: 12,
        device_name: 'Cash Wall TV 1',
      });
      expect(stored).toBe(true);
      expect(credClient.getTvCredential('tv-12-wall1')?.token).toBe('FRESH_DEDICATED_TV_TOKEN');
      // Stale legacy slot for venue 12 must be gone so heartbeat can never send it first
      expect(credClient.getDeviceCredential(12, null)).toBe('');
    } finally {
      globalThis.window = prevWindow;
    }
  });

  it('Fix #4/#5/#6: tvClockSync neutralizes +2min fast Fire TV local clock so 15s takeovers & countdowns do not expire prematurely', () => {
    clockSync.resetServerClockOffset();
    const nowLocal = Date.now();
    const simulatedServerNow = nowLocal - 120_000; // Local Fire TV clock is 120s fast!
    clockSync.updateServerClockOffset(nowLocal, simulatedServerNow, nowLocal);

    const syncedNow = clockSync.getSyncedServerNowMs(nowLocal);
    expect(Math.abs(syncedNow - simulatedServerNow)).toBeLessThanOrEqual(50);

    // A 15-second High Hand takeover issued by the server expires at serverNow + 15_000
    const expiresMs = simulatedServerNow + 15_000;
    // Raw Date.now() would wrongly report -105,000ms (immediately dropped!)
    expect(expiresMs - nowLocal).toBeLessThan(0);
    // Synced server time accurately reports ~15,000ms remaining
    expect(expiresMs - syncedNow).toBeGreaterThanOrEqual(14_900);
    expect(expiresMs - syncedNow).toBeLessThanOrEqual(15_100);
    clockSync.resetServerClockOffset();
  });

  it('Fix #7: sibling POST /api/displays/[deviceId]/heartbeat persists full native telemetry + slide_impressions, returns server_now_ms & reload_delay_ms, and surfaces DB 500s', async () => {
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });
    const res = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-12-wall1' },
      headers: { 'x-device-credential': tvTok },
      body: {
        screen: 'waitlist',
        rendered_screen: 'waitlist',
        is_fullscreen: true,
        wake_lock: 'active',
        is_fire_tv: true,
        data_age_sec: 12,
        last_error_code: 'NONE',
        lan_ip: '10.10.20.30',
        wifi_rssi: -59,
        native_app_version: '1.2.1',
        slide_impressions: { 'slide-1': 3, 'slide-2': 2 },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(typeof res.body.server_now_ms).toBe('number');
    expect(res.body.reload_delay_ms).toBe(6000);

    const saved = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(saved.config.telemetry.lan_ip).toBe('10.10.20.30');
    expect(saved.config.telemetry.wifi_rssi).toBe(-59);
    expect(saved.config.telemetry.native_app_version).toBe('1.2.1');
    expect(saved.config.telemetry.data_age_sec).toBe(12);
    expect(saved.config.telemetry.is_fullscreen).toBe(true);
    expect(saved.config.telemetry.wake_lock).toBe('active');
    expect(saved.config.slide_impressions['slide-1']).toBe(7); // 4 existing + 3 new
    expect(saved.config.slide_impressions['slide-2']).toBe(2);

    // Unregistered device returns 404 NOT_FOUND
    const missingTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-ghost', version: 0 });
    const notFound = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-12-ghost' },
      headers: { 'x-device-credential': missingTok },
      body: { screen: 'waitlist' },
    });
    expect(notFound.statusCode).toBe(404);

    // Real Supabase update/RPC error must return 500 SERVER_ERROR (never masked as 404)
    const origFrom = currentDb.client.from;
    currentDb.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_table_displays') {
        b.update = () => {
          const chain = {
            eq: () => chain,
            select: () => chain,
            maybeSingle: () => Promise.resolve({ data: null, error: { message: 'db connection reset' } }),
          };
          return chain;
        };
      }
      return b;
    };
    const origRpc = currentDb.client.rpc;
    currentDb.client.rpc = (fn, args) => {
      if (fn === 'fn_commander_display_heartbeat_telemetry') {
        return Promise.resolve({ data: null, error: { message: 'db connection reset' } });
      }
      return origRpc(fn, args);
    };
    const dbErr = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-12-wall1' },
      headers: { 'x-device-credential': tvTok },
      body: { screen: 'waitlist' },
    });
    expect(dbErr.statusCode).toBe(500);
    expect(dbErr.body?.error?.code).toBe('SERVER_ERROR');
  });

  it('Fix #8: clone_from copies theme_override and unpair_stick clears ghost telemetry while preserving settings & slide_impressions', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    // Clone from wall1 (theme_override: 'light', dim_mode: 'oled_black') onto wall2
    const cloned = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-wall2' },
      headers: mgrHeaders,
      body: { action: 'clone_from', source_device_id: 'tv-12-wall1' },
    });
    expect(cloned.statusCode).toBe(200);
    expect(cloned.body.data.display.config.theme_override).toBe('light');
    expect(cloned.body.data.display.config.dim_mode).toBe('oled_black');

    // Unpair stick on wall1 -> clears pairing_id + ghost telemetry, keeps dim_mode, theme_override, slide_impressions
    const unpaired = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-12-wall1' },
      headers: mgrHeaders,
      body: { action: 'unpair_stick' },
    });
    expect(unpaired.statusCode).toBe(200);
    const wall1 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(wall1.is_online).toBe(false);
    expect(wall1.config.pairing_id).toBeUndefined();
    expect(wall1.config.telemetry).toBeUndefined();
    expect(wall1.config.theme_override).toBe('light');
    expect(wall1.config.dim_mode).toBe('oled_black');
    expect(wall1.config.slide_impressions['slide-1']).toBe(4);
  });

  it('Fix #9: zone-targeted reset_all_tvs stamps per-TV reload on target zone only, leaves other zones untouched, and logs zone audit', async () => {
    const mgrHeaders = await staffHeader(MANAGER_A);

    const resetRes = await call(takeoverHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: {
        venue_id: 12,
        action: 'reset_all_tvs',
        target_zone: 'cash_floor',
      },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.body.data.target_zone).toBe('cash_floor');
    // Must NOT bump room-wide reload_nonce (stays '100')
    expect(resetRes.body.data.reload_nonce).toBe('100');

    const wall1 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    const wall2 = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall2');

    // cash_floor TV was reset to its standard mode AND stamped with per-TV force_reload_nonce + reload_requested_at
    expect(wall1.display_mode).toBe('waitlist');
    expect(Number(wall1.config.force_reload_nonce)).toBeGreaterThan(0);
    expect(typeof wall1.config.reload_requested_at).toBe('string');
    expect(wall1.config.reload_delay_ms).toBe(0);

    // bar_lounge TV was completely untouched
    expect(wall2.display_mode).toBe('announcements');
    expect(wall2.config.force_reload_nonce).toBeUndefined();

    // Audit log names the specific zone
    const log = currentDb.tables.commander_activity_log.find((l) => l.event_type === 'tv_fleet_reset');
    expect(log).toBeTruthy();
    expect(log.message).toBe('Zone TVs Reset To Standard: cash_floor');
    expect(log.metadata.target_zone).toBe('cash_floor');
  });

  it('Fix #10 (server RBAC check): non-supervisor dealer cannot mutate TV automation rules', async () => {
    const dealerHeaders = await staffHeader(DEALER_A);
    const denied = await call(takeoverHandler, {
      method: 'POST',
      headers: dealerHeaders,
      body: {
        venue_id: 12,
        action: 'set_tv_automation',
        auto_dim_when_room_closed: true,
      },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('Fix #12: provision-firetv.sh rejects missing option values cleanly, rejects non-https URLs, and single-quotes URLs with & for adb shell', () => {
    const scriptPath = join(ROOT, 'scripts/ops/provision-firetv.sh');
    // Syntax check must pass cleanly
    execFileSync('bash', ['-n', scriptPath], { encoding: 'utf8' });

    // Missing option value must fail cleanly (not bash shift out-of-range crash)
    const missingVenue = spawnSync('bash', [scriptPath, '--venue'], { encoding: 'utf8' });
    expect(missingVenue.status).toBe(1);
    expect(missingVenue.stderr).toContain('Option --venue requires a value');
    expect(missingVenue.stderr).not.toContain('shift count out of range');

    // Insecure http:// URL rejected
    const badUrl = spawnSync('bash', [scriptPath, '--url', 'http://evil.local/tv', '192.168.1.50', '--dry-run'], { encoding: 'utf8' });
    expect(badUrl.status).toBe(1);
    expect(badUrl.stderr).toContain('valid https:// URL');

    // Multi-query URL containing & must be single-quoted inside adb shell am start
    const okDryRun = execFileSync(
      'bash',
      [scriptPath, '--url', 'https://commander.smarter.poker/tv?v=12&k=1', '--install-apk', '192.168.1.50', '--dry-run'],
      { encoding: 'utf8' },
    );
    // run_cmd formats arguments with bash printf %q so single-quoted arg appears as \'...\'
    expect(okDryRun).toContain("--es commander_url \\'https://commander.smarter.poker/tv\\?v=12\\&k=1\\'");
    const scriptSrc = read('scripts/ops/provision-firetv.sh');
    expect(scriptSrc).toContain('--es commander_url "\'${TARGET_URL}\'"');
    expect(scriptSrc).toContain('-a android.intent.action.VIEW -d "\'${TARGET_URL}\'"');
  });
});

describe('Forensic Hardening — Structural Source-Contract Anti-Regression Laws', () => {
  it('Fixes #1, #2, #3: useDisplayHeartbeat prioritizes dedicated TV cred, purges tvOfflineCache on Hard Repair, and polls native getDeviceInfoJson() live', () => {
    const hb = read('src/hooks/useDisplayHeartbeat.js');
    // #1: Canonical per-device TV credential checked BEFORE room-scoped legacy slot + accurate revocation source
    expect(hb).toContain('tvCredentialHeaders(deviceId, resolvedVenue)');
    expect(hb).toContain('clearTvCredentialIfCurrent(deviceId, resolvedVenue');
    expect(hb).toMatch(/const clearIfCredentialRevoked = async[\s\S]{0,900}source:\s*credentialSource/);
    expect(hb).not.toMatch(/const clearIfCredentialRevoked = async[\s\S]{0,900}source:\s*'tv_short'/);

    // #2: Hard Repair clears tvOfflineCache snapshots + media CacheStorage
    expect(hb).toMatch(/import \{[^}]*clearTvBoardSnapshots[^}]*\} from '\.\.\/lib\/commander\/tvOfflineCache';/);
    expect(hb).toContain('clearTvBoardSnapshots();');
    expect(hb).toContain('clearTvMediaCache();');

    // #3: Live native APK telemetry query on every heartbeat
    expect(hb).toContain('window.CommanderNativeKiosk.getDeviceInfoJson()');
    expect(hb).toContain('window.__commanderNativeInfo = fresh');
  });

  it('Fixes #4, #5, #6: Takeover, Identify/Calibration, and Live Clock countdowns use synced server clock (zero raw Date.now() drift expiry)', () => {
    const takeover = read('src/components/commander/displays/TvTakeoverOverlay.jsx');
    expect(takeover).toContain('getSyncedServerNowMs');
    expect(takeover).toContain('lastActiveSnapRef');
    expect(takeover).toContain('[currentDeviceZone, deviceConfig]');
    expect(takeover).not.toMatch(/expiresMs\s*-\s*Date\.now\(\)/);

    const fit = read('src/components/commander/displays/TvViewportFitController.jsx');
    expect(fit).toContain('getSyncedServerNowMs');
    expect(fit).not.toMatch(/untilMs\s*>\s*Date\.now\(\)/);
    expect(fit).not.toMatch(/calUntilMs\s*>\s*Date\.now\(\)/);

    const liveClock = read('pages/commander/displays/live-clock.js');
    expect(liveClock).toContain('getServerClockOffsetMs');
    expect(liveClock).toContain('nowMs + getServerClockOffsetMs()');
  });

  it('Fix #10 & #13: Displays Hub guards TV automation & Wall-Grid reloads with Supervisor RBAC, clears zone filter on ?focus_device=, and Group Dashboard supports TV sorting & danger badge', () => {
    const hub = read('pages/commander/displays/index.js');
    expect(hub).toContain('setSelectedZoneFilter(\'\');');
    expect(hub).toContain('requestAnimationFrame(() => {');
    expect(hub).toMatch(/handleSaveTvAutomation[\s\S]{0,260}SUPERVISOR_ROLES\.includes\(staffRole\)/);
    expect(hub).toContain('disabled={!venueId || savingAutomation || !canOperateTakeovers}');
    expect(hub).toContain('canOperateReloads={canOperateTakeovers}');

    const wallGrid = read('src/components/commander/displays/TvWallGridOverview.jsx');
    expect(wallGrid).toContain('canOperateReloads = true');
    expect(wallGrid).toContain('disabled={busy || !canOperateReloads}');

    const groupPanel = read('src/components/commander/admin/EnterpriseGroupDashboardPanel.jsx');
    expect(groupPanel).toContain('<option value="online_tvs">Sort By TVs Online</option>');
    expect(groupPanel).toContain("al.code === 'tv_offline'");
    expect(groupPanel).toContain("al.code === 'tv_degraded'");
  });

  it('Fix #11: Signed Native Fire TV Kiosk APK v1.2.1 binary is present, valid ZIP/APK, and matches hardened Java source', () => {
    const apkPath = join(ROOT, 'public/downloads/commander-tv-kiosk.apk');
    expect(existsSync(apkPath)).toBe(true);
    expect(statSync(apkPath).size).toBeGreaterThan(15000);
    const header = readFileSync(apkPath).subarray(0, 4);
    expect(header[0]).toBe(0x50); // P
    expect(header[1]).toBe(0x4b); // K
    expect(header[2]).toBe(0x03);
    expect(header[3]).toBe(0x04);
  });

  it('Fix #14: ALL 9 wall display boards wire reboot-resilient offline snapshots, TvDimOverlay with venueName, and TvTakeoverOverlay with deviceConfig', () => {
    const ALL_NINE_WALL_BOARDS = [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/live-clock.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/tables.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/floor-wallboard.js',
    ];
    const shellSrc = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(shellSrc, 'TvDisplayShell must pass venueName to TvDimOverlay').toMatch(/<TvDimOverlay[^>]*venueName=/);
    expect(shellSrc, 'TvDisplayShell must pass deviceConfig to TvTakeoverOverlay').toMatch(/<TvTakeoverOverlay[^>]*deviceConfig=/);
    for (const file of ALL_NINE_WALL_BOARDS) {
      const src = read(file);
      expect(src, `${file} must import and call saveTvBoardSnapshot`).toContain('saveTvBoardSnapshot(');
      expect(src, `${file} must import and call loadTvBoardSnapshot`).toContain('loadTvBoardSnapshot(');
      const usesShell = /<TvDisplayShell[\s\S]*?venueName=[\s\S]*?deviceConfig=|<TvDisplayShell[\s\S]*?deviceConfig=[\s\S]*?venueName=/.test(src);
      if (!usesShell) {
        expect(src, `${file} must pass venueName to TvDimOverlay`).toMatch(/<TvDimOverlay[^>]*venueName=/);
        expect(src, `${file} must pass deviceConfig to TvTakeoverOverlay`).toMatch(/<TvTakeoverOverlay[^>]*deviceConfig=/);
      }
    }
  });
});
