/**
 * Phase D TV Fleet Hardening — Native APK v1.3.0 (Crash Recovery, HDMI Power-Off
 * Detection, Real Frame Thumbnail Capture), APK Version-Drift, Offline Media &
 * Tournament Display Cache, Remote TV Diagnostics Drawer, 1-Tap Replace Stick
 * Swap Flow, Fire TV LAN Auto-Scan & Wired Raspberry Pi Chromium Kiosk Provisioner.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn(), captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));

const dc = await import('../../src/lib/commander/deviceCredential');
const displayPrefs = await import('../../src/lib/commander/displayPrefs');
const tvLiveProof = await import('../../src/lib/commander/tvLiveProof');
const tvOfflineCache = await import('../../src/lib/commander/tvOfflineCache');
const { default: proofHandler } = await import('../../pages/api/displays/proof.js');
const { default: deviceHeartbeatHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const MANAGER_A = staffRow('mgr-a', 12, 'manager');

let currentDb = null;

beforeEach(() => {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    commander_staff: [MANAGER_A],
    poker_venues: [{ id: 12, name: 'Club Twelve Poker', city: 'Austin', state: 'TX', is_active: true }],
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
        last_heartbeat: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        config: {
          pairing_id: 'pair-1',
          zone: 'cash_floor',
          telemetry: { uptime_ring: '11', uptime_bucket: Math.floor(Date.now() / (3.5 * 3600 * 1000)) },
        },
      },
    ],
  });
  db.rpcHandlers.fn_commander_display_heartbeat_telemetry = (args) => {
    const row = (db.tables.commander_table_displays || []).find(
      (d) => String(d.venue_id) === String(args.p_venue_id) && d.device_id === args.p_device_id
    );
    if (!row) return { data: { found: false }, error: null };
    row.is_online = true;
    row.last_heartbeat = args.p_now;
    row.config = { ...(row.config || {}), telemetry: args.p_telemetry };
    return { data: { found: true, config: row.config, reload_requested_at: null }, error: null };
  };
  currentDb = db;
});

describe('Phase D — Hardware Resilience, Real Frame Proof, APK Drift, Media Cache & Provisioners', () => {
  it('D1/D2/D4: sanitizes hdmi_connected, render_crashes, clock_drift_ms, detects outdated APK versions, and flags HDMI Off as degraded', () => {
    const clean = displayPrefs.sanitizeTvTelemetry({
      lan_ip: '192.168.1.44',
      wifi_rssi: -62,
      native_app_version: '1.2.0',
      hdmi_connected: false,
      render_crashes: 2,
      clock_drift_ms: -4200,
    });
    expect(clean.hdmi_connected).toBe(false);
    expect(clean.render_crashes).toBe(2);
    expect(clean.clock_drift_ms).toBe(-4200);

    // Outdated APK semver checks
    expect(displayPrefs.isFireTvApkOutdated('1.1.0', '1.2.1')).toBe(true);
    expect(displayPrefs.isFireTvApkOutdated('1.2.0', '1.2.1')).toBe(true);
    expect(displayPrefs.isFireTvApkOutdated('1.2.1', '1.2.1')).toBe(false);
    expect(displayPrefs.isFireTvApkOutdated('1.3.0', '1.2.1')).toBe(false);
    expect(displayPrefs.isFireTvApkOutdated('', '1.2.1')).toBe(false);

    // HDMI Off degrades health; WebView recovery adds clear warning
    const health = displayPrefs.classifyTvHealth({
      is_online: true,
      config: { telemetry: clean },
    });
    expect(health.status).toBe('degraded');
    expect(health.warnings).toContain('HDMI Disconnected / TV Off');
    expect(health.warnings).toContain('WebView Recovered (2x)');
  });

  it('D3: persists validated JPEG live-frame thumbnails in POST /api/displays/proof and strips unsafe/oversized thumbnails', async () => {
    const validThumb = `data:image/jpeg;base64,${'A'.repeat(120)}`;
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });

    const res = await call(proofHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tvTok },
      body: {
        action: 'submit',
        venue_id: 12,
        device_id: 'tv-12-wall1',
        proof: {
          screen: 'waitlist',
          title: 'Club Twelve Waitlist',
          viewport: '1920x1080',
          scale: 1,
          visible_items: ['1/3 NLH (4 Tables)'],
          thumbnail_data_url: validThumb,
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.last_proof.thumbnail_data_url).toBe(validThumb);

    const savedRow = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(savedRow.config.last_proof.thumbnail_data_url).toBe(validThumb);

    // Unsafe SVG or oversized data URL is silently rejected by sanitizer
    const badSvg = tvLiveProof.sanitizeLiveProofPayload({
      screen: 'waitlist',
      title: 'Waitlist',
      thumbnail_data_url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    expect(badSvg.ok).toBe(true);
    expect(badSvg.proof.thumbnail_data_url).toBeUndefined();

    const oversized = tvLiveProof.sanitizeLiveProofPayload({
      screen: 'waitlist',
      title: 'Waitlist',
      thumbnail_data_url: `data:image/jpeg;base64,${'B'.repeat(40000)}`,
    });
    expect(oversized.ok).toBe(true);
    expect(oversized.proof.thumbnail_data_url).toBeUndefined();
  });

  it('D2/D8: [deviceId]/heartbeat persists hdmi_connected, render_crashes, clock_drift_ms & rolling 7-day uptime/disconnects', async () => {
    const tvTok = dc.signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-12-wall1', version: 0 });
    const res = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-12-wall1' },
      headers: { 'x-device-credential': tvTok },
      body: {
        screen: 'waitlist',
        hdmi_connected: false,
        render_crashes: 1,
        clock_drift_ms: -1850,
        native_app_version: '1.3.0',
      },
    });
    expect(res.statusCode).toBe(200);
    const saved = currentDb.tables.commander_table_displays.find((d) => d.device_id === 'tv-12-wall1');
    expect(saved.config.telemetry.hdmi_connected).toBe(false);
    expect(saved.config.telemetry.render_crashes).toBe(1);
    expect(saved.config.telemetry.clock_drift_ms).toBe(-1850);
    expect(saved.config.telemetry.disconnect_count).toBe(1); // 10m gap > 5m DISCONNECT_GAP_MS
    expect(saved.config.telemetry.uptime_pct).toBeGreaterThan(0);
  });

  it('D7: precacheTvMediaAssets caches https:// images into bounded CacheStorage and clearTvMediaCache clears them', async () => {
    const map = new Map();
    const fakeCache = {
      keys: async () => Array.from(map.keys()).map((url) => ({ url })),
      put: async (url, res) => { map.set(url, res); },
      delete: async (req) => map.delete(req?.url || req),
    };
    let deletedCacheName = '';
    const fakeCaches = {
      open: async () => fakeCache,
      delete: async (name) => { deletedCacheName = name; map.clear(); return true; },
    };
    const fakeFetch = async (url) => ({ ok: true, type: 'basic', url, clone: () => ({ ok: true, url }) });

    const count = await tvOfflineCache.precacheTvMediaAssets(
      [
        'https://cdn.smarter.poker/logo.png',
        'https://cdn.smarter.poker/sponsor1.jpg',
        'http://insecure.example/ignore.png',
        'data:image/png;base64,AAAA',
      ],
      { cachesApi: fakeCaches, fetchImpl: fakeFetch }
    );
    expect(count).toBe(2);
    expect(map.has('https://cdn.smarter.poker/logo.png')).toBe(true);
    expect(map.has('https://cdn.smarter.poker/sponsor1.jpg')).toBe(true);
    expect(map.has('http://insecure.example/ignore.png')).toBe(false);

    const cleared = await tvOfflineCache.clearTvMediaCache({ cachesApi: fakeCaches });
    expect(cleared).toBe(true);
    expect(deletedCacheName).toBe(tvOfflineCache.TV_MEDIA_CACHE_NAME);
    expect(map.size).toBe(0);
  });

  it('D5/D6: provision-firetv.sh --scan and provision-rpi-kiosk.sh validate syntax, dry-run cleanly, and reject bad flags', () => {
    const firetvScript = join(ROOT, 'scripts/ops/provision-firetv.sh');
    const rpiScript = join(ROOT, 'scripts/ops/provision-rpi-kiosk.sh');
    expect(existsSync(rpiScript)).toBe(true);

    execFileSync('bash', ['-n', firetvScript], { encoding: 'utf8' });
    execFileSync('bash', ['-n', rpiScript], { encoding: 'utf8' });

    const scanDry = execFileSync('bash', [firetvScript, '--scan', '192.168.1', '--venue', '12', '--dry-run'], { encoding: 'utf8' });
    expect(scanDry).toContain('Scanning 192.168.1.1-192.168.1.254');
    expect(scanDry).toContain('Dry-run scan completed cleanly');

    const rpiDry = execFileSync('bash', [rpiScript, '--venue', '12', '--user', 'pi', '--dry-run'], { encoding: 'utf8' });
    expect(rpiDry).toContain('--kiosk');
    expect(rpiDry).toContain("'https://commander.smarter.poker/tv?v=12'");
    expect(rpiDry).toContain('Restart=always');

    const rpiUninstall = execFileSync('bash', [rpiScript, '--uninstall', '--dry-run'], { encoding: 'utf8' });
    expect(rpiUninstall).toContain('systemctl disable commander-tv-kiosk');

    const rpiBadUser = spawnSync('bash', [rpiScript, '--user', 'BAD USER!', '--dry-run'], { encoding: 'utf8' });
    expect(rpiBadUser.status).toBe(1);
    expect(rpiBadUser.stderr).toContain('Invalid Linux username');
  });

  it('D1–D9 Structural Anti-Regression Laws: tournament offline cache, TvCommissioningOverlay/TvSlideRotation tvCredentialHeaders, Diagnostics Drawer & 1-Tap Replace Stick', () => {
    // All 3 tournament standalone displays cache offline snapshots
    for (const file of [
      'pages/commander/tournaments/[id]/clock-display.js',
      'pages/commander/tournaments/[id]/seating-display.js',
      'pages/commander/tournaments/[id]/structure-display.js',
    ]) {
      const src = read(file);
      expect(src, `${file} must save offline snapshot`).toContain('saveTvBoardSnapshot(');
      expect(src, `${file} must hydrate offline snapshot`).toContain('loadTvBoardSnapshot(');
    }

    // TvCommissioningOverlay uses tvCredentialHeaders + getSyncedServerNowMs (fixes /commander/displays/pair live proof & clock skew)
    const commOverlay = read('src/components/commander/displays/TvCommissioningOverlay.jsx');
    expect(commOverlay).toContain('tvCredentialHeaders(resolvedDeviceId, venueId)');
    expect(commOverlay).toContain('getSyncedServerNowMs()');

    // TvSlideRotation uses tvCredentialHeaders + precacheTvMediaAssets
    const slideRot = read('src/components/commander/displays/TvSlideRotation.jsx');
    expect(slideRot).toContain('tvCredentialHeaders(null, venueId)');
    expect(slideRot).toContain('precacheTvMediaAssets(urls)');

    // Displays Hub wires TvDiagnosticsDrawer + 1-Tap Replace Stick swap flow
    const hub = read('pages/commander/displays/index.js');
    expect(hub).toContain("import('../../../src/components/commander/displays/TvDiagnosticsDrawer')");
    expect(hub).toContain('handleReplaceStick');
    expect(hub).toContain('setPairTargetDevice(dev)');
    expect(hub).toContain('onOpenDiagnostics=');
    expect(hub).toContain('onReplaceStick={handleReplaceStick}');

    // TvCardPhaseBControls exposes Diagnostics, Replace Stick, HDMI Off & APK Update badges
    const cardControls = read('src/components/commander/displays/TvCardPhaseBControls.jsx');
    expect(cardControls).toContain('tv-diagnostics-btn-');
    expect(cardControls).toContain('tv-replace-stick-btn-');
    expect(cardControls).toContain('tv-hdmi-off-badge-');
    expect(cardControls).toContain('tv-apk-update-badge-');
  });
});
