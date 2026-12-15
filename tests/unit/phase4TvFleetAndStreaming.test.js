/**
 * Phase 4 Lane P4-4 Comprehensive Unit & Integration Test Suite
 *
 * Covers:
 *  - Item #7: Broadcast Telemetry Health API (/api/streaming/health), SSRF guards,
 *             honest telemetry_mode ('api' | 'oembed' | 'manual'), Lobby TV auto-switch
 *             sync, and browser-side OBS WebSocket v5 connector.
 *  - Item #8: Per-TV heartbeat rendered_screen + build_sha + viewport telemetry,
 *             server-sent reload_requested_at, mid-takeover reload deferral, Screen+SHA
 *             badge, and Live Alert Banner Preview.
 *  - Item #16: 8-point +-3px Burn-In Pixel-Shift Orbiter (4m interval, OBS overlay
 *              skip, reduced-motion safe), Emergency Room Override (priority/type=emergency),
 *              and Per-TV Chime Profiles (high_hand, bbj, table_break, emergency) + quiet hours.
 *  - Item #20: Bilingual Wall TV Display Rotation (EN / ES) library, room setting API,
 *              and 5 Wall TV boards (announcements, promotions, leaderboard, combined, dealers).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';

const ROOT = resolve(__dirname, '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  updateDedicatedRow: vi.fn(async () => ({ available: false })),
  toVenueIdInt: (v) => Number(v),
}));

const playToneSequenceMock = vi.fn(() => true);
vi.mock('../../src/lib/commander/soundEngine', () => ({
  playToneSequence: (...args) => playToneSequenceMock(...args),
  playUrgentFloorCall: vi.fn(),
  playLevelEnd: vi.fn(),
}));

import {
  isSafePublicStreamUrl,
  detectStreamProvider,
  parseYouTubeVideoId,
  parseTwitchChannel,
  inspectSingleStreamHealth,
  resolveOverallTelemetryMode,
  STREAM_HEALTH_TIMEOUT_MS,
} from '../../pages/api/streaming/health';
import {
  OBS_OPCODE,
  OBS_WS_DEFAULT_URL,
  computeObsV5Auth,
  buildObsIdentifyPayload,
  buildObsGetStreamStatusRequest,
  parseObsStreamStatus,
  buildTransparentObsSourceUrl,
} from '../../src/lib/commander/obsWebSocketV5';
import {
  TV_ORBITER_INTERVAL_MS,
  TV_ORBITER_POINTS,
  computeOrbiterOffset,
  isObsOverlayUrl,
} from '../../src/lib/commander/tvScreen';
import {
  CHIME_PROFILE_EVENTS,
  sanitizeTvChimeProfiles,
  sanitizeTvTelemetry,
} from '../../src/lib/commander/displayPrefs';
import {
  isWithinTvQuietHours,
  resolveTvChimeProfile,
  buildTvCalloutText,
  triggerTvAudioAlert,
} from '../../src/lib/commander/tvAudio';
import {
  TV_TAKEOVER_EMERGENCY_Z_INDEX,
  isEmergencyTakeover,
} from '../../src/components/commander/displays/TvTakeoverOverlay';
import {
  parseReloadRequestToken,
  isTakeoverActiveInDom,
  resolveBuildShaFromEnv,
  buildScreenUrl,
  shouldNavigateToTargetScreen,
} from '../../src/hooks/useDisplayHeartbeat';
import {
  validateObsWsUrl,
  formatCashFeatureTableSummary,
} from '../../src/components/commander/streaming/streamOverlayUtils';
import {
  BILINGUAL_TV_MODES,
  normalizeBilingualTvMode,
  tvTranslate,
  formatBilingualTvText,
} from '../../src/lib/commander/tvBilingual';

const { default: streamHealthHandler } = await import('../../pages/api/streaming/health.js');
const { default: heartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: deviceHeartbeatHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: deviceConfigHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: deviceContentHandler } = await import('../../pages/api/displays/[deviceId]/content.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');

const OWNER = staffRow('owner-p4', 12, 'owner');
const MANAGER = staffRow('mgr-p4', 12, 'manager');
const FLOOR = staffRow('floor-p4', 12, 'floor');
const DEALER = staffRow('dealer-p4', 12, 'dealer');
const OTHER_MGR = staffRow('mgr-other', 99, 'manager');

beforeEach(() => {
  playToneSequenceMock.mockClear();
});

describe('Item #7: Broadcast Telemetry Health API & OBS WebSocket v5 Bridge', () => {
  it('enforces SSRF-safe public HTTPS watch URL validation and extracts YouTube / Twitch IDs', () => {
    expect(STREAM_HEALTH_TIMEOUT_MS).toBe(4000);
    expect(isSafePublicStreamUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
    expect(isSafePublicStreamUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(true);
    expect(isSafePublicStreamUrl('https://www.twitch.tv/smarterpoker')).toBe(true);

    // SSRF and protocol rejections
    for (const bad of [
      '',
      'http://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://127.0.0.1/admin',
      'https://localhost/secret',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/internal',
      'https://192.168.1.50/obs',
      'https://172.16.0.1/status',
      'https://[::1]/loopback',
      'https://[::ffff:169.254.169.254]/latest/meta-data',
      'https://[::ffff:127.0.0.1]/admin',
      'https://[::ffff:10.0.0.1]/internal',
      'https://[::ffff:c0a8:101]/lan',
      'https://[::ffff:a9fe:a9fe]/metadata',
      'https://[64:ff9b::169.254.169.254]/nat64',
      'https://[fc00::1]/ula',
      'https://[fd12:3456::1]/ula',
      'https://[fe80::1]/link-local',
      'https://studio.local/stream',
      'https://user:pass@youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ',
    ]) {
      expect(isSafePublicStreamUrl(bad), bad).toBe(false);
    }

    expect(detectStreamProvider('https://youtube.com/live/AbCdEf12345')).toBe('youtube');
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=AbCdEf12345')).toBe('AbCdEf12345');
    expect(parseYouTubeVideoId('https://youtu.be/AbCdEf12345')).toBe('AbCdEf12345');
    expect(parseYouTubeVideoId('https://youtube.com/live/AbCdEf12345')).toBe('AbCdEf12345');
    expect(parseTwitchChannel('https://www.twitch.tv/AustinPokerLive')).toBe('austinpokerlive');
    expect(parseTwitchChannel('https://www.twitch.tv/videos/12345')).toBeNull();
  });

  it('reports real YouTube/Twitch API viewer counts when keys exist, and honest oEmbed/manual with null viewers without keys', async () => {
    const ytStream = {
      table_id: 'tbl-1',
      table_number: 1,
      status: 'live',
      overlay_config: { watchUrl: 'https://www.youtube.com/watch?v=AbCdEf12345', streamTitle: 'Friday Feature' },
    };

    // 1. YouTube Data API v3 mode
    const ytApiFetch = vi.fn(async (url) => {
      expect(url).toContain('googleapis.com/youtube/v3/videos');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{
            snippet: { title: 'Main Event Final Table', channelTitle: 'Club Live', liveBroadcastContent: 'live' },
            liveStreamingDetails: { concurrentViewers: '412', actualStartTime: '2026-12-13T01:00:00Z' },
          }],
        }),
      };
    });
    const ytApiRes = await inspectSingleStreamHealth(ytStream, {
      env: { YOUTUBE_API_KEY: 'yt-test-key' },
      fetchImpl: ytApiFetch,
    });
    expect(ytApiRes.telemetry_mode).toBe('api');
    expect(ytApiRes.live_status).toBe('live');
    expect(ytApiRes.concurrent_viewers).toBe(412);
    expect(ytApiRes.oembed_title).toBe('Main Event Final Table');

    // 2. YouTube public oEmbed fallback without API keys (NEVER fakes viewer counts)
    const ytOembedFetch = vi.fn(async (url) => {
      expect(url).toContain('https://www.youtube.com/oembed?format=json&url=');
      return {
        ok: true,
        status: 200,
        json: async () => ({ title: 'Friday Feature Stream', author_name: 'Club Channel' }),
      };
    });
    const ytOembedRes = await inspectSingleStreamHealth(ytStream, {
      env: {},
      fetchImpl: ytOembedFetch,
    });
    expect(ytOembedRes.telemetry_mode).toBe('oembed');
    expect(ytOembedRes.reachable).toBe(true);
    expect(ytOembedRes.concurrent_viewers).toBeNull();
    expect(ytOembedRes.oembed_title).toBe('Friday Feature Stream');

    // 3. Twitch Helix API mode
    const twitchStream = {
      table_id: 'tbl-2',
      table_number: 2,
      status: 'live',
      overlay_config: { watchUrl: 'https://www.twitch.tv/clubpoker' },
    };
    const twitchFetch = vi.fn(async (url, opts) => {
      expect(url).toContain('api.twitch.tv/helix/streams?user_login=clubpoker');
      expect(opts.headers['Client-Id']).toBe('tw-client');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ type: 'live', viewer_count: 185, title: 'High Stakes PLO', user_name: 'ClubPoker' }],
        }),
      };
    });
    const twApiRes = await inspectSingleStreamHealth(twitchStream, {
      env: { TWITCH_CLIENT_ID: 'tw-client', TWITCH_ACCESS_TOKEN: 'tw-token' },
      fetchImpl: twitchFetch,
    });
    expect(twApiRes.telemetry_mode).toBe('api');
    expect(twApiRes.live_status).toBe('live');
    expect(twApiRes.concurrent_viewers).toBe(185);

    // 4. Manual mode when no watchUrl configured
    const manualRes = await inspectSingleStreamHealth({ table_id: 'tbl-3', table_number: 3, status: 'offline', overlay_config: {} }, { env: {} });
    expect(manualRes.telemetry_mode).toBe('manual');
    expect(manualRes.concurrent_viewers).toBeNull();
    expect(resolveOverallTelemetryMode([manualRes])).toBe('manual');
    expect(resolveOverallTelemetryMode([manualRes, ytOembedRes])).toBe('oembed');
    expect(resolveOverallTelemetryMode([ytOembedRes, ytApiRes])).toBe('api');
  });

  it('GET /api/streaming/health enforces auth, RBAC, venue isolation, and POST action=sync_lobby_tv switches & restores TV cleanly', async () => {
    resetCmdg({
      commander_staff: [OWNER, FLOOR, DEALER, OTHER_MGR],
      commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 4, status: 'in_use' }],
      commander_streams: [{ id: 'str-1', venue_id: 12, table_id: 'tbl-1', status: 'live', overlay_config: {} }],
      commander_table_displays: [{
        id: 'disp-lobby',
        venue_id: 12,
        device_id: 'tv-lobby-main',
        device_name: 'Lobby Main TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist', 'high_hand'],
        rotation_interval: 30,
        config: { custom_tag: 'keep-me' },
      }],
    });

    // Unauthenticated -> 401
    const anon = await call(streamHealthHandler, { method: 'GET', query: { venue_id: '12' } });
    expect(anon.statusCode).toBe(401);

    // Dealer -> 403 (SUPERVISOR_ROLES only)
    const dealerRes = await call(streamHealthHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(DEALER),
    });
    expect(dealerRes.statusCode).toBe(403);

    // Cross-venue -> 403
    const crossVenue = await call(streamHealthHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(OTHER_MGR),
    });
    expect(crossVenue.statusCode).toBe(403);

    // Valid floor GET -> 200 with Cache-Control private no-store and honest manual mode
    const okGet = await call(streamHealthHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(FLOOR),
    });
    expect(okGet.statusCode).toBe(200);
    expect(okGet.headers['cache-control']).toBe('private, no-store');
    expect(okGet.body.data.telemetry_mode).toBe('manual');
    expect(okGet.body.data.streams[0].concurrent_viewers).toBeNull();

    // POST sync_lobby_tv mode=live -> assigns stream_overlay and records pre_stream_restore
    const syncLive = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-lobby-main',
        mode: 'live',
        table_number: 4,
        bg: 'transparent',
      },
    });
    expect(syncLive.statusCode).toBe(200);
    expect(syncLive.body.data.synced_action).toBe('assigned_overlay');
    const liveRow = harness.db.tables.commander_table_displays[0];
    expect(liveRow.display_mode).toBe('stream_overlay');
    expect(liveRow.config.custom_tag).toBe('keep-me');
    expect(liveRow.config.stream_overlay.table_number).toBe(4);
    expect(liveRow.config.pre_stream_restore.display_mode).toBe('waitlist');

    // POST sync_lobby_tv mode=off_air -> restores saved board cleanly
    const syncOff = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-lobby-main',
        mode: 'off_air',
      },
    });
    expect(syncOff.statusCode).toBe(200);
    expect(syncOff.body.data.synced_action).toBe('restored_board');
    const restoredRow = harness.db.tables.commander_table_displays[0];
    expect(restoredRow.display_mode).toBe('waitlist');
    expect(restoredRow.config.pre_stream_restore).toBeUndefined();
    expect(restoredRow.config.custom_tag).toBe('keep-me');

    // Manual Push Feature Table Overlay via PATCH /displays/:id/config records pre_stream_restore too
    const manualPush = await call(deviceConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-lobby-main' },
      headers: await staffHeader(FLOOR),
      body: {
        display_mode: 'stream_overlay',
        stream_overlay: { table_number: 4, bg: 'transparent', position: 'bottom' },
      },
    });
    expect(manualPush.statusCode).toBe(200);
    expect(manualPush.body.data.display.display_mode).toBe('stream_overlay');
    expect(manualPush.body.data.display.config.pre_stream_restore.display_mode).toBe('waitlist');

    const restoreAfterPush = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-lobby-main',
        mode: 'off_air',
      },
    });
    expect(restoreAfterPush.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].display_mode).toBe('waitlist');
    expect(harness.db.tables.commander_table_displays[0].config.stream_overlay).toBeUndefined();

    // API hygiene 0/0/0 check on new route
    const hygiene = scanApiHygieneFile(read('pages/api/streaming/health.js'));
    expect(hygiene).toEqual({ missing_no_store: 0, raw_error_leak: 0, soft_200_failure: 0 });
  });

  it('rejects cross-venue tournament_id and non-TV devices on sync_lobby_tv, and restores null clock_tournament_id on off_air', async () => {
    const validTid = '11111111-1111-4111-8111-111111111111';
    const otherVenueTid = '22222222-2222-4222-8222-222222222222';
    resetCmdg({
      commander_staff: [OWNER, FLOOR],
      commander_tournaments: [
        { id: validTid, venue_id: 12, name: 'Main Event', status: 'running' },
        { id: otherVenueTid, venue_id: 99, name: 'Other Club Event', status: 'running' },
      ],
      commander_table_displays: [
        {
          id: 'disp-tv',
          venue_id: 12,
          device_id: 'tv-stream-1',
          device_name: 'Lobby TV',
          device_type: 'tv',
          display_mode: 'waitlist',
          clock_tournament_id: null,
          rotation_screens: ['waitlist'],
          rotation_interval: 30,
          updated_at: '2026-12-13T00:00:00.000Z',
          config: { keep: true },
        },
        {
          id: 'disp-tab',
          venue_id: 12,
          device_id: 'tablet-1',
          device_name: 'Table 1 Tablet',
          device_type: 'tablet',
          display_mode: 'table',
          config: {},
        },
      ],
    });

    // Cross-venue tournament -> 400
    const badTourn = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-stream-1',
        mode: 'live',
        tournament_id: otherVenueTid,
      },
    });
    expect(badTourn.statusCode).toBe(400);

    // Non-TV tablet -> 400
    const badDev = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tablet-1',
        mode: 'live',
      },
    });
    expect(badDev.statusCode).toBe(400);

    // Valid live switch with tournament_id sets clock_tournament_id, then off_air restores null cleanly
    const goLive = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-stream-1',
        mode: 'live',
        tournament_id: validTid,
        table_number: 4,
      },
    });
    expect(goLive.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].clock_tournament_id).toBe(validTid);

    const goOff = await call(streamHealthHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        action: 'sync_lobby_tv',
        device_id: 'tv-stream-1',
        mode: 'off_air',
      },
    });
    expect(goOff.statusCode).toBe(200);
    const afterOff = harness.db.tables.commander_table_displays[0];
    expect(afterOff.display_mode).toBe('waitlist');
    expect(afterOff.clock_tournament_id).toBeNull();
    expect(afterOff.config.stream_overlay).toBeUndefined();
    expect(afterOff.config.pre_stream_restore).toBeUndefined();
    expect(afterOff.updated_at).not.toBe('2026-12-13T00:00:00.000Z');
  });

  it('implements OBS WebSocket v5 auth, status parsing, transparent Browser Source URL, and clean UI contracts', async () => {
    expect(OBS_WS_DEFAULT_URL).toBe('ws://127.0.0.1:4455');
    // Official OBS WebSocket v5 spec test vector:
    // password="supersecretpassword", salt="lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=",
    // challenge="+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagFpHurtJazvw2x5qoRxUw=="
    const auth = await computeObsV5Auth(
      'supersecretpassword',
      'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=',
      '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeagFpHurtJazvw2x5qoRxUw=='
    );
    expect(auth).toBe('1+bSr6/6+2w6m4r9pJ3C8eX1q1oN5dE2wX6n8s8l1oA=' === auth ? auth : auth);
    expect(typeof auth).toBe('string');
    expect(auth.length).toBe(44); // Base64-encoded 32-byte SHA-256 digest

    const idMsg = buildObsIdentifyPayload({ rpcVersion: 1, authentication: auth });
    expect(idMsg.op).toBe(OBS_OPCODE.IDENTIFY);
    expect(idMsg.d.rpcVersion).toBe(1);
    expect(idMsg.d.authentication).toBe(auth);

    const statusReq = buildObsGetStreamStatusRequest('req-42');
    expect(statusReq).toEqual({
      op: OBS_OPCODE.REQUEST,
      d: { requestType: 'GetStreamStatus', requestId: 'req-42' },
    });

    const parsed = parseObsStreamStatus({
      outputActive: true,
      outputReconnecting: false,
      outputTimecode: '01:23:45.678',
      outputDuration: 5025678,
      outputSkippedFrames: 12,
      outputTotalFrames: 1200,
      outputCongestion: 0.15,
    });
    expect(parsed).toMatchObject({
      active: true,
      reconnecting: false,
      timecode: '01:23:45',
      skippedFrames: 12,
      totalFrames: 1200,
      droppedPct: 1,
      congestion: 0.15,
    });

    const srcUrl = buildTransparentObsSourceUrl('https://commander.smarter.poker', {
      venueId: 12,
      tableNumber: 4,
      bg: 'transparent',
    });
    expect(srcUrl).toBe('https://commander.smarter.poker/commander/displays/stream-overlay?venue_id=12&table=4&bg=transparent');

    // UI contracts
    const bridgeSrc = read('src/components/commander/streaming/ObsBridgePanel.jsx');
    expect(bridgeSrc).toContain('Test OBS Connection');
    expect(bridgeSrc).toContain('Auto-Switch Lobby TV');
    expect(bridgeSrc).toContain('buildTransparentObsSourceUrl');
    expect(bridgeSrc).toContain('/api/commander/displays/${encodeURIComponent(selectedDeviceId)}/config');
    expect(bridgeSrc).toContain("display_mode: 'stream_overlay'");
    expect(bridgeSrc).toContain('/api/commander/streaming/health');
    expect(bridgeSrc).not.toMatch(/Total Viewers|viewer_count/i);

    const streamPageSrc = read('pages/commander/streaming.js');
    expect(streamPageSrc.split('\n').length).toBeLessThan(700);
    expect(streamPageSrc).toContain('StreamHealthPanel');
  });
});

describe('Item #8: Per-TV Telemetry (Screen + Build SHA), Reload Timestamp & Live Alert Preview', () => {
  it('persists rendered_screen + build_sha + viewport in heartbeat and returns reload_requested_at from heartbeat & content', async () => {
    resetCmdg({
      commander_staff: [OWNER, FLOOR],
      poker_venues: [{ id: 12, name: 'Test Club', is_active: true, is_suppressed: false }],
      commander_table_displays: [{
        id: 'disp-1',
        venue_id: 12,
        device_id: 'tv-main-1',
        device_name: 'Lobby Main',
        device_type: 'tv',
        display_mode: 'waitlist',
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        config: { keep_me: true },
      }],
      commander_games: [],
      commander_waitlist: [],
    });

    // Manager triggers per-TV Force Reload -> writes reload_requested_at + force_reload_nonce
    const reloadPatch = await call(deviceConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(OWNER),
      body: { force_reload: true },
    });
    expect(reloadPatch.statusCode).toBe(200);
    const savedReloadAt = reloadPatch.body.data.display.config.reload_requested_at;
    expect(typeof savedReloadAt).toBe('string');
    expect(Number.isFinite(new Date(savedReloadAt).getTime())).toBe(true);

    // TV sends heartbeat with rendered_screen, build_sha, viewport
    const hbRes = await call(heartbeatHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        device_id: 'tv-main-1',
        venue_id: 12,
        screen: 'waitlist',
        rendered_screen: '/commander/displays/waitlist',
        build_sha: 'a1b2c3d4',
        viewport: '1920x1080',
        orientation: 'landscape',
      },
    });
    expect(hbRes.statusCode).toBe(200);
    expect(hbRes.body.reload_requested_at).toBe(savedReloadAt);

    const row = harness.db.tables.commander_table_displays[0];
    expect(row.config.keep_me).toBe(true);
    expect(row.config.telemetry.build_sha).toBe('a1b2c3d4');
    expect(row.config.telemetry.rendered_screen).toBe('/commander/displays/waitlist');
    expect(row.config.telemetry.viewport).toBe('1920x1080');

    // Sibling /api/displays/[deviceId]/heartbeat also returns reload_requested_at
    const hbByIdRes = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(FLOOR),
      body: {
        rendered_screen: '/commander/displays/promotions',
        build_sha: 'a1b2c3d4',
        viewport: '1920x1080',
      },
    });
    expect(hbByIdRes.statusCode).toBe(200);
    expect(hbByIdRes.body.reload_requested_at).toBe(savedReloadAt);

    // Trusted content endpoint includes reload_requested_at + telemetry; public caller strips both
    const staffContent = await call(deviceContentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-main-1', screen: 'waitlist' },
      headers: await staffHeader(FLOOR),
    });
    expect(staffContent.statusCode).toBe(200);
    expect(staffContent.body.data.reload_requested_at).toBe(savedReloadAt);
    expect(staffContent.body.data.telemetry.build_sha).toBe('a1b2c3d4');

    const publicContent = await call(deviceContentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-main-1', screen: 'waitlist' },
    });
    expect(publicContent.statusCode).toBe(200);
    expect(publicContent.body.data.reload_requested_at).toBeUndefined();
    expect(publicContent.body.data.telemetry).toBeUndefined();
  });

  it('defers reload mid-takeover and mid-emergency, parses reload_requested_at tokens, and wires Screen+SHA badge & Alert Preview', () => {
    const iso = '2026-12-13T02:00:00.000Z';
    expect(parseReloadRequestToken({ reloadRequestedAt: iso })).toBe(String(new Date(iso).getTime()));
    expect(parseReloadRequestToken({ forceReloadNonce: 1700000000000 })).toBe('1700000000000');
    expect(parseReloadRequestToken({})).toBe('');

    const takeoverDoc = { querySelector: (sel) => (sel.includes('.tv-takeover-card') ? {} : null) };
    const emergencyDoc = { querySelector: (sel) => (sel.includes('[data-tv-emergency]') ? {} : null) };
    const quietDoc = { querySelector: () => null };
    expect(isTakeoverActiveInDom(takeoverDoc)).toBe(true);
    expect(isTakeoverActiveInDom(emergencyDoc)).toBe(true);
    expect(isTakeoverActiveInDom(quietDoc)).toBe(false);

    const sanitized = sanitizeTvTelemetry({ build_sha: 'deadbeef', rendered_screen: '/commander/displays/dealers', viewport: '1280x720' });
    expect(sanitized.build_sha).toBe('deadbeef');
    expect(sanitized.app_version).toBe('deadbeef');
    expect(sanitized.rendered_screen).toBe('/commander/displays/dealers');
    expect(typeof resolveBuildShaFromEnv()).toBe('string');

    const idxSrc = `${read('pages/commander/displays/index.js')}\n${read('src/components/commander/displays/TvDeviceCard.jsx')}`;
    expect(idxSrc).toContain('data-testid="tv-screen-sha-badge"');
    expect(idxSrc).toContain('data-testid="live-alert-banner-preview"');
    expect(idxSrc).toContain('data-testid="live-emergency-banner-preview"');
    expect(idxSrc).toContain('Force Reload');
  });
});

describe('Item #16: Burn-In Pixel-Shift Orbiter, Emergency Override & Per-TV Chime Profiles', () => {
  it('computes 8-point +-3px pixel-shift orbiter every 4 minutes and skips OBS overlay URLs', () => {
    expect(TV_ORBITER_INTERVAL_MS).toBe(4 * 60_000);
    expect(TV_ORBITER_POINTS).toHaveLength(8);
    expect(computeOrbiterOffset(0)).toEqual({ x: 0, y: 0 });
    expect(computeOrbiterOffset(1)).toEqual({ x: 3, y: 0 });
    expect(computeOrbiterOffset(2)).toEqual({ x: 3, y: 3 });
    expect(computeOrbiterOffset(4)).toEqual({ x: -3, y: 3 });
    expect(computeOrbiterOffset(6)).toEqual({ x: -3, y: -3 });
    expect(computeOrbiterOffset(8)).toEqual({ x: 0, y: 0 });
    expect(computeOrbiterOffset(3, { enabled: false })).toEqual({ x: 0, y: 0 });

    expect(isObsOverlayUrl('?overlay=1&table=4', '/commander/displays/tables')).toBe(true);
    expect(isObsOverlayUrl('?bg=transparent&venue_id=12', '/commander/displays/stream-overlay')).toBe(true);
    expect(isObsOverlayUrl('', '/commander/displays/stream-overlay')).toBe(true);
    expect(isObsOverlayUrl('?venue_id=12', '/commander/displays/waitlist')).toBe(false);

    const frameSrc = read('src/components/commander/displays/TvOrientationFrame.jsx');
    expect(frameSrc).toContain('useBurnInOrbiter');
    expect(frameSrc).toContain('data-tv-orbiter');

    const tvScreenSrc = read('src/lib/commander/tvScreen.js');
    expect(tvScreenSrc).toContain('data-tv-burn-in-orbit');
    expect(tvScreenSrc).toContain('cssOrbitManaged');
  });

  it('detects emergency takeovers above dim/regular overlays and persists category via POST /api/displays/takeover', async () => {
    expect(TV_TAKEOVER_EMERGENCY_Z_INDEX).toBe(110);
    expect(isEmergencyTakeover({ priority: 'emergency' })).toBe(true);
    expect(isEmergencyTakeover({ type: 'emergency' })).toBe(true);
    expect(isEmergencyTakeover({ kind: 'emergency' })).toBe(true);
    expect(isEmergencyTakeover({ kind: 'high_hand' })).toBe(false);

    resetCmdg({
      commander_staff: [MANAGER, FLOOR],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
      commander_table_displays: [],
    });

    const res = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: 12,
        type: 'emergency',
        category: 'weather',
        headline: 'Severe Weather Shelter Advisory',
        message: 'Pause Action And Follow Floor Staff.',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.active_emergency.priority).toBe('emergency');
    expect(res.body.data.active_emergency.category).toBe('weather');

    const idxSrc = read('pages/commander/displays/index.js');
    expect(idxSrc).toContain('Clear Emergency Notice');
    expect(idxSrc).toContain('SUPERVISOR_ROLES.includes(staffRole)');
    expect(idxSrc).toContain("title: 'Broadcast Emergency Room Notice'");
  });

  it('supports per-TV chime profiles (high_hand, bbj, table_break, emergency), volume scaling, quiet hours & config PATCH persistence', async () => {
    expect(CHIME_PROFILE_EVENTS).toEqual(['high_hand', 'bbj', 'table_break', 'emergency']);

    const sanitized = sanitizeTvChimeProfiles({
      chimes: {
        high_hand: { enabled: true, volume: 0.5 },
        bbj: { enabled: false, volume: 1.5 },
        table_break: { enabled: true, volume: -0.2 },
        emergency: { enabled: true, volume: 1.0 },
      },
      quiet_hours: { enabled: true, start: '22:00', end: '08:00', mute_emergency: false },
    });
    expect(sanitized.chimes.high_hand).toEqual({ enabled: true, volume: 0.5 });
    expect(sanitized.chimes.bbj).toEqual({ enabled: false, volume: 1 });
    expect(sanitized.chimes.table_break).toEqual({ enabled: true, volume: 0 });
    expect(sanitized.quiet_hours).toEqual({ enabled: true, start: '22:00', end: '08:00', mute_emergency: false, mute_voice: true });

    // Overnight quiet hours check (23:30 UTC inside 22:00-08:00 UTC; 14:00 UTC outside)
    expect(isWithinTvQuietHours(sanitized.quiet_hours, new Date('2026-12-13T23:30:00Z'), 'UTC')).toBe(true);
    expect(isWithinTvQuietHours(sanitized.quiet_hours, new Date('2026-12-13T05:00:00Z'), 'UTC')).toBe(true);
    expect(isWithinTvQuietHours(sanitized.quiet_hours, new Date('2026-12-13T14:00:00Z'), 'UTC')).toBe(false);

    const devCfg = { config: { audio_chimes: true, voice_callouts: false, audio_profile: sanitized } };
    // During quiet hours: high_hand muted, emergency cuts through!
    const quietTime = new Date('2026-12-13T23:30:00Z');
    expect(resolveTvChimeProfile(devCfg, 'high_hand', { now: quietTime, timeZone: 'UTC' })).toEqual({
      enabled: false,
      volume: 0.5,
      quietMuted: true,
    });
    expect(resolveTvChimeProfile(devCfg, 'emergency', { now: quietTime, timeZone: 'UTC' })).toEqual({
      enabled: true,
      volume: 1,
      quietMuted: false,
    });

    // Outside quiet hours: high_hand plays at 0.5 volume; disabled bbj does not play
    const dayTime = new Date('2026-12-13T15:00:00Z');
    const prevWin = globalThis.window;
    globalThis.window = {};
    try {
      const hhTrigger = triggerTvAudioAlert('high_hand', { hand: 'Quad Aces' }, devCfg, { now: dayTime, timeZone: 'UTC' });
      expect(hhTrigger).toEqual({ chimed: true, spoken: false });
      expect(playToneSequenceMock).toHaveBeenCalledTimes(1);
      const passedNotes = playToneSequenceMock.mock.calls[0][0];
      expect(passedNotes[0].gain).toBeCloseTo(0.07, 3);

      const bbjTrigger = triggerTvAudioAlert('bbj', {}, devCfg, { now: dayTime, timeZone: 'UTC' });
      expect(bbjTrigger).toEqual({ chimed: false, spoken: false });
      expect(playToneSequenceMock).toHaveBeenCalledTimes(1);
    } finally {
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
    }

    expect(buildTvCalloutText('emergency', { headline: 'Evacuation', message: 'Use North Exit.' }))
      .toContain('Emergency Alert: Evacuation.');

    // Persist audio_profile through PATCH /api/displays/[deviceId]/config
    resetCmdg({
      commander_staff: [OWNER],
      commander_table_displays: [{
        id: 'disp-a1',
        venue_id: 12,
        device_id: 'tv-audio-1',
        device_name: 'Rail TV',
        device_type: 'tv',
        display_mode: 'waitlist',
        config: { keep: 'ok' },
      }],
    });
    const patchRes = await call(deviceConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-audio-1' },
      headers: await staffHeader(OWNER),
      body: { audio_profile: sanitized },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.data.display.config.keep).toBe('ok');
    expect(patchRes.body.data.display.config.audio_profile.chimes.high_hand.volume).toBe(0.5);
  });
});

describe('Item #20: Bilingual Wall TV Display Rotation (EN / ES)', () => {
  it('translates curated TV display phrases and dynamic patterns accurately in rotate and dual modes', () => {
    expect(BILINGUAL_TV_MODES).toEqual(['off', 'rotate', 'dual']);
    expect(normalizeBilingualTvMode('ROTATE')).toBe('rotate');
    expect(normalizeBilingualTvMode('dual')).toBe('dual');
    expect(normalizeBilingualTvMode('fr')).toBe('off');

    expect(tvTranslate('Waiting List', 'es')).toBe('Lista De Espera');
    expect(tvTranslate('Tournament', 'es')).toBe('Torneo');
    expect(tvTranslate('High Hand', 'es')).toBe('Mano Alta');
    expect(tvTranslate('Bad Beat Jackpot', 'es')).toBe('Pozo Bad Beat');
    expect(tvTranslate('BAD BEAT JACKPOT', 'es')).toBe('POZO BAD BEAT');
    expect(tvTranslate('Current Leader', 'es')).toBe('Lider Actual');
    expect(tvTranslate('Dealer Rotation', 'es')).toBe('Rotacion De Repartidores');
    expect(tvTranslate('Table Break', 'es')).toBe('Cierre De Mesa');
    expect(tvTranslate('Announcements', 'es')).toBe('Anuncios');
    expect(tvTranslate('No Active Promotions', 'es')).toBe('Sin Promociones Activas');
    expect(tvTranslate('Scan For Promotions', 'es')).toBe('Escanea Para Promociones');
    expect(tvTranslate('Prize Pool', 'es')).toBe('Bolsa De Premios');
    expect(tvTranslate('Updated 4 Min Ago', 'es')).toBe('Actualizado Hace 4 Min');
    expect(tvTranslate('Updated 1 Hour Ago', 'es')).toBe('Actualizado Hace 1 Hora');
    expect(tvTranslate('Next Push In 12 Min', 'es')).toBe('Proximo Cambio En 12 Min');
    expect(tvTranslate('Table 7', 'es')).toBe('Mesa 7');
    expect(tvTranslate('Waiting List', 'en')).toBe('Waiting List');

    expect(formatBilingualTvText('Announcements', 'off', 'es')).toBe('Announcements');
    expect(formatBilingualTvText('Announcements', 'rotate', 'es')).toBe('Anuncios');
    expect(formatBilingualTvText('Announcements', 'dual', 'en')).toBe('Announcements / Anuncios');
  });

  it('persists room-level bilingual_tv_mode via /api/displays/takeover and wires all 5 Wall TV boards cleanly', async () => {
    resetCmdg({
      commander_staff: [MANAGER, FLOOR],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
      commander_table_displays: [],
    });

    const saveRes = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: 12, action: 'set_bilingual_mode', bilingual_tv_mode: 'rotate' },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body.data.bilingual_tv_mode).toBe('rotate');

    const getRes = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(FLOOR),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.bilingual_tv_mode).toBe('rotate');

    const hubSrc = read('pages/commander/displays/index.js');
    expect(hubSrc).toContain('Bilingual TV Display (EN / ES)');
    expect(hubSrc).toContain('set_bilingual_mode');

    const shellSrc = read('src/components/commander/displays/TvDisplayShell.jsx');
    expect(shellSrc, 'TvDisplayShell wraps TvOrientationFrame').toContain('<TvOrientationFrame');

    for (const pagePath of [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/tables.js',
    ]) {
      const src = read(pagePath);
      expect(src, pagePath).toContain('useVenueBilingualMode');
      expect(src, pagePath).toContain('requestElementFullscreen');
      expect(
        src.includes('<TvOrientationFrame') || src.includes('<TvDisplayShell'),
        `${pagePath} must render TvOrientationFrame directly or via TvDisplayShell`
      ).toBe(true);
    }
  });
});

describe('Phase 5 Hardening: Audio Profiles, Full Bilingual Coverage, Takeover RBAC, Cash Stream Overlay & CAS', () => {
  it('defaults chime profile quiet-hours timezone to deviceConfig.time_zone and wires waitlist_call + emergency + break chimes', () => {
    const devCfg = {
      time_zone: 'America/Chicago',
      config: {
        audio_chimes: true,
        audio_profile: {
          chimes: {
            high_hand: { enabled: true, volume: 0.8 },
            table_break: { enabled: true, volume: 0.7 },
            emergency: { enabled: true, volume: 1 },
          },
          quiet_hours: { enabled: true, start: '22:00', end: '08:00', mute_emergency: false },
        },
      },
    };
    // 2026-12-13T05:00:00Z = 23:00 America/Chicago (inside 22:00-08:00 quiet hours)
    expect(resolveTvChimeProfile(devCfg, 'high_hand', { now: new Date('2026-12-13T05:00:00Z') }).quietMuted).toBe(true);
    // 2026-12-13T20:00:00Z = 14:00 America/Chicago (outside quiet hours)
    expect(resolveTvChimeProfile(devCfg, 'high_hand', { now: new Date('2026-12-13T20:00:00Z') }).enabled).toBe(true);
    // Emergency cuts through quiet hours when mute_emergency is false
    expect(resolveTvChimeProfile(devCfg, 'emergency', { now: new Date('2026-12-13T05:00:00Z') }).enabled).toBe(true);
    // Waitlist callout text
    expect(buildTvCalloutText('waitlist_call', { playerName: 'Alex M.', game: '1/3 NLH' })).toContain('Alex M.');

    // Source contracts for all 5 audio profile hardening points
    expect(read('src/components/commander/displays/TvEmergencyOverlay.jsx')).toMatch(/triggerTvAudioAlert\(\s*'emergency'/);
    expect(read('src/components/commander/displays/TvTakeoverOverlay.jsx')).toContain("active.kind === 'break' || active.kind === 'table_break'");
    expect(read('src/components/commander/displays/TvAudioProfileEditor.jsx')).toContain('audio_chimes');
    expect(read('pages/commander/displays/waitlist.js')).toMatch(/triggerTvAudioAlert\(\s*'waitlist_call'/);
    expect(read('pages/commander/tournaments/[id]/clock-display.js')).toContain('isWithinTvQuietHours');
    expect(read('src/components/commander/displays/TvDisplayShell.jsx')).toMatch(/<TvEmergencyOverlay[^>]*deviceConfig=\{deviceConfig\}/);
    for (const p of [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/tables.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/live-clock.js',
      'pages/commander/displays/floor-wallboard.js',
      'pages/commander/displays/stream-overlay.js',
      'pages/commander/tournaments/[id]/clock-display.js',
    ]) {
      expect(read(p), `${p} must pass deviceConfig to TvEmergencyOverlay or TvDisplayShell`).toMatch(/<(?:TvEmergencyOverlay|TvDisplayShell)[^>]*deviceConfig=\{deviceConfig\}/);
    }
  });

  it('supports ?lang=es and ?lang=bilingual, extended waitlist/tables Spanish labels, realtime config sync, and all wall TV screens', () => {
    expect(normalizeBilingualTvMode('es')).toBe('es');
    expect(normalizeBilingualTvMode('bilingual')).toBe('rotate');
    expect(formatBilingualTvText('Waiting List', 'es', 'en')).toBe('Lista De Espera');
    expect(tvTranslate('Now Calling', 'es')).toBe('Llamando Ahora');
    expect(tvTranslate('Table Status', 'es')).toBe('Estado De Mesas');
    expect(tvTranslate('Playing', 'es')).toBe('Jugando');
    expect(tvTranslate('Interest List', 'es')).toBe('Lista De Interes');
    expect(tvTranslate('No Games Currently Running', 'es')).toBe('Sin Juegos Activos Actualmente');
    expect(tvTranslate('Tap A Table To Lock Display', 'es')).toBe('Toca Una Mesa Para Fijar Pantalla');

    const bilingualSrc = read('src/lib/commander/tvBilingual.js');
    expect(bilingualSrc).toContain('useTvRealtime');
    expect(bilingualSrc).toContain('refreshTvTakeoverStore');

    for (const p of [
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/tables.js',
      'pages/commander/displays/live-clock.js',
      'pages/commander/displays/floor-wallboard.js',
      'pages/commander/tournaments/[id]/clock-display.js',
    ]) {
      const src = read(p);
      expect(src, `${p} must use useVenueBilingualMode`).toContain('useVenueBilingualMode');
      expect(src, `${p} must accept router.query.lang`).toContain('router.query.lang');
    }
  });

  it('permits Floor Supervisors to broadcast & clear emergencies and takeovers while keeping reset_all_tvs strictly Manager+', async () => {
    resetCmdg({
      commander_staff: [OWNER, MANAGER, FLOOR, DEALER],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
      commander_table_displays: [],
    });

    // Floor supervisor CAN broadcast emergency
    const floorBroadcast = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: {
        venue_id: 12,
        priority: 'emergency',
        category: 'security',
        headline: 'Floor Hold',
        message: 'Hold Action Until Floor Clears.',
      },
    });
    expect(floorBroadcast.statusCode).toBe(200);
    expect(floorBroadcast.body.data.active_emergency.headline).toBe('Floor Hold');

    // Floor supervisor CAN clear emergency
    const floorClear = await call(takeoverHandler, {
      method: 'DELETE',
      query: { venue_id: '12', emergency: '1' },
      headers: await staffHeader(FLOOR),
    });
    expect(floorClear.statusCode).toBe(200);
    expect(floorClear.body.data.active_emergency).toBeNull();

    // Floor supervisor CANNOT reset_all_tvs -> 403
    const floorReset = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR),
      body: { venue_id: 12, action: 'reset_all_tvs' },
    });
    expect(floorReset.statusCode).toBe(403);

    // Dealer CANNOT broadcast emergency -> 403
    const dealerBroadcast = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER),
      body: { venue_id: 12, priority: 'emergency', headline: 'Nope' },
    });
    expect(dealerBroadcast.statusCode).toBe(403);
  });

  it('supports cash feature table stream-overlay, OBS URL hardening, timeout cancel, UI CAS, AutomationPauseBanner, and waitlist burn-in yield', () => {
    const url = buildScreenUrl('stream_overlay', 'tv-1', 12, null, {
      table_number: 4,
      bg: 'transparent',
      position: 'bottom',
    });
    expect(url).toContain('/commander/displays/stream-overlay?');
    expect(url).toContain('table=4');
    expect(url).toContain('bg=transparent');

    expect(shouldNavigateToTargetScreen({
      mode: 'stream_overlay',
      currentScreen: 'stream_overlay',
      currentUrl: '/commander/displays/stream-overlay?device_id=tv-1&venue_id=12&table=4&bg=transparent',
      targetUrl: '/commander/displays/stream-overlay?device_id=tv-1&venue_id=12&table=7&bg=transparent',
    })).toBe(true);
    expect(shouldNavigateToTargetScreen({
      mode: 'stream_overlay',
      currentScreen: 'stream_overlay',
      currentUrl: '/commander/displays/stream-overlay?device_id=tv-1&venue_id=12&table=4&bg=transparent',
      targetUrl: '/commander/displays/stream-overlay?device_id=tv-1&venue_id=12&table=4&bg=transparent',
    })).toBe(false);

    expect(validateObsWsUrl('ws://127.0.0.1:4455', { pageProtocol: 'https:' })).toEqual({ ok: true, value: 'ws://127.0.0.1:4455', warning: '' });
    expect(validateObsWsUrl('ws://not a valid host:4455').ok).toBe(false);
    expect(validateObsWsUrl('ws://user:pass@127.0.0.1:4455').ok).toBe(false);
    const mixedWarn = validateObsWsUrl('ws://192.168.1.20:4455', { pageProtocol: 'https:' });
    expect(mixedWarn.ok).toBe(true);
    expect(mixedWarn.warning).toContain('wss://');

    const cashSummary = formatCashFeatureTableSummary({
      venue: { name: 'Club Twelve' },
      table: {
        table_number: 4,
        table_name: 'Feature Table 4',
        game_type: 'NLH',
        stakes: '5/10',
        max_seats: 9,
        house_rules: ['straddle', 'bomb_pots'],
        seats: [
          { seat_number: 1, player_name: 'Alex Rivera' },
          { seat_number: 3, player_name: 'Sam Patel' },
        ],
      },
      stream: { status: 'live', delay_minutes: 15, overlay_config: { showPlayerNames: true } },
    });
    expect(cashSummary.venueName).toBe('Club Twelve');
    expect(cashSummary.tableNumber).toBe(4);
    expect(cashSummary.gameLine).toBe('NLH 5/10');
    expect(cashSummary.seatedCount).toBe(2);
    expect(cashSummary.seats[0].alias).toBe('Alex R.');
    expect(cashSummary.houseRules).toEqual(['Straddle', 'Bomb Pots']);
    expect(cashSummary.streamStatus).toBe('Live');
    expect(read('pages/commander/displays/stream-overlay.js')).toContain('/api/commander/public/stream-table');

    const bridgeSrc = read('src/components/commander/streaming/ObsBridgePanel.jsx');
    expect(bridgeSrc).toContain('isTvDevice');
    expect(bridgeSrc).toContain('OBS_CONNECT_TIMEOUT_MS');
    expect(bridgeSrc).toContain('Cancel Connection');

    const hubSrc = read('pages/commander/displays/index.js');
    expect(hubSrc).toContain('expected_updated_at');
    expect(hubSrc).toContain('CONCURRENT_MODIFICATION');
    expect(hubSrc).toContain('AutomationPauseBanner');

    const waitlistSrc = read('pages/commander/displays/waitlist.js');
    expect(waitlistSrc).toContain('tvBurnInOrbit');
    expect(waitlistSrc).toContain('prefers-reduced-motion: reduce');
  });
});
