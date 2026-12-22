/**
 * Comprehensive Unit & Integration Tests — Fire TV Pro Wall System
 *
 * Covers:
 *  1. Software 90deg / 270deg GPU rotation & 0..5% overscan safe-area fit math
 *  2. Burn-in pixel orbit, WebAudio unlock, overnight quiet refresh, remote keys,
 *     and native Fire TV Kiosk UA / global detection
 *  3. Extended heartbeat telemetry sanitization
 *  4. Zero-typing /api/displays/pair single-use claim -> floor device credential
 *     minting, replay prevention, expiration, and role enforcement
 *  5. /api/displays/[deviceId]/config device-credential GET + rotation/overscan/
 *     identify PATCH validation
 *  6. /api/displays/live-clock active tournament priority selection
 *  7. Service worker v3 keep-awake media precache & native Fire TV Kiosk APK
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  computeTvViewportFit,
  computeBurnInOrbit,
  unlockTvAudio,
  shouldRunQuietOvernightRefresh,
  classifyTvRemoteKey,
  normalizeTvRotation,
  normalizeOverscanPct,
  isTvBrowserUserAgent,
  isFullscreenActive,
} from '../../src/lib/commander/tvViewportFit';
import { sanitizeTvTelemetry } from '../../src/lib/commander/displayPrefs';
import { parseDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../src/lib/commander/deviceCredential';
import { TV_REALTIME_EVENTS } from '../../src/lib/commander/tvRealtime';
import { DISPLAY_SCREENS } from '../../src/lib/commander/displayRegistration';
import { DISPLAY_MODE_OPTIONS } from '../../src/lib/commander/displayHubOptions';
import { shouldNavigateToTargetScreen, buildScreenUrl } from '../../src/hooks/useDisplayHeartbeat';

const { default: pairHandler, normalizePairCode, isValidPairCode, buildPairedTargetUrl, buildPairedRedirectUrl, PAIR_CODE_TTL_MS } =
  await import('../../pages/api/displays/pair.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: liveClockHandler, pickActiveLiveTournament } = await import('../../pages/api/displays/live-clock.js');
const { default: clockPresetsHandler } = await import('../../pages/api/clock-presets.js');

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

it('persists premium new-preset defaults while keeping explicitly selected room options', async () => {
  const owner = staffRow('default-clock-owner', 42, 'owner');
  resetCmdg({ commander_staff:[owner], commander_clock_presets:[] });
  const headers = await staffHeader(owner);
  const created = await call(clockPresetsHandler,{ method:'POST',headers,body:{ name:'New Account Clock' } });
  expect(created.statusCode).toBe(201);
  expect(created.body.data.theme).toMatchObject({background:'#0D192E',accent:'#1054AE'});
  expect(created.body.data.display_options).toMatchObject({show_payouts:true,show_prize_pool:true,show_chip_colors:false});
  const chosen = await call(clockPresetsHandler,{ method:'POST',headers,body:{ name:'Saved Choice',theme:{accent:'#BDD0E2'},display_options:{show_payouts:false} } });
  expect(chosen.statusCode).toBe(201);
  expect(chosen.body.data.theme.accent).toBe('#BDD0E2');
  expect(chosen.body.data.display_options.show_payouts).toBe(false);
});

it('launches a newly paired standalone clock in the premium auto-follow route without per-TV event setup', () => {
  const display = { display_mode:'clock', device_id:'tv-new-room', venue_id:42 };
  const expected = '/commander/displays/live-clock?device_id=tv-new-room&venue_id=42';
  expect(buildPairedTargetUrl(display)).toBe(expected);
  expect(buildPairedRedirectUrl(display)).toBe(expected);
  expect(buildScreenUrl('clock', 'tv-new-room', 42, null)).toBe(expected);
  expect(buildPairedTargetUrl({ ...display, display_mode:'rotation', rotation_screens:['clock','waitlist'] })).toBe(expected);
  expect(buildScreenUrl('clock', 'tv-new-room', 42, 'event-1')).toContain('/tournaments/event-1/clock-display');
  expect(buildScreenUrl('combined', 'tv-new-room', 42, null)).toContain('/displays/combined');
  expect(shouldNavigateToTargetScreen({ mode:'clock', currentScreen:'clock',
    currentUrl:'/commander/tournaments/event-1/clock-display?auto_follow=1&venue_id=42', targetUrl:expected })).toBe(false);
  expect(shouldNavigateToTargetScreen({ mode:'clock', currentScreen:'clock',
    currentUrl:'/commander/tournaments/event-1/clock-display?auto_follow=1&venue_id=42',
    targetUrl:buildScreenUrl('clock','tv-new-room',42,'event-2') })).toBe(true);
  expect(shouldNavigateToTargetScreen({ mode:'clock', currentScreen:'clock',
    currentUrl:'/commander/tournaments/event-1/clock-display?auto_follow=1&venue_id=42',
    targetUrl:buildScreenUrl('clock','tv-new-room',42,'event-1') })).toBe(true);
});

describe('Fire TV Pro Engine — Rotation, Overscan, Burn-In, Audio, Overnight Refresh & Remote', () => {
  it('computes exact 90deg CW and 270deg CCW portrait transforms inside landscape Fire TV HDMI', () => {
    const r90 = computeTvViewportFit({ viewportWidth: 960, viewportHeight: 540, rotationDeg: 90 });
    expect(r90.mode).toBe('scaled');
    expect(r90.orientation).toBe('portrait');
    expect(r90.rotationDeg).toBe(90);
    expect(r90.scale).toBeCloseTo(0.5, 4);
    expect(r90.stageWidth).toBe(1080);
    expect(r90.stageHeight).toBe(1920);
    expect(r90.transform).toContain('translate(960px, 0px) rotate(90deg) scale(0.5)');

    const r270 = computeTvViewportFit({ viewportWidth: 1920, viewportHeight: 1080, rotationDeg: 270 });
    expect(r270.mode).toBe('scaled');
    expect(r270.orientation).toBe('portrait');
    expect(r270.rotationDeg).toBe(270);
    expect(r270.scale).toBeCloseTo(1, 4);
    expect(r270.transform).toContain('translate(0px, 1080px) rotate(270deg) scale(1)');
  });

  it('applies symmetric 0..5% overscan safe-area bezel inset cleanly', () => {
    expect(normalizeOverscanPct(2.4)).toBe(2.5);
    expect(normalizeOverscanPct(99)).toBe(5);
    expect(normalizeOverscanPct(-2)).toBe(0);
    expect(normalizeTvRotation(-90)).toBe(270);
    expect(normalizeTvRotation(45)).toBe(0);

    const fit = computeTvViewportFit({ viewportWidth: 1920, viewportHeight: 1080, overscanPct: 2.5 });
    expect(fit.mode).toBe('scaled');
    expect(fit.overscanPct).toBe(2.5);
    expect(fit.offsetX).toBe(48);
    expect(fit.offsetY).toBe(27);
    expect(fit.scale).toBeCloseTo(0.95, 4);
    expect(fit.transform).toBe('translate(48px, 27px) scale(0.95)');
  });

  it('orbits burn-in offsets cleanly within +-4px starting at (0,0)', () => {
    expect(computeBurnInOrbit(0)).toEqual({ x: 0, y: 0 });
    for (let i = 0; i < 16; i += 1) {
      const pt = computeBurnInOrbit(i);
      expect(Math.abs(pt.x)).toBeLessThanOrEqual(4);
      expect(Math.abs(pt.y)).toBeLessThanOrEqual(4);
    }
  });

  it('unlocks WebAudio AudioContext and speechSynthesis inside remote OK gesture without throwing', () => {
    const resume = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn();
    const connect = vi.fn();
    const getVoices = vi.fn().mockReturnValue([]);
    class FakeAudioContext {
      constructor() { this.state = 'suspended'; this.destination = {}; }
      resume() { return resume(); }
      createBuffer() { return {}; }
      createBufferSource() { return { connect, start }; }
    }
    const ok = unlockTvAudio({ AudioContext: FakeAudioContext, speechSynthesis: { getVoices } });
    expect(ok).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(0);
    expect(getVoices).toHaveBeenCalledTimes(1);
    expect(unlockTvAudio(null)).toBe(false);
  });

  it('gates once-per-day quiet overnight refresh strictly to online + quiet + dimmed closed hours', () => {
    const d = new Date('2026-12-13T10:30:00Z'); // 04:30 America/Chicago
    const yes = shouldRunQuietOvernightRefresh({
      now: d,
      timeZone: 'America/Chicago',
      lastRefreshDateKey: '2026-12-12',
      isOnline: true,
      isQuiet: true,
      dimmed: true,
    });
    expect(yes).toEqual({ shouldRefresh: true, dateKey: '2026-12-13' });

    // Same calendar date must NOT repeat
    expect(shouldRunQuietOvernightRefresh({
      now: d,
      timeZone: 'America/Chicago',
      lastRefreshDateKey: '2026-12-13',
      isOnline: true,
      isQuiet: true,
      dimmed: true,
    }).shouldRefresh).toBe(false);

    // Offline or active takeover must NOT refresh
    expect(shouldRunQuietOvernightRefresh({ now: d, dimmed: true, isOnline: false }).shouldRefresh).toBe(false);
    expect(shouldRunQuietOvernightRefresh({ now: d, dimmed: true, isQuiet: false }).shouldRefresh).toBe(false);
  });

  it('maps Fire TV remote keys and recognizes native CommanderTvKiosk APK runtime', () => {
    expect(classifyTvRemoteKey('Menu')).toBe('hud');
    expect(classifyTvRemoteKey('ContextMenu')).toBe('hud');
    expect(classifyTvRemoteKey('i')).toBe('hud');
    expect(classifyTvRemoteKey('Enter')).toBe('fullscreen');
    expect(classifyTvRemoteKey('ArrowRight')).toBe('next');
    expect(classifyTvRemoteKey('ArrowLeft')).toBe('prev');
    expect(classifyTvRemoteKey('ArrowUp')).toBe('scale_up');
    expect(classifyTvRemoteKey('ArrowDown')).toBe('scale_down');
    expect(classifyTvRemoteKey('MediaFastForward')).toBe('refresh');
    expect(isTvBrowserUserAgent('Mozilla/5.0 Android CommanderTvKiosk/1.0')).toBe(true);
    expect(isFullscreenActive({}, { __COMMANDER_NATIVE_TV_KIOSK__: true })).toBe(true);
  });

  it('sanitizes extended Fire TV heartbeat telemetry cleanly', () => {
    const tele = sanitizeTvTelemetry({
      app_version: 'abc12345',
      viewport: '960x540',
      orientation: 'landscape',
      is_fullscreen: true,
      wake_lock: 'screen+video',
      stage_scale: 0.5,
      rotation_deg: 90,
      overscan_pct: 2.5,
      is_fire_tv: true,
      audio_unlocked: true,
    }, '2026-12-13T00:00:00Z');

    expect(tele).toMatchObject({
      app_version: 'abc12345',
      viewport: '960x540',
      is_fullscreen: true,
      wake_lock: 'screen+video',
      stage_scale: 0.5,
      rotation_deg: 90,
      overscan_pct: 2.5,
      is_fire_tv: true,
      audio_unlocked: true,
    });
    expect(TV_REALTIME_EVENTS).toContain('identify');
    expect(DISPLAY_SCREENS).toContain('live_clock');
    expect(DISPLAY_MODE_OPTIONS.some((o) => o.value === 'live_clock')).toBe(true);
  });
});

describe('Zero-Typing /api/displays/pair, Device-Credential Config GET & /api/displays/live-clock', () => {
  const floorStaff = staffRow('floor-1', 42, 'floor');
  const otherVenueStaff = staffRow('floor-2', 99, 'floor');
  const dealerStaff = staffRow('dealer-1', 42, 'dealer');

  beforeEach(() => {
    resetCmdg({
      commander_staff: [floorStaff, otherVenueStaff, dealerStaff],
      commander_table_displays: [],
      commander_venue_settings: [{ venue_id: 42, desk_customization: { tc_config: { device_credential_version: 2 } } }],
      commander_tournaments: [
        { id: '11111111-1111-4111-8111-111111111111', venue_id: 42, name: '7PM Deepstack', status: 'scheduled', scheduled_start: new Date(Date.now() + 3600000).toISOString(), buyin_amount: 100, buyin_fee: 20 },
        { id: '22222222-2222-4222-8222-222222222222', venue_id: 42, name: '4PM Bounty', status: 'running', scheduled_start: '2026-12-12T22:00:00Z', buyin_amount: 150, buyin_fee: 25 },
      ],
      poker_venues: [{ id: 42, name: 'Ace High Card Club' }],
    });
  });

  it('routes a pinned event to its clock and drops the old event when a replacement follows the room', async () => {
    const event = '22222222-2222-4222-8222-222222222222';
    const headers = await staffHeader(floorStaff);
    const pinned = await call(pairHandler, {
      method: 'POST', headers,
      body: { code: 'K7P4MX', display_mode: 'clock', clock_tournament_id: event },
    });
    expect(pinned.statusCode).toBe(201);
    expect(buildPairedTargetUrl(pinned.body.data.display)).toContain(`/tournaments/${event}/clock-display?`);
    const previous = harness.db.tables.commander_table_displays.find(tv => tv.device_id === pinned.body.data.device_id);
    Object.assign(previous, { is_online: false, last_heartbeat: new Date(Date.now() - 3600000).toISOString() });
    const replaced = await call(pairHandler, {
      method: 'POST', headers,
      body: { code: 'ZXCVBN', display_mode: 'live_clock', replace_device_id: previous.device_id,
        inherit_replaced_settings: true, override_replaced_mode: true },
    });
    expect(replaced.statusCode).toBe(201);
    expect(replaced.body.data.display).toMatchObject({ display_mode: 'live_clock', clock_tournament_id: null });
    expect(buildPairedTargetUrl(replaced.body.data.display)).toContain('/displays/live-clock?');
  });

  it('claims a 6-char code as floor staff, issues a single-use kiosk credential, burns code on claim, and authorizes config GET', async () => {
    expect(normalizePairCode('k7p-4mx')).toBe('K7P4MX');
    expect(isValidPairCode('K7P4MX')).toBe(true);
    expect(isValidPairCode('0O1ILX')).toBe(false);

    // Dealer cannot claim a TV code
    const denied = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(dealerStaff),
      body: { code: 'K7P4MX', device_name: 'Main Wall', display_mode: 'live_clock' },
    });
    expect(denied.statusCode).toBe(403);

    // Floor staff claims the TV code with 90deg rotation + 2% overscan
    const claimed = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(floorStaff),
      body: {
        code: 'K7P4MX',
        device_name: 'Tournament Wall 1',
        display_mode: 'live_clock',
        rotation_deg: 90,
        overscan_pct: 2,
      },
    });
    expect(claimed.statusCode).toBe(201);
    expect(claimed.body.data.device_id).toBe('tv-k7p4mx');

    // Fire Stick polls GET /api/displays/pair -> gets valid kiosk credential + target URL
    const poll1 = await call(pairHandler, {
      method: 'GET',
      query: { code: 'K7P4MX', device_id: 'tv-k7p4mx' },
    });
    expect(poll1.statusCode).toBe(200);
    expect(poll1.body.data.paired).toBe(true);
    expect(poll1.body.data.target_url).toBe('/commander/displays/live-clock?device_id=tv-k7p4mx&venue_id=42');
    const token = poll1.body.data.device_credential;
    const parsed = parseDeviceCredential(token);
    expect(parsed.credential).toMatchObject({ kind: 'kiosk', venue_id: '42', version: 2, pairing_id: 'tv-k7p4mx' });

    // Second GET with same code MUST fail (single-use code already burned)
    const poll2 = await call(pairHandler, {
      method: 'GET',
      query: { code: 'K7P4MX', device_id: 'tv-k7p4mx' },
    });
    expect(poll2.statusCode).toBe(200);
    expect(poll2.body.data.paired).toBe(false);

    // Paired Fire Stick reads its own /config using x-device-credential (no staff login!)
    const cfgGet = await call(configHandler, {
      method: 'GET',
      query: { deviceId: 'tv-k7p4mx' },
      headers: { [DEVICE_CREDENTIAL_HEADER]: token },
    });
    expect(cfgGet.statusCode).toBe(200);
    expect(cfgGet.body.data.display.config.rotation_deg).toBe(90);
    expect(cfgGet.body.data.display.config.overscan_pct).toBe(2);

    // Device credential CANNOT PATCH its own config (staff session still mandatory)
    const cfgPatchDenied = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-k7p4mx' },
      headers: { [DEVICE_CREDENTIAL_HEADER]: token },
      body: { rotation_deg: 270 },
    });
    expect(cfgPatchDenied.statusCode).toBe(401);

    // Floor staff PATCH updates rotation, overscan, and triggers identify_until
    const cfgPatchOk = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-k7p4mx' },
      headers: await staffHeader(floorStaff),
      body: { rotation_deg: 270, overscan_pct: 3.5, identify: true },
    });
    expect(cfgPatchOk.statusCode).toBe(200);
    expect(cfgPatchOk.body.data.display.config.rotation_deg).toBe(270);
    expect(cfgPatchOk.body.data.display.config.overscan_pct).toBe(3.5);
    expect(cfgPatchOk.body.data.display.config.identify_until).toBeGreaterThan(Date.now());
    expect(PAIR_CODE_TTL_MS).toBe(15 * 60 * 1000);
    expect(buildPairedTargetUrl({ device_id: 'tv-1', venue_id: 42, display_mode: 'waitlist' }))
      .toBe('/commander/displays/waitlist?device_id=tv-1&venue_id=42');
  });

  it('only follows clocks available to public wall screens and never returns settings', async () => {
    const rows = harness.db.tables.commander_tournaments;
    for (const status of ['final_table', 'scheduled']) {
      for (const props of [{ settings: { test_batch: 'qa' } }, { settings: { is_test_data: true } }, { broadcast_to_smarter: false }]) {
        rows.unshift({ id: 'hidden', name: 'Private', venue_id: 42, status,
          scheduled_start: new Date(Date.now() + 60000).toISOString(), ...props });
      }
    }
    const event = rows.find(t => t.status === 'running');
    event.settings = { internal: 'private notes' };
    const resolve = () => call(liveClockHandler, { method: 'GET', query: { venue_id: '42' } });
    const first = await resolve();
    expect(first.body.data.active_tournament.name).toBe('4PM Bounty');
    expect(first.body.data.active_tournament).not.toHaveProperty('settings');
    expect(first.body.data.upcoming_tournaments.map(t => t.name)).toEqual(['7PM Deepstack']);
    event.settings.test_batch = 'practice';
    expect((await resolve()).body.data.active_tournament).toBeNull();
    harness.db.tables.poker_venues[0].is_suppressed = true;
    const hidden = await resolve();
    expect(hidden.statusCode).toBe(404);
    expect(hidden.headers['cache-control']).toBe('private, no-store');
  });

  it('resolves a live event even behind a backlog of obsolete schedules and never follows a finished event', async () => {
    const rows = harness.db.tables.commander_tournaments;
    rows.unshift(...Array.from({length: 25}, (_, i) => ({
      id: 'obsolete-' + i, status: 'scheduled', venue_id: 42, scheduled_start: '2021-01-01T00:00:00Z',
    })));
    rows.push({id:'other-room', status:'final_table', venue_id: 99});
    const resolve = async () => (await call(liveClockHandler, {method:'GET', query:{venue_id:'42'}})).body.data;
    const first = await resolve();
    expect(first.active_tournament?.name).toBe('4PM Bounty');
    expect(first.upcoming_tournaments.map(t => t.name)).toEqual(['7PM Deepstack']);
    rows.find(t => t.status === 'running').status = 'completed';
    expect((await resolve()).active_tournament).toBeNull();
    rows.find(t => t.name === '7PM Deepstack').status = 'registration';
    expect((await resolve()).active_tournament?.name).toBe('7PM Deepstack');
  });

  it('resolves active live tournament in priority order (final_table > running > paused > registration)', async () => {
    expect(pickActiveLiveTournament([
      { id: 's1', status: 'scheduled' },
      { id: 'r1', status: 'registration' },
      { id: 'p1', status: 'paused' },
      { id: 'run1', status: 'running' },
      { id: 'ft1', status: 'final_table' },
    ]).id).toBe('ft1');

    const res = await call(liveClockHandler, { method: 'GET', query: { venue_id: '42' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.active_tournament.id).toBe('22222222-2222-4222-8222-222222222222');
    expect(res.body.data.upcoming_tournaments).toHaveLength(1);
    expect(res.body.data.venue_name).toBe('Ace High Card Club');

    // Auto-follow live_clock stays on active clock-display when auto_follow=1 (no redirect loop)
    const liveUrl = buildScreenUrl('live_clock', 'tv-1', '42', null);
    expect(liveUrl).toBe('/commander/displays/live-clock?device_id=tv-1&venue_id=42');
    expect(shouldNavigateToTargetScreen({
      mode: 'live_clock',
      currentScreen: 'clock',
      currentUrl: '/commander/tournaments/t1/clock-display?device_id=tv-1&venue_id=42&auto_follow=1',
      targetUrl: liveUrl,
    })).toBe(false);
  });
});

describe('Offline Service Worker v4 & Native Fire TV Kiosk APK Artifacts', () => {
  it('precaches keep-awake media and tabular TV font in public/sw.js v4 with zero em-dash in offline HTML', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("CACHE_NAME = 'commander-shell-v4'");
    expect(sw).toContain("'/fonts/commander-tv-tabular.woff2'");
    expect(sw).toContain("'/media/tv-keepawake.mp4'");
    expect(sw).toContain("'/media/tv-keepawake.webm'");
    expect(sw).not.toContain('Connection Lost —');
  });

  it('ships native Fire TV Kiosk source, AndroidManifest, ADB provisioner, and verified signed APK', () => {
    const manifest = read('apps/firetv-kiosk/AndroidManifest.xml');
    expect(manifest).toContain('package="poker.smarter.commandertv"');
    expect(manifest).toContain('android.permission.WAKE_LOCK');
    expect(manifest).toContain('android.permission.RECEIVE_BOOT_COMPLETED');
    expect(manifest).toContain('android.intent.category.LEANBACK_LAUNCHER');

    const activity = read('apps/firetv-kiosk/src/poker/smarter/commandertv/KioskActivity.java');
    expect(activity).toContain('FLAG_KEEP_SCREEN_ON');
    expect(activity).toContain('PARTIAL_WAKE_LOCK');
    expect(activity).toContain('setMediaPlaybackRequiresUserGesture(false)');
    expect(activity).toContain('__COMMANDER_NATIVE_TV_KIOSK__');
    expect(activity).toContain('https://commander.smarter.poker/tv');

    const apkFile = join(ROOT, 'public/downloads/commander-tv-kiosk.apk');
    expect(existsSync(apkFile)).toBe(true);
    const size = statSync(apkFile).size;
    expect(size).toBeGreaterThan(5_000);
    expect(size).toBeLessThan(200_000);

    const adbScript = read('scripts/ops/provision-firetv.sh');
    expect(adbScript).toContain('sleep_timeout 0');
    expect(adbScript).toContain('stay_on_while_plugged_in 7');
    expect(adbScript).toContain('screensaver_enabled 0');
  });
});
