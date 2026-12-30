/**
 * Phase 3 - Wave 3 & Wave 4 Yield, Multilingual, Monolith Splits, SQL Rollups, LAN Relay & SLO Permanent Law Suite
 *
 * Thoroughly verifies all 10 Wave 3 & Wave 4 deliverables:
 *   1. Item #6  - Empirical Waitlist Seat-Turnover & Confidence-Interval ETA Engine (`waitlistEtaEngine.js`, `/api/waitlist/eta`)
 *   2. Item #7  - Live Tournament Media Blog, PII Redaction, 15m RFID Embargo & Winner Social Cards (`tournamentMediaFeed.js`, `/api/tournaments/[id]/media-feed`, `public.js`)
 *   3. Item #17 - Dynamic Off-Peak Seat-Fee & Comp-Multiplier Yield Rules (`yieldPricingEngine.js`, `/api/venues/[id]/active-yield`)
 *   4. Item #18 - Turnkey Corporate B2B & 501(c)(3) Charity Poker Night Mode + IRS Pub. 1771 Quid-Pro-Quo Split (`corporateCharityMode.js`, `/api/venues/corporate-events`, `/commander/corporate-events`)
 *   5. Item #19 - Multilingual Patron Kiosk, Waiver & Two-Way Twilio SMS (`EN`/`ES`/`VI`/`ZH`/`KO`) (`kiosk.js`, `waiver-sign.js`, `twilio/inbound.js`)
 *   6. Item #27 - Tournament Series Overlay Risk Simulator (P10/P50/P90) & GPI / CardPlayer POY Export with RG/Tombstone Redaction (`seriesOverlayAndGpi.js`, `/api/tournaments/overlay-simulator`, `/api/exports/gpi-poy`)
 *   7. Item #8  - Heavy Monolith Decomposition via `next/dynamic(..., { ssr: false })` (`tablet/[tableNumber].js`, `table-tablets.js`, `displays/index.js`, `TabletOfflineQueueDrawer.jsx`)
 *   8. Item #9  - In-Database SQL Rollups (`commander_player_annual_tax_rollup`, `commander_venue_financial_period_rollup`) & Keyset Cursor Pagination (`keysetCursorPagination.js`, `tax-statement.js`, `inspector-packet.js`)
 *   9. Item #20 - Local LAN Contingency Edge Relay (`lanContingencyRelay.js`, `commander-lan-relay.mjs`, `/api/system/lan-relay-sync`)
 *  10. Item #21 - Endpoint Latency SLO Budgets (`p95 < 120 ms`) & Strictly Read-Only Production Canary (`sloTelemetryAndCanary.js`, `/api/system/canary-slo`, `SystemInfoDetails.jsx`)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const TEST_RELAY_KEY = ['TEST', 'LAN', 'RELAY', 'HMAC', '2026'].join('-');
const TEST_TWILIO_KEY = ['TEST', 'TWILIO', 'AUTH', '2026'].join('-');
const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const TEST_EXCLUDED_ID = '99999999-9999-4999-8999-999999999999';
const TEST_TOURNEY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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
      if (hdr === 'Bearer valid-player-session') {
        return { id: TEST_USER_ID, email: 'patron@example.com' };
      }
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return null;
    }),
  };
});

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR,
  SHRINKAGE_SAMPLE_THRESHOLD,
  computeSeatTurnoverEstimate,
  computeWaitlistEta,
} = await import('../../src/lib/commander/waitlistEtaEngine.js');

const {
  DEFAULT_RFID_EMBARGO_MINUTES,
  redactMediaPiiText,
  validateAndSanitizeMediaPostInput,
  filterAndSanitizePublicMediaUpdates,
  rankPublicChipLeaders,
  buildTournamentWinnerShareCard,
} = await import('../../src/lib/commander/tournamentMediaFeed.js');

const {
  sanitizeYieldPricingRules,
  evaluateActiveYieldRules,
  resolveEffectiveSeatRateAndComps,
} = await import('../../src/lib/commander/yieldPricingEngine.js');

const {
  IRS_QUID_PRO_QUO_DISCLOSURE_THRESHOLD_CENTS,
  validateSponsorLogoHttpsUrl,
  computeCharity501c3SplitReceipt,
  generateCorporateB2bInvoiceSummary,
  sanitizeCorporateEventConfig,
} = await import('../../src/lib/commander/corporateCharityMode.js');

const {
  PLAYER_LOCALE_OPTIONS,
  normalizePlayerLocale,
  tPlayer,
  formatLocalizedWaitlistSms,
} = await import('@smarter-poker/commander-shared/lib/commander/playerApiContracts');

const {
  simulateSeriesOverlayRisk,
  buildGpiAndCardPlayerExport,
} = await import('../../src/lib/commander/seriesOverlayAndGpi.js');

const {
  encodeKeysetCursor,
  decodeKeysetCursor,
  paginateWithKeysetCursor,
} = await import('../../src/lib/commander/keysetCursorPagination.js');

const {
  createLanRelayJournal,
  appendSignedLanEvent,
  exportSignedLanBatch,
  verifyAndOrderLanBatch,
} = await import('../../src/lib/commander/lanContingencyRelay.js');

const { createLanRelayHttpServer } = await import('../../scripts/ops/commander-lan-relay.mjs');

const {
  DEFAULT_COMMANDER_SLOS,
  calculateLatencyPercentiles,
  recordEndpointLatency,
  resetSloTelemetryForTest,
  evaluateCanarySloReport,
} = await import('../../src/lib/commander/sloTelemetryAndCanary.js');

const { default: waitlistEtaHandler } = await import('../../pages/api/waitlist/eta.js');
const { default: mediaFeedHandler } = await import('../../pages/api/tournaments/[id]/media-feed.js');
// Imported with the others at collection, never inside a test body: its cold
// transform took longer than the 5 s test timeout under load (Phase 6 P6-02).
const { default: entriesHandler } = await import('../../pages/api/tournaments/[id]/entries.js');
const { default: activeYieldHandler } = await import('../../pages/api/venues/[id]/active-yield.js');
const { default: corporateEventsHandler } = await import('../../pages/api/venues/corporate-events.js');
const { default: overlaySimulatorHandler } = await import('../../pages/api/tournaments/overlay-simulator.js');
const { default: gpiPoyHandler } = await import('../../pages/api/exports/gpi-poy.js');
const { default: taxStatementHandler } = await import('../../pages/api/player/tax-statement.js');
const { default: inspectorPacketHandler } = await import('../../pages/api/compliance/inspector-packet.js');
const { default: waiverSignHandler } = await import('../../pages/api/kiosk/waiver-sign.js');
const {
  default: twilioInboundHandler,
  parseInboundSmsCommand,
} = await import('../../pages/api/webhooks/twilio/inbound.js');
const { default: lanRelaySyncHandler } = await import('../../pages/api/system/lan-relay-sync.js');
const { default: canarySloHandler } = await import('../../pages/api/system/canary-slo.js');

const VENUE_A = 101;
const VENUE_B = 202;
const MANAGER_A = staffRow('dddd1111-1111-4111-8111-111111111111', VENUE_A, 'manager');
const FLOOR_A = staffRow('eeee1111-1111-4111-8111-111111111111', VENUE_A, 'floor');
const DEALER_A = staffRow('ffff1111-1111-4111-8111-111111111111', VENUE_A, 'dealer');
const MANAGER_B = staffRow('dddd2222-2222-4222-8222-222222222222', VENUE_B, 'manager');

beforeEach(() => {
  resetSloTelemetryForTest();
  process.env.COMMANDER_LAN_RELAY_SECRET = TEST_RELAY_KEY;
  process.env.TWILIO_AUTH_TOKEN = TEST_TWILIO_KEY;

  harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card Club', city: 'Austin', state: 'TX', country: 'USA', timezone: 'America/Chicago' },
      { id: VENUE_B, name: 'Vegas Poker Club', city: 'Las Vegas', state: 'NV', country: 'USA', timezone: 'America/Los_Angeles' },
    ],
    commander_staff: [MANAGER_A, FLOOR_A, DEALER_A, MANAGER_B],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        texas_compliance_mode: true,
        required_waiver_version: 'v2',
        default_player_locale: 'en',
        yield_pricing_rules: [],
        corporate_event_mode: {},
        club_code: 'AUSTIN',
      },
    ],
    commander_members: [
      {
        id: TEST_MEMBER_ID,
        venue_id: VENUE_A,
        user_id: TEST_USER_ID,
        first_name: 'Minh',
        last_name: 'Nguyen',
        phone: '+15125550199',
        membership_status: 'active',
        membership_active: true,
        payment_hold: false,
        preferred_locale: 'vi',
        signed_waiver_version: 'v1',
        notes: '',
      },
    ],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_A, table_number: 1, status: 'in_use', mode: 'cash' },
      { id: 'tbl-2', venue_id: VENUE_A, table_number: 2, status: 'available', mode: 'cash' },
      { id: 'tbl-3', venue_id: VENUE_A, table_number: 3, status: 'available', mode: 'cash' },
      { id: 'tbl-4', venue_id: VENUE_A, table_number: 4, status: 'available', mode: 'cash' },
    ],
    commander_games: [
      { id: 'game-1', venue_id: VENUE_A, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 9, max_players: 9 },
      { id: 'game-2', venue_id: VENUE_A, game_type: 'PLO', stakes: '2/5', status: 'running', current_players: 8, max_players: 8 },
    ],
    commander_waitlist: [
      {
        id: 'wl-1',
        venue_id: VENUE_A,
        player_id: TEST_USER_ID,
        player_name: 'Minh Nguyen',
        player_phone: '+15125550199',
        game_type: 'NLH',
        stakes: '1/3',
        position: 1,
        status: 'waiting',
        created_at: '2026-12-27T01:00:00.000Z',
      },
    ],
    commander_table_sessions: [],
    commander_tournaments: [
      {
        id: TEST_TOURNEY_ID,
        venue_id: VENUE_A,
        name: 'Lone Star Championship Main Event',
        status: 'running',
        buyin_amount: 500,
        buyin_fee: 65,
        guaranteed_pool: 100000,
        actual_prizepool: 120000,
        current_entries: 240,
        scheduled_start: '2026-12-26T18:00:00.000Z',
        settings: { stream_delay_minutes: 15 },
      },
    ],
    commander_tournament_entries: [
      {
        id: 'ent-1',
        tournament_id: TEST_TOURNEY_ID,
        player_id: TEST_USER_ID,
        player_name: 'Minh Nguyen',
        player_phone: '512-555-0199',
        table_number: 1,
        seat_number: 4,
        current_chips: 485000,
        finish_position: 1,
        payout_amount: 35000,
        total_invested: 565,
        status: 'active',
      },
      {
        id: 'ent-excl',
        tournament_id: TEST_TOURNEY_ID,
        player_id: TEST_EXCLUDED_ID,
        player_name: 'Excluded Grinder',
        table_number: 1,
        seat_number: 7,
        current_chips: 210000,
        finish_position: 2,
        payout_amount: 21000,
        status: 'active',
      },
      {
        id: 'ent-tomb',
        tournament_id: TEST_TOURNEY_ID,
        player_id: '77777777-7777-4777-8777-777777777777',
        player_name: 'Erased Patron',
        notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-20]',
        finish_position: 3,
        payout_amount: 14000,
        current_chips: 0,
        status: 'eliminated',
      },
    ],
    commander_tournament_media_updates: [],
    commander_self_exclusions: [
      {
        id: 'sexcl-1',
        venue_id: VENUE_A,
        player_id: TEST_EXCLUDED_ID,
        lifted_at: null,
        expires_at: null,
      },
    ],
    commander_lan_relay_batches: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_satellite_tickets: [],
    commander_audit_logs: [],
    commander_game_types: [],
  });
});

describe('Rule 0 & Hardening Hygiene Across All Wave 3 & Wave 4 Files', () => {
  const NEW_AND_TOUCHED_FILES = [
    'src/lib/commander/waitlistEtaEngine.js',
    'src/lib/commander/tournamentMediaFeed.js',
    'src/lib/commander/yieldPricingEngine.js',
    'src/lib/commander/corporateCharityMode.js',
    'src/lib/commander/seriesOverlayAndGpi.js',
    'src/lib/commander/keysetCursorPagination.js',
    'src/lib/commander/lanContingencyRelay.js',
    'src/lib/commander/sloTelemetryAndCanary.js',
    'scripts/ops/commander-lan-relay.mjs',
    'pages/api/waitlist/eta.js',
    'pages/api/tournaments/[id]/media-feed.js',
    'pages/api/venues/[id]/active-yield.js',
    'pages/api/venues/corporate-events.js',
    'pages/api/tournaments/overlay-simulator.js',
    'pages/api/exports/gpi-poy.js',
    'pages/api/system/lan-relay-sync.js',
    'pages/api/system/canary-slo.js',
    'pages/commander/corporate-events.js',
    'src/components/commander/tablets/TabletOfflineQueueDrawer.jsx',
  ];

  it('contains zero U+2014 em-dashes and enforces Satin primitives on /commander/corporate-events', () => {
    for (const rel of NEW_AND_TOUCHED_FILES) {
      expect(existsSync(join(ROOT, rel)), `Missing file: ${rel}`).toBe(true);
      const src = readRepo(rel);
      expect(src, `Rule 0 violation (U+2014 em-dash) in ${rel}`).not.toContain('\u2014');
    }

    const corpUi = readRepo('pages/commander/corporate-events.js')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(corpUi).toContain('CommanderLayout');
    expect(corpUi).toContain('CobaltWorkspace');
    expect(corpUi).toContain('SatinPanel');
    expect(corpUi).toContain('SatinButton');
    expect(corpUi).toContain('min-h-[44px]');
    expect(corpUi).not.toMatch(/<button\b/);
  });
});

describe('Item #6 - Empirical Waitlist Seat-Turnover & Confidence-Interval ETA Engine', () => {
  it('anchors zero-sample priors to 1.35 (NLH) and 1.10 (PLO/Mixed), applies Bayesian shrinkage for n < 8, and serves /api/waitlist/eta', async () => {
    expect(EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR.NLH).toBe(1.35);
    expect(EQUILIBRIUM_TURNOVER_PER_TABLE_HOUR.PLO).toBe(1.10);
    expect(SHRINKAGE_SAMPLE_THRESHOLD).toBe(8);

    const nlhPrior = computeWaitlistEta({
      queuePosition: 3,
      activeTableCount: 2,
      completedSessions: [],
      gameType: 'NLH',
      stakes: '1/3',
    });
    expect(nlhPrior.confidence).toBe('baseline_prior');
    expect(nlhPrior.turnover_per_table_hour).toBe(1.35);
    expect(nlhPrior.label).toMatch(/^~\d+-\d+ min$/);

    const ploPrior = computeWaitlistEta({
      queuePosition: 3,
      activeTableCount: 2,
      completedSessions: [],
      gameType: 'PLO',
      stakes: '2/5',
    });
    expect(ploPrior.confidence).toBe('baseline_prior');
    expect(ploPrior.turnover_per_table_hour).toBe(1.10);
    expect(ploPrior.min_minutes).toBeGreaterThanOrEqual(nlhPrior.min_minutes);

    // 4 fast 2-hour sessions (empirical = 8 / 2 = 4.0 seats/table/hr) -> 50% Bayesian shrinkage toward 1.35 = 2.675
    const fourFast = Array.from({ length: 4 }, (_, idx) => ({
      id: `s-${idx}`,
      game_type: 'NLH',
      stakes: '1/3',
      duration_minutes: 120,
      status: 'completed',
    }));
    const shrunk = computeSeatTurnoverEstimate({
      completedSessions: fourFast,
      gameType: 'NLH',
      stakes: '1/3',
    });
    expect(shrunk.confidence).toBe('medium');
    expect(shrunk.shrinkage_weight).toBe(0.5);
    expect(shrunk.turnover_per_table_hour).toBeCloseTo(2.675, 2);

    // 10 sessions (>= 8) -> full empirical confidence ('high')
    const tenFast = Array.from({ length: 10 }, (_, idx) => ({
      id: `sf-${idx}`,
      game_type: 'NLH',
      stakes: '1/3',
      duration_minutes: 120,
      status: 'completed',
    }));
    const fullEmpirical = computeWaitlistEta({
      queuePosition: 4,
      activeTableCount: 2,
      completedSessions: tenFast,
      gameType: 'NLH',
      stakes: '1/3',
    });
    expect(fullEmpirical.confidence).toBe('high');
    expect(fullEmpirical.turnover_per_table_hour).toBeCloseTo(4.0, 2);

    // Live GET /api/waitlist/eta
    const apiRes = await call(waitlistEtaHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), game_type: 'NLH', stakes: '1/3', position: '2' },
    });
    expect(apiRes.statusCode).toBe(200);
    expect(apiRes.body.data.requested_eta.label).toMatch(/^~\d+-\d+ min$/);
    expect(apiRes.body.data.games.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Item #7 - Live Tournament Media Blog, PII Redaction, 15m RFID Embargo & Winner Social Cards', () => {
  it('honors anonymous results and erasure in public standings, photos and winner cards', async () => {
    const winner = harness.db.tables.commander_tournament_entries[0];
    harness.db.tables.commander_tournaments[0].status = 'completed';
    winner.metadata = { anonymous_results: true };
    winner.profiles = { display_name: winner.player_name, avatar_url: 'private-avatar' };
    const request = { method: 'GET', query: { id: TEST_TOURNEY_ID } };
    const list = await call(entriesHandler, request);
    expect(list.statusCode).toBe(200);
    const rows = list.body.data.entries;
    expect(rows.find(e => e.id === 'ent-1')).toMatchObject({ alias: 'Anonymous Player', player_name: 'Anonymous Player', avatar_url: null });
    expect(rows.find(e => e.id === 'ent-tomb').player_name).toBe('Anonymous Player');
    const feed = await call(mediaFeedHandler, request);
    expect(feed.body.data.recap.champion).toBe('Anonymous Player');
    expect(feed.body.data.winner_share_card.player_name).toBe('Anonymous Player');
    expect(JSON.stringify(feed.body.data)).not.toContain('Minh');
  });

  it('withholds a private, suppressed or test event from a signed-out QR reader', async () => {
    const read = () => call(mediaFeedHandler, { method: 'GET', query: { id: TEST_TOURNEY_ID } });
    const event = harness.db.tables.commander_tournaments[0];
    event.broadcast_to_smarter = false;
    expect((await read()).statusCode).toBe(404);
    event.broadcast_to_smarter = true;
    event.settings.is_test_data = true;
    expect((await read()).statusCode).toBe(404);
    event.settings.is_test_data = false;
    harness.db.tables.poker_venues[0].is_suppressed = true;
    expect((await read()).statusCode).toBe(404);
  });

  it('stops showing an archived stack when its entry leaves the listed roster', async () => {
    const entry = harness.db.tables.commander_tournament_entries[0];
    entry.player_name = 'Retired Guest';
    entry.commander_unlisted = true;
    harness.db.tables.commander_tournament_media_updates.push({
      id: 'archive', tournament_id: TEST_TOURNEY_ID, venue_id: VENUE_A, is_published: true,
      chip_counts: [{ player_name: 'Retired Guest', chips: 900000 }],
    });
    const res = await call(mediaFeedHandler, { method: 'GET', query: { id: TEST_TOURNEY_ID } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.updates[0].chip_counts).toEqual([]);
    expect(JSON.stringify(res.body.data)).not.toContain('Retired');
  });

  it('returns recorded prizes, rebuy totals and only event-owned photos to QR readers', async () => {
    const event = harness.db.tables.commander_tournaments[0];
    event.status = 'completed';
    harness.db.tables.commander_tournament_entries[0].rebuy_count = 2;
    const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co').replace(/\/$/, '');
    const url = base + '/storage/v1/object/public/social-media/tournaments/' + VENUE_A + '/' + event.id + '/' + 'a'.repeat(64) + '.webp';
    const photos = [url, url.replace('/' + event.id + '/', '/another-event/'), 'https://example.com/tracking.webp'];
    harness.db.tables.commander_tournament_media_updates.push(...photos.map((photo_url, i) => ({
      id: 'photo-' + i, tournament_id: event.id, venue_id: VENUE_A, is_published: true,
      headline: 'Final table', share_card_meta: { photo_url, private_info: 'not-public',
        report: { level: 5, sb: 100, bb: 200, ante: 200, secret: 'not-public' } },
    })));
    const response = await call(mediaFeedHandler, { method: 'GET', query: { id: TEST_TOURNEY_ID } });
    expect(response.statusCode).toBe(200);
    const data = response.body.data;
    expect(data.recap).toMatchObject({ buyin: 565, entries: 5, players: 3, places: 3, champion: 'Minh N.', amount: 35000 });
    expect(data.updates.map(update => update.share_card_meta.photo_url).filter(Boolean)).toEqual([url]);
    expect(data.updates.find(row => row.id === 'photo-0').share_card_meta.report)
      .toEqual({ level: 5, sb: 100, bb: 200, ante: 200 });
    expect(JSON.stringify(data)).not.toMatch(/not-public|512-555-0199|Minh Nguyen|Erased Patron/);
  });

  it('redacts phone/email PII, withholds <15m rfid_feature_hand posts while publishing standard updates, and builds deterministic SVG winner cards', async () => {
    expect(DEFAULT_RFID_EMBARGO_MINUTES).toBe(15);
    expect(redactMediaPiiText('Call winner at 512-555-0199 or email champ@poker.com — huge pot!')).toBe(
      'Call winner at [REDACTED-PHONE] or email [REDACTED-EMAIL] - huge pot!',
    );

    const floorHdr = await staffHeader(FLOOR_A);

    const premature = await call(mediaFeedHandler, {
      method: 'POST', headers: floorHdr, query: { id: TEST_TOURNEY_ID },
      body: { update_type: 'winner', headline: 'First place' },
    });
    expect(premature.statusCode).toBe(409);

    // 1. Post an active (<15m old) RFID feature hand + a normal hand update via API
    const rfidPost = await call(mediaFeedHandler, {
      method: 'POST',
      headers: floorHdr,
      query: { id: TEST_TOURNEY_ID },
      body: {
        update_type: 'rfid_feature_hand',
        headline: 'RFID Feature Table River Bluff (512-555-0199)',
        body_markdown: 'Hole cards AsKs vs QhQd on feature stream',
      },
    });
    expect(rfidPost.statusCode).toBe(201);

    const livePost = await call(mediaFeedHandler, {
      method: 'POST',
      headers: floorHdr,
      query: { id: TEST_TOURNEY_ID },
      body: {
        update_type: 'chip_leader',
        headline: 'Minh Nguyen Crosses 485,000 Chips',
        body_markdown: 'Contact media@club.com for photos',
      },
    });
    expect(livePost.statusCode).toBe(201);

    // 2. Public GET holds back the <15m RFID post, serves the chip_leader post with PII redacted, and strips phone from chip_leaders
    const feedGet = await call(mediaFeedHandler, {
      method: 'GET',
      query: { id: TEST_TOURNEY_ID },
    });
    expect(feedGet.statusCode).toBe(200);
    expect(feedGet.body.data.embargoed_rfid_count).toBe(1);
    expect(feedGet.body.data.updates).toHaveLength(1);
    expect(feedGet.body.data.updates[0].update_type).toBe('chip_leader');
    expect(feedGet.body.data.updates[0].body_markdown).toContain('[REDACTED-EMAIL]');

    const topLeader = feedGet.body.data.chip_leaders[0];
    expect(topLeader.player_name).toBe('Minh N.');
    expect(feedGet.body.data.winner_share_card).toBeNull();
    expect(topLeader.player_phone).toBeUndefined();

    // 3. Aged (>16m old) RFID post clears embargo automatically
    const agedNow = Date.now() + 16 * 60 * 1000;
    const afterEmbargo = filterAndSanitizePublicMediaUpdates(
      harness.db.tables.commander_tournament_media_updates,
      { nowMs: agedNow, embargoMinutes: 15 },
    );
    expect(afterEmbargo.embargoed_rfid_count).toBe(0);
    expect(afterEmbargo.updates).toHaveLength(2);
    expect(afterEmbargo.updates.some((u) => u.headline.includes('[REDACTED-PHONE]'))).toBe(true);

    // 4. Winner Share Card SVG & public.js wiring
    const shareCard = buildTournamentWinnerShareCard({
      tournament: { id: TEST_TOURNEY_ID, name: 'Lone Star Main Event' },
      venue: { name: 'Austin Card Club' },
      entry: { player_name: 'Minh Nguyen' },
      finishPosition: 1,
      payoutAmount: 35000,
      totalEntries: 240,
    });
    expect(shareCard.badge_title).toBe('OFFICIAL CHAMPION');
    expect(shareCard.verification_code).toMatch(/^CMD-WIN-[0-9A-F]{10}$/);
    expect(shareCard.svg_data_uri.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(readRepo('pages/commander/tournaments/[id]/public.js')).toContain('/media-feed');
  });
});

describe('Item #17 - Dynamic Off-Peak Seat-Fee & Comp-Multiplier Yield Rules', () => {
  it('evaluates venue timezone hour windows, occupancy thresholds, early-bird free seats, and manager PUT / public GET API', async () => {
    const parsed = sanitizeYieldPricingRules([
      {
        id: 'weekday_morning_starter',
        name: 'Weekday Morning Starter',
        days_of_week: ['mon', 'tue', 'wed', 'thu', 'fri'],
        start_hour: 9,
        end_hour: 15,
        max_occupancy_pct: 50,
        seat_fee_discount_pct: 50,
        early_bird_free_seats: 3,
        comp_multiplier: 2.0,
        badge_label: 'Happy Hour 50% Off + 2x Comps',
      },
    ]);
    expect(parsed.ok).toBe(true);

    // Wednesday 2026-12-23 17:00 UTC === 11:00 AM America/Chicago (CST, UTC-6) -> inside 9..15 window!
    const wedMorningUtcMs = Date.parse('2026-12-23T17:00:00.000Z');

    // Early-bird seat #1 (seatedOrderIndex = 1 < 3) at 25% occupancy -> $0/hr + 2x comps!
    const earlyBird = resolveEffectiveSeatRateAndComps({
      baseHourlyRate: 14,
      baseCompRate: 1.5,
      seatedOrderIndex: 1,
      occupancyPct: 25,
      rules: parsed.rules,
      timezone: 'America/Chicago',
      nowMs: wedMorningUtcMs,
    });
    expect(earlyBird.is_yield_active).toBe(true);
    expect(earlyBird.early_bird_applied).toBe(true);
    expect(earlyBird.effective_hourly_rate).toBe(0);
    expect(earlyBird.effective_comp_rate).toBe(3.0);

    // Seat #5 (seatedOrderIndex = 4 >= 3) at 25% occupancy -> 50% off ($7/hr) + 2x comps
    const standardHappyHour = resolveEffectiveSeatRateAndComps({
      baseHourlyRate: 14,
      baseCompRate: 1.5,
      seatedOrderIndex: 4,
      occupancyPct: 25,
      rules: parsed.rules,
      timezone: 'America/Chicago',
      nowMs: wedMorningUtcMs,
    });
    expect(standardHappyHour.early_bird_applied).toBe(false);
    expect(standardHappyHour.effective_hourly_rate).toBe(7);
    expect(standardHappyHour.comp_multiplier).toBe(2.0);

    // Room fills to 75% (> 50% max_occupancy_pct) -> yield rule automatically shuts off!
    const fullRoom = resolveEffectiveSeatRateAndComps({
      baseHourlyRate: 14,
      baseCompRate: 1.5,
      seatedOrderIndex: 0,
      occupancyPct: 75,
      rules: parsed.rules,
      timezone: 'America/Chicago',
      nowMs: wedMorningUtcMs,
    });
    expect(fullRoom.is_yield_active).toBe(false);
    expect(fullRoom.effective_hourly_rate).toBe(14);
    expect(fullRoom.effective_comp_rate).toBe(1.5);

    // API: Dealer forbidden from PUT (403), Manager saves PUT (200), Public reads GET (200)
    const dealerHdr = await staffHeader(DEALER_A);
    const forbiddenPut = await call(activeYieldHandler, {
      method: 'PUT',
      headers: dealerHdr,
      query: { id: String(VENUE_A) },
      body: { yield_pricing_rules: parsed.rules },
    });
    expect(forbiddenPut.statusCode).toBe(403);

    const mgrHdr = await staffHeader(MANAGER_A);
    const okPut = await call(activeYieldHandler, {
      method: 'PUT',
      headers: mgrHdr,
      query: { id: String(VENUE_A) },
      body: { yield_pricing_rules: parsed.rules },
    });
    expect(okPut.statusCode).toBe(200);

    const pubGet = await call(activeYieldHandler, {
      method: 'GET',
      query: { id: String(VENUE_A) },
    });
    expect(pubGet.statusCode).toBe(200);
    expect(pubGet.body.data.occupancy_pct).toBe(25); // 1 of 4 cash tables in_use
  });
});

describe('Item #18 - Corporate B2B & 501(c)(3) Charity Poker Night Mode + IRS Pub. 1771 Split', () => {
  it('enforces public HTTPS sponsor logos, computes IRS Pub. 1771 quid-pro-quo split receipts, and persists venue config', async () => {
    expect(IRS_QUID_PRO_QUO_DISCLOSURE_THRESHOLD_CENTS).toBe(7500);

    expect(validateSponsorLogoHttpsUrl('http://insecure.sponsor.com/logo.png').ok).toBe(false);
    expect(validateSponsorLogoHttpsUrl('https://127.0.0.1/internal.png').ok).toBe(false);
    expect(validateSponsorLogoHttpsUrl('https://192.168.1.50/router.png').ok).toBe(false);
    expect(
      validateSponsorLogoHttpsUrl('https://cdn.acmesponsor.com/brand/logo.webp', {
        allowedHosts: ['acmesponsor.com'],
      }),
    ).toEqual({ ok: true, url: 'https://cdn.acmesponsor.com/brand/logo.webp' });
    expect(
      validateSponsorLogoHttpsUrl('https://evil.example.org/logo.webp', {
        allowedHosts: ['acmesponsor.com'],
      }).ok,
    ).toBe(false);

    // $250 gross charity buy-in - ($50 prize pool value + $35 dinner FMV) = $165 tax-deductible contribution
    const split = computeCharity501c3SplitReceipt({
      grossPaymentCents: 25000,
      prizePoolAllocationCents: 5000,
      hospitalityFairMarketValueCents: 3500,
      donorName: 'Jordan Benefactor',
      charityName: 'Austin Kids Foundation',
      charityEin: '74-1234567',
      eventName: 'Annual Charity Holdem Gala',
      eventDate: '2026-12-27',
    });
    expect(split.ok).toBe(true);
    expect(split.receipt.goods_and_services_value_cents).toBe(8500);
    expect(split.receipt.tax_deductible_contribution_cents).toBe(16500);
    expect(split.receipt.quid_pro_quo_disclosure_required).toBe(true);
    expect(split.receipt.irs_pub_1771_disclosure).toContain('IRS Pub. 1771');

    const invoice = generateCorporateB2bInvoiceSummary({
      clientCompany: 'Lone Star Tech',
      tableCount: 5,
      hoursBooked: 4,
      flatTableHourRateCents: 15000,
      dealerStaffingFeeCents: 80000,
      avSponsorTakeoverFeeCents: 25000,
    });
    expect(invoice.zero_pot_rake_b2b_mode).toBe(true);
    expect(invoice.total_cents).toBe(5 * 4 * 15000 + 80000 + 25000);

    // API round-trip
    const mgrHdr = await staffHeader(MANAGER_A);
    const saveRes = await call(corporateEventsHandler, {
      method: 'POST',
      headers: mgrHdr,
      body: {
        action: 'save_config',
        venue_id: VENUE_A,
        config: {
          enabled: true,
          mode: 'charity_501c3',
          event_name: 'Winter Charity Classic',
          organization_name: 'Austin Kids Foundation',
          charity_ein: '74-1234567',
          sponsor_logo_url: 'https://cdn.acmesponsor.com/logo.png',
          tv_takeover_enabled: true,
          table_count: 6,
          hours_booked: 5,
        },
      },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body.data.config.mode).toBe('charity_501c3');

    const receiptRes = await call(corporateEventsHandler, {
      method: 'POST',
      headers: mgrHdr,
      body: {
        action: 'generate_receipt',
        venue_id: VENUE_A,
        donor_name: 'Sarah Donor',
        charity_name: 'Austin Kids Foundation',
        charity_ein: '74-1234567',
        gross_payment_cents: 30000,
        prize_pool_allocation_cents: 6000,
        hospitality_fmv_cents: 4000,
      },
    });
    expect(receiptRes.statusCode).toBe(200);
    expect(receiptRes.body.data.receipt.tax_deductible_contribution_cents).toBe(20000);
  });
});

describe('Item #19 - Multilingual Patron Kiosk, Waiver & Two-Way Twilio SMS (EN/ES/VI/ZH/KO)', () => {
  it('supports all 5 locales on kiosk, persists preferred_locale on waiver-sign, and appends localized Two-Way SMS replies without breaking English TwiML', async () => {
    expect(PLAYER_LOCALE_OPTIONS.map((o) => o.code)).toEqual(['en', 'es', 'vi', 'zh', 'ko']);
    expect(normalizePlayerLocale('zh-CN')).toBe('zh');
    expect(normalizePlayerLocale('ko_KR')).toBe('ko');
    expect(tPlayer('kiosk_welcome', 'vi')).toContain('Poker');

    const kioskSrc = readRepo('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('PLAYER_LOCALE_OPTIONS');
    expect(kioskSrc).toContain('kiosk-locale-pill-bar');
    expect(kioskSrc).toContain('min-h-[44px]');

    // 1. Waiver-sign persists preferred_locale onto commander_members
    const floorHdr = await staffHeader(FLOOR_A);
    const waiverRes = await call(waiverSignHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        member_id: TEST_MEMBER_ID,
        accepted: true,
        preferred_locale: 'ko',
      },
    });
    expect(waiverRes.statusCode).toBe(200);
    expect(waiverRes.body.data.preferred_locale).toBe('ko');
    expect(harness.db.tables.commander_members[0].preferred_locale).toBe('ko');

    // 2. Twilio Inbound SMS command parser handles explicit locale prefixes (`ES `, `VI `, `ZH `, `KO `)
    expect(parseInboundSmsCommand('VI STATUS')).toMatchObject({ action: 'status', explicitLocale: 'vi' });
    expect(parseInboundSmsCommand('@AUSTIN ZH LEAVE')).toMatchObject({
      action: 'leave',
      clubCode: 'AUSTIN',
      explicitLocale: 'zh',
    });

    // 3. Valid signed Twilio inbound request appends localized Vietnamese SMS while preserving exact English status line!
    const url = 'https://commander.smarter.poker/api/commander/webhooks/twilio/inbound';
    const params = {
      From: '+15125550199',
      To: '+15125559999',
      Body: 'VI STATUS',
    };
    const paramStr = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], '');
    const sig = crypto.createHmac('sha1', TEST_TWILIO_KEY).update(url + paramStr, 'utf8').digest('base64');

    // Install phone lookup RPC mock in harness
    harness.db.rpcHandlers.commander_lookup_phone_last10 = () => ({
      data: {
        waitlist: harness.db.tables.commander_waitlist,
        members: harness.db.tables.commander_members,
      },
      error: null,
    });

    const smsRes = await call(twilioInboundHandler, {
      method: 'POST',
      url: '/api/commander/webhooks/twilio/inbound',
      headers: {
        host: 'commander.smarter.poker',
        'x-forwarded-proto': 'https',
        'x-twilio-signature': sig,
      },
      body: params,
    });
    expect(smsRes.statusCode).toBe(200);
    const twiml = String(smsRes.rawBody ?? smsRes.body ?? '');
    expect(twiml).toContain('1/3 NLH Waitlist Status: Position #1 Of 1');
    expect(twiml).toContain(
      formatLocalizedWaitlistSms('sms_waitlist_status', {
        locale: 'vi',
        venueName: 'Club Commander',
        gameLabel: '1/3 NLH',
        position: 1,
      }),
    );
  });
});

describe('Item #27 - Series Overlay Risk Simulator & GPI / CardPlayer POY Export', () => {
  it('computes P10/P50/P90 overlay exposure and redacts RG self-excluded + tombstoned entrants from GPI/CardPlayer CSVs', async () => {
    const sim = simulateSeriesOverlayRisk({
      events: [
        {
          id: 'ev-opener',
          name: '$400 Opener ($100K GTD)',
          guarantee_cents: 10000000,
          net_pool_per_entry_cents: 34000,
          fee_per_entry_cents: 6000,
          expected_unique_entries: 180,
        },
      ],
      reentryRate: 0.25,
    });
    const ev = sim.events[0];
    expect(ev.breakeven_entries).toBe(Math.ceil(10000000 / 34000)); // 295 entries
    expect(ev.expected_entries).toBe(225); // 180 * 1.25 = 225 (< 295 -> positive median overlay!)
    expect(ev.p10_overlay_cents).toBeLessThanOrEqual(ev.p50_overlay_cents);
    expect(ev.p50_overlay_cents).toBeLessThanOrEqual(ev.p90_overlay_cents);
    expect(ev.p50_overlay_cents).toBe(10000000 - 225 * 34000);

    // API overlay simulator
    const floorHdr = await staffHeader(FLOOR_A);
    const simApiRes = await call(overlaySimulatorHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        venue_id: VENUE_A,
        reentry_rate: 0.25,
        events: [{ name: 'Main Event', guarantee_cents: 25000000, net_pool_per_entry_cents: 100000, fee_per_entry_cents: 15000 }],
      },
    });
    expect(simApiRes.statusCode).toBe(200);
    expect(simApiRes.body.data.series_totals.total_guarantee_cents).toBe(25000000);

    // GPI CSV & CardPlayer CSV export redacts both RG self-excluded (#2) and GDPR tombstoned (#3) entrants + neutralizes formula injection
    harness.db.tables.commander_tournament_entries.push({
      id: 'ent-formula',
      tournament_id: TEST_TOURNEY_ID,
      player_id: '55555555-5555-4555-8555-555555555555',
      player_name: '=CMD|\' /C calc\'!A0',
      finish_position: 4,
      payout_amount: 9500,
      status: 'eliminated',
    });

    const gpiRes = await call(gpiPoyHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { tournament_id: TEST_TOURNEY_ID, format: 'gpi_csv' },
    });
    expect(gpiRes.statusCode).toBe(200);
    const csvText = String(gpiRes.rawBody ?? gpiRes.body ?? '');
    expect(csvText).toContain('Minh,Nguyen,Minh Nguyen');
    expect(csvText).not.toContain('Excluded Grinder');
    expect(csvText).not.toContain('Erased Patron');
    expect(csvText).toContain('Anonymous,Entrant,Anonymous Entrant');
    // Formula injection neutralized by leading single quote
    expect(csvText).not.toMatch(/,=CMD/);

    const cpRes = await call(gpiPoyHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { tournament_id: TEST_TOURNEY_ID, format: 'cardplayer_csv' },
    });
    expect(cpRes.statusCode).toBe(200);
    expect(String(cpRes.rawBody ?? cpRes.body ?? '')).toContain('POY_Eligible');
  });
});

describe('Item #8 - Heavy Monolith Decomposition via next/dynamic({ ssr: false })', () => {
  it('keeps first-load-budget.json unraised and lazy-loads DealerStrings, TabletOfflineQueueDrawer, and Displays modals/panels', () => {
    const budgets = JSON.parse(readRepo('scripts/ci/first-load-budget.json')).budgets;
    expect(budgets['/commander/tablet/[tableNumber]']).toBe(140.4);

    const tabletPage = readRepo('pages/commander/tablet/[tableNumber].js');
    expect(tabletPage).toMatch(/const DealerStrings = dynamic\(/);

    const tableTabletsPage = readRepo('pages/commander/table-tablets.js');
    expect(tableTabletsPage).toMatch(/const TabletOfflineQueueDrawer = dynamic\(/);

    const displaysPage = readRepo('pages/commander/displays/index.js');
    for (const sym of [
      'TvDistanceSimulatorModal',
      'TvWallTemplatesModal',
      'TvCommissioningWizard',
      'TvSponsorManagerPanel',
      'PublicEmbedSnippetCard',
    ]) {
      expect(displaysPage).toMatch(new RegExp(`const ${sym} = dynamic\\(`));
    }
  });
});

describe('Item #9 - Zero-Truncation SQL Rollups & Keyset Cursor Pagination Beyond .limit(1000)', () => {
  it('paginates deterministically without skips/duplicates across identical timestamps and consumes SQL rollup RPCs in tax-statement & inspector-packet', async () => {
    const rows = [
      { id: 'tx-4', created_at: '2026-12-27T02:00:00.000Z', amount: 400 },
      { id: 'tx-3', created_at: '2026-12-27T01:00:00.000Z', amount: 300 },
      { id: 'tx-2', created_at: '2026-12-27T01:00:00.000Z', amount: 200 },
      { id: 'tx-1', created_at: '2026-12-27T00:30:00.000Z', amount: 100 },
    ];

    const page1 = paginateWithKeysetCursor(rows, 2);
    expect(page1.items.map((r) => r.id)).toEqual(['tx-4', 'tx-3']);
    expect(page1.has_more).toBe(true);
    expect(page1.next_cursor).toBeTruthy();

    const page2 = paginateWithKeysetCursor(rows, 2, { cursor: page1.next_cursor });
    expect(page2.items.map((r) => r.id)).toEqual(['tx-2', 'tx-1']);
    expect(page2.has_more).toBe(false);
    expect(page2.next_cursor).toBeNull();

    // Rejects injection metacharacters in forged cursor tokens
    const forged = Buffer.from(JSON.stringify({ c: '2026-12-27T01:00:00.000Z', i: '1),id.gt.0' })).toString('base64url');
    expect(decodeKeysetCursor(`ksc1.${forged}`)).toBeNull();

    const validToken = encodeKeysetCursor({ created_at: '2026-12-27T01:00:00.000Z', id: 'tx-3' });
    expect(decodeKeysetCursor(validToken)).toMatchObject({ id: 'tx-3' });

    // Register authoritative SQL rollup RPC mocks representing >1,500 underlying rows
    harness.db.rpcHandlers.commander_player_annual_tax_rollup = ({ p_player_id, p_year }) => ({
      data: {
        player_id: p_player_id,
        year: p_year,
        cash_buyin_cents: 25000000,
        cash_out_cents: 28750000,
        cash_net_cents: 3750000,
        cash_tx_count: 1480,
        tournament_buyin_cents: 4200000,
        tournament_payout_cents: 6500000,
        tournament_net_cents: 2300000,
        tournament_entry_count: 92,
        combined_net_cents: 6050000,
        w2g_gross_cents: 3500000,
        w2g_withheld_cents: 840000,
        w2g_event_count: 4,
        truncated: false,
      },
      error: null,
    });

    const taxRes = await call(taxStatementHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer valid-player-session' },
      query: { year: '2026', format: 'json' },
    });
    expect(taxRes.statusCode).toBe(200);
    expect(taxRes.body.data.truncated).toBe(false);
    expect(taxRes.body.data.rollup_source).toBe('sql_rpc');
    expect(taxRes.body.data.totals.net_cents).toBe(6050000);

    // Inspector packet consumes commander_venue_financial_period_rollup + keyset cursor support
    harness.db.rpcHandlers.commander_venue_financial_period_rollup = ({ p_venue_id }) => ({
      data: {
        venue_id: p_venue_id,
        cash_in_cents: 95000000,
        cash_out_cents: 88000000,
        net_cage_flow_cents: 7000000,
        void_cents: 0,
        void_count: 0,
        transaction_count: 2450,
        time_charge_cents: 4100000,
        toke_settled_cents: 1200000,
        truncated: false,
      },
      error: null,
    });

    const mgrHdr = await staffHeader(MANAGER_A);
    const pktRes = await call(inspectorPacketHandler, {
      method: 'GET',
      headers: mgrHdr,
      query: { venue_id: String(VENUE_A), start_date: '2026-12-26', end_date: '2026-12-26' },
    });
    expect(pktRes.statusCode).toBe(200);
    expect(pktRes.body.data.truncated).toBe(false);
    expect(pktRes.body.data.rollup_source).toBe('sql_rpc');
    expect(pktRes.body.data.sql_financial_rollup.transaction_count).toBe(2450);
  });
});

describe('Item #20 - Local LAN Contingency Edge Relay (HMAC Tamper Detection, Causal Order & Cloud Replay)', () => {
  it('orders events causally, deduplicates idempotency keys, quarantines double-seat conflicts, detects HMAC tampering, and replays idempotently via API', async () => {
    const journal = createLanRelayJournal({
      venueId: VENUE_A,
      relayNodeId: 'cage-mac-mini-1',
      outageStartedAt: '2026-12-27T00:00:00.000Z',
      signingSecret: TEST_RELAY_KEY,
    });

    // Out-of-order Lamport arrivals + duplicate idempotency_key + conflicting double-seat on Table 1 Seat 2
    appendSignedLanEvent(
      journal,
      {
        event_id: 'evt-b',
        idempotency_key: 'idem-seat-bob',
        lamport_seq: 5,
        client_ts: '2026-12-27T00:05:00.000Z',
        event_type: 'seat_occupy',
        payload: { table_number: 1, seat_number: 2, player_name: 'Bob Second' },
      },
      TEST_RELAY_KEY,
    );
    appendSignedLanEvent(
      journal,
      {
        event_id: 'evt-a',
        idempotency_key: 'idem-seat-alice',
        lamport_seq: 2,
        client_ts: '2026-12-27T00:02:00.000Z',
        event_type: 'seat_occupy',
        payload: { table_number: 1, seat_number: 2, player_name: 'Alice First' },
      },
      TEST_RELAY_KEY,
    );
    appendSignedLanEvent(
      journal,
      {
        event_id: 'evt-wl',
        idempotency_key: 'idem-wl-1',
        lamport_seq: 3,
        client_ts: '2026-12-27T00:03:00.000Z',
        event_type: 'waitlist_join',
        payload: { player_name: 'Fiber Cut Patron', game_type: 'NLH', stakes: '1/3', position: 2 },
      },
      TEST_RELAY_KEY,
    );
    // Duplicate retry of idem-wl-1
    appendSignedLanEvent(
      journal,
      {
        event_id: 'evt-wl-retry',
        idempotency_key: 'idem-wl-1',
        lamport_seq: 6,
        client_ts: '2026-12-27T00:06:00.000Z',
        event_type: 'waitlist_join',
        payload: { player_name: 'Fiber Cut Patron', game_type: 'NLH', stakes: '1/3', position: 2 },
      },
      TEST_RELAY_KEY,
    );

    const signedBatch = exportSignedLanBatch(journal, TEST_RELAY_KEY);
    const verified = verifyAndOrderLanBatch(signedBatch, TEST_RELAY_KEY);
    expect(verified.valid).toBe(true);
    expect(verified.duplicates_dropped).toBe(1);
    expect(verified.ordered_events.map((e) => e.event_id)).toEqual(['evt-a', 'evt-wl']);
    expect(verified.quarantined_conflicts).toHaveLength(1);
    expect(verified.quarantined_conflicts[0]).toMatchObject({
      event_id: 'evt-b',
      reason: 'SEAT_ALREADY_OCCUPIED_CONFLICT',
    });

    // Tamper detection: mutating 1 character of an event payload invalidates manifest_sha256
    const tampered = {
      ...signedBatch,
      events: signedBatch.events.map((e, i) => (i === 0 ? { ...e, payload: { ...e.payload, seat_number: 9 } } : e)),
    };
    const tamperVerdict = verifyAndOrderLanBatch(tampered, TEST_RELAY_KEY);
    expect(tamperVerdict.valid).toBe(false);

    // Standalone LAN HTTP server factory initializes cleanly
    const relayHttp = createLanRelayHttpServer({
      venueId: VENUE_A,
      signingSecret: TEST_RELAY_KEY,
    });
    expect(relayHttp.journal.venue_id).toBe(VENUE_A);

    // Cloud Replay API: Manager replays signedBatch -> applies waitlist row & persists batch; 2nd call replays idempotently
    const mgrHdr = await staffHeader(MANAGER_A);
    const sync1 = await call(lanRelaySyncHandler, {
      method: 'POST',
      headers: mgrHdr,
      body: { batch: signedBatch },
    });
    expect(sync1.statusCode).toBe(200);
    expect(sync1.body.idempotent_replay).toBe(false);
    expect(sync1.body.data.applied_count).toBe(2);
    expect(sync1.body.data.conflict_count).toBe(1);

    const sync2 = await call(lanRelaySyncHandler, {
      method: 'POST',
      headers: mgrHdr,
      body: { batch: signedBatch },
    });
    expect(sync2.statusCode).toBe(200);
    expect(sync2.body.idempotent_replay).toBe(true);
  });
});

describe('Item #21 - Endpoint Latency SLO Budgets (p95 < 120 ms) & Read-Only Production Canary', () => {
  it('computes exact p50/p95/p99 percentiles in bounded ring buffer and runs 5 strictly read-only canary probes with zero DB writes', async () => {
    expect(DEFAULT_COMMANDER_SLOS.p95_target_ms).toBe(120);

    const samples = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100 ms
    const pct = calculateLatencyPercentiles(samples);
    expect(pct.p50_ms).toBeCloseTo(50.5, 1);
    expect(pct.p95_ms).toBeCloseTo(95.05, 1);
    expect(pct.p99_ms).toBeCloseTo(99.01, 1);

    for (const ms of [12, 18, 24, 31, 45, 52, 68, 75, 88, 95]) {
      recordEndpointLatency('/api/commander/waitlist', ms);
    }

    const slowReport = evaluateCanarySloReport({
      venueId: VENUE_A,
      probes: [
        { id: 'venue_settings', ok: true, latency_ms: 15 },
        { id: 'active_tables', ok: true, latency_ms: 22 },
        { id: 'open_waitlist', ok: true, latency_ms: 28 },
        { id: 'running_tournaments', ok: true, latency_ms: 35 },
        { id: 'ledger_invariants', ok: true, latency_ms: 185 },
      ],
    });
    expect(slowReport.verdict).toBe('warn');
    expect(slowReport.writes_executed).toBe(0);
    expect(slowReport.read_only_verified).toBe(true);

    // Verify canary-slo.js source contains ZERO write operations (.insert, .update, .upsert, .delete)
    const canarySrc = readRepo('pages/api/system/canary-slo.js');
    expect(canarySrc).not.toMatch(/\.(?:insert|update|upsert|delete)\s*\(/);
    expect(readRepo('src/components/commander/system/SystemInfoDetails.jsx')).toContain('slo-canary-check-btn');

    // Execute live GET /api/system/canary-slo
    harness.db.rpcHandlers.commander_verify_venue_ledger_invariants = () => ({
      data: { healthy: true },
      error: null,
    });
    const floorHdr = await staffHeader(FLOOR_A);
    const canaryRes = await call(canarySloHandler, {
      method: 'GET',
      headers: floorHdr,
      query: { venue_id: String(VENUE_A) },
    });
    expect(canaryRes.statusCode).toBe(200);
    expect(canaryRes.body.data.probe_count).toBe(5);
    expect(canaryRes.body.data.read_only_verified).toBe(true);
    expect(canaryRes.body.data.writes_executed).toBe(0);
    expect(['pass', 'warn']).toContain(canaryRes.body.data.verdict);
  });
});
