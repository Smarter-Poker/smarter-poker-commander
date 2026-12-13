/**
 * Comprehensive Unit & API Integration Tests — Commander Wave B Fleet & Wall Ops
 *
 * Verifies all 9 Wave B deliverables end-to-end:
 *  1. Multi-TV Wall Zones & Staggered Playlists (tvWallZones + /api/displays/zones + useDisplayHeartbeat)
 *  2. On-Demand Live Proof & 7-Day Uptime / Weak Wi-Fi Telemetry (tvLiveProof + /api/displays/proof + heartbeat)
 *  3. Smart TV Native Kiosk Wrappers Beyond Fire TV (Tizen WGT, LG webOS IPK, Roku BrightScript, docs)
 *  4. Sports / Live-TV L-Bar Overlay Layout (/commander/displays/l-bar + registrations)
 *  5. Sponsor & Room-Revenue Break/Idle Ad Slots + Impressions (tvSlides + /api/displays/impressions)
 *  6. 30-Foot / 50-Foot Distance-Legibility Optical Math (tvLegibility)
 *  7. Multi-Venue TV Wall Templates + Static Edge Failover (tvWallTemplates + /api/displays/templates + tv-failover.html)
 *  8. Floor-Tablet Instant TV Remote Control (FloorTvRemoteDrawer + floor.js + slide_step API)
 *  9. 30-Second Wall Commissioning Wizard & Calibration Grid (TvCommissioningWizard + TvCommissioningOverlay + config API)
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import {
  DEFAULT_WALL_ZONES,
  WALL_ZONE_PRESETS,
  sanitizeWallZoneName,
  staggerPlaylistScreens,
  resolveStaggeredStartScreen,
  computeZoneStaggerAssignments,
  groupDevicesByWallZone,
} from '../../src/lib/commander/tvWallZones';
import {
  sanitizeLiveProofPayload,
  detectDegradedTelemetry,
  updateUptimeTelemetry,
  degradedReasonLabel,
  UPTIME_BUCKET_MS,
} from '../../src/lib/commander/tvLiveProof';
import {
  evaluateTvViewingLegibility,
  legibilityRatingLabel,
  TV_SCREEN_SIZES_INCHES,
  TV_VIEWING_DISTANCES_FEET,
} from '../../src/lib/commander/tvLegibility';
import {
  exportWallTemplate,
  validateWallTemplate,
  hasNoSensitiveTemplateKeys,
} from '../../src/lib/commander/tvWallTemplates';
import {
  sanitizeDisplaySlides,
  filterEligibleSponsorSlides,
  validateCouponUrl,
} from '../../src/lib/commander/tvSlides';
import { DISPLAY_SCREENS } from '../../src/lib/commander/displayRegistration';
import { DISPLAY_MODE_OPTIONS, ROTATION_SCREEN_OPTIONS } from '../../src/lib/commander/displayHubOptions';
import { TV_REALTIME_EVENTS } from '../../src/lib/commander/tvRealtime';
import { TV_VIEWPORT_ROUTES, isTvViewportRoute } from '../../src/lib/commander/tvViewportFit';
import { buildScreenUrl, staggeredRotationIndex, shouldApplyInitialStagger } from '../../src/hooks/useDisplayHeartbeat';
import { signDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../src/lib/commander/deviceCredential';

const { default: zonesHandler } = await import('../../pages/api/displays/zones.js');
const { default: proofHandler } = await import('../../pages/api/displays/proof.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: impressionsHandler } = await import('../../pages/api/displays/impressions.js');
const { default: templatesHandler } = await import('../../pages/api/displays/templates.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const OWNER = { ...staffRow('owner-wb', 21, 'owner'), user_id: 'user-owner-wb' };
const FLOOR = { ...staffRow('floor-wb', 21, 'floor'), user_id: 'user-floor-wb' };
const DEALER = { ...staffRow('dealer-wb', 21, 'dealer'), user_id: 'user-dealer-wb' };
const OTHER_VENUE_OWNER = { ...staffRow('owner-other', 99, 'owner'), user_id: 'user-other-99' };

describe('1. Multi-TV Wall Zones & Staggered Playlists', () => {
  it('computes deterministic zone stagger offsets so side-by-side TVs show distinct boards', () => {
    expect(DEFAULT_WALL_ZONES).toEqual(['Main Wall', 'Tournament Wing', 'Lobby', 'High Limit']);
    expect(Object.keys(WALL_ZONE_PRESETS)).toEqual(['cash_night', 'tournament_day', 'final_table', 'lobby_welcome']);
    expect(sanitizeWallZoneName('  Main Wall #1!!  ')).toBe('Main Wall 1');

    const base = ['waitlist', 'high_hand', 'promotions'];
    expect(staggerPlaylistScreens(base, 0)).toEqual(['waitlist', 'high_hand', 'promotions']);
    expect(staggerPlaylistScreens(base, 1)).toEqual(['high_hand', 'promotions', 'waitlist']);
    expect(staggerPlaylistScreens(base, 2)).toEqual(['promotions', 'waitlist', 'high_hand']);
    expect(resolveStaggeredStartScreen('waitlist,high_hand,promotions', 1)).toBe('high_hand');
    expect(staggeredRotationIndex('waitlist,high_hand,promotions', 2)).toBe(2);

    const assignments = computeZoneStaggerAssignments([
      { device_id: 'tv-b', device_name: 'Main Right', device_type: 'tv', config: { wall_zone: 'Main Wall' } },
      { device_id: 'tv-a', device_name: 'Main Left', device_type: 'tv', config: { wall_zone: 'Main Wall' } },
      { device_id: 'tv-c', device_name: 'Lobby TV', device_type: 'tv', config: { wall_zone: 'Lobby' } },
    ], 'Main Wall');
    expect(assignments.map((a) => [a.device_id, a.stagger_index])).toEqual([['tv-a', 0], ['tv-b', 1]]);

    const grouped = groupDevicesByWallZone([
      { device_id: 'tv-a', config: { wall_zone: 'Main Wall' } },
      { device_id: 'tv-u', config: {} },
    ]);
    expect(grouped.map((g) => g.zone)).toEqual(['Main Wall', 'Unassigned']);
  });

  it('POST /api/displays/zones enforces role + venue scope and staggers preset playlists across zone TVs', async () => {
    resetCmdg({
      commander_staff: [OWNER, FLOOR, DEALER, OTHER_VENUE_OWNER],
      commander_table_displays: [
        { id: 'd1', venue_id: 21, device_id: 'tv-1', device_name: 'Wall 1', device_type: 'tv', display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30, config: {} },
        { id: 'd2', venue_id: 21, device_id: 'tv-2', device_name: 'Wall 2', device_type: 'tv', display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30, config: {} },
      ],
    });

    // Dealer cannot manage display zones
    const forbidden = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { venue_id: 21, action: 'assign_zone', device_id: 'tv-1', wall_zone: 'Main Wall' },
    });
    expect(forbidden.statusCode).toBe(403);

    // Cross-venue blocked
    const wrongVenue = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(OTHER_VENUE_OWNER),
      body: { venue_id: 21, action: 'assign_zone', device_id: 'tv-1', wall_zone: 'Main Wall' },
    });
    expect(wrongVenue.statusCode).toBe(403);

    // Assign both TVs to Main Wall
    const a1 = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: 21, action: 'assign_zone', device_id: 'tv-1', wall_zone: 'Main Wall' },
    });
    const a2 = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: 21, action: 'assign_zone', device_id: 'tv-2', wall_zone: 'Main Wall' },
    });
    expect(a1.statusCode).toBe(200);
    expect(a2.statusCode).toBe(200);

    // Apply cash_night preset -> both switch to rotation with staggered first screens
    const presetRes = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: 21, action: 'apply_zone_preset', wall_zone: 'Main Wall', preset: 'cash_night' },
    });
    expect(presetRes.statusCode).toBe(200);
    expect(presetRes.body.data.updated_count).toBe(2);
    const devs = presetRes.body.data.devices;
    expect(devs[0].stagger_index).toBe(0);
    expect(devs[1].stagger_index).toBe(1);
    expect(devs[0].rotation_screens[0]).not.toBe(devs[1].rotation_screens[0]);

    // Stagger zone re-indexes rotation TVs cleanly
    const stagRes = await call(zonesHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: 21, action: 'stagger_zone', wall_zone: 'Main Wall' },
    });
    expect(stagRes.statusCode).toBe(200);
    expect(stagRes.body.data.updated_count).toBe(2);
  });
});

describe('2. On-Demand Live Proof & 7-Day Uptime / Weak Wi-Fi Telemetry', () => {
  it('bounds live proof snapshots, redacts PII, and tracks rolling 48-bucket 7-day uptime & degraded signals', () => {
    const clean = sanitizeLiveProofPayload({
      screen: 'waitlist',
      title: 'Ace High Waitlist alice@example.com 555-123-4567',
      viewport: '960x540',
      scale: 0.5,
      sha: 'abc12345',
      visible_items: ['1/3 NLH', '2/5 NLH', '5/10 PLO'],
      degraded_reason: 'weak_wifi',
    });
    expect(clean.ok).toBe(true);
    expect(clean.proof.title).not.toContain('alice@example.com');
    expect(clean.proof.title).not.toContain('555-123-4567');
    expect(JSON.stringify(clean.proof).length).toBeLessThan(1400);

    expect(detectDegradedTelemetry({ rttMs: 650, deviceMemoryGb: 1 })).toBe('weak_wifi_low_ram');
    expect(detectDegradedTelemetry({ rttMs: 520, deviceMemoryGb: 4 })).toBe('weak_wifi');
    expect(detectDegradedTelemetry({ rttMs: 40, deviceMemoryGb: 1 })).toBe('low_ram');
    expect(degradedReasonLabel('weak_wifi_low_ram')).toBe('Weak Wi-Fi / Low-RAM');

    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0);
    const u1 = updateUptimeTelemetry({}, { nowMs: t0 });
    expect(u1.uptime_pct).toBe(100);
    expect(u1.disconnect_count).toBe(0);

    // Simulate a 2-bucket gap (>7h offline)
    const u2 = updateUptimeTelemetry(u1, {
      nowMs: t0 + UPTIME_BUCKET_MS * 3,
      lastHeartbeatIso: new Date(t0).toISOString(),
      rttMs: 600,
    });
    expect(u2.disconnect_count).toBe(1);
    expect(u2.uptime_pct).toBe(50);
    expect(u2.degraded_reason).toBe('weak_wifi');
  });

  it('POST /api/displays/proof and /api/displays/heartbeat persist live proof and rolling uptime cleanly', async () => {
    resetCmdg({
      commander_staff: [OWNER, DEALER],
      commander_venue_settings: [{ id: 'vs-21', venue_id: 21, desk_customization: { tc_config: { device_credential_version: 0 } } }],
      commander_table_displays: [
        { id: 'd1', venue_id: 21, device_id: 'tv-proof-1', device_name: 'Lobby TV', device_type: 'tv', display_mode: 'waitlist', last_heartbeat: new Date(Date.now() - 10 * 60_000).toISOString(), config: {} },
      ],
    });

    // Unauthenticated rejected
    const unauth = await call(proofHandler, {
      method: 'POST',
      body: { device_id: 'tv-proof-1', screen: 'waitlist', title: 'Test' },
    });
    expect(unauth.statusCode).toBe(401);

    // Staff requests fresh live proof capture
    const reqRes = await call(proofHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { action: 'request', venue_id: 21, device_id: 'tv-proof-1' },
    });
    expect(reqRes.statusCode).toBe(200);
    expect(reqRes.body.data.proof_requested_at).toBeTruthy();

    // Paired TV submits live proof using signed wall TV credential
    const devToken = signDeviceCredential({ kind: 'tv', venue_id: 21, device_id: 'tv-proof-1', version: 0 });
    const submitRes = await call(proofHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: devToken },
      body: {
        device_id: 'tv-proof-1',
        venue_id: 21,
        proof: {
          screen: 'waitlist',
          title: 'Ace High Cash Games',
          viewport: '1920x1080',
          scale: 1,
          sha: 'f1227b0f',
          visible_items: ['1/3 NLH', '2/5 NLH'],
          degraded_reason: 'low_ram',
        },
      },
    });
    expect(submitRes.statusCode).toBe(200);
    expect(submitRes.body.data.last_proof.title).toBe('Ace High Cash Games');
    expect(submitRes.body.data.last_proof.degraded_reason).toBe('low_ram');

    // Heartbeat updates rolling uptime & weak Wi-Fi telemetry
    const hbRes = await call(heartbeatHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: devToken },
      body: {
        device_id: 'tv-proof-1',
        venue_id: 21,
        screen: 'waitlist',
        viewport: '960x540',
        rtt_ms: 580,
        device_memory_gb: 1,
      },
    });
    expect(hbRes.statusCode).toBe(200);
    const savedRow = harness.db.tables.commander_table_displays[0];
    expect(savedRow.config.telemetry.uptime_pct).toBe(100);
    expect(savedRow.config.telemetry.disconnect_count).toBe(1);
    expect(savedRow.config.telemetry.degraded_reason).toBe('weak_wifi_low_ram');
  });
});

describe('3. Smart TV Native Kiosk Wrappers Beyond Fire TV', () => {
  it('ships valid Samsung Tizen, LG webOS, Roku BrightScript kiosk wrappers and setup docs', () => {
    const expectedFiles = [
      'apps/smart-tv-kiosk/tizen/config.xml',
      'apps/smart-tv-kiosk/tizen/index.html',
      'apps/smart-tv-kiosk/webos/appinfo.json',
      'apps/smart-tv-kiosk/webos/index.html',
      'apps/smart-tv-kiosk/roku/manifest',
      'apps/smart-tv-kiosk/roku/source/Main.brs',
      'apps/smart-tv-kiosk/roku/README.md',
      'apps/smart-tv-kiosk/README.md',
    ];
    for (const rel of expectedFiles) {
      expect(existsSync(join(ROOT, rel)), rel).toBe(true);
    }

    const tizenXml = read('apps/smart-tv-kiosk/tizen/config.xml');
    expect(tizenXml).toContain('tizen:application');
    expect(tizenXml).toContain('https://commander.smarter.poker');
    const tizenHtml = read('apps/smart-tv-kiosk/tizen/index.html');
    expect(tizenHtml).toContain('SCREEN_SAVER_OFF');
    expect(tizenHtml).toContain('https://commander.smarter.poker/tv');

    const webosApp = JSON.parse(read('apps/smart-tv-kiosk/webos/appinfo.json'));
    expect(webosApp.id).toBe('poker.smarter.commander.tv');
    expect(webosApp.main).toBe('index.html');
    const webosHtml = read('apps/smart-tv-kiosk/webos/index.html');
    expect(webosHtml).toContain('luna://com.webos.service.tvpower');
    expect(webosHtml).toContain('https://commander.smarter.poker/tv');

    const rokuBrs = read('apps/smart-tv-kiosk/roku/source/Main.brs');
    expect(rokuBrs).toContain('commander.smarter.poker/tv');
    expect(rokuBrs).toContain('/api/health');

    const fireCtrl = read('src/components/commander/displays/FireTvProControls.jsx');
    expect(fireCtrl).toContain('Smart TV Kiosk Wrappers');
    expect(fireCtrl).toContain('Samsung Tizen');
    expect(fireCtrl).toContain('LG webOS');
    expect(fireCtrl).toContain('Roku');
  });
});

describe('4. Sports / Live-TV L-Bar Overlay Layout', () => {
  it('registers l_bar across display registration, hub options, heartbeat, viewport routes, and page source', () => {
    expect(DISPLAY_SCREENS).toContain('l_bar');
    expect(DISPLAY_MODE_OPTIONS.some((o) => o.value === 'l_bar')).toBe(true);
    expect(ROTATION_SCREEN_OPTIONS.some((o) => o.value === 'l_bar')).toBe(true);
    expect(buildScreenUrl('l_bar', 'tv-1', '21')).toBe('/commander/displays/l-bar?device_id=tv-1&venue_id=21');
    expect(TV_VIEWPORT_ROUTES).toContain('/commander/displays/l-bar');
    expect(isTvViewportRoute('/commander/displays/l-bar')).toBe(true);

    const src = read('pages/commander/displays/l-bar.js');
    expect(src).toContain('<TvDisplayShell');
    expect(src).toContain('data-tv-lbar-cutout="1"');
    expect(src).toContain('data-tv-lbar-rail="1"');
    expect(src).toContain('data-tv-lbar-ticker="1"');
    expect(src).toContain("height: 'var(--commander-public-viewport, 100vh)'");
    expect(src).toContain("width: '76%'");
    expect(src).toContain("height: '78%'");
    expect(src).toContain("width: '24%'");
    expect(src).toContain("height: '22%'");
    expect(src).toContain('#0000FF');
  });
});

describe('5. Sponsor & Room-Revenue Ad Slots — Break & Idle Scheduling + Impressions', () => {
  it('sanitizes sponsor fields, gates tournament_break / idle_only slides, and counts impressions via API', async () => {
    expect(validateCouponUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateCouponUrl('https://smarter.poker/promo').ok).toBe(true);

    const cleaned = sanitizeDisplaySlides([
      {
        id: 'sp-always',
        title: 'Room Welcome',
        category: 'flyer',
        schedule_mode: 'always',
        active: true,
      },
      {
        id: 'sp-break',
        title: 'Prime Rib Break Special',
        category: 'sponsor',
        sponsor_name: 'Steakhouse Grill',
        schedule_mode: 'tournament_break',
        coupon_url: 'https://smarter.poker/steak',
        starts_at: '2026-12-01T00:00:00Z',
        ends_at: '2026-12-31T23:59:59Z',
        impressions: 12,
        active: true,
      },
      {
        id: 'sp-idle',
        title: 'Midweek Series Promo',
        category: 'sponsor',
        schedule_mode: 'idle_only',
        active: true,
      },
    ]);
    expect(cleaned.ok).toBe(true);

    const now = new Date('2026-12-12T19:00:00Z');
    expect(filterEligibleSponsorSlides(cleaned.slides, { now, isTournamentBreak: false, isIdle: false }).map((s) => s.id))
      .toEqual(['sp-always']);
    expect(filterEligibleSponsorSlides(cleaned.slides, { now, isTournamentBreak: true, isIdle: false }).map((s) => s.id))
      .toEqual(['sp-always', 'sp-break']);
    expect(filterEligibleSponsorSlides(cleaned.slides, { now, isTournamentBreak: false, isIdle: true }).map((s) => s.id))
      .toEqual(['sp-always', 'sp-idle']);

    resetCmdg({
      commander_staff: [OWNER],
      commander_venue_settings: [{
        id: 'vs-21',
        venue_id: 21,
        desk_customization: {
          tc_config: { device_credential_version: 0 },
          display_slides: cleaned.slides,
        },
      }],
    });

    const devToken = signDeviceCredential({ kind: 'kiosk', venue_id: 21, version: 0 });
    const imp = await call(impressionsHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: devToken },
      body: { venue_id: 21, slide_id: 'sp-break', count: 2 },
    });
    expect(imp.statusCode).toBe(200);
    expect(imp.body.data.impressions).toBe(14);

    // Cross-venue impression rejected
    const cross = await call(impressionsHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: devToken },
      body: { venue_id: 99, slide_id: 'sp-break', count: 1 },
    });
    expect(cross.statusCode).toBe(403);
  });
});

describe('6. 30-Foot / 50-Foot Distance-Legibility Optical Math', () => {
  it('computes accurate physical character height, arcminutes, and ratings across TV sizes and distances', () => {
    expect(TV_SCREEN_SIZES_INCHES).toEqual([55, 65, 75, 85]);
    expect(TV_VIEWING_DISTANCES_FEET).toEqual([20, 30, 50]);

    const bigHeadline30 = evaluateTvViewingLegibility({ screenInches: 75, distanceFeet: 30, fontPx: 96 });
    expect(bigHeadline30.charHeightInches).toBeGreaterThan(3);
    expect(bigHeadline30.arcminutes).toBeGreaterThan(22);
    expect(bigHeadline30.rating).toBe('excellent');
    expect(legibilityRatingLabel(bigHeadline30.rating)).toBe('Excellent');

    const bodyAt30 = evaluateTvViewingLegibility({ screenInches: 65, distanceFeet: 30, fontPx: 54 });
    expect(bodyAt30.rating).toBe('readable');
    expect(legibilityRatingLabel(bodyAt30.rating)).toBe('Readable');

    const tinyAt50 = evaluateTvViewingLegibility({ screenInches: 55, distanceFeet: 50, fontPx: 20 });
    expect(tinyAt50.rating).toBe('too_small');
    expect(tinyAt50.recommendedMinFontPx).toBeGreaterThan(20);
    expect(legibilityRatingLabel(tinyAt50.rating)).toBe('Too Small');
  });
});

describe('7. Multi-Venue TV Wall Templates + Static Edge Failover', () => {
  it('strips device IDs, secrets, and PII on export and enforces verified target-venue manager auth on clone', async () => {
    const exported = exportWallTemplate({
      name: 'Flagship Club Wall',
      devices: [
        {
          id: 'uuid-secret-1',
          device_id: 'tv-secret-id',
          venue_id: 21,
          device_name: 'Main Wall Left',
          device_type: 'tv',
          display_mode: 'rotation',
          rotation_screens: ['waitlist', 'high_hand'],
          rotation_interval: 30,
          last_heartbeat: '2026-12-12T00:00:00Z',
          config: {
            wall_zone: 'Main Wall',
            stagger_index: 0,
            overscan_pct: 2.5,
            audio_chimes: true,
            telemetry: { viewport: '960x540', build_sha: 'abc' },
            last_proof: { title: 'Private' },
          },
        },
      ],
      bilingualMode: 'rotate',
    });

    expect(hasNoSensitiveTemplateKeys(exported)).toBe(true);
    expect(exported.slots).toHaveLength(1);
    expect(exported.slots[0].wall_zone).toBe('Main Wall');
    expect(exported.slots[0].overscan_pct).toBe(2.5);
    expect(validateWallTemplate(exported).ok).toBe(true);
    expect(validateWallTemplate({ schema_version: 99, slots: [] }).ok).toBe(false);

    resetCmdg({
      commander_staff: [
        OWNER,
        FLOOR,
        { ...staffRow('owner-wb-club2', 42, 'manager'), user_id: 'user-owner-wb' },
      ],
      commander_venue_settings: [
        { id: 'vs-21', venue_id: 21, desk_customization: { tc_config: { bilingual_tv_mode: 'dual' } } },
        { id: 'vs-42', venue_id: 42, desk_customization: {} },
      ],
      commander_table_displays: [
        { id: 'd1', venue_id: 21, device_id: 'tv-21-1', device_name: 'Club 1 Wall', device_type: 'tv', display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30, config: { wall_zone: 'Main Wall' } },
        { id: 'd2', venue_id: 42, device_id: 'tv-42-1', device_name: 'Club 2 Wall', device_type: 'tv', display_mode: 'promotions', rotation_screens: ['promotions'], rotation_interval: 45, config: {} },
      ],
    });

    // Non-manager (floor) refused
    const floorDenied = await call(templatesHandler, {
      method: 'GET',
      query: { venue_id: '21' },
      headers: await staffHeader(FLOOR),
    });
    expect(floorDenied.statusCode).toBe(403);

    // Owner exports blueprint
    const getRes = await call(templatesHandler, {
      method: 'GET',
      query: { venue_id: '21' },
      headers: await staffHeader(OWNER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(hasNoSensitiveTemplateKeys(getRes.body.data.blueprint)).toBe(true);

    // Clone to unowned venue 99 -> 403
    const deniedClone = await call(templatesHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: 21, target_venue_id: 99, action: 'clone', template: exported },
    });
    expect(deniedClone.statusCode).toBe(403);

    // Clone to verified manager-owned venue 42 -> 200
    const okClone = await call(templatesHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: 21, target_venue_id: 42, action: 'clone', template: exported },
    });
    expect(okClone.statusCode).toBe(200);
    expect(okClone.body.data.applied_count).toBe(1);
    const club2Tv = harness.db.tables.commander_table_displays.find((r) => r.device_id === 'tv-42-1');
    expect(club2Tv.display_mode).toBe('rotation');
    expect(club2Tv.config.wall_zone).toBe('Main Wall');

    // Static edge failover page exists and probes /api/health
    const failover = read('public/tv-failover.html');
    expect(failover).toContain('/api/health');
    expect(failover).toContain('data-tv-failover-page="1"');
    expect(failover).toContain('#040D18');
  });
});

describe('8 & 9. Floor TV Remote & 30-Second Wall Commissioning Wizard', () => {
  it('supports slide_step, commissioning_grid, and commissioned_at in PATCH /api/displays/[deviceId]/config and wires UI cleanly', async () => {
    expect(TV_REALTIME_EVENTS).toContain('commissioning_grid');
    expect(TV_REALTIME_EVENTS).toContain('capture_proof');

    resetCmdg({
      commander_staff: [OWNER],
      commander_table_displays: [
        {
          id: 'd-comm',
          venue_id: 21,
          device_id: 'tv-comm-1',
          device_name: 'Main Wall Center',
          device_type: 'tv',
          display_mode: 'rotation',
          rotation_screens: ['waitlist', 'high_hand', 'promotions'],
          rotation_interval: 30,
          config: {},
        },
      ],
    });

    // Step 1: Slide step forward via Floor TV Remote
    const stepNext = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-comm-1' },
      headers: await staffHeader(OWNER),
      body: { slide_step: 1 },
    });
    expect(stepNext.statusCode).toBe(200);
    expect(stepNext.body.data.display.rotation_screens).toEqual(['high_hand', 'promotions', 'waitlist']);

    // Step 2: Turn commissioning calibration grid ON + adjust overscan
    const gridOn = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-comm-1' },
      headers: await staffHeader(OWNER),
      body: { commissioning_grid: true, overscan_pct: 2.5 },
    });
    expect(gridOn.statusCode).toBe(200);
    expect(gridOn.body.data.display.config.commissioning_until).toBeGreaterThan(Date.now());
    expect(gridOn.body.data.display.config.overscan_pct).toBe(2.5);

    // Step 3: Finish commissioning -> clears grid & persists commissioned_at
    const doneIso = '2026-12-13T04:00:00.000Z';
    const complete = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-comm-1' },
      headers: await staffHeader(OWNER),
      body: { commissioning_grid: false, commissioned_at: doneIso },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.body.data.display.config.commissioning_until).toBeUndefined();
    expect(complete.body.data.display.config.commissioned_at).toBe(doneIso);

    // Verify lazy dynamic wiring in floor.js and minimal mount in TvDisplayShell.jsx
    const floorSrc = read('pages/commander/floor.js');
    expect(floorSrc).toContain("import('../../src/components/commander/floor/FloorTvRemoteDrawer')");
    expect(floorSrc).toContain('data-testid="floor-tv-remote-btn"');

    const shellSrc = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(shellSrc).toContain("import('./TvCommissioningOverlay')");
    expect(shellSrc).toContain('<TvCommissioningOverlay');
    expect(shellSrc).toMatch(/<TvCommissioningOverlay[^>]*isPreview=\{isPreview\}/);
  });
});

describe('10. Deep Audit Anti-Regression Hardening Guards', () => {
  it('prevents staggered TVs from double-staggering or infinitely skipping screens across Next.js page remounts', async () => {
    const claimed = new Set();
    // Case 1: Server already pre-rotated rotation_screens (apply_zone_preset / stagger_zone) -> never double-stagger
    expect(shouldApplyInitialStagger({
      deviceId: 'tv-zone-2',
      playlist: 'high_hand,promotions,waitlist',
      staggerIndex: 1,
      staggerPreRotated: true,
      currentScreen: 'high_hand',
      claimedKeys: claimed,
    })).toEqual({ apply: false, targetScreen: null });

    // Case 2: Manual stagger_index without pre-rotation -> jump ONCE on initial boot, then NEVER skip waitlist on remount
    expect(shouldApplyInitialStagger({
      deviceId: 'tv-manual-2',
      playlist: 'waitlist,high_hand,promotions',
      staggerIndex: 1,
      staggerPreRotated: false,
      currentScreen: 'waitlist',
      claimedKeys: claimed,
    })).toEqual({ apply: true, targetScreen: 'high_hand' });

    // Cycle 2 remounts waitlist.js fresh -> same module-level claimedKeys prevents skipping waitlist!
    expect(shouldApplyInitialStagger({
      deviceId: 'tv-manual-2',
      playlist: 'waitlist,high_hand,promotions',
      staggerIndex: 1,
      staggerPreRotated: false,
      currentScreen: 'waitlist',
      claimedKeys: claimed,
    })).toEqual({ apply: false, targetScreen: null });

    // Changing staggerIndex resets key and applies cleanly once
    expect(shouldApplyInitialStagger({
      deviceId: 'tv-manual-2',
      playlist: 'waitlist,high_hand,promotions',
      staggerIndex: 2,
      staggerPreRotated: false,
      currentScreen: 'waitlist',
      claimedKeys: claimed,
    })).toEqual({ apply: true, targetScreen: 'promotions' });
  });

  it('enforces per-TV device_id binding on POST /api/displays/proof and guards action=request via guardStaff', async () => {
    resetCmdg({
      commander_staff: [OWNER],
      commander_venue_settings: [{ id: 'vs-21', venue_id: 21, desk_customization: { tc_config: { device_credential_version: 0 } } }],
      commander_table_displays: [
        { id: 'd1', venue_id: 21, device_id: 'tv-bound-a', device_name: 'TV A', device_type: 'tv', display_mode: 'waitlist', config: {} },
        { id: 'd2', venue_id: 21, device_id: 'tv-bound-b', device_name: 'TV B', device_type: 'tv', display_mode: 'waitlist', config: {} },
      ],
    });

    const boundTokenA = signDeviceCredential({ kind: 'kiosk', venue_id: 21, version: 0, pairing_id: 'tv-bound-a' });
    // TV A cannot overwrite TV B's live proof in the same venue
    const spoofed = await call(proofHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: boundTokenA },
      body: { device_id: 'tv-bound-b', venue_id: 21, proof: { screen: 'waitlist', title: 'Spoofed' } },
    });
    expect(spoofed.statusCode).toBe(403);
    expect(spoofed.body.error?.code).toBe('WRONG_DEVICE');

    // Paired TV credential cannot call staff-only action='request'
    const reqByDevice = await call(proofHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: boundTokenA },
      body: { action: 'request', device_id: 'tv-bound-a', venue_id: 21 },
    });
    expect(reqByDevice.statusCode).toBe(401);

    // TV A can report its own live proof cleanly
    const ownOk = await call(proofHandler, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: boundTokenA },
      body: { device_id: 'tv-bound-a', venue_id: 21, proof: { screen: 'waitlist', title: 'Valid Own Proof' } },
    });
    expect(ownOk.statusCode).toBe(200);
  });

  it('wires sponsor impression props, bounded Map, optimistic concurrency, and zero circular imports across TV overlays', () => {
    const promosSrc = read('pages/commander/displays/promotions.js');
    expect(promosSrc).toMatch(/<TvSlideRotation[^>]*venueId=\{venueId\}[^>]*isPreview=\{isPreview\}/);
    expect(promosSrc).toMatch(/useVenueDisplaySlides\(venueId,\s*deviceConfig,\s*\{/);

    const combinedSrc = read('pages/commander/displays/combined.js');
    expect(combinedSrc).toMatch(/<TvSlideRotation[^>]*venueId=\{venueId\}[^>]*isPreview=\{isPreview\}/);
    expect(combinedSrc).toMatch(/useVenueDisplaySlides\(venueId,\s*deviceConfig,\s*\{[\s\S]*?isTournamentBreak:/);

    const slideRotSrc = read('src/components/commander/displays/TvSlideRotation.jsx');
    expect(slideRotSrc).toContain('MAX_IMPRESSION_ENTRIES');
    expect(slideRotSrc).toContain('if (!hasDeviceCred && !hasStaff) return undefined;');

    const commOverlaySrc = read('src/components/commander/displays/TvCommissioningOverlay.jsx');
    expect(commOverlaySrc).not.toMatch(/from\s+['"]\.\/TvDisplayShell['"]/);
    expect(commOverlaySrc).toContain('if (isPreview || !resolvedDeviceId || !venueId || proofBusyRef.current) return;');

    const impApiSrc = read('pages/api/displays/impressions.js');
    expect(impApiSrc).toContain('patchDeskKeyIfUnchanged');
    expect(impApiSrc).toContain('guardStaff');

    const tplApiSrc = read('pages/api/displays/templates.js');
    expect(tplApiSrc).toContain('patchDeskKeyIfUnchanged');
  });
});
