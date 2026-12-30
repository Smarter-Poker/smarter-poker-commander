/**
 * Domain C Hardening Regression Suite (Lane H3)
 *
 * Verifies all 13 TV Display, Tournament Clock, OBS Overlay, Leaderboard,
 * and Streaming hardening fixes with real route handlers and pure helpers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const ROOT = resolve(__dirname, '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const supabaseState = {
  overrideClient: null,
};
const dynamicSupabaseClient = {
  from: (...args) => (supabaseState.overrideClient || harness.client()).from(...args),
  rpc: (...args) => (supabaseState.overrideClient || harness.client()).rpc(...args),
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => dynamicSupabaseClient,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => dynamicSupabaseClient,
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true }),
}));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
}));

const playToneSequenceMock = vi.fn(() => true);
vi.mock('../../src/lib/commander/soundEngine', () => ({
  playToneSequence: (...args) => playToneSequenceMock(...args),
  playUrgentFloorCall: vi.fn(),
  playLevelEnd: vi.fn(),
}));

const rtState = {
  channelFn: null,
  removeChannelFn: null,
};
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    channel: (...args) => rtState.channelFn?.(...args),
    removeChannel: (...args) => rtState.removeChannelFn?.(...args),
  },
}));
vi.mock('../../src/lib/broadcastSync', () => ({
  broadcastSync: vi.fn(),
  listenBroadcast: vi.fn(() => () => {}),
}));

import { resetWithExtras } from './helpers/cmdbHarness';
import { isTvQuiet } from '../../src/lib/commander/tvScreen';

function loadAppRouteHelpers() {
  const appSrc = read('pages/_app.js');
  const set = (name) => appSrc.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'))[0];
  const fn = (name) => appSrc.match(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0].replace(/^export /, '');
  return runInNewContext([
    set('PUBLIC_SCREEN_ROUTES'),
    set('DISPLAY_AND_TV_ROUTES'),
    set('OUTPUT_ONLY_ROUTES'),
    fn('isPublicScreenRoute'),
    fn('isDisplayOrTvRoute'),
    fn('isOutputOnlyScreen'),
    fn('shouldShowPublicHeader'),
    '({ isOutputOnlyScreen, shouldShowPublicHeader })',
  ].join('\n'));
}
const { isOutputOnlyScreen, shouldShowPublicHeader } = loadAppRouteHelpers();
import { buildTvCalloutText, triggerTvAudioAlert } from '../../src/lib/commander/tvAudio';
import { LOCK_OFF_ROLES, canDisableHoleCardLock, pickOverlayTournament } from '../../src/lib/commander/streamSettings';
import { buildScreenUrl, shouldNavigateToTargetScreen } from '../../src/hooks/useDisplayHeartbeat';
import { broadcastTvSignal } from '../../src/lib/commander/tvRealtime';
import { resolveTvOrientation } from '../../src/lib/commander/displayPrefs';

const { default: streamTableHandler, sanitizePublicStreamTablePayload } = await import('../../pages/api/public/stream-table.js');
const { default: entriesHandler } = await import('../../pages/api/leaderboards/[id]/entries.js');
const { default: activeLeaderboardsHandler } = await import('../../pages/api/leaderboards/active.js');
const { default: displayContentHandler } = await import('../../pages/api/displays/[deviceId]/content.js');
const { default: clockHandler } = await import('../../pages/api/tournaments/[id]/clock.js');
const { default: streamStartHandler } = await import('../../pages/api/streaming/[tableId]/start.js');
const { default: streamingIndexHandler } = await import('../../pages/api/streaming/index.js');
const { default: roomBoardHandler } = await import('../../pages/api/displays/room-board.js');
const { default: embedFeedHandler, sanitizePublicEmbedPayload } = await import('../../pages/api/public/embed-feed.js');

const OWNER = staffRow('owner-h3', 12, 'owner');
const MANAGER = staffRow('mgr-h3', 12, 'manager');
const ADMIN = staffRow('admin-h3', 12, 'admin');
const FLOOR = staffRow('floor-h3', 12, 'floor');

function makeFailingProxyClient(baseClient, failTables = new Set()) {
  return {
    from(table) {
      if (failTables.has(table)) {
        const errResult = { data: null, error: { message: `Simulated DB failure on ${table}`, code: '57014' } };
        const chain = {
          select: () => chain,
          eq: () => chain,
          neq: () => chain,
          in: () => chain,
          gt: () => chain,
          gte: () => chain,
          lt: () => chain,
          lte: () => chain,
          is: () => chain,
          not: () => chain,
          or: () => chain,
          order: () => chain,
          limit: () => chain,
          range: () => chain,
          maybeSingle: () => Promise.resolve(errResult),
          single: () => Promise.resolve(errResult),
          then: (resolveFn, rejectFn) => Promise.resolve(errResult).then(resolveFn, rejectFn),
        };
        return chain;
      }
      return baseClient.from(table);
    },
    rpc: (...args) => baseClient.rpc(...args),
  };
}

beforeEach(() => {
  supabaseState.overrideClient = null;
  playToneSequenceMock.mockClear();
  rtState.channelFn = null;
  rtState.removeChannelFn = null;
});

describe('Fix 1 & Fix 8: OBS Overlay output-only routes, transparent haze, public stream-table API & themes', () => {
  it('treats /commander/displays/tables?overlay=1|true as output-only and hides GlobalHeader on floor-wallboard?preview=1', () => {
    expect(isOutputOnlyScreen('/commander/displays/tables', { overlay: '1' })).toBe(true);
    expect(isOutputOnlyScreen('/commander/displays/tables', { overlay: 'true' })).toBe(true);
    expect(isOutputOnlyScreen('/commander/displays/tables', { overlay: 'TRUE' })).toBe(true);
    expect(isOutputOnlyScreen('/commander/displays/tables', { overlay: '0' })).toBe(false);
    expect(isOutputOnlyScreen('/commander/displays/tables', {})).toBe(false);

    expect(shouldShowPublicHeader('/commander/displays/tables', { overlay: '1' })).toBe(false);
    expect(shouldShowPublicHeader('/commander/displays/tables', { overlay: 'true' })).toBe(false);
    expect(shouldShowPublicHeader('/commander/displays/floor-wallboard', { preview: '1' })).toBe(false);
  });

  it('strips body.cmd-sd::before haze on transparent stream-overlay.js and overlay tables.js', () => {
    const streamOverlaySrc = read('pages/commander/displays/stream-overlay.js');
    const tablesSrc = read('pages/commander/displays/tables.js');
    expect(streamOverlaySrc).toContain('body.cmd-sd::before { display: none !important; }');
    expect(tablesSrc).toContain('body.cmd-sd::before { display: none !important; }');
    expect(tablesSrc).toContain('/api/commander/public/stream-table?venue_id=');
    expect(tablesSrc).toContain('overlayConfig.showTicker && hasStaffSession');
    expect(tablesSrc).toContain('resolveOverlayTheme');
    expect(tablesSrc).toContain('wsop_gold');
    expect(tablesSrc).toContain('high_roller');
    expect(tablesSrc).toContain('smarter_dark');
  });

  it('GET /api/public/stream-table fails closed with 400/404 and Cache-Control: no-store when invalid or unconfigured', async () => {
    resetWithExtras({
      poker_venues: [{ id: 12, name: 'Test Room', is_active: true, is_suppressed: false }],
      commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 4, max_seats: 9, status: 'in_use', game_type: 'NLH', stakes: '2/5' }],
      commander_streams: [],
    });

    const badReq = await call(streamTableHandler, { method: 'GET', query: { venue_id: '12' } });
    expect(badReq.statusCode).toBe(400);
    expect(badReq.headers['cache-control']).toBe('no-store');

    const unconfigured = await call(streamTableHandler, { method: 'GET', query: { venue_id: '12', table: '4' } });
    expect(unconfigured.statusCode).toBe(404);
    expect(unconfigured.headers['cache-control']).toBe('no-store');
  });

  it('GET /api/public/stream-table returns zero-PII redacted seats, blinds, dealer, and safe overlay config when configured', async () => {
    resetWithExtras({
      poker_venues: [{ id: 12, name: 'River Club', logo_url: 'https://cdn.example/logo.png', is_active: true, is_suppressed: false }],
      commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 4, table_name: 'Feature Table', max_seats: 9, status: 'in_use', game_type: 'NLH', stakes: '5/10' }],
      commander_streams: [{
        id: 'str-1',
        venue_id: 12,
        table_id: 'tbl-1',
        status: 'live',
        delay_minutes: 15,
        overlay_config: {
          streamTitle: 'Friday Feature Table',
          overlayTheme: 'wsop_gold',
          rfidEnabled: true,
          rtmpIngestUrl: 'rtmp://secret-key',
          obsWsUrl: 'ws://192.168.1.5:4455',
        },
      }],
      commander_games: [{ id: 'g-1', venue_id: 12, table_id: 'tbl-1', game_type: 'NLH', stakes: '5/10', status: 'running', current_players: 2 }],
      commander_table_sessions: [
        { id: 's-1', venue_id: 12, table_number: 4, seat_number: 1, player_name: 'Alice Henderson alice@example.com', status: 'active', member_id: 'secret-mem-1' },
        { id: 's-2', venue_id: 12, table_number: 4, seat_number: 5, player_name: 'Bob Rivera +1 555-867-5309', status: 'active', member_id: 'secret-mem-2' },
      ],
      commander_table_seats: [],
      commander_dealer_rotations: [{ id: 'rot-1', venue_id: 12, table_number: 4, dealer_name: 'Carlos Santana', ended_at: null }],
      commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: { table_house_rules: { 4: ['straddle', 'run_it_twice'] } } } }],
    });

    const res = await call(streamTableHandler, { method: 'GET', query: { venue_id: '12', table: '4' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const data = res.body.data;
    expect(data.table.table_number).toBe(4);
    expect(data.table.stakes).toBe('5/10');
    expect(data.table.game_type).toBe('NLH');
    expect(data.table.dealer_name).toBe('Carlos S.');
    expect(data.table.house_rules).toEqual(['straddle', 'run_it_twice']);
    expect(data.table.seats).toEqual([
      { seat_number: 1, player_name: 'Alice H.', status: 'occupied' },
      { seat_number: 5, player_name: 'Bob R.', status: 'occupied' },
    ]);
    expect(data.stream.overlay_config.overlayTheme).toBe('wsop_gold');
    expect(data.stream.overlay_config.rtmpIngestUrl).toBeUndefined();
    expect(data.stream.overlay_config.obsWsUrl).toBeUndefined();
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('alice@example.com');
    expect(raw).not.toContain('555-867-5309');
    expect(raw).not.toContain('secret-mem-1');
    expect(raw).not.toContain('rtmp://');
  });

  it('sanitizePublicStreamTablePayload strips unknown keys and redacts names', () => {
    const safe = sanitizePublicStreamTablePayload({
      venue: { id: 12, name: 'Club', secret_key: 'no' },
      table: { table_number: 7, max_seats: 9, status: 'in_use' },
      stream: { status: 'live', delay_minutes: 15, overlay_config: { overlayTheme: 'high_roller', obs_ws_url: 'ws://secret' } },
      seatRows: [{ seat_number: 2, player_name: 'Jordan Baker', phone: '555-1212' }],
    });
    expect(safe.venue.secret_key).toBeUndefined();
    expect(safe.stream.overlay_config.obs_ws_url).toBeUndefined();
    expect(safe.table.seats[0]).toEqual({ seat_number: 2, player_name: 'Jordan B.', status: 'occupied' });
  });
});

describe('Fix 2: isTvQuiet emergency protection & orientation resolution', () => {
  it('isTvQuiet returns false when [data-tv-emergency] is mounted in the DOM', () => {
    const emergencyDoc = {
      querySelector: (selector) => (selector.includes('[data-tv-emergency]') ? { id: 'em' } : null),
      getAnimations: () => [],
    };
    const quietDoc = {
      querySelector: () => null,
      getAnimations: () => [],
    };
    expect(isTvQuiet(emergencyDoc)).toBe(false);
    expect(isTvQuiet(quietDoc)).toBe(true);
  });

  it('resolveTvOrientation reads both deviceConfig.config.orientation and top-level deviceConfig.orientation', () => {
    expect(resolveTvOrientation(undefined, { config: { orientation: 'portrait' } })).toBe('portrait');
    expect(resolveTvOrientation(undefined, { orientation: 'portrait' })).toBe('portrait');
    expect(resolveTvOrientation('landscape', { orientation: 'portrait' })).toBe('landscape');
  });

  it('clock-display.js wires deviceConfig, FloorStatusStrip on public TVs, and router.query.venue', () => {
    const src = read('pages/commander/tournaments/[id]/clock-display.js');
    const bridgeSrc = read('src/components/commander/displays/DisplayHeartbeatBridge.jsx');
    const usesDirect = /const \{[^}]*\bdeviceConfig\b[^}]*\} = useDisplayHeartbeat\(/.test(src);
    const usesBridge = src.includes('<DisplayHeartbeatBridge') && /useDisplayHeartbeat\(/.test(bridgeSrc) && /\bdeviceConfig\b/.test(bridgeSrc);
    expect(usesDirect || usesBridge).toBe(true);
    expect(src).toContain('router.query.venue_id || router.query.venue');
    expect(src).toContain('<FloorStatusStrip venueId={resolvedVenueId} strings={data?.dealer_strings} deviceConfig={deviceConfig}');
    expect(src).not.toContain('!isPublicMode && !rehearsalScene && <FloorStatusStrip');
  });
});

describe('Fix 3 & Fix 13b: Leaderboard Auto-Calculate RBAC & ordered readAllPages pagination', () => {
  const seedBoard = (extra = {}) => resetWithExtras({
    commander_staff: [OWNER, MANAGER, ADMIN, FLOOR],
    commander_leaderboards: [{
      id: 'lb-h3',
      venue_id: 12,
      leaderboard_type: 'high_hand',
      status: 'active',
      start_date: null,
      end_date: null,
      min_hours: 0,
      min_sessions: 0,
      eligible_games: [],
      settings: {},
    }],
    commander_high_hands: [
      { id: 'hh-1', venue_id: 12, player_id: null, player_name: 'Pat Lane', hand_rank: '7', prize_amount: 100, verified_at: '2026-12-11T01:00:00Z', created_at: '2026-12-11T01:00:00Z' },
    ],
    commander_leaderboard_entries: [],
    ...extra,
  });

  it('blocks floor and admin from POST action=calculate with 403 while permitting owner and manager', async () => {
    seedBoard();
    const floorRes = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'lb-h3' },
      headers: await staffHeader(FLOOR),
      body: { action: 'calculate' },
    });
    expect(floorRes.statusCode).toBe(403);

    const adminRes = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'lb-h3' },
      headers: await staffHeader(ADMIN),
      body: { action: 'calculate' },
    });
    expect(adminRes.statusCode).toBe(403);

    const mgrRes = await call(entriesHandler, {
      method: 'POST',
      query: { id: 'lb-h3' },
      headers: await staffHeader(MANAGER),
      body: { action: 'calculate' },
    });
    expect(mgrRes.statusCode).toBe(200);
    expect(mgrRes.body.entries_updated).toBe(1);
  });

  it('uses readAllPages with keyColumn id across all 5 calculation queries', () => {
    const src = read('pages/api/leaderboards/[id]/entries.js');
    const matches = src.match(/readAllPages\(/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(5);
    expect(src).not.toContain('for (let offset = 0; offset < 20000; offset += PAGE_SIZE)');
  });
});

describe('Fix 4 & Fix 5: Public Leaderboards member/walk-in names & Display Content real clock columns', () => {
  it('GET /api/leaderboards/active resolves member_id, profile, and walk-in player_name with First L. redaction and zero ID leaks', async () => {
    resetWithExtras({
      commander_leaderboards: [{
        id: 'lb-pub',
        venue_id: 12,
        name: 'Monthly Hours',
        leaderboard_type: 'hours_played',
        period_type: 'monthly',
        status: 'active',
        start_date: '2026-12-01',
      }],
      commander_leaderboard_entries: [
        { id: 'retired', leaderboard_id: 'lb-pub', rank: 1, score: 999, commander_unlisted: true, player_name: 'Old Alias' },
        { id: 'e1', leaderboard_id: 'lb-pub', rank: 2, score: 42, hours_played: 42, member_id: 'mem-1', player_id: null, player_name: null },
        { id: 'e2', leaderboard_id: 'lb-pub', rank: 3, score: 30, hours_played: 30, member_id: null, player_id: null, player_name: 'Derek Jeter' },
        { id: 'e3', leaderboard_id: 'lb-pub', rank: 4, score: 20, hours_played: 20, member_id: null, player_id: 'prof-1', player_name: null, profiles: { display_name: 'Elena Vance', avatar_url: 'https://cdn/e.png' } },
      ],
      commander_members: [
        { id: 'mem-1', venue_id: 12, first_name: 'Marcus', last_name: 'Holloway', photo_url: 'https://cdn/m.png' },
      ],
    });

    const res = await call(activeLeaderboardsHandler, { method: 'GET', query: { venue_id: '12' } });
    expect(res.statusCode).toBe(200);
    const entries = res.body.data.leaderboards[0].entries;
    expect(entries.map((e) => e.player_name)).toEqual(['Marcus H.', 'Derek J.', 'Elena V.']);
    expect(entries.map(e => e.rank)).toEqual([1, 2, 3]);
    expect(entries[0].profiles.avatar_url).toBe('https://cdn/m.png');
    for (const e of entries) {
      expect(e.player_id).toBeUndefined();
      expect(e.member_id).toBeUndefined();
    }
  });

  it('GET /api/displays/[deviceId]/content resolves member/walk-in leaderboard names and break/hand_for_hand real clock columns', async () => {
    resetWithExtras({
      commander_staff: [MANAGER],
      poker_venues: [{ id: 12, name: 'Test Room', is_active: true, is_suppressed: false }],
      commander_table_displays: [{ id: 'disp-1', device_id: 'tv-lobby-1', venue_id: 12, display_mode: 'leaderboard', rotation_screens: ['leaderboard'], rotation_interval: 30 }],
      commander_leaderboards: [{ id: 'lb-1', venue_id: 12, name: 'High Hands', leaderboard_type: 'high_hand', period_type: 'weekly', status: 'active', start_date: '2026-12-01' }],
      commander_leaderboard_entries: [
        { id: 'le-1', leaderboard_id: 'lb-1', rank: 1, score: 5, member_id: 'mem-7', player_id: null, player_name: null },
        { id: 'le-2', leaderboard_id: 'lb-1', rank: 2, score: 3, member_id: null, player_id: null, player_name: 'Samira Patel' },
      ],
      commander_members: [
        { id: 'mem-7', venue_id: 12, first_name: 'Taylor', last_name: 'Morgan', photo_url: 'https://cdn/t.png' },
        { id: 'mem-other', venue_id: 99, first_name: 'Wrong', last_name: 'Venue', photo_url: 'https://cdn/x.png' },
      ],
      commander_tournaments: [{
        id: 't-break',
        venue_id: 12,
        name: 'Evening Deepstack',
        status: 'paused',
        current_level: 1,
        current_entries: 84,
        players_remaining: 10,
        actual_prizepool: 16800,
        guaranteed_pool: 10000,
        average_stack: 84000,
        actual_start: '2026-12-12T18:00:00Z',
        blind_structure: [
          { small_blind: 100, big_blind: 200, duration: 20 },
          { is_break: true, label: 'Dinner Break', duration: 30 },
        ],
        settings: { clock_state: { on_break: true, hand_for_hand: true } },
      }],
    });

    const lbRes = await call(displayContentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-lobby-1', screen: 'leaderboard' },
      headers: await staffHeader(MANAGER),
    });
    expect(lbRes.statusCode).toBe(200);
    expect(lbRes.body.data.content.top_players.map((p) => p.name)).toEqual(['Taylor M.', 'Samira P.']);
    expect(lbRes.body.data.content.top_players[0].avatar).toBe('https://cdn/t.png');

    const clockRes = await call(displayContentHandler, {
      method: 'GET',
      query: { deviceId: 'tv-lobby-1', screen: 'clock' },
      headers: await staffHeader(MANAGER),
    });
    expect(clockRes.statusCode).toBe(200);
    expect(clockRes.body.data.content.active).toBe(true);
    expect(clockRes.body.data.content.is_on_break).toBe(true);
    expect(clockRes.body.data.content.hand_for_hand).toBe(true);
    expect(clockRes.body.data.content.total_entries).toBe(84);
    expect(clockRes.body.data.content.prize_pool).toBe(16800);
  });
});

describe('Fix 7: Public Clock API exposes handForHand', () => {
  it('GET /api/tournaments/[id]/clock returns data.clock.handForHand', async () => {
    resetWithExtras({
      commander_tournaments: [{
        id: 't-h4h',
        venue_id: 12,
        name: 'Bubble Event',
        status: 'running',
        current_level: 0,
        current_entries: 40,
        players_remaining: 6,
        average_stack: 50000,
        total_chips_in_play: 300000,
        blind_structure: [{ small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 }],
        settings: { clock_state: { isRunning: true, levelStartedAt: new Date().toISOString(), pausedDuration: 0, hand_for_hand: true } },
      }],
    });

    const res = await call(clockHandler, { method: 'GET', query: { id: 't-h4h' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.clock.handForHand).toBe(true);

    const streamOverlaySrc = read('pages/commander/displays/stream-overlay.js');
    const clockDisplaySrc = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(streamOverlaySrc).toContain('clockInfo.handForHand');
    expect(clockDisplaySrc).toContain('clockInfo.handForHand');
  });
});

describe('Fix 9: Streaming start.js RBAC aligned with LOCK_OFF_ROLES', () => {
  it('allows admin to disable holeCardSecurityLock while blocking floor with 403', async () => {
    expect(LOCK_OFF_ROLES).toEqual(['owner', 'manager', 'admin']);
    expect(canDisableHoleCardLock('admin')).toBe(true);
    expect(canDisableHoleCardLock('floor')).toBe(false);

    resetWithExtras({
      commander_staff: [ADMIN, FLOOR],
      commander_tables: [{ id: 'tbl-s1', venue_id: 12, table_number: 1 }],
      commander_streams: [],
    });

    const floorRes = await call(streamStartHandler, {
      method: 'POST',
      query: { tableId: 'tbl-s1' },
      headers: await staffHeader(FLOOR),
      body: { venue_id: 12, delay_minutes: 0, overlay_config: { showHoleCards: true, holeCardSecurityLock: false } },
    });
    expect(floorRes.statusCode).toBe(403);

    const adminRes = await call(streamStartHandler, {
      method: 'POST',
      query: { tableId: 'tbl-s1' },
      headers: await staffHeader(ADMIN),
      body: { venue_id: 12, delay_minutes: 0, overlay_config: { showHoleCards: true, holeCardSecurityLock: false } },
    });
    expect(adminRes.statusCode).toBe(200);
    expect(adminRes.body.success).toBe(true);
  });
});

describe('Fix 10: Fail-closed 500 on DB errors & embed-feed Day-2 / High Hand interval', () => {
  it('room-board.js returns HTTP 500 with no-store on DB error instead of fake 200 empty board', async () => {
    resetWithExtras({ commander_staff: [MANAGER] });
    const base = harness.client();
    supabaseState.overrideClient = makeFailingProxyClient(base, new Set(['commander_tables']));

    const res = await call(roomBoardHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(500);
    expect(String(res.headers['cache-control'] || '')).toContain('no-store');
  });

  it('streaming/index.js returns HTTP 500 with no-store when commander_streams query fails', async () => {
    resetWithExtras({
      commander_staff: [MANAGER],
      commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 1, max_seats: 9, status: 'in_use' }],
    });
    const base = harness.client();
    supabaseState.overrideClient = makeFailingProxyClient(base, new Set(['commander_streams']));

    const res = await call(streamingIndexHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(500);
    expect(String(res.headers['cache-control'] || '')).toContain('no-store');
  });

  it('embed-feed.js returns HTTP 500 with Cache-Control: no-store on DB failure', async () => {
    resetWithExtras({
      poker_venues: [{ id: 12, name: 'Test Room', is_active: true }],
    });
    const base = harness.client();
    supabaseState.overrideClient = makeFailingProxyClient(base, new Set(['commander_games']));

    const res = await call(embedFeedHandler, {
      method: 'GET',
      query: { venue_id: '12' },
    });
    expect(res.statusCode).toBe(500);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('embed-feed.js preserves multi-day active tournaments (started >48h ago), includes paused/final_table/registration, and derives highHandIntervalMinutes', async () => {
    const threeDaysAgo = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
    const soon = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    resetWithExtras({
      poker_venues: [{ id: 12, name: 'Grand Room', is_active: true }],
      commander_games: [],
      commander_waitlist: [],
      commander_tournaments: [
        { id: 't-day2', venue_id: 12, name: 'Main Event Day 2', status: 'paused', scheduled_start: threeDaysAgo, buyin_amount: 1000 },
        { id: 't-h4h', venue_id: 12, name: 'High Roller', status: 'final_table', scheduled_start: threeDaysAgo, buyin_amount: 2500 },
        { id: 't-reg', venue_id: 12, name: 'Nightly Turbo', status: 'registration', scheduled_start: soon, buyin_amount: 150 },
      ],
      commander_promotions: [
        { id: 'p-hh', venue_id: 12, name: '30-Min High Hand', promotion_type: 'high_hand', status: 'active', settings: { interval_minutes: 30 } },
      ],
      commander_tables: [],
      commander_venue_settings: [],
      commander_table_sessions: [],
      commander_progressive_jackpots: [],
      commander_high_hands: [
        { id: 'hh-1', venue_id: 12, hand_rank: '8', notes: 'Quad Kings', prize_amount: 500, table_number: 3, verified_at: new Date().toISOString(), created_at: new Date().toISOString() },
      ],
    });

    const res = await call(embedFeedHandler, { method: 'GET', query: { venue_id: '12' } });
    expect(res.statusCode).toBe(200);
    const ids = res.body.data.tournaments.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['t-day2', 't-h4h', 't-reg']));
    expect(res.body.data.high_hand.next_reset_at).toBeTruthy();
    expect(res.body.data.promotions[0].settings).toBeUndefined();

    // Without high-hand promo configured, next_reset_at is omitted
    const noPromoPayload = sanitizePublicEmbedPayload({
      venue: { id: 12, name: 'Grand Room' },
      promotions: [],
      highHands: [{ id: 'hh-1', hand_rank: '8', notes: 'Quad Aces', prize_amount: 500 }],
      updatedAt: '2026-12-12T04:10:00.000Z',
    });
    expect(noPromoPayload.high_hand.next_reset_at).toBeUndefined();

    // With active high-hand promo settings.interval_minutes = 30, boundary is next 30m mark
    const promoPayload = sanitizePublicEmbedPayload({
      venue: { id: 12, name: 'Grand Room' },
      promotions: [{ id: 'p1', promotion_type: 'high_hand', status: 'active', settings: { interval_minutes: 30 } }],
      highHands: [{ id: 'hh-1', hand_rank: '8', notes: 'Quad Aces', prize_amount: 500 }],
      updatedAt: '2026-12-12T04:10:00.000Z',
    });
    expect(promoPayload.high_hand.next_reset_at).toBe('2026-12-12T04:30:00.000Z');
  });

  it('pickOverlayTournament includes hand_for_hand as a live tournament', () => {
    const picked = pickOverlayTournament([
      { id: 't-sched', status: 'scheduled' },
      { id: 't-h4h', status: 'hand_for_hand' },
    ]);
    expect(picked?.id).toBe('t-h4h');
  });
});

describe('Fix 11 & Fix 12: TvTakeoverOverlay audio alignment, no double chime & WCAG AA contrast', () => {
  it('buildTvCalloutText accepts headline/amount as well as hand/prizeAmount', () => {
    expect(buildTvCalloutText('high_hand', { headline: 'Quad Aces', amount: '$500', tableNumber: 4 }))
      .toBe('New High Hand Leader: Quad Aces at Table 4 for $500.');
    expect(buildTvCalloutText('high_hand', { hand: 'Straight Flush', prizeAmount: 1000 }))
      .toBe('New High Hand Leader: Straight Flush for $1,000.');
    expect(buildTvCalloutText('bbj', { prizeAmount: '$50,000' }))
      .toContain('$50,000.');
  });

  it('triggerTvAudioAlert respects audio_chimes: false without firing chimes', () => {
    const offResult = triggerTvAudioAlert('high_hand', { headline: 'Quad Tens', amount: '$300' }, { config: { audio_chimes: false, voice_callouts: false } });
    expect(offResult).toEqual({ chimed: false, spoken: false });
    expect(playToneSequenceMock).not.toHaveBeenCalled();
  });

  it('TvTakeoverOverlay delegates solely to triggerTvAudioAlert when deviceConfig is present and uses high-contrast text', () => {
    const src = read('src/components/commander/displays/TvTakeoverOverlay.jsx');
    expect(src).toContain('if (deviceConfigRef.current) {');
    expect(src).toContain('hand: active.headline');
    expect(src).toContain('prizeAmount: active.amount');
    expect(src).toContain('} else if (active.kind === \'break\') {');
    expect(src).toContain('text-[#F2F7FF]');
    expect(src).toContain('text-[#FFFFFF]');
  });

  it('leaderboard-builder.js and clock-display.js use WCAG AA high-contrast text colors', () => {
    const lbSrc = read('pages/commander/leaderboard-builder.js');
    expect(lbSrc).toContain('bg-[#0C55C0] text-white border-[#1054AE]');
    expect(lbSrc).not.toContain('bg-[#0C55C0] text-[#040D18]');

    const clockSrc = read('pages/commander/tournaments/[id]/clock-display.js');
    // 2026-12-14: on a break the panel shows the next level's blinds and ante (clockBreakBlinds.js).
    expect(clockSrc).toContain("ante={formatAnteLabel(breakBlinds ? breakBlinds.row : blinds)}");
    expect(read('styles/TournamentClockBoard.module.css')).toContain('color: var(--clock-text)');
    expect(clockSrc).toContain("const rowColor = isCurrent ? '#F2F7FF' : theme.text;");
    expect(clockSrc).not.toContain('color: isCurrent ? theme.accent : theme.text');
  });
});

describe('Fix 13: Heartbeat stream_overlay push, Displays hub links, OLED burn-in, QR gating & tvRealtime send order', () => {
  it('shouldNavigateToTargetScreen detects stream_overlay bg/position updates and clearing clock_tournament_id to null without loops', () => {
    const targetUpdated = buildScreenUrl('stream_overlay', 'tv-1', '12', null, { bg: 'chroma', position: 'top' });
    expect(shouldNavigateToTargetScreen({
      mode: 'stream_overlay',
      currentScreen: 'stream_overlay',
      currentUrl: '/commander/displays/stream-overlay?device_id=tv-1&venue_id=12&tournamentId=t-9&bg=transparent&position=bottom',
      targetUrl: targetUpdated,
    })).toBe(true);

    // Once on the target URL, no redundant replace loop occurs
    expect(shouldNavigateToTargetScreen({
      mode: 'stream_overlay',
      currentScreen: 'stream_overlay',
      currentUrl: targetUpdated,
      targetUrl: targetUpdated,
    })).toBe(false);

    // Clearing clock_tournament_id resumes the premium room live clock
    const clearedClockTarget = buildScreenUrl('clock', 'tv-1', '12', null);
    expect(shouldNavigateToTargetScreen({
      mode: 'clock',
      currentScreen: 'clock',
      currentUrl: '/commander/tournaments/t-9/clock-display?device_id=tv-1&venue_id=12',
      targetUrl: clearedClockTarget,
    })).toBe(true);
    expect(shouldNavigateToTargetScreen({
      mode: 'clock',
      currentScreen: 'live_clock',
      currentUrl: clearedClockTarget,
      targetUrl: clearedClockTarget,
    })).toBe(false);
  });

  it('useDisplayHeartbeat passes stream_overlay config on rotation timer and displays/index.js passes it on Copy Device Link without double force_reload broadcast', () => {
    const hbSrc = read('src/hooks/useDisplayHeartbeat.js');
    expect(hbSrc).toContain('rotationStreamOverlayKey');
    expect(hbSrc).toContain('streamOverlayExtra');

    const idxSrc = read('pages/commander/displays/index.js');
    expect(idxSrc).toContain('dev.config?.stream_overlay || null');
    expect(idxSrc).toContain('export function withVenueParam(');
    const forceBlock = idxSrc.slice(idxSrc.indexOf('const handleForceReloadTv ='), idxSrc.indexOf('const handleReloadOutdatedTvs ='));
    expect(forceBlock).not.toContain('broadcastTvSignal(');
  });

  it('clock-display.js wires displayPrefs.burnInShift, announcements.js uses triggerTvAudioAlert, leaderboard.js tracks section health, and combined.js uses usePublicWaitlistAccess', () => {
    const clockSrc = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockSrc).toContain('displayPrefs.burnInShift || displayOpts.burn_in_prevention');
    expect(clockSrc).toContain('getBurnInShiftOffset(');

    const annSrc = read('pages/commander/displays/announcements.js');
    expect(annSrc).toContain('triggerTvAudioAlert(');

    const lbDispSrc = read('pages/commander/displays/leaderboard.js');
    expect(lbDispSrc).toContain('lastGoodSectionsRef');

    const combinedSrc = read('pages/commander/displays/combined.js');
    expect(combinedSrc).toContain('usePublicWaitlistAccess');
    expect(combinedSrc).not.toContain('/hub/commander/check-in/');

    const lbBuilderSrc = read('pages/commander/leaderboard-builder.js');
    expect(lbBuilderSrc).toContain('entriesReqRef');
    expect(lbBuilderSrc).toContain('await fetchEntries(boardId)');
  });

  it('tvRealtime.js awaits tempChannel.send() completion before calling supabase.removeChannel()', async () => {
    const events = [];
    let resolveSend;
    const sendPromise = new Promise((r) => { resolveSend = r; });

    rtState.channelFn = () => ({
      send: vi.fn(() => {
        events.push('send_called');
        return sendPromise.then(() => { events.push('send_resolved'); });
      }),
      subscribe: (cb) => { cb('SUBSCRIBED'); },
    });
    rtState.removeChannelFn = vi.fn(() => {
      events.push('remove_called');
    });

    const ok = broadcastTvSignal('12', 'config', { device_id: 'tv-1' });
    expect(ok).toBe(true);
    await Promise.resolve();
    expect(events).toEqual(['send_called']);
    expect(rtState.removeChannelFn).not.toHaveBeenCalled();

    resolveSend();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['send_called', 'send_resolved', 'remove_called']);
    expect(rtState.removeChannelFn).toHaveBeenCalledTimes(1);
  });
});
