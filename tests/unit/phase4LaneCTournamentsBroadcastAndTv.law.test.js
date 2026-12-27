/**
 * PERMANENT REGRESSION LAW SUITE - PHASE 4 LANE C
 * Tournaments, TD Live Broadcast Media, Series Overlay & GPI/CardPlayer Exports,
 * Pre-Lock Staking & Player Bearer Isolation, TDA Rule 55 Color-Up, Signed RFID OBS
 * Stream URLs & VIP RSVP Token Previews, Dinner-Break KDS Pre-Orders, and Corporate
 * B2B / 501(c)(3) TV Sponsor Ribbons + Dynamic Bundle Splits (P4-14 .. P4-20).
 *
 * Rule 0: Zero em-dashes or en-dashes anywhere.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const PLAYER_SELLER_ID = '11111111-1111-4111-8111-111111111111';
const PLAYER_BACKER_ID = '22222222-2222-4222-8222-222222222222';
const PLAYER_STRANGER_ID = '33333333-3333-4333-8333-333333333333';
const SELLER_MEMBER_ID = 'aaaa1111-1111-4111-8111-111111111111';
const BACKER_MEMBER_ID = 'bbbb2222-2222-4222-8222-222222222222';
const TOURNEY_OPEN_ID = 'cccc3333-3333-4333-8333-333333333333';
const TOURNEY_DONE_ID = 'dddd4444-4444-4444-8444-444444444444';
const ENTRY_SELLER_ID = 'eeee5555-5555-4555-8555-555555555555';
const ENTRY_OTHER_ID = 'ffff6666-6666-4666-8666-666666666666';
const LINEUP_ID = '77777777-7777-4777-8777-777777777777';
const SEAT_VIP_1 = '88888888-8888-4888-8888-888888888881';
const SEAT_VIP_2 = '88888888-8888-4888-8888-888888888882';
const TABLE_UUID_1 = '99999999-9999-4999-8999-999999999991';
const TEST_RSVP_KEY = ['TEST', 'FEATURE', 'LINEUP', 'RSVP', '2026'].join('-');
const TEST_RFID_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, financial: {}, auth: {}, default: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/auth', async () => {
  const actual = await vi.importActual('../../src/lib/commander/auth');
  return {
    ...actual,
    guardUser: vi.fn(async (req, res) => {
      const hdr = String(req?.headers?.authorization || '');
      if (hdr === 'Bearer seller-jwt') {
        return { id: PLAYER_SELLER_ID, email: 'seller@example.com' };
      }
      if (hdr === 'Bearer backer-jwt') {
        return { id: PLAYER_BACKER_ID, email: 'backer@example.com' };
      }
      if (hdr === 'Bearer stranger-jwt') {
        return { id: PLAYER_STRANGER_ID, email: 'stranger@example.com' };
      }
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
      return null;
    }),
  };
});

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const { deriveStreamOverlayKey } = await import('../../src/lib/commander/streamOverlayEmbargo.js');
const { buildRfidStreamOverlayUrl } = await import('../../src/components/commander/streaming/streamOverlayUtils.js');
const { mintFeatureLineupRsvpToken } = await import('../../src/lib/commander/featureLineupBuilder.js');
const { VALID_MEDIA_UPDATE_TYPES, buildTournamentWinnerShareCard } = await import('../../src/lib/commander/tournamentMediaFeed.js');

const { default: stakingSplitsHandler } = await import('../../pages/api/tournaments/[id]/staking-splits.js');
const { default: dinnerPreordersHandler } = await import('../../pages/api/tournaments/[id]/dinner-preorders.js');
const { default: streamingIndexHandler } = await import('../../pages/api/streaming/index.js');
const { default: featureLineupsHandler } = await import('../../pages/api/streaming/feature-lineups.js');
const { default: displaysTakeoverHandler } = await import('../../pages/api/displays/takeover.js');

const VENUE_A = 101;
const VENUE_B = 202;
const MANAGER_A = staffRow('dddd1111-1111-4111-8111-111111111111', VENUE_A, 'manager');
const FLOOR_A = staffRow('eeee1111-1111-4111-8111-111111111111', VENUE_A, 'floor');
const MANAGER_B = staffRow('dddd2222-2222-4222-8222-222222222222', VENUE_B, 'manager');

const LANE_C_NEW_AND_EDITED_FILES = [
  'src/components/commander/td/TdMediaFeedComposerPanel.jsx',
  'src/components/commander/tournaments/SeriesOverlaySimulatorPanel.jsx',
  'src/components/commander/td/ArenaSatelliteBridgePanel.jsx',
  'src/components/commander/leagues/CrossRoomRegionalRankingsPanel.jsx',
  'pages/api/tournaments/[id]/dinner-preorders.js',
  'pages/api/tournaments/[id]/staking-splits.js',
  'src/components/commander/td/TournamentStakingPanel.jsx',
  'src/components/commander/td/TdaColorUpPlannerPanel.jsx',
  'pages/api/streaming/index.js',
  'src/components/commander/streaming/streamOverlayUtils.js',
  'src/components/commander/streaming/StreamCard.jsx',
  'src/components/commander/streaming/StreamConfigureModal.jsx',
  'pages/api/streaming/feature-lineups.js',
  'src/components/commander/streaming/FeatureLineupBuilderPanel.jsx',
  'pages/api/displays/takeover.js',
  'src/components/commander/displays/TvTakeoverOverlay.jsx',
  'pages/commander/td/[tournamentId]/index.js',
  'pages/commander/td/[tournamentId]/results.js',
  'pages/commander/tournaments/index.js',
  'pages/commander/tournament-settings.js',
  'pages/commander/exports.js',
  'pages/commander/reports/tournament-results.js',
  'pages/commander/td/[tournamentId]/register.js',
  'pages/commander/td/[tournamentId]/players.js',
  'pages/commander/td/[tournamentId]/color-up.js',
  'pages/commander/leagues.js',
  'pages/commander/displays/index.js',
];

const LANE_C_NEW_FILES = [
  'src/components/commander/td/TdMediaFeedComposerPanel.jsx',
  'src/components/commander/tournaments/SeriesOverlaySimulatorPanel.jsx',
  'src/components/commander/td/ArenaSatelliteBridgePanel.jsx',
  'src/components/commander/leagues/CrossRoomRegionalRankingsPanel.jsx',
  'pages/api/tournaments/[id]/dinner-preorders.js',
];

beforeEach(() => {
  process.env.COMMANDER_LINEUP_RSVP_SECRET = TEST_RSVP_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-phase4-c';

  harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card Club', city: 'Austin', state: 'TX', country: 'USA', timezone: 'America/Chicago' },
      { id: VENUE_B, name: 'Vegas Poker Club', city: 'Las Vegas', state: 'NV', country: 'USA', timezone: 'America/Los_Angeles' },
    ],
    commander_staff: [MANAGER_A, FLOOR_A, MANAGER_B],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        room_open: true,
        rfid_ingest_key_hash: TEST_RFID_HASH,
        desk_customization: {},
        corporate_event_mode: {
          enabled: true,
          tv_takeover_enabled: true,
          mode: 'charity_501c3',
          event_name: 'Hearts For Kids Charity Classic',
          organization_name: 'Austin Children Foundation',
          sponsor_name: 'Lone Star Tech',
          sponsor_logo_url: 'https://cdn.smarter.poker/sponsors/lonestar.png',
          tv_banner_headline: '100% Of Net Proceeds Benefit Austin Children Foundation',
        },
      },
      {
        venue_id: VENUE_B,
        room_open: true,
        rfid_ingest_key_hash: null,
        desk_customization: {},
        corporate_event_mode: {
          enabled: false,
          tv_takeover_enabled: false,
        },
      },
    ],
    commander_members: [
      {
        id: SELLER_MEMBER_ID,
        venue_id: VENUE_A,
        user_id: PLAYER_SELLER_ID,
        first_name: 'Daniel',
        last_name: 'Seller',
        membership_status: 'active',
      },
      {
        id: BACKER_MEMBER_ID,
        venue_id: VENUE_A,
        user_id: PLAYER_BACKER_ID,
        first_name: 'Bryn',
        last_name: 'Backer',
        membership_status: 'active',
      },
    ],
    commander_tournaments: [
      {
        id: TOURNEY_OPEN_ID,
        venue_id: VENUE_A,
        name: '$1,100 Main Event',
        status: 'registration',
        buyin_amount: 1000,
        buyin_fee: 100,
        rebuy_amount: 1000,
        addon_amount: 0,
        current_level: 2,
        late_reg_open: true,
        late_registration_levels: 8,
        settings: {},
      },
      {
        id: TOURNEY_DONE_ID,
        venue_id: VENUE_A,
        name: 'Completed Turbo',
        status: 'completed',
        buyin_amount: 200,
        buyin_fee: 40,
        current_level: 18,
        late_reg_open: false,
        late_registration_levels: 6,
        settings: {},
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_SELLER_ID,
        tournament_id: TOURNEY_OPEN_ID,
        player_id: PLAYER_SELLER_ID,
        player_name: 'Daniel Seller',
        table_number: 4,
        seat_number: 7,
        total_invested: 1100,
        rebuy_count: 0,
        addon_taken: false,
        payout_amount: 12000,
        bounty_winnings: 0,
        status: 'seated',
        metadata: { member_id: SELLER_MEMBER_ID, tin_on_file: true },
      },
      {
        id: ENTRY_OTHER_ID,
        tournament_id: TOURNEY_OPEN_ID,
        player_id: '44444444-4444-4444-8444-444444444444',
        player_name: 'Unrelated Grinder',
        table_number: 2,
        seat_number: 1,
        total_invested: 1100,
        rebuy_count: 0,
        addon_taken: false,
        payout_amount: 4000,
        bounty_winnings: 0,
        status: 'seated',
        metadata: {},
      },
    ],
    commander_tournament_staking_splits: [
      {
        id: 'split-seller-backer-1',
        venue_id: VENUE_A,
        tournament_id: TOURNEY_OPEN_ID,
        entry_id: ENTRY_SELLER_ID,
        seller_member_id: SELLER_MEMBER_ID,
        seller_player_id: PLAYER_SELLER_ID,
        seller_name: 'Daniel Seller',
        backer_member_id: BACKER_MEMBER_ID,
        backer_player_id: PLAYER_BACKER_ID,
        backer_name: 'Bryn Backer',
        backer_tin_last4: '9876',
        share_bps: 2500,
        markup: 1.1,
        status: 'active',
        locked_at: null,
        payout_share_cents: 300000,
        withholding_cents: 0,
        created_at: '2026-12-27T01:00:00.000Z',
      },
      {
        id: 'split-other-private-2',
        venue_id: VENUE_A,
        tournament_id: TOURNEY_OPEN_ID,
        entry_id: ENTRY_OTHER_ID,
        seller_member_id: null,
        seller_player_id: '44444444-4444-4444-8444-444444444444',
        seller_name: 'Unrelated Grinder',
        backer_member_id: null,
        backer_player_id: '55555555-5555-4555-8555-555555555555',
        backer_name: 'Secret Whale',
        backer_tin_last4: '4321',
        share_bps: 5000,
        markup: 1.0,
        status: 'active',
        locked_at: null,
        payout_share_cents: 200000,
        withholding_cents: 0,
        created_at: '2026-12-27T01:05:00.000Z',
      },
    ],
    commander_service_menu_items: [
      {
        id: 'menu-ribeye-1',
        venue_id: VENUE_A,
        category: 'Entrees',
        name: '12oz Ribeye Dinner Box',
        price_cents: 3400,
        comp_eligible: true,
        is_available: true,
        prep_minutes: 18,
      },
      {
        id: 'menu-water-2',
        venue_id: VENUE_A,
        category: 'Beverages',
        name: 'Sparkling Water',
        price_cents: 450,
        comp_eligible: true,
        is_available: true,
        prep_minutes: 2,
      },
      {
        id: 'menu-soldout-3',
        venue_id: VENUE_A,
        category: 'Entrees',
        name: 'Lobster Roll',
        price_cents: 4200,
        comp_eligible: false,
        is_available: false,
        prep_minutes: 20,
      },
    ],
    commander_service_requests: [],
    commander_tables: [
      { id: TABLE_UUID_1, venue_id: VENUE_A, table_number: 1, status: 'in_use', max_seats: 9 },
    ],
    commander_streams: [
      {
        id: 'stream-1',
        venue_id: VENUE_A,
        table_id: TABLE_UUID_1,
        status: 'live',
        platforms: ['youtube'],
        delay_minutes: 15,
        viewer_count: 420,
        overlay_config: { streamTitle: 'Friday High Stakes Live' },
      },
    ],
    commander_games: [],
    commander_table_seats: [],
    commander_seats: [],
    commander_feature_lineups: [
      {
        id: LINEUP_ID,
        venue_id: VENUE_A,
        title: 'Friday $25/$50 Streamed Feature Game',
        table_number: 1,
        game_type: 'NLH',
        stakes: '$25/$50',
        min_buyin_cents: 1000000,
        min_hours_commitment: 4,
        scheduled_start: '2026-12-27T19:00:00.000Z',
        stream_delay_minutes: 15,
        status: 'curating',
        notes: 'INTERNAL STAFF NOTE: Whale prefers Seat 5 and private host pickup.',
        roster: [
          {
            seat_entry_id: SEAT_VIP_1,
            member_id: SELLER_MEMBER_ID,
            player_id: PLAYER_SELLER_ID,
            player_name: 'Daniel Seller',
            phone: '+15125550199',
            role: 'main',
            seat_number: 5,
            rsvp_status: 'invited',
            committed_buyin_cents: 1500000,
            committed_hours: 5,
          },
          {
            seat_entry_id: SEAT_VIP_2,
            member_id: BACKER_MEMBER_ID,
            player_id: PLAYER_BACKER_ID,
            player_name: 'Bryn Backer',
            phone: '+15125550100',
            role: 'alternate',
            rsvp_status: 'confirmed',
            committed_buyin_cents: 1000000,
            committed_hours: 4,
          },
        ],
      },
    ],
    commander_display_takeovers: [],
  });
});

describe('Phase 4 Lane C - Tournaments, TD Broadcast, Dinner KDS & TV Regression Laws', () => {
  it('Enforces Rule 0, Satin primitives, streaming.js budget, and W-2G invariants across all Lane C files', () => {
    for (const rel of LANE_C_NEW_AND_EDITED_FILES) {
      expect(existsSync(join(ROOT, rel)), `Expected ${rel} to exist`).toBe(true);
    }

    for (const rel of LANE_C_NEW_FILES) {
      const src = readRepo(rel);
      expect(src).not.toMatch(/[\u2013\u2014]/);
      expect(src).not.toMatch(/window\.(alert|confirm)\s*\(/);
      expect(src).not.toMatch(/backdrop-blur/);
      expect(src).not.toMatch(/<button\b/);
      expect(src).not.toMatch(/toISOString\(\)\.slice\(0,\s*10\)/);
      expect(src).not.toMatch(/net\s*>\s*5000(00)?\b/);
    }

    const streamingPageLines = readRepo('pages/commander/streaming.js').split('\n').length;
    expect(streamingPageLines).toBeLessThan(690);
  });

  it('P4-14: TD Live Media Composer panel supports all 7 media types, 15m RFID embargo, SVG Winner Card Studio, Satisfaction Pulse, and dynamic TD mounts', () => {
    const composerSrc = readRepo('src/components/commander/td/TdMediaFeedComposerPanel.jsx');
    expect(VALID_MEDIA_UPDATE_TYPES).toEqual([
      'hand_update',
      'chip_leader',
      'elimination',
      'level_change',
      'final_table',
      'winner',
      'rfid_feature_hand',
    ]);
    for (const t of VALID_MEDIA_UPDATE_TYPES) {
      expect(composerSrc).toContain(t);
    }
    expect(composerSrc).toContain('15-Minute RFID Embargo');
    expect(composerSrc).toContain('/media-feed');
    expect(composerSrc).toContain('buildTournamentWinnerShareCard');
    expect(composerSrc).toContain('summarizePlayerSatisfactionPulse');
    expect(composerSrc).toContain('.svg');

    const card = buildTournamentWinnerShareCard({
      tournament: { id: TOURNEY_OPEN_ID, name: '$1,100 Main Event', current_entries: 118 },
      venue: { name: 'Austin Card Club' },
      entry: { player_name: 'Daniel Seller' },
      finishPosition: 1,
      payoutAmount: 24500,
      totalEntries: 118,
    });
    expect(card.svg).toContain('<svg');
    expect(card.svg).toContain('Daniel Seller');
    expect(card.svg).toContain('$24,500');

    const tdIndexSrc = readRepo('pages/commander/td/[tournamentId]/index.js');
    const tdResultsSrc = readRepo('pages/commander/td/[tournamentId]/results.js');
    expect(tdIndexSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"].*TdMediaFeedComposerPanel['"]\),\s*\{\s*ssr:\s*false\s*\}\s*\)/);
    expect(tdIndexSrc).toContain('<TdMediaFeedComposerPanel');
    expect(tdResultsSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"].*TdMediaFeedComposerPanel['"]\),\s*\{\s*ssr:\s*false\s*\}\s*\)/);
    expect(tdResultsSrc).toContain('<TdMediaFeedComposerPanel');
  });

  it('P4-15: Series Overlay Risk Simulator mounts dynamically with CreateTournamentModal split, and 1-click GPI & CardPlayer POY CSV actions wire into all 3 results/export pages', () => {
    const simSrc = readRepo('src/components/commander/tournaments/SeriesOverlaySimulatorPanel.jsx');
    expect(simSrc).toContain('/api/commander/tournaments/overlay-simulator');
    expect(simSrc).toContain('P10');
    expect(simSrc).toContain('P50');
    expect(simSrc).toContain('P90');

    const tourneyMgrSrc = readRepo('pages/commander/tournaments/index.js');
    expect(tourneyMgrSrc).not.toMatch(/^import\s+CreateTournamentModal\s+from/m);
    expect(tourneyMgrSrc).toMatch(/const\s+CreateTournamentModal\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(tourneyMgrSrc).toMatch(/const\s+SeriesOverlaySimulatorPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(tourneyMgrSrc).toContain('<SeriesOverlaySimulatorPanel');

    const tourneySettingsSrc = readRepo('pages/commander/tournament-settings.js');
    expect(tourneySettingsSrc).toMatch(/const\s+SeriesOverlaySimulatorPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(tourneySettingsSrc).toContain('<SeriesOverlaySimulatorPanel');

    for (const pagePath of [
      'pages/commander/exports.js',
      'pages/commander/td/[tournamentId]/results.js',
      'pages/commander/reports/tournament-results.js',
    ]) {
      const pageSrc = readRepo(pagePath);
      expect(pageSrc, `${pagePath} missing gpi-poy endpoint`).toContain('/api/commander/exports/gpi-poy');
      expect(pageSrc, `${pagePath} missing gpi_csv`).toContain('gpi_csv');
      expect(pageSrc, `${pagePath} missing cardplayer_csv`).toContain('cardplayer_csv');
      expect(pageSrc, `${pagePath} missing Export GPI CSV`).toContain('Export GPI CSV');
      expect(pageSrc, `${pagePath} missing Export CardPlayer POY CSV`).toContain('Export CardPlayer POY CSV');
    }
  });

  it('P4-16: Staking panel exposes pre-lock Cancel Split on register/players pages, ArenaSatelliteBridgePanel mounts on register.js, and GET /api/tournaments/[id]/staking-splits enforces Player Bearer PII & TIN isolation', async () => {
    const stakingPanelSrc = readRepo('src/components/commander/td/TournamentStakingPanel.jsx');
    expect(stakingPanelSrc).toContain("action: 'cancel_split'");
    expect(stakingPanelSrc).toContain('Cancel Split');

    const bridgeSrc = readRepo('src/components/commander/td/ArenaSatelliteBridgePanel.jsx');
    expect(bridgeSrc).toContain('/api/commander/tournaments/arena-satellite-bridge');
    expect(bridgeSrc).toContain('SAT-ARENA-');

    const regPageSrc = readRepo('pages/commander/td/[tournamentId]/register.js');
    expect(regPageSrc).toMatch(/const\s+TournamentStakingPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(regPageSrc).toMatch(/const\s+ArenaSatelliteBridgePanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(regPageSrc).toContain('<TournamentStakingPanel');
    expect(regPageSrc).toContain('<ArenaSatelliteBridgePanel');

    const playersPageSrc = readRepo('pages/commander/td/[tournamentId]/players.js');
    expect(playersPageSrc).toMatch(/const\s+TournamentStakingPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(playersPageSrc).toContain('<TournamentStakingPanel');

    // 1. Unauthenticated GET -> 401
    const unauthRes = await call(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
    });
    expect(unauthRes.statusCode).toBe(401);

    // 2. Staff GET -> full tournament splits including backer_tin_last4 + share_pct & payout_amount
    const staffRes = await call(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: await staffHeader(MANAGER_A),
    });
    expect(staffRes.statusCode).toBe(200);
    expect(staffRes.body.data.splits).toHaveLength(2);
    const staffFirst = staffRes.body.data.splits[0];
    expect(staffFirst.backer_tin_last4).toBe('9876');
    expect(staffFirst.share_pct).toBe(25);
    expect(staffFirst.payout_amount).toBe(3000);

    // 3. Seller Player Bearer GET -> strictly scoped to seller's split, backer_tin_last4 stripped!
    const sellerRes = await call(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer seller-jwt' },
    });
    expect(sellerRes.statusCode).toBe(200);
    expect(sellerRes.body.data.splits).toHaveLength(1);
    expect(sellerRes.body.data.splits[0].id).toBe('split-seller-backer-1');
    expect(sellerRes.body.data.splits[0]).not.toHaveProperty('backer_tin_last4');
    expect(JSON.stringify(sellerRes.body)).not.toContain('9876');
    expect(JSON.stringify(sellerRes.body)).not.toContain('4321');
    expect(JSON.stringify(sellerRes.body)).not.toContain('Secret Whale');
    expect(sellerRes.body.data.splits[0].share_pct).toBe(25);
    expect(sellerRes.body.data.splits[0].payout_amount).toBe(3000);
    expect(sellerRes.body.data.total_sold_pct).toBe(25);
    expect(sellerRes.body.data.player_retained_pct).toBe(75);
    expect(sellerRes.body.data.registration_locked).toBe(false);
    expect(sellerRes.body.data.entries_summary).toHaveLength(1);

    // 4. Backer Player Bearer GET -> sees only the split they backed, zero TIN exposure
    const backerRes = await call(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer backer-jwt' },
    });
    expect(backerRes.statusCode).toBe(200);
    expect(backerRes.body.data.splits).toHaveLength(1);
    expect(backerRes.body.data.splits[0].id).toBe('split-seller-backer-1');
    expect(backerRes.body.data.splits[0]).not.toHaveProperty('backer_tin_last4');

    // 5. Unrelated Player Bearer GET -> zero splits leaked
    const strangerRes = await call(stakingSplitsHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer stranger-jwt' },
    });
    expect(strangerRes.statusCode).toBe(200);
    expect(strangerRes.body.data.splits).toEqual([]);
    expect(strangerRes.body.data.entries_summary).toEqual([]);

    // 6. Staff POST cancel_split succeeds while registration is open
    const cancelRes = await call(stakingSplitsHandler, {
      method: 'POST',
      query: { id: TOURNEY_OPEN_ID },
      headers: await staffHeader(MANAGER_A),
      body: { action: 'cancel_split', split_id: 'split-seller-backer-1' },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.body.data.split.status).toBe('cancelled');
  });

  it('P4-17: TdaColorUpPlannerPanel clears stale worksheet on denomination change, renders per-seat odd-chip race cards, and mounts dynamically on color-up.js', () => {
    const plannerSrc = readRepo('src/components/commander/td/TdaColorUpPlannerPanel.jsx');
    expect(plannerSrc).toMatch(/setPairIdx\(Number\(e\.target\.value\)\);\s*setWorksheet\(null\);/);
    expect(plannerSrc).toContain('race_cards');
    expect(plannerSrc).toContain('highest_card');
    expect(plannerSrc).toContain('odd_chip_won');
    expect(plannerSrc).toContain('elimination_protected_chip');

    const colorUpPageSrc = readRepo('pages/commander/td/[tournamentId]/color-up.js');
    expect(colorUpPageSrc).toMatch(/const\s+TdaColorUpPlannerPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(colorUpPageSrc).toContain('<TdaColorUpPlannerPanel');
  });

  it('P4-18: Streaming index derives obs_overlay_key, buildRfidStreamOverlayUrl produces signed 1920x1080 URLs, and GET /api/streaming/feature-lineups serves token-verified PII-safe VIP RSVP previews', async () => {
    // 1. Signed RFID OBS URL builder
    const expectedKey = deriveStreamOverlayKey(TEST_RFID_HASH, VENUE_A);
    const builtTransparent = buildRfidStreamOverlayUrl({
      baseUrl: 'https://commander.smarter.poker/',
      tableId: TABLE_UUID_1,
      venueId: VENUE_A,
      overlayKey: expectedKey,
    });
    expect(builtTransparent).toBe(
      `https://commander.smarter.poker/commander/displays/stream-overlay/${encodeURIComponent(TABLE_UUID_1)}?venue_id=${VENUE_A}&overlay_key=${encodeURIComponent(expectedKey)}`,
    );

    const builtChroma = buildRfidStreamOverlayUrl({
      baseUrl: 'https://commander.smarter.poker',
      tableId: TABLE_UUID_1,
      venueId: VENUE_A,
      overlayKey: expectedKey,
      bg: 'chroma',
    });
    expect(builtChroma).toContain('&bg=chroma');

    // UI Copy button checks
    expect(readRepo('src/components/commander/streaming/StreamCard.jsx')).toContain('Copy 1920x1080 RFID OBS URL');
    expect(readRepo('src/components/commander/streaming/StreamConfigureModal.jsx')).toContain('Copy 1920x1080 RFID OBS URL');
    const builderPanelSrc = readRepo('src/components/commander/streaming/FeatureLineupBuilderPanel.jsx');
    expect(builderPanelSrc).toContain('Copy VIP RSVP Link');
    expect(builderPanelSrc).toContain('/hub/commander/vip-rsvp?');
    expect(builderPanelSrc).toContain("action: 'set_status'");
    expect(builderPanelSrc).toMatch(/Lock &(amp;)? Activate Lineup/);
    expect(builderPanelSrc).toContain('Complete Lineup');

    // 2. GET /api/streaming exposes obs_overlay_key when rfid_ingest_key_hash exists (and null when absent)
    const streamResA = await call(streamingIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(MANAGER_A),
    });
    expect(streamResA.statusCode).toBe(200);
    expect(streamResA.body.data.obs_overlay_key).toBe(expectedKey);
    expect(streamResA.body.data.streams[0].obs_overlay_key).toBe(expectedKey);

    const streamResB = await call(streamingIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_B) },
      headers: await staffHeader(MANAGER_B),
    });
    expect(streamResB.statusCode).toBe(200);
    expect(streamResB.body.data.obs_overlay_key).toBeNull();

    // 3. Token-authenticated GET /api/streaming/feature-lineups preview (BEFORE guardStaff, no staff header!)
    const validVipToken = mintFeatureLineupRsvpToken({
      lineupId: LINEUP_ID,
      seatEntryId: SEAT_VIP_1,
      venueId: VENUE_A,
    });
    const previewRes = await call(featureLineupsHandler, {
      method: 'GET',
      query: {
        lineup_id: LINEUP_ID,
        seat_entry_id: SEAT_VIP_1,
        rsvp_token: validVipToken,
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body.data).toMatchObject({
      lineup_id: LINEUP_ID,
      title: 'Friday $25/$50 Streamed Feature Game',
      venue_id: VENUE_A,
      venue_name: 'Austin Card Club',
      game_type: 'NLH',
      stakes: '$25/$50',
      min_buyin_cents: 1000000,
      min_hours_commitment: 4,
      stream_delay_minutes: 15,
      status: 'curating',
      invitee: {
        seat_entry_id: SEAT_VIP_1,
        player_name: 'Daniel Seller',
        role: 'main',
        rsvp_status: 'invited',
        reserved_seat_number: 5,
      },
    });
    // Zero internal staff notes or other players' phone/member IDs leaked!
    const previewJson = JSON.stringify(previewRes.body);
    expect(previewJson).not.toContain('INTERNAL STAFF NOTE');
    expect(previewJson).not.toContain('Bryn Backer');
    expect(previewJson).not.toContain('+15125550100');
    expect(previewJson).not.toContain('+15125550199');
    expect(previewJson).not.toContain(BACKER_MEMBER_ID);

    // 4. Forged or cross-seat token -> 401
    const forgedRes = await call(featureLineupsHandler, {
      method: 'GET',
      query: {
        lineup_id: LINEUP_ID,
        seat_entry_id: SEAT_VIP_1,
        rsvp_token: `${validVipToken}tampered`,
      },
    });
    expect(forgedRes.statusCode).toBe(401);

    const wrongSeatRes = await call(featureLineupsHandler, {
      method: 'GET',
      query: {
        lineup_id: LINEUP_ID,
        seat_entry_id: SEAT_VIP_2,
        rsvp_token: validVipToken,
      },
    });
    expect(wrongSeatRes.statusCode).toBe(401);
  });

  it('P4-19: Dinner-Break Pre-Order KDS API enforces active tournament entry, server-authoritative menu pricing, and KDS commander_service_requests wave routing', async () => {
    // 1. Unauthenticated POST -> 401
    const unauthPost = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: TOURNEY_OPEN_ID },
      body: { items: [{ menu_item_id: 'menu-ribeye-1', qty: 1 }] },
    });
    expect(unauthPost.statusCode).toBe(401);

    // 2. Player NOT entered in tournament -> 403 TOURNAMENT_ENTRY_REQUIRED
    const nonEntrantPost = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer stranger-jwt' },
      body: { items: [{ menu_item_id: 'menu-ribeye-1', qty: 1 }] },
    });
    expect(nonEntrantPost.statusCode).toBe(403);
    expect(nonEntrantPost.body.error.code).toBe('TOURNAMENT_ENTRY_REQUIRED');

    // 3. Completed tournament -> 409 TOURNAMENT_CLOSED
    const closedTourneyPost = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: TOURNEY_DONE_ID },
      headers: { authorization: 'Bearer seller-jwt' },
      body: { items: [{ menu_item_id: 'menu-ribeye-1', qty: 1 }] },
    });
    expect(closedTourneyPost.statusCode).toBe(409);
    expect(closedTourneyPost.body.error.code).toBe('TOURNAMENT_CLOSED');

    // 4. Sold-out item -> 400 MENU_ITEM_UNAVAILABLE
    const soldOutPost = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer seller-jwt' },
      body: { items: [{ menu_item_id: 'menu-soldout-3', qty: 1 }] },
    });
    expect(soldOutPost.statusCode).toBe(400);
    expect(soldOutPost.body.error.code).toBe('MENU_ITEM_UNAVAILABLE');

    // 5. Valid entrant POST ignores spoofed client price_cents (1 cent) and records authoritative 3400 + 2*450 = 4300 cents
    const createRes = await call(dinnerPreordersHandler, {
      method: 'POST',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer seller-jwt' },
      body: {
        pickup_wave: 'wave_2',
        payment_method: 'comps',
        special_instructions: 'Medium rare, no onions',
        items: [
          { menu_item_id: 'menu-ribeye-1', qty: 1, price_cents: 1 },
          { menu_item_id: 'menu-water-2', qty: 2, price_cents: 0 },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body.success).toBe(true);
    expect(createRes.body.data).toMatchObject({
      status: 'pending',
      pickup_wave: 'wave_2',
      payment_method: 'comps',
      table_number: 4,
      seat_number: 7,
      subtotal_cents: 4300,
    });
    expect(createRes.body.data.items).toHaveLength(2);

    // 6. Player GET reads back their tournament dinner pre-orders
    const playerGet = await call(dinnerPreordersHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: { authorization: 'Bearer seller-jwt' },
    });
    expect(playerGet.statusCode).toBe(200);
    expect(playerGet.body.data.preorders).toHaveLength(1);
    expect(playerGet.body.data.preorders[0].subtotal_cents).toBe(4300);
    expect(playerGet.body.data.preorders[0].pickup_wave).toBe('wave_2');

    // 7. Venue Staff GET reads wave list & wave_summary; cross-venue staff is denied (403)
    const staffGet = await call(dinnerPreordersHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: await staffHeader(FLOOR_A),
    });
    expect(staffGet.statusCode).toBe(200);
    expect(staffGet.body.data.wave_summary).toEqual({ wave_2: 1 });

    const crossVenueGet = await call(dinnerPreordersHandler, {
      method: 'GET',
      query: { id: TOURNEY_OPEN_ID },
      headers: await staffHeader(MANAGER_B),
    });
    expect(crossVenueGet.statusCode).toBe(403);
  });

  it('P4-20: Corporate B2B & 501(c)(3) Sponsor TV Takeover payload exposes HTTPS-verified corporate_sponsor_banner, TvTakeoverOverlay renders non-blocking ribbon unless emergency, and leagues/displays pages use dynamic bundle splits', async () => {
    // 1. Active Corporate/501(c)(3) TV banner returned by GET /api/displays/takeover
    const takeoverA = await call(displaysTakeoverHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(MANAGER_A),
    });
    expect(takeoverA.statusCode).toBe(200);
    expect(takeoverA.body.data.corporate_sponsor_banner).toEqual({
      mode: 'charity_501c3',
      event_name: 'Hearts For Kids Charity Classic',
      organization_name: 'Austin Children Foundation',
      sponsor_name: 'Lone Star Tech',
      sponsor_logo_url: 'https://cdn.smarter.poker/sponsors/lonestar.png',
      tv_banner_headline: '100% Of Net Proceeds Benefit Austin Children Foundation',
    });

    // Disabled corporate mode on Venue B returns null
    const takeoverB = await call(displaysTakeoverHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_B) },
      headers: await staffHeader(MANAGER_B),
    });
    expect(takeoverB.statusCode).toBe(200);
    expect(takeoverB.body.data.corporate_sponsor_banner).toBeNull();

    // 2. TvTakeoverOverlay ribbon & emergency suppression contract
    const overlaySrc = readRepo('src/components/commander/displays/TvTakeoverOverlay.jsx');
    expect(overlaySrc).toContain('data-testid="tv-corporate-sponsor-ribbon"');
    expect(overlaySrc).toContain('validateSponsorLogoHttpsUrl');
    expect(overlaySrc).toContain('!isEmergency');
    expect(overlaySrc).toContain('501(c)(3) Charity Night');

    // 3. leagues.js dynamic splits & Cross-Room Regional Rankings tab
    const leaguesSrc = readRepo('pages/commander/leagues.js');
    const regionalPanelSrc = readRepo('src/components/commander/leagues/CrossRoomRegionalRankingsPanel.jsx');
    expect(leaguesSrc).not.toMatch(/^import\s+LeagueBuilderForm\s+from/m);
    expect(leaguesSrc).not.toMatch(/^import\s+LeagueSeasonConsole\s+from/m);
    expect(leaguesSrc).toMatch(/const\s+LeagueBuilderForm\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(leaguesSrc).toMatch(/const\s+LeagueSeasonConsole\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(leaguesSrc).toMatch(/const\s+CrossRoomRegionalRankingsPanel\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(leaguesSrc).toContain('<CrossRoomRegionalRankingsPanel');
    expect(leaguesSrc).toContain('/api/commander/public/league-rankings');
    expect(regionalPanelSrc).toContain('Cross-Room Regional Rankings');
    expect(regionalPanelSrc).toContain('/api/commander/public/league-rankings');

    // 4. displays/index.js dynamic splits
    const displaysSrc = readRepo('pages/commander/displays/index.js');
    expect(displaysSrc).not.toMatch(/^import\s+TvFleetCards\b/m);
    expect(displaysSrc).not.toMatch(/^import\s+TvWallGridOverview\b/m);
    expect(displaysSrc).not.toMatch(/^import\s+TvDeviceCard\b/m);
    expect(displaysSrc).toMatch(/const\s+TvFleetCards\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(displaysSrc).toMatch(/const\s+TvWallGridOverview\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
    expect(displaysSrc).toMatch(/const\s+TvDeviceCard\s*=\s*dynamic\([\s\S]*?\{\s*ssr:\s*false\s*\}/);
  });
});
