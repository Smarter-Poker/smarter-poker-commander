/**
 * Forensic Anti-Regression Hardening Suite — Fire TV Pro Wall System & Fullscreen Lock
 *
 * Permanently locks down every root cause discovered during the post-PR #477
 * forensic audit and the Fire TV fullscreen-revert / side-clipping incident so
 * none of these defects can ever regress:
 *  1. Per-device ID binding on /api/displays/[deviceId]/config GET & /api/displays/heartbeat POST
 *  2. Immediate credential revocation on DELETE /api/displays/[deviceId]/config
 *  3. Atomic CAS single-use pairing code burn BEFORE credential minting (TOCTOU race immunity)
 *  4. Bidirectional rotation_deg <-> orientation sync + venue time_zone exposure
 *  5. Browser HTML5 Fullscreen reload protection (Silk never drops fullscreen on deploys/overnight)
 *  6. Tightest visible viewport measurement + content overflow safety clamp + zero-clipping burn-in orbit
 *  7. Frame-0 native APK fullscreen detection, config hydration race fix, remote 125% rem zoom
 *  8. live_clock health status recognition, no-venue non-hanging state, auto-follow loadError recovery
 *  9. Real CSP-safe printable Room TV Quick-Start Sheet, Identify device_name, TvDimOverlay venueName & CSS
 * 10. Settings #time-packages real section anchor + Spanish coverage on dynamically split panels
 * 11. Native Fire TV Kiosk APK v1.1.0 immersive re-lock, API 22 subresource guard, NetworkCallback & raster PNGs
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
import { vi } from 'vitest';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  computeOverflowSafeScale,
  hasBrowserFullscreenElement,
  isFullscreenActive,
  isNativeTvKiosk,
  resolveVisibleViewportSize,
  shouldDeferBrowserFullscreenReload,
} from '../../src/lib/commander/tvViewportFit';
import { resolveTvOrientation } from '../../src/lib/commander/displayPrefs';
import { clockScreenStatus } from '../../src/lib/commander/clockScreenStatus';
import { DEVICE_CREDENTIAL_HEADER } from '../../src/lib/commander/deviceCredential';
import { buildRoomTvQuickStartHtml } from '../../src/components/commander/displays/FireTvProControls';
import { SPANISH_COVERED_FILES } from '../../scripts/staff-spanish-coverage.mjs';

const { default: pairHandler } = await import('../../pages/api/displays/pair.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Fire OS restart guidance', () => {
  it('tells paired-TV operators to open the app after restart instead of promising automatic startup', () => {
    const pairing = read('pages/tv.js');
    expect(pairing).toContain('Open Commander TV After Restarting The Fire Stick.');
    expect(pairing).not.toContain('This TV Launches Automatically');
  });
});

describe('1. API Security: Per-TV Device Scoping, Credential Revocation & Atomic CAS Pair Burn', () => {
  const floorStaff = staffRow('floor-h1', 42, 'floor');

  beforeEach(() => {
    resetCmdg({
      commander_staff: [floorStaff],
      commander_table_displays: [
        {
          id: 'row-other-tv',
          venue_id: 42,
          device_id: 'tv-other-screen',
          device_name: 'Other Wall TV',
          display_mode: 'waitlist',
          is_online: true,
          config: {},
        },
      ],
      commander_venue_settings: [
        {
          venue_id: 42,
          desk_customization: { tc_config: { device_credential_version: 3 } },
        },
      ],
      poker_venues: [{ id: 42, name: 'Hardened Poker Club', timezone: 'America/New_York' }],
    });
  });

  it('binds paired TV credentials strictly to their own device_id on GET /config and POST /heartbeat, and revokes on DELETE', async () => {
    const claim = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(floorStaff),
      body: { code: 'H4RD9X', device_name: 'Clock Wall 1', display_mode: 'live_clock', rotation_deg: 90 },
    });
    expect(claim.statusCode).toBe(201);

    // Concurrent GET polls for the same 6-char code MUST mint at most ONE credential (atomic CAS burn).
    const [pollA, pollB] = await Promise.all([
      call(pairHandler, { method: 'GET', query: { code: 'H4RD9X', device_id: 'tv-h4rd9x' } }),
      call(pairHandler, { method: 'GET', query: { code: 'H4RD9X', device_id: 'tv-h4rd9x' } }),
    ]);
    const winners = [pollA, pollB].filter((r) => r.body?.data?.paired === true);
    const losers = [pollA, pollB].filter((r) => r.body?.data?.paired === false);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const tvToken = winners[0].body.data.device_credential;
    expect(tvToken).toBeTruthy();

    // Own device GET /config succeeds and returns venue IANA time_zone.
    const ownCfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-h4rd9x' },
      headers: { [DEVICE_CREDENTIAL_HEADER]: tvToken },
    });
    expect(ownCfg.statusCode).toBe(200);
    expect(ownCfg.body.data.display.time_zone).toBe('America/New_York');

    // Same-venue OTHER device GET /config MUST be refused with 403 WRONG_DEVICE.
    const wrongCfg = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-other-screen' },
      headers: { [DEVICE_CREDENTIAL_HEADER]: tvToken },
    });
    expect(wrongCfg.statusCode).toBe(403);
    expect(wrongCfg.body.error?.code).toBe('WRONG_DEVICE');

    // Same-venue OTHER device POST /heartbeat MUST be refused with 403 WRONG_DEVICE.
    const wrongHb = await call(heartbeatHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: tvToken },
      body: { device_id: 'tv-other-screen', venue_id: 42, screen: 'waitlist' },
    });
    expect(wrongHb.statusCode).toBe(403);
    expect(wrongHb.body.error?.code).toBe('WRONG_DEVICE');

    // Own device POST /heartbeat succeeds.
    const ownHb = await call(heartbeatHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: tvToken },
      body: { device_id: 'tv-h4rd9x', venue_id: 42, screen: 'live_clock', is_fullscreen: true },
    });
    expect(ownHb.statusCode).toBe(200);

    // Bidirectional rotation_deg <-> orientation sync: 90 -> 0 must restore 'landscape'.
    const rotReset = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-h4rd9x' },
      headers: await staffHeader(floorStaff),
      body: { rotation_deg: 0 },
    });
    expect(rotReset.statusCode).toBe(200);
    expect(rotReset.body.data.display.config.rotation_deg).toBe(0);
    expect(rotReset.body.data.display.config.orientation).toBe('landscape');

    // Setting orientation='landscape' also clears an existing 270deg rotation.
    await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-h4rd9x' },
      headers: await staffHeader(floorStaff),
      body: { rotation_deg: 270 },
    });
    const orientReset = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-h4rd9x' },
      headers: await staffHeader(floorStaff),
      body: { orientation: 'landscape' },
    });
    expect(orientReset.statusCode).toBe(200);
    expect(orientReset.body.data.display.config.rotation_deg).toBe(0);
    expect(orientReset.body.data.display.config.orientation).toBe('landscape');

    // DELETE unpairs the TV and IMMEDIATELY revokes its HMAC device credential.
    const delRes = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-h4rd9x' },
      headers: await staffHeader(floorStaff),
    });
    expect(delRes.statusCode).toBe(200);

    const revokedHb = await call(heartbeatHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: tvToken },
      body: { device_id: 'tv-h4rd9x', venue_id: 42, screen: 'live_clock' },
    });
    expect(revokedHb.statusCode).toBe(401);
  });
});

describe('2. Fire TV Fullscreen Lock Protection & Zero Side-Clipping Geometry', () => {
  it('defers routine reloads ONLY while locked in browser HTML5 fullscreen (never in windowed or native Kiosk APK)', () => {
    const silkWin = { navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120.1.0' } };
    const apkWin = { navigator: { userAgent: 'Mozilla/5.0 Android CommanderTvKiosk/1.0' } };

    // Windowed Silk: reloads normally (preserves tv-screens.spec.ts quiet release reload).
    expect(hasBrowserFullscreenElement({ fullscreenElement: null })).toBe(false);
    expect(shouldDeferBrowserFullscreenReload({ fullscreenElement: null }, silkWin)).toBe(false);

    // Locked in HTML5 Fullscreen in Amazon Silk: MUST defer routine background reloads!
    expect(hasBrowserFullscreenElement({ fullscreenElement: {} })).toBe(true);
    expect(shouldDeferBrowserFullscreenReload({ fullscreenElement: {} }, silkWin)).toBe(true);
    expect(shouldDeferBrowserFullscreenReload({ webkitFullscreenElement: {} }, silkWin)).toBe(true);

    // Native Fire TV Kiosk APK: reloads safely because OS owns fullscreen with zero URL bar.
    expect(isNativeTvKiosk(apkWin)).toBe(true);
    expect(isFullscreenActive({}, apkWin)).toBe(true);
    expect(shouldDeferBrowserFullscreenReload({ fullscreenElement: {} }, apkWin)).toBe(false);
  });

  it('clamps visible viewport to tightest positive metric so stale 100vw/100vh rects never cut off the sides', () => {
    // Silk exits fullscreen: visualViewport/innerHeight shrinks to 484 while stale 100vh rect still says 540,
    // and stale 100vw rect temporarily reads 1020 while visible screen is 960.
    expect(resolveVisibleViewportSize({
      rectWidth: 1020,
      rectHeight: 540,
      visualWidth: 960,
      visualHeight: 484,
      innerWidth: 960,
      innerHeight: 484,
      clientWidth: 960,
      clientHeight: 484,
      isBelowHeader: false,
    })).toEqual({ width: 960, height: 484 });

    // Below-header viewport honors shorter rect height while clamping horizontal overflow.
    expect(resolveVisibleViewportSize({
      rectWidth: 1020,
      rectHeight: 420,
      visualWidth: 960,
      visualHeight: 540,
      innerWidth: 960,
      innerHeight: 540,
      isBelowHeader: true,
    })).toEqual({ width: 960, height: 420 });
  });

  it('clamps dynamic content overflow safely inside viewport without shrinking normal boards', () => {
    expect(computeOverflowSafeScale({
      baseScale: 0.5,
      stageWidth: 1920,
      stageHeight: 1080,
      contentWidth: 1920,
      contentHeight: 1080,
      viewportWidth: 960,
      viewportHeight: 540,
    })).toBeNull();

    const safe = computeOverflowSafeScale({
      baseScale: 0.5,
      stageWidth: 1920,
      stageHeight: 1080,
      contentWidth: 2160,
      contentHeight: 1080,
      viewportWidth: 960,
      viewportHeight: 540,
    });
    expect(safe).not.toBeNull();
    expect(safe.scale).toBeCloseTo(960 / 2160, 4);
    expect(safe.stageWidth * safe.scale).toBeLessThanOrEqual(960.5);
  });

  it('resolves portrait orientation from rotation_deg or query rotation cleanly', () => {
    expect(resolveTvOrientation(undefined, { config: { rotation_deg: 90 } })).toBe('portrait');
    expect(resolveTvOrientation(undefined, { config: { rotation_deg: 270 } })).toBe('portrait');
    expect(resolveTvOrientation(undefined, { config: { rotation_deg: 0 } })).toBe('landscape');
    expect(resolveTvOrientation(undefined, null, '90')).toBe('portrait');
    expect(resolveTvOrientation(undefined, null, '270')).toBe('portrait');
    expect(resolveTvOrientation('landscape', { config: { rotation_deg: 90 } })).toBe('landscape');
  });

  it('enforces reload protection, fullscreen lock recovery, safe burn-in orbit, and zero 100vw clamps across source files', () => {
    const tvScreen = read('src/lib/commander/tvScreen.js');
    expect(tvScreen).toContain('shouldDeferBrowserFullscreenReload(document, window)');

    const versionSkewRaw = read('src/lib/commander/versionSkew.js');
    const versionSkew = versionSkewRaw.includes('@smarter-poker/commander-shared/lib/commander/versionSkew')
      ? `${versionSkewRaw}\n${read('vendor/commander-shared/src/lib/commander/versionSkew.js')}`
      : versionSkewRaw;
    expect(versionSkew).toMatch(/should(?:DeferBrowserFullscreenReload|PreserveTvDocument)\(document,\s*window\)/);
    expect(versionSkew).not.toMatch(/from\s+['"][^'"]*tvViewportFit/);

    const ctrl = read('src/components/commander/displays/TvViewportFitController.jsx');
    expect(ctrl).toContain('commander_tv_fullscreen_locked');
    expect(ctrl).toContain('shouldDeferBrowserFullscreenReload(document, window)');
    expect(ctrl).toContain('resolveVisibleViewportSize');
    expect(ctrl).toContain('computeOverflowSafeScale');
    expect(ctrl).toContain('window.__commanderLastTvConfig');
    expect(ctrl).toContain('sched.closed');
    expect(ctrl).toContain('detail.time_zone');
    expect(ctrl).toContain('Press OK To Re-Lock Fullscreen');
    expect(ctrl).not.toMatch(/\bsetInterval\b/);

    const css = read('styles/commander-smarterdesign.css');
    const fitLib = read('src/lib/commander/tvViewportFit.js');
    // The geometry suite proves every orbit extreme at 960p through 4K and
    // both rotations. A physical inset replaces percentage shrinking, applied
    // via shared applyTvStageFitToElements for both pre-paint and live fitting.
    expect(ctrl).toContain('safeInsetPx');
    expect(ctrl).toContain('applyTvStageFitToElements');
    expect(fitLib).toContain('4 * Math.max(1, width / 1920, height / 1080)');
    const orbit = css.match(/@keyframes cmd-tv-burnin-orbit[\s\S]*?^}/m)?.[0] || '';
    expect(orbit).toContain('translate: 4px 3px');
    expect(orbit).not.toContain('scale(0.996)');
    expect(css).toMatch(/\[data-tv-stage-viewport="active"\][\s\S]*?width:\s*100%;[\s\S]*?height:\s*100%;/);
    expect(css).toContain('html[data-tv-display-active="1"][data-tv-remote-scale="1.25"]');

    const devCss = read('styles/commander-device-materials.css');
    expect(devCss).not.toMatch(/\.cmd-tv-portrait\s*\{[^}]*max-width:\s*100vw/);
    const wlCss = read('styles/WaitlistDisplay.module.css');
    expect(wlCss).not.toContain('max-width: 100vw');
  });
});

describe('3. Operational Hardening: Status, Printable Guide, Dim Overlay, Settings Anchor, Spanish & APK v1.1.0', () => {
  it('recognizes live_clock cleanly in clockScreenStatus without false mismatch warnings', () => {
    const now = Date.now();
    const recent = new Date(now - 10_000).toISOString();
    expect(
      clockScreenStatus(
        { is_online: true, last_heartbeat: recent, reported_at: recent, reported_screen: 'live_clock', reported_tournament_id: 't-1' },
        now
      )
    ).toBe('Auto-Following Live Event');

    expect(
      clockScreenStatus(
        { is_online: true, last_heartbeat: recent, reported_at: recent, reported_screen: 'live_clock', reported_tournament_id: null },
        now
      )
    ).toBe('Auto-Follow Standing By');
  });

  it('generates a complete CSP-safe printable 1-page Room TV Quick-Start Sheet and escapes unsafe HTML', () => {
    const html = buildRoomTvQuickStartHtml({
      tvUrl: 'https://commander.smarter.poker/tv',
      apkUrl: 'https://commander.smarter.poker/downloads/commander-tv-kiosk.apk',
      qrDataUrl: 'data:image/png;base64,AAAA',
      adbCmd: 'bash scripts/ops/provision-firetv.sh <script>alert(1)</script>',
    });
    expect(html).toContain('Club Commander Wall TV Quick-Start Sheet');
    expect(html).toContain('commander.smarter.poker/tv');
    expect(html).toContain('commander-tv-kiosk.apk');
    expect(html).toContain('Just Scan');
    expect(html).toContain('Direct');
    expect(html).toContain('data:image/png;base64,AAAA');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toMatch(/<script|onload=|onclick=/i);
  });

  it('wires TvDimOverlay class + venueName across all wall TV displays, Identify device_name, Settings #time-packages & Spanish coverage', () => {
    const dimOverlay = read('src/components/commander/displays/TvDimOverlay.jsx');
    expect(dimOverlay).toContain('cmd-tv-dim__club');
    expect(dimOverlay).not.toContain('cmd-tv-dim__label');

    const shellSrc = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(shellSrc).toMatch(/<TvDimOverlay[^>]*venueName=/);

    for (const file of [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/live-clock.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/tables.js',
      'pages/commander/displays/floor-wallboard.js',
      'pages/commander/tournaments/[id]/clock-display.js',
    ]) {
      const pageSrc = read(file);
      const passesVenueToDim = /<TvDimOverlay[^>]*venueName=/.test(pageSrc)
        || /<TvDisplayShell[\s\S]{0,600}venueName=/.test(pageSrc);
      expect(passesVenueToDim, `${file} must pass venueName to TvDimOverlay or TvDisplayShell`).toBe(true);
    }

    const hub = read('pages/commander/displays/index.js');
    expect(hub).toContain('device_name: matchedDev?.device_name || deviceId');

    const hb = read('src/hooks/useDisplayHeartbeat.js');
    expect(hb).toContain('window.__commanderLastTvConfig = display');
    expect(hb).toContain('isDeviceCredentialRefusal');

    const liveClock = read('pages/commander/displays/live-clock.js');
    expect(liveClock).toContain('setLoading(false)');

    const clock = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clock).toContain('Boolean(loadError) && !data?.tournament?.id');

    const billing = read('src/components/commander/settings/SettingsBillingPanel.jsx');
    expect(billing).toContain('id="time-packages"');
    expect(SPANISH_COVERED_FILES).toContain('src/components/commander/settings/SettingsBillingPanel.jsx');
    expect(SPANISH_COVERED_FILES).toContain('src/components/commander/settings/SettingsMorePanel.jsx');
    expect(SPANISH_COVERED_FILES).toContain('src/components/commander/displays/FireTvProControls.jsx');
  });

  it('hardens Native Fire TV Kiosk APK v1.3.0 with immersive re-lock, API 22 guard, NetworkCallback, LAN/Wi-Fi/HDMI telemetry bridge, WebView crash recovery, real frame capture, persistent launch URL, wake-lock release, remote keys & raster PNG assets', () => {
    const manifest = read('apps/firetv-kiosk/AndroidManifest.xml');
    expect(manifest).toContain('android:versionCode="130"');
    expect(manifest).toContain('android:versionName="1.3.0"');
    expect(manifest).toContain('ACCESS_WIFI_STATE');

    const activity = read('apps/firetv-kiosk/src/poker/smarter/commandertv/KioskActivity.java');
    expect(activity).toContain('setOnSystemUiVisibilityChangeListener');
    expect(activity).toContain('setOnApplyWindowInsetsListener');
    expect(activity).toContain('Build.VERSION.SDK_INT < Build.VERSION_CODES.M');
    expect(activity).toContain('ConnectivityManager.NetworkCallback');
    expect(activity).toContain('MAX_RETRY_DELAY_MS');
    expect(activity).toContain('KEYCODE_INFO');
    expect(activity).toContain('KEYCODE_MEDIA_FAST_FORWARD');
    expect(activity).toContain('KEYCODE_MEDIA_REWIND');
    expect(activity).toContain('CommanderNativeKiosk');
    expect(activity).toContain('__commanderNativeInfo');
    expect(activity).toContain('setClosedHoursWakeLock');
    expect(activity).toContain('PREF_LAUNCH_URL');
    expect(activity).toContain('onNewIntent');
    expect(activity).toContain('FLAG_KEEP_SCREEN_ON');
    expect(activity).toContain('setKeepScreenOn');
    expect(activity).toContain('isSiteLocalAddress');
    expect(activity).toContain('isLinkLocalAddress');
    expect(activity).toContain('onRenderProcessGone');
    expect(activity).toContain('ACTION_HDMI_AUDIO_PLUG');
    expect(activity).toContain('hdmi_connected');
    expect(activity).toContain('captureThumbnailBase64');
    expect(activity).toContain('render_crashes');

    expect(existsSync(join(ROOT, 'apps/firetv-kiosk/res/drawable-xhdpi/ic_launcher.png'))).toBe(true);
    expect(existsSync(join(ROOT, 'apps/firetv-kiosk/res/drawable-xhdpi/tv_banner.png'))).toBe(true);
    expect(existsSync(join(ROOT, 'apps/firetv-kiosk/res/drawable/ic_launcher.xml'))).toBe(false);
    expect(existsSync(join(ROOT, 'apps/firetv-kiosk/res/drawable/tv_banner.xml'))).toBe(false);
  });
});
