/**
 * Lane C Prelaunch Security & Integrity Law Suite
 * Covers:
 *  1. C-03: Cross-venue satellite voucher ownership verification (sameOperatorVenueIds / verifySharedVenueOperator),
 *     buy-in value mismatch guard on retargeted redemption, fail-closed RG self-exclusion check, and satellite-tickets
 *     bearer token redaction + role gating.
 *  2. C-04 + Multi-Flight & Bounty CAS: my-chips.js isolation from authoritative current_chips, bag-and-tag.js
 *     server-verified distinct second staff PIN & role gate, combine-flights.js cumulative entries/prizepool +
 *     walk-in non-merge identity key, and tournamentBounty.js optimistic CAS concurrency loop.
 *  3. C-05, H-30, H-31, M-17, M-19, M-21, L-06, L-08: entries/register/addon/rebuy POST role gates, unpaid
 *     entry metadata + comp-mint prevention, freeroll override manager PIN requirement, eliminate.js universal
 *     denyTableStaff, payout.js authoritative milestone seat value + threshold + tax/staking GET gating, clock.js
 *     serverAdvanceDue display auto-advance gate + publicAlias telemetry redaction, chip-history.js public visibility
 *     gate, mystery-bounty.js signed envelope / dual-custody manager PIN gate, schedule.js requireServiceRoleKey +
 *     settings_patch, td/[tournamentId]/tables.js settings_patch, and sync-tournament-to-club.js DB-derived standings
 *     with privacy_opt_out masking.
 *  4. C-15, H-32, H-33, M-07, M-18, M-19, M-20, L-07, L-08: Leagues & Freerolls cross-venue circuit ownership +
 *     RG filtering, public JSON-LD XSS escaping, physical kiosk check-in presence + private freeroll discovery filter,
 *     unconditional manager PIN + audit log on freeroll qualification overrides, scanner-safe GET RSVP links,
 *     Twilio signature-first per-phone SMS rate limiting + idempotent NO decline CAS, private league standings
 *     member/staff verification + last-name masking, PostgREST .or() sanitization, tax/finance/integrity role gates,
 *     team captain & finalized-season roster guards, and freeroll template defaults schema/bounds whitelist.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

const authUserRef = vi.hoisted(() => ({ current: null }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(async () => ({ success: true })), isTwilioConfigured: () => false }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(async () => ({ success: true })), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => false,
  sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })),
  sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })),
}));
vi.mock('../../src/lib/commander/printQueue', () => ({
  enqueuePrintJob: vi.fn(async () => null),
  enqueueSeatChangeReceipts: vi.fn(async () => null),
  enqueueAddonReceipt: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/auth', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    getUser: vi.fn(async () => authUserRef.current),
    guardUser: vi.fn(async (_req, res) => {
      if (!authUserRef.current) {
        res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sign In Required' } });
        return null;
      }
      return authUserRef.current;
    }),
  };
});

const readSrc = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

const {
  sameOperatorVenueIds,
  verifySharedVenueOperator,
  readIssuedVoucher,
} = await import('../../src/lib/commander/crossVenueVouchers.js');
const { applyKnockoutBounty } = await import('../../src/lib/commander/tournamentBounty.js');
const { loadRegionalCircuitStandings } = await import('../../src/lib/commander/leagueBoard.js');
const { signSatelliteVoucherToken, signBountyEnvelopeToken } = await import('../../src/lib/commander/receiptVerification.js');
const { signDeviceCredential, DEVICE_CREDENTIAL_HEADER } = await import('../../src/lib/commander/deviceCredential.js');
const { createSignedRsvpToken } = await import('../../src/lib/commander/freerollDelivery.js');

const templatesApi = (await import('../../pages/api/tournaments/templates.js')).default;
const satVoucherApi = (await import('../../pages/api/tournaments/satellite-voucher.js')).default;
const satTicketsApi = (await import('../../pages/api/tournaments/[id]/satellite-tickets.js')).default;
const myChipsApi = (await import('../../pages/api/tournaments/[id]/my-chips.js')).default;
const bagAndTagApi = (await import('../../pages/api/tournaments/[id]/bag-and-tag.js')).default;
const combineFlightsApi = (await import('../../pages/api/tournaments/[id]/combine-flights.js')).default;
const entriesApi = (await import('../../pages/api/tournaments/[id]/entries.js')).default;
const registerApi = (await import('../../pages/api/tournaments/[id]/register.js')).default;
const addonApi = (await import('../../pages/api/tournaments/[id]/entries/[entryId]/addon.js')).default;
const rebuyApi = (await import('../../pages/api/tournaments/[id]/entries/[entryId]/rebuy.js')).default;
const eliminateApi = (await import('../../pages/api/tournaments/[id]/eliminate.js')).default;
const payoutApi = (await import('../../pages/api/tournaments/[id]/payout.js')).default;
const clockApi = (await import('../../pages/api/tournaments/[id]/clock.js')).default;
const chipHistoryApi = (await import('../../pages/api/tournaments/[id]/chip-history.js')).default;
const mysteryBountyApi = (await import('../../pages/api/tournaments/[id]/mystery-bounty.js')).default;
const scheduleApi = (await import('../../pages/api/tournaments/[id]/schedule.js')).default;
const syncClubApi = (await import('../../pages/api/sync-tournament-to-club.js')).default;
const leagueIndexApi = (await import('../../pages/api/leagues/[id]/index.js')).default;
const leagueSeasonApi = (await import('../../pages/api/leagues/[id]/season.js')).default;
const leaguePublicStandingsApi = (await import('../../pages/api/leagues/[id]/public-standings.js')).default;
const leagueRosterReqApi = (await import('../../pages/api/leagues/roster-request.js')).default;
const freerollsMyApi = (await import('../../pages/api/freerolls/my.js')).default;
const freerollQualsApi = (await import('../../pages/api/freerolls/[id]/qualifications.js')).default;
const freerollCloseoutApi = (await import('../../pages/api/freerolls/[id]/closeout-packet.js')).default;
const freerollOpsApi = (await import('../../pages/api/freerolls/[id]/operations.js')).default;
const freerollSmsApi = (await import('../../pages/api/freerolls/sms-reply.js')).default;
const { verifyTwilioRequestSignature } = await import('../../pages/api/freerolls/sms-reply.js');
const { sanitizeSearchTerm } = await import('../../pages/api/freerolls/quick-lookup.js');
const freerollTemplatesApi = (await import('../../pages/api/freerolls/templates.js')).default;
const { validateAndSanitizeTemplateDefaults } = await import('../../pages/api/freerolls/templates.js');

const OWNER_USER_A = 'aaaa0000-0000-4000-8000-000000000001';
const OWNER_USER_B = 'bbbb0000-0000-4000-8000-000000000002';
const PLAYER_1 = '11111111-1111-4111-8111-111111111111';
const PLAYER_2 = '22222222-2222-4222-8222-222222222222';
const PLAYER_EX = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const TOURN_SAT = '33333333-3333-4333-8333-333333333331';
const TOURN_CHEAP = '33333333-3333-4333-8333-333333333332';
const TOURN_5K = '33333333-3333-4333-8333-333333333333';
const TOURN_SISTER = '33333333-3333-4333-8333-333333333334';
const TOURN_RIVAL = '33333333-3333-4333-8333-333333333335';
const ENTRY_1 = '44444444-4444-4444-8444-444444444441';
const ENTRY_2 = '44444444-4444-4444-8444-444444444442';
const LEAGUE_A = '55555555-5555-4555-8555-555555555551';
const LEAGUE_SISTER = '55555555-5555-4555-8555-555555555552';
const LEAGUE_RIVAL = '55555555-5555-4555-8555-555555555553';
const FREEROLL_1 = '66666666-6666-4666-8666-666666666661';
const FREEROLL_PRIV = '66666666-6666-4666-8666-666666666662';
const QUAL_1 = '77777777-7777-4777-8777-777777777771';
const QUAL_ALT_1 = '77777777-7777-4777-8777-777777777772';
const QUAL_ALT_2 = '77777777-7777-4777-8777-777777777773';

const OWNER_12 = staffRow('88888888-8888-4888-8888-000000000001', 12, 'owner', {
  user_id: OWNER_USER_A,
  pin: '1111',
  display_name: 'Owner One',
});
const MGR_12 = staffRow('88888888-8888-4888-8888-000000000002', 12, 'manager', {
  pin: '2222',
  display_name: 'Manager Two',
});
const MGR2_12 = staffRow('88888888-8888-4888-8888-000000000003', 12, 'manager', {
  pin: '3333',
  display_name: 'Manager Three',
});
const FLOOR_12 = staffRow('88888888-8888-4888-8888-000000000004', 12, 'floor', {
  pin: '4444',
  display_name: 'Floor Four',
});
const CASHIER_12 = staffRow('88888888-8888-4888-8888-000000000005', 12, 'cashier', {
  pin: '5555',
  display_name: 'Cashier Five',
});
const DEALER_12 = staffRow('88888888-8888-4888-8888-000000000006', 12, 'dealer', {
  pin: '6666',
  display_name: 'Dealer Six',
});
const BRUSH_12 = staffRow('88888888-8888-4888-8888-000000000007', 12, 'brush', {
  pin: '7777',
  display_name: 'Brush Seven',
});
const SECURITY_12 = staffRow('88888888-8888-4888-8888-000000000008', 12, 'security', {
  pin: '8888',
  display_name: 'Security Eight',
});
const OWNER_13 = staffRow('88888888-8888-4888-8888-000000000013', 13, 'owner', {
  user_id: OWNER_USER_A,
  pin: '1313',
  display_name: 'Sister Owner',
});
const OWNER_99 = staffRow('88888888-8888-4888-8888-000000000099', 99, 'owner', {
  user_id: OWNER_USER_B,
  pin: '9999',
  display_name: 'Rival Owner',
});

function seedLaneCDb(overrides = {}) {
  authUserRef.current = null;
  const db = resetWithExtras({
    poker_venues: [
      { id: 12, name: 'Club Twelve', is_active: true, claimed_by: OWNER_USER_A, timezone: 'America/Chicago' },
      { id: 13, name: 'Sister Thirteen', is_active: true, claimed_by: OWNER_USER_A, timezone: 'America/Chicago' },
      { id: 99, name: 'Rival Ninety-Nine', is_active: true, claimed_by: OWNER_USER_B, timezone: 'America/Chicago' },
    ],
    commander_subscriptions: [
      { id: 'sub-12', venue_id: 12, owner_id: OWNER_USER_A, status: 'active' },
      { id: 'sub-13', venue_id: 13, owner_id: OWNER_USER_A, status: 'active' },
      { id: 'sub-99', venue_id: 99, owner_id: OWNER_USER_B, status: 'active' },
    ],
    commander_staff: [
      OWNER_12, MGR_12, MGR2_12, FLOOR_12, CASHIER_12, DEALER_12, BRUSH_12, SECURITY_12,
      OWNER_13, OWNER_99,
    ],
    commander_venue_settings: [{ venue_id: 12, tournament_comp_rate: 10 }, { venue_id: 13 }, { venue_id: 99 }],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_tournaments: [
      {
        id: TOURN_SAT,
        venue_id: 12,
        name: '$50 Milestone Satellite',
        tournament_type: 'satellite',
        status: 'running',
        buyin_amount: 40,
        buyin_fee: 10,
        starting_chips: 10000,
        current_level: 0,
        broadcast_to_smarter: true,
        blind_structure: [
          { level: 1, small_blind: 100, big_blind: 200, duration: 20 },
          { level: 2, small_blind: 200, big_blind: 400, duration: 20 },
        ],
        settings: {
          milestone_chip_target: 100000,
          target_event_id: TOURN_CHEAP,
          satellite: { seat_value: 50, milestone_chips: 100000 },
          clock_state: {
            isRunning: true,
            levelStartedAt: new Date().toISOString(),
            pausedDuration: 0,
          },
        },
      },
      {
        id: TOURN_CHEAP,
        venue_id: 12,
        name: '$50 Nightly',
        tournament_type: 'freezeout',
        status: 'registration',
        buyin_amount: 40,
        buyin_fee: 10,
        starting_chips: 15000,
        broadcast_to_smarter: true,
        settings: {},
      },
      {
        id: TOURN_5K,
        venue_id: 12,
        name: '$5,000 High Roller',
        tournament_type: 'freezeout',
        status: 'registration',
        buyin_amount: 4700,
        buyin_fee: 300,
        starting_chips: 50000,
        broadcast_to_smarter: true,
        settings: {},
      },
      {
        id: TOURN_SISTER,
        venue_id: 13,
        name: 'Sister $50 Target',
        tournament_type: 'freezeout',
        status: 'registration',
        buyin_amount: 40,
        buyin_fee: 10,
        starting_chips: 15000,
        broadcast_to_smarter: true,
        settings: {},
      },
      {
        id: TOURN_RIVAL,
        venue_id: 99,
        name: 'Rival $50 Target',
        tournament_type: 'freezeout',
        status: 'registration',
        buyin_amount: 40,
        buyin_fee: 10,
        starting_chips: 15000,
        broadcast_to_smarter: true,
        settings: {},
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_1,
        tournament_id: TOURN_SAT,
        player_id: PLAYER_1,
        player_name: 'Alice Anderson',
        status: 'seated',
        table_number: 1,
        seat_number: 1,
        current_chips: 25000,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {},
      },
      {
        id: ENTRY_2,
        tournament_id: TOURN_SAT,
        player_id: PLAYER_2,
        player_name: 'Bob Builder',
        status: 'seated',
        table_number: 1,
        seat_number: 2,
        current_chips: 120000,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {},
      },
    ],
    commander_satellite_tickets: [],
    commander_tournament_chip_history: [],
    commander_tables: [
      { id: 'tbl-1', venue_id: 12, tournament_id: TOURN_SAT, table_number: 1, max_seats: 9, mode: 'tournament', status: 'in_use' },
    ],
    commander_members: [
      { id: 'mem-1', venue_id: 12, user_id: PLAYER_1, first_name: 'Alice', last_name: 'Anderson', phone: '5125550101', comp_balance: 0 },
    ],
    commander_member_comp_log: [],
    commander_cash_transactions: [],
    commander_audit_logs: [],
    commander_tax_events: [],
    commander_print_jobs: [],
    commander_notifications: [],
    commander_table_displays: [],
    commander_leagues: [],
    commander_league_standings: [],
    commander_league_memberships: [],
    commander_league_event_results: [],
    commander_league_adjustments: [],
    commander_league_audit_log: [],
    commander_league_roster_requests: [],
    commander_freerolls: [],
    commander_freeroll_qualifications: [],
    commander_freeroll_attendance: [],
    commander_freeroll_snapshots: [],
    commander_freeroll_hour_disputes: [],
    commander_freeroll_rsvp_nonces: [],
    commander_freeroll_templates: [],
    commander_player_stats: [],
    social_pages: [],
    social_page_posts: [],
    profiles: [
      { id: PLAYER_1, display_name: 'Alice Anderson' },
      { id: PLAYER_2, display_name: 'Bob Builder' },
    ],
    ...overrides,
  });
  installPinLimiter(db);
  return db;
}

beforeEach(() => {
  seedLaneCDb();
});

// ============================================================================
// 1. C-03: Cross-Venue Satellite Voucher Forgery, Value Mismatch, Bearer Leak & RG
// ============================================================================
describe('1. C-03: Cross-Venue Satellite Vouchers & Tickets Security', () => {
  it('sameOperatorVenueIds & verifySharedVenueOperator allow sister venues with shared active owner and block unrelated clubs', async () => {
    const db = harness.client();
    const allowed = await sameOperatorVenueIds(db, 12, [12, 13, 99]);
    expect(allowed.authorized.sort()).toEqual([12, 13]);
    expect(allowed.unauthorized).toEqual([99]);

    const sisterOk = await verifySharedVenueOperator(db, 12, 13);
    expect(sisterOk.ok).toBe(true);

    const rivalDenied = await verifySharedVenueOperator(db, 12, 99);
    expect(rivalDenied.ok).toBe(false);
    expect(rivalDenied.error.status).toBe(403);
    expect(rivalDenied.error.code).toBe('CROSS_VENUE_UNAUTHORIZED');
  });

  it('templates.js issue_cross_venue_voucher blocks minting a voucher targeting an unrelated Venue B and allows sister Venue 13', async () => {
    const headers = await staffHeader(FLOOR_12);

    const badRes = await call(templatesApi, {
      method: 'POST',
      headers,
      body: {
        action: 'issue_cross_venue_voucher',
        source_venue_id: 12,
        target_venue_id: 99,
        player_name: 'Alice Anderson',
        seat_value: 250,
      },
    });
    expect(badRes.statusCode).toBe(403);
    expect(badRes.body.error.code).toBe('CROSS_VENUE_UNAUTHORIZED');

    const okRes = await call(templatesApi, {
      method: 'POST',
      headers,
      body: {
        action: 'issue_cross_venue_voucher',
        source_venue_id: 12,
        target_venue_id: 13,
        player_name: 'Alice Anderson',
        seat_value: 250,
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.data.voucher.target_venue_id).toBe('13');

    // Rival Venue 99 cannot redeem a voucher issued by Venue 12 even if presented
    const rivalRedeem = await readIssuedVoucher(harness.client(), {
      presented: okRes.body.data.voucher.voucher_code,
      venueId: 99,
    });
    expect(rivalRedeem.error.status).toBe(403);
    expect(rivalRedeem.error.code).toBe('CROSS_VENUE_UNAUTHORIZED');
  });

  it('satellite-voucher.js enforces buyin_value >= buyin_amount + buyin_fee on retargeted redemption, cross-venue owner verification, and RG self-exclusion', async () => {
    const ticketId = '99999999-9999-4999-8999-000000000050';
    const token = signSatelliteVoucherToken({
      ticketId,
      voucherCode: 'SAT-50BUCKS',
      venueId: 12,
      sourceTournamentId: TOURN_SAT,
      targetTournamentId: null,
      buyinValue: 50,
    });
    harness.db.tables.commander_tournaments[0].settings.satellite_tickets = [
      {
        id: ticketId,
        venue_id: 12,
        source_tournament_id: TOURN_SAT,
        target_tournament_id: null,
        player_id: PLAYER_1,
        player_name: 'Alice Anderson',
        buyin_value: 50,
        voucher_code: 'SAT-50BUCKS',
        status: 'issued',
      },
    ];
    harness.db.tables.commander_satellite_tickets.push({
      id: ticketId,
      venue_id: 12,
      source_tournament_id: TOURN_SAT,
      target_tournament_id: null,
      member_id: PLAYER_1,
      holder_name: 'Alice Anderson',
      ticket_value_cents: 5000,
      voucher_code: 'SAT-50BUCKS',
      status: 'issued',
    });

    // 1) Rival Venue 99 cannot redeem Venue 12's SAT1. token
    const rivalRes = await call(satVoucherApi, {
      method: 'POST',
      headers: await staffHeader(OWNER_99),
      body: { token, target_tournament_id: TOURN_RIVAL, allow_retarget: true },
    });
    expect(rivalRes.statusCode).toBe(403);
    expect(rivalRes.body.error.code).toBe('VOUCHER_OTHER_VENUE');

    // 2) $50 voucher CANNOT settle a $5,000 tournament entry in full via allow_retarget
    const underValuedRes = await call(satVoucherApi, {
      method: 'POST',
      headers: await staffHeader(CASHIER_12),
      body: { token, target_tournament_id: TOURN_5K, allow_retarget: true },
    });
    expect(underValuedRes.statusCode).toBe(409);
    expect(underValuedRes.body.error.code).toBe('VOUCHER_VALUE_INSUFFICIENT');

    // 3) Self-excluded patron is blocked 403 before voucher redemption
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-1',
      venue_id: 12,
      player_id: PLAYER_1,
      exclusion_type: 'self_exclusion',
       lifted_at: null,
      expires_at: null,
    });
    const excludedRes = await call(satVoucherApi, {
      method: 'POST',
      headers: await staffHeader(CASHIER_12),
      body: { token, target_tournament_id: TOURN_CHEAP },
    });
    expect(excludedRes.statusCode).toBe(403);
    expect(excludedRes.body.error.code).toBe('SELF_EXCLUDED');

    // 4) Removing exclusion allows sister Venue 13 (shared active owner) to redeem into $50 target event
    harness.db.tables.commander_self_exclusions.length = 0;
    const sisterOk = await call(satVoucherApi, {
      method: 'POST',
      headers: await staffHeader(OWNER_13),
      body: { token, target_tournament_id: TOURN_SISTER, allow_retarget: true },
    });
    expect(sisterOk.statusCode).toBe(200);
    expect(sisterOk.body.data.entry.tournament_id).toBe(TOURN_SISTER);
  });

  it('satellite-tickets.js restricts GET to CASHIER_VIEW_ROLES / TD roles and redacts bearer voucher_token unless requested by print roles', async () => {
    harness.db.tables.commander_tournaments[0].settings.satellite_tickets = [
      {
        id: '99999999-9999-4999-8999-000000000077',
        venue_id: 12,
        source_tournament_id: TOURN_SAT,
        player_name: 'Alice Anderson',
        buyin_value: 50,
        voucher_code: 'SAT-PRINTME',
        status: 'issued',
      },
    ];

    for (const deniedStaff of [DEALER_12, BRUSH_12, SECURITY_12]) {
      const res = await call(satTicketsApi, {
        method: 'GET',
        query: { id: TOURN_SAT },
        headers: await staffHeader(deniedStaff),
      });
      expect(res.statusCode).toBe(403);
    }

    // General list GET strips raw bearer token even for cashier/floor
    const listRes = await call(satTicketsApi, {
      method: 'GET',
      query: { id: TOURN_SAT },
      headers: await staffHeader(CASHIER_12),
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body.data.tickets[0].voucher_token).toBeUndefined();
    expect(listRes.body.data.tickets[0].signed_token).toBeUndefined();
    expect(listRes.body.data.tickets[0].token_redacted).toBe(true);

    // Floor cannot ask for ?for_print=1 raw bearer token
    const floorPrint = await call(satTicketsApi, {
      method: 'GET',
      query: { id: TOURN_SAT, for_print: '1' },
      headers: await staffHeader(FLOOR_12),
    });
    expect(floorPrint.statusCode).toBe(403);

    // Cashier requesting ?for_print=1 receives signed SAT1. bearer token for printing
    const cashierPrint = await call(satTicketsApi, {
      method: 'GET',
      query: { id: TOURN_SAT, for_print: '1' },
      headers: await staffHeader(CASHIER_12),
    });
    expect(cashierPrint.statusCode).toBe(200);
    expect(String(cashierPrint.body.data.tickets[0].voucher_token)).toMatch(/^SAT1\./);
  });
});

// ============================================================================
// 2. C-04 + Multi-Flight & Bounty Integrity
// ============================================================================
describe('2. C-04 + Multi-Flight & Bounty CAS Integrity', () => {
  it('my-chips.js isolates player self-reports into metadata.self_reported_chips and never mutates authoritative current_chips', async () => {
    authUserRef.current = { id: PLAYER_1 };

    const postRes = await call(myChipsApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      body: { chips: 9999999 },
    });
    expect(postRes.statusCode).toBe(200);

    const stored = harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1);
    expect(stored.current_chips).toBe(25000);
    expect(stored.metadata.self_reported_chips).toBe(9999999);
    expect(typeof stored.metadata.self_reported_at).toBe('string');

    // Blocks final_table self-reports
    harness.db.tables.commander_tournaments[0].status = 'final_table';
    const ftRes = await call(myChipsApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      body: { chips: 50000 },
    });
    expect(ftRes.statusCode).toBe(403);
    expect(ftRes.body.error.code).toBe('FINAL_TABLE_LOCKED');

    // Blocks when allow_player_self_report_chips === false
    harness.db.tables.commander_tournaments[0].status = 'running';
    harness.db.tables.commander_tournaments[0].settings.allow_player_self_report_chips = false;
    const disabledRes = await call(myChipsApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      body: { chips: 50000 },
    });
    expect(disabledRes.statusCode).toBe(403);
    expect(disabledRes.body.error.code).toBe('SELF_REPORT_DISABLED');
  });

  it('bag-and-tag.js bag_photo_proof blocks cashier/security, ignores client dual_pin_verified:true, rejects dummy PIN "0000", and requires distinct second staff PIN for dealer chip mutation', async () => {
    for (const badStaff of [CASHIER_12, SECURITY_12]) {
      const res = await call(bagAndTagApi, {
        method: 'POST',
        query: { id: TOURN_SAT },
        headers: await staffHeader(badStaff),
        body: { action: 'bag_photo_proof', entry_id: ENTRY_1, bag_number: 'BAG-1', current_chips: 88000, dual_pin_verified: true },
      });
      expect(res.statusCode).toBe(403);
    }

    // Dealer supplying client dual_pin_verified: true without a real second PIN is refused
    const spoofRes = await call(bagAndTagApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(DEALER_12),
      body: { action: 'bag_photo_proof', entry_id: ENTRY_1, bag_number: 'BAG-1', current_chips: 88000, dual_pin_verified: true },
    });
    expect(spoofRes.statusCode).toBe(403);
    expect(spoofRes.body.error.code).toBe('DUAL_PIN_REQUIRED');

    // Dummy PIN "0000" is rejected 403
    const dummyRes = await call(bagAndTagApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(DEALER_12),
      body: { action: 'bag_photo_proof', entry_id: ENTRY_1, bag_number: 'BAG-1', current_chips: 88000, second_staff_pin: '0000' },
    });
    expect(dummyRes.statusCode).toBe(403);
    expect(dummyRes.body.error.code).toBe('INVALID_SECOND_STAFF_PIN');

    // Dealer's OWN PIN ("6666") cannot self-approve dual custody
    const selfPinRes = await call(bagAndTagApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(DEALER_12),
      body: { action: 'bag_photo_proof', entry_id: ENTRY_1, bag_number: 'BAG-1', current_chips: 88000, second_staff_pin: '6666' },
    });
    expect(selfPinRes.statusCode).toBe(403);
    expect(selfPinRes.body.error.code).toBe('DISTINCT_STAFF_REQUIRED');

    // Verified distinct active second staff PIN ("4444", FLOOR_12) succeeds
    const validRes = await call(bagAndTagApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(DEALER_12),
      body: { action: 'bag_photo_proof', entry_id: ENTRY_1, bag_number: 'BAG-1', current_chips: 88000, second_staff_pin: '4444' },
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.body.data.dual_pin_verified).toBe(true);
    expect(validRes.body.data.bag_photo_proof.dual_pin_verified).toBe(true);
    expect(harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1).current_chips).toBe(88000);
  });

  it('combine-flights.js preserves cumulative entries_count and actual_prizepool across flights and never merges distinct walk-ins sharing a name', async () => {
    const DAY2_ID = '33333333-3333-4333-8333-333333333390';
    const F1A_ID = '33333333-3333-4333-8333-333333333391';
    const F1B_ID = '33333333-3333-4333-8333-333333333392';
    harness.db.tables.commander_tournaments.push(
      {
        id: DAY2_ID,
        venue_id: 12,
        name: 'Championship Day 2',
        status: 'scheduled',
        buyin_amount: 500,
        current_entries: 0,
        actual_prizepool: null,
        settings: {},
      },
      {
        id: F1A_ID,
        venue_id: 12,
        name: 'Flight 1A',
        flight_label: '1A',
        status: 'paused',
        buyin_amount: 500,
        current_entries: 40,
        actual_prizepool: 20000,
        parent_tournament_id: DAY2_ID,
        settings: {},
      },
      {
        id: F1B_ID,
        venue_id: 12,
        name: 'Flight 1B',
        flight_label: '1B',
        status: 'paused',
        buyin_amount: 500,
        current_entries: 60,
        actual_prizepool: 30000,
        parent_tournament_id: DAY2_ID,
        settings: {},
      }
    );
    harness.db.tables.commander_tournament_entries.push(
      {
        id: 'walkin-1a',
        tournament_id: F1A_ID,
        player_id: null,
        player_name: 'John Smith',
        status: 'bagged',
        current_chips: 95000,
        metadata: {},
      },
      {
        id: 'walkin-1b',
        tournament_id: F1B_ID,
        player_id: null,
        player_name: 'John Smith',
        status: 'bagged',
        current_chips: 140000,
        metadata: {},
      }
    );

    const res = await call(combineFlightsApi, {
      method: 'POST',
      query: { id: DAY2_ID },
      headers: await staffHeader(FLOOR_12),
      body: { flight_ids: [F1A_ID, F1B_ID], multi_bag_policy: 'best_stack_forward' },
    });
    expect(res.statusCode).toBe(200);
    // Both distinct unlinked walk-ins survive separately
    expect(res.body.data.advancing_count).toBe(2);
    expect(res.body.data.surrendered_bags).toBe(0);
    // Cumulative entries (40 + 60 = 100) and prize pool ($20k + $30k = $50k) are preserved on Day 2
    const day2 = harness.db.tables.commander_tournaments.find((t) => t.id === DAY2_ID);
    expect(day2.current_entries).toBe(100);
    expect(day2.actual_prizepool).toBe(50000);
  });

  it('tournamentBounty.js uses optimistic CAS retries so concurrent knockouts never lose a bounty or double-claim a busted entry', async () => {
    const pkoTourn = {
      id: TOURN_SAT,
      tournament_type: 'pko',
      buyin_amount: 200,
      bounty_amount: 100,
      settings: { pko: { starting_bounty: 100 } },
    };
    const bustedA = {
      id: 'busted-a',
      tournament_id: TOURN_SAT,
      player_name: 'Victim A',
      status: 'eliminated',
      bounties_collected: 0,
      bounty_value: 100,
      bounty_winnings: 0,
      metadata: {},
    };
    const bustedB = {
      id: 'busted-b',
      tournament_id: TOURN_SAT,
      player_name: 'Victim B',
      status: 'eliminated',
      bounties_collected: 0,
      bounty_value: 100,
      bounty_winnings: 0,
      metadata: {},
    };
    harness.db.tables.commander_tournament_entries.push(bustedA, bustedB);

    const [awardA, awardB] = await Promise.all([
      applyKnockoutBounty(harness.client(), { tournament: pkoTourn, tournamentId: TOURN_SAT, bustedEntry: bustedA, eliminatorEntryId: ENTRY_1 }),
      applyKnockoutBounty(harness.client(), { tournament: pkoTourn, tournamentId: TOURN_SAT, bustedEntry: bustedB, eliminatorEntryId: ENTRY_1 }),
    ]);
    expect(awardA?.cash).toBe(50);
    expect(awardB?.cash).toBe(50);

    const killer = harness.db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_1);
    expect(killer.bounties_collected).toBe(2);
    expect(killer.bounty_winnings).toBe(100);
    expect(killer.bounty_value).toBe(150); // 50 initial + 50 + 50 added to head

    // Re-applying against an already-claimed busted entry awards nothing
    const replay = await applyKnockoutBounty(harness.client(), {
      tournament: pkoTourn,
      tournamentId: TOURN_SAT,
      bustedEntry: bustedA,
      eliminatorEntryId: ENTRY_1,
    });
    expect(replay).toBeNull();
  });
});

// ============================================================================
// 3. C-05, H-30, H-31, M-17, M-19, M-21, L-06, L-08
// ============================================================================
describe('3. C-05, H-30, H-31, M-17, M-19, M-21, L-06, L-08 Tournament Route Hardening', () => {
  it('C-05: entries, register, addon, and rebuy POST reject dealer, brush, and security with 403', async () => {
    for (const denied of [DEALER_12, BRUSH_12, SECURITY_12]) {
      const headers = await staffHeader(denied);
      expect((await call(entriesApi, { method: 'POST', query: { id: TOURN_CHEAP }, headers, body: { player_name: 'Walk In' } })).statusCode).toBe(403);
      expect((await call(registerApi, { method: 'POST', query: { id: TOURN_CHEAP }, headers, body: { player_name: 'Walk In', payment_method: 'cash' } })).statusCode).toBe(403);
      expect((await call(addonApi, { method: 'POST', query: { id: TOURN_SAT, entryId: ENTRY_1 }, headers, body: { payment_method: 'cash' } })).statusCode).toBe(403);
      expect((await call(rebuyApi, { method: 'POST', query: { id: TOURN_SAT, entryId: ENTRY_1 }, headers, body: { payment_method: 'cash' } })).statusCode).toBe(403);
    }
  });

  it('C-05: POST /api/tournaments/[id]/entries marks unpaid buy-in > 0 entries as unpaid and never mints comp dollars before payment', async () => {
    const res = await call(entriesApi, {
      method: 'POST',
      query: { id: TOURN_CHEAP },
      headers: await staffHeader(FLOOR_12),
      body: { player_id: PLAYER_1, player_name: 'Alice Anderson', member_id: 'mem-1' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.comp_awarded).toBeUndefined();
    expect(res.body.data.entry.metadata).toMatchObject({
      payment_status: 'unpaid',
      cage_payment_pending: true,
    });
    expect(res.body.data.entry.metadata.self_registered_at).toBeTruthy();
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(0);
  });

  it('C-05: register.js requires verified manager role or verified manager PIN when override_qualification is true on a freeroll', async () => {
    const FR_TOURN = '33333333-3333-4333-8333-333333333377';
    harness.db.tables.commander_tournaments.push({
      id: FR_TOURN,
      venue_id: 12,
      name: 'Hours Freeroll',
      tournament_type: 'freezeout',
      status: 'registration',
      buyin_amount: 0,
      buyin_fee: 0,
      starting_chips: 15000,
      settings: {
        freeroll_qualification: {
          enabled: true,
          min_cash_hours: 20,
          strict_qualification_only: true,
        },
      },
    });

    // Floor without manager PIN gets 403 MANAGER_APPROVAL_REQUIRED
    const floorDenied = await call(registerApi, {
      method: 'POST',
      query: { id: FR_TOURN },
      headers: await staffHeader(FLOOR_12),
      body: { player_name: 'Short Hours Sam', override_qualification: true },
    });
    expect(floorDenied.statusCode).toBe(403);
    expect(floorDenied.body.error.code).toBe('MANAGER_APPROVAL_REQUIRED');

    // Floor WITH verified manager PIN ("2222") succeeds
    const floorApproved = await call(registerApi, {
      method: 'POST',
      query: { id: FR_TOURN },
      headers: await staffHeader(FLOOR_12),
      body: { player_name: 'Short Hours Sam', override_qualification: true, manager_pin: '2222' },
    });
    expect(floorApproved.statusCode).toBe(201);
    expect(floorApproved.body.data.entry.metadata.freeroll_qualification).toMatchObject({
      override_applied: true,
      override_approved_by: MGR_12.id,
    });
  });

  it('H-30 & M-19: eliminate.js enforces denyTableStaff on regular tournaments; payout.js enforces server milestone value/threshold and gates tax/staking GET views', async () => {
    // 1) Cashier & security blocked 403 on regular freezeout elimination
    harness.db.tables.commander_tournaments[0].tournament_type = 'freezeout';
    for (const nonTable of [CASHIER_12, SECURITY_12]) {
      const elimRes = await call(eliminateApi, {
        method: 'POST',
        query: { id: TOURN_SAT },
        headers: await staffHeader(nonTable),
        body: { entry_id: ENTRY_1 },
      });
      expect(elimRes.statusCode).toBe(403);
    }

    // 2) Milestone seat claim rejects entry below milestone_threshold (25,000 < 100,000)
    harness.db.tables.commander_tournaments[0].tournament_type = 'satellite';
    const shortChipsRes = await call(payoutApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(FLOOR_12),
      body: { action: 'claim_milestone_seat', entry_id: ENTRY_1, seat_value: 999999 },
    });
    expect(shortChipsRes.statusCode).toBe(409);
    expect(shortChipsRes.body.error.code).toBe('MILESTONE_NOT_REACHED');

    // 3) Qualifying entry (120,000 >= 100,000) gets authoritative seat_value ($50), ignoring forged 999,999
    const validClaimRes = await call(payoutApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(FLOOR_12),
      body: { action: 'claim_milestone_seat', entry_id: ENTRY_2, seat_value: 999999, target_seat_cost: 999999 },
    });
    expect(validClaimRes.statusCode).toBe(200);
    expect(validClaimRes.body.data.voucher.seat_value).toBe(50);

    // 4) payout.js GET gates explicit tax/staking views (403 for dealer) and redacts tax/staking fields on general GET
    harness.db.tables.commander_tournaments[0].settings.wave5_action_swaps = [
      { entry_id: ENTRY_1, player_name: 'Alice Anderson', swaps: [{ recipient_name: 'Backer Bob', share_pct: 50 }], total_payout_dollars: 1000 },
    ];
    const dealerTaxView = await call(payoutApi, {
      method: 'GET',
      query: { id: TOURN_SAT, view: 'tax' },
      headers: await staffHeader(DEALER_12),
    });
    expect(dealerTaxView.statusCode).toBe(403);

    const dealerBasicGet = await call(payoutApi, {
      method: 'GET',
      query: { id: TOURN_SAT, mode: 'calculate' },
      headers: await staffHeader(DEALER_12),
    });
    expect(dealerBasicGet.statusCode).toBe(200);
    expect(dealerBasicGet.body.data.action_swaps).toEqual([]);
    expect(dealerBasicGet.body.data.wave5_deal_comparison).toBeNull();
    expect(dealerBasicGet.body.data.house_fees).toBeUndefined();
    expect(dealerBasicGet.body.data.calculated_payouts[0].w2g_required).toBeUndefined();
  });

  it('H-31 & M-17: clock.js blocks premature display auto-advance, aliases PII on public clock reads, and chip-history.js enforces isPublicTournamentRow', async () => {
    // Non-director display trying to auto-advance a fresh 20-minute level gets 409 LEVEL_NOT_ELAPSED
    const prematureRes = await call(clockApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(DEALER_12),
      body: { action: 'next_level', from_level: 0 },
    });
    expect(prematureRes.statusCode).toBe(409);
    expect(prematureRes.body.error.code).toBe('LEVEL_NOT_ELAPSED');

    // Seed clock audit log & Wave 4/5 telemetry names and verify public GET aliases every full name
    const t = harness.db.tables.commander_tournaments[0];
    t.settings.clock_audit_log = [{ id: 'a1', action: 'pause', actor_name: 'Frankie Floor', at: new Date().toISOString() }];
    t.settings.feature_moments = [{ id: 'fm1', player_name: 'Daniel Negreanu', summary: 'Hero call', level: 1 }];
    t.settings.wave5_penalties = [{ id: 'pen1', player_id: PLAYER_1, player_name: 'Phil Hellmuth', penalty_type: '1_orbit', table_seats: 9, hands_elapsed: 1, started_at_ms: Date.now() }];
    t.settings.wave5_tag_team = [{ team_id: 'tt1', team_name: 'Aces', members: [{ id: PLAYER_1, name: 'Erik Seidel' }, { id: PLAYER_2, name: 'Maria Ho' }], active_member_id: PLAYER_1, swap_history: [] }];
    t.settings.wave5_break_chips = [{ player_id: PLAYER_1, player_name: 'Vanessa Selbst', table_number: 1, chip_count: 55000, dealer_verified: true }];

    const publicClock = await call(clockApi, {
      method: 'GET',
      query: { id: TOURN_SAT },
    });
    expect(publicClock.statusCode).toBe(200);
    expect(publicClock.body.data.clockAuditLog[0].actor_name).toBe('Frankie F.');
    expect(publicClock.body.data.wave4_telemetry.feature_moments[0].player_name).toBe('Daniel N.');
    expect(publicClock.body.data.wave5_telemetry.active_penalties[0].player_name).toBe('Phil H.');
    expect(publicClock.body.data.wave5_telemetry.active_penalties[0].player_id).toBeNull();
    expect(publicClock.body.data.wave5_telemetry.tag_team_rosters[0].active_player_name).toBe('Erik S.');
    expect(publicClock.body.data.wave5_telemetry.tag_team_rosters[0].members[0].name).toBe('Erik S.');
    expect(publicClock.body.data.wave5_telemetry.break_chip_counts.top_stacks[0].player_name).toBe('Vanessa S.');
    expect(publicClock.body.data.wave5_telemetry.break_chip_counts.top_stacks[0].player_id).toBeNull();

    // chip-history.js returns 404 when tournament is private (broadcast_to_smarter: false)
    t.broadcast_to_smarter = false;
    const privHist = await call(chipHistoryApi, {
      method: 'GET',
      query: { id: TOURN_SAT },
    });
    expect(privHist.statusCode).toBe(404);
  });

  it('M-21: mystery-bounty.js refuses raw client tier_id unless backed by signed BOUNTY1. envelope or verified distinct second manager PIN', async () => {
    const MB_ID = '33333333-3333-4333-8333-333333333388';
    harness.db.tables.commander_tournaments.push({
      id: MB_ID,
      venue_id: 12,
      name: 'Mystery Bounty $500',
      tournament_type: 'mystery_bounty',
      status: 'running',
      current_level: 5,
      updated_at: '2026-12-25T20:00:00.000Z',
      settings: {
        mystery_bounty_unlocked: true,
        mystery_bounty: {
          enabled: true,
          unlocked: true,
          activation_mode: 'always',
          tiers: [
            { id: 'tier-top', label: '$25,000 Grand', amount: 25000, total_count: 1, drawn_count: 0 },
            { id: 'tier-min', label: '$100 Min', amount: 100, total_count: 10, drawn_count: 0 },
          ],
          draws: [],
        },
      },
    });

    // 1) Raw tier_id without signed envelope or manual_override is refused 403
    const rawTierRes = await call(mysteryBountyApi, {
      method: 'POST',
      query: { id: MB_ID },
      headers: await staffHeader(MGR_12),
      body: { action: 'draw', winner_name: 'Alice Anderson', tier_id: 'tier-top' },
    });
    expect(rawTierRes.statusCode).toBe(403);
    expect(rawTierRes.body.error.code).toBe('BOUNTY_ENVELOPE_REQUIRED');

    // 2) manual_override: true with caller's OWN manager PIN ("2222") is refused 403 (distinct second manager required)
    const selfOverrideRes = await call(mysteryBountyApi, {
      method: 'POST',
      query: { id: MB_ID },
      headers: await staffHeader(MGR_12),
      body: { action: 'draw', winner_name: 'Alice Anderson', tier_id: 'tier-top', manual_override: true, second_manager_pin: '2222' },
    });
    expect(selfOverrideRes.statusCode).toBe(403);
    expect(selfOverrideRes.body.error.code).toBe('DUAL_CUSTODY_REQUIRED');

    // 3) manual_override: true with verified DISTINCT second manager PIN ("3333", MGR2_12) succeeds and audits override
    const dualOverrideRes = await call(mysteryBountyApi, {
      method: 'POST',
      query: { id: MB_ID },
      headers: await staffHeader(MGR_12),
      body: {
        action: 'draw',
        winner_name: 'Alice Anderson',
        tier_id: 'tier-top',
        manual_override: true,
        second_manager_pin: '3333',
        override_reason: 'Damaged QR envelope verified at podium',
      },
    });
    expect(dualOverrideRes.statusCode).toBe(200);
    expect(dualOverrideRes.body.data.draw).toMatchObject({
      amount_usd: 25000,
      manual_override: true,
      override_approved_by: MGR2_12.id,
    });

    // 4) Signed BOUNTY1. token draws its cryptographically bound tier without manual override
    const signedEnv = signBountyEnvelopeToken({
      venueId: 12,
      tournamentId: MB_ID,
      envelopeCode: 'BOUNTY-001',
      tierIndex: 1,
    });
    const signedRes = await call(mysteryBountyApi, {
      method: 'POST',
      query: { id: MB_ID },
      headers: await staffHeader(MGR_12),
      body: { action: 'draw', winner_name: 'Bob Builder', envelope_token: signedEnv },
    });
    expect(signedRes.statusCode).toBe(200);
    expect(signedRes.body.data.draw.amount_usd).toBe(100);
  });

  it('L-06 & L-08: schedule.js & tables.js preserve clock_state via settings_patch; sync-tournament-to-club.js derives standings from DB and masks privacy_opt_out', async () => {
    expect(readSrc('pages/api/tournaments/[id]/schedule.js')).toContain("requireServiceRoleKey('tournaments/[id]/schedule')");
    expect(readSrc('pages/commander/td/[tournamentId]/tables.js')).toContain('settings_patch:');

    // schedule.js settings_patch preserves existing clock_state
    const patchRes = await call(scheduleApi, {
      method: 'POST',
      query: { id: TOURN_SAT },
      headers: await staffHeader(FLOOR_12),
      body: { venue_id: 12, action: 'settings_patch', settings_patch: { break_order: [3, 1, 2] } },
    });
    expect(patchRes.statusCode).toBe(200);
    const updatedTourn = harness.db.tables.commander_tournaments.find((t) => t.id === TOURN_SAT);
    expect(updatedTourn.settings.break_order).toEqual([3, 1, 2]);
    expect(updatedTourn.settings.clock_state.isRunning).toBe(true);

    // sync-tournament-to-club.js ignores forged req.body.standings/summary and masks privacy_opt_out
    harness.db.tables.poker_venues.find(v => v.id === 12).social_hub_page_id = 'page-12';
    harness.db.tables.social_pages.push({ id: 'page-12', is_public: true, linked_venue_id: '12', owner_id: OWNER_USER_A });
    const DONE_T = '33333333-3333-4333-8333-333333333366';
    harness.db.tables.commander_tournaments.push({
      id: DONE_T,
      venue_id: 12,
      name: 'Sunday Major',
      tournament_type: 'freezeout',
      status: 'running',
      buyin_amount: 200,
      buyin_fee: 25,
      starting_chips: 25000,
      current_entries: 2,
      actual_prizepool: 400,
      scheduled_start: '2026-12-25T18:00:00Z',
      settings: {},
    });
    harness.db.tables.commander_tournament_entries.push(
      {
        id: 'win-optout',
        tournament_id: DONE_T,
        player_id: PLAYER_1,
        player_name: 'Secret Whale',
        status: 'winner',
        finish_position: 1,
        payout_amount: 260,
        metadata: { privacy_opt_out: true },
      },
      {
        id: 'runner-up',
        tournament_id: DONE_T,
        player_id: PLAYER_2,
        player_name: 'Bob Builder',
        status: 'eliminated',
        finish_position: 2,
        payout_amount: 140,
        metadata: {},
      }
    );

    // Exercise the actual finish transition first. A later manual publication
    // must update that result rather than creating a second recap.
    const byId = (await import('../../pages/api/tournaments/[id].js')).default;
    const finish = await call(byId, {
      method: 'PUT', query: { id: DONE_T }, headers: await staffHeader(FLOOR_12),
      body: { venue_id: 12, status: 'completed' },
    });
    expect(finish.statusCode).toBe(200);
    expect(harness.db.tables.social_page_posts).toHaveLength(1);
    expect(harness.db.tables.social_page_posts[0].content).toContain('Champion: Anonymous Player - $260');
    const syncRes = await call(syncClubApi, {
      method: 'POST',
      headers: await staffHeader(FLOOR_12),
      body: {
        venue_id: 12,
        mode: 'results',
        tournament: { id: DONE_T },
        standings: [{ position: 1, player_name: 'FORGED FAKE WINNER', amount: 9999999 }],
        summary: { total_entries: 9999, prize_pool: 9999999 },
      },
    });
    expect(syncRes.statusCode).toBe(201);
    expect(harness.db.tables.social_page_posts).toHaveLength(1);
    const createdPost = harness.db.tables.social_page_posts[0];
    expect(createdPost.content).not.toContain('FORGED FAKE WINNER');
    expect(createdPost.content).not.toContain('Secret Whale');
    expect(createdPost.content).toContain('Champion: Anonymous Player - $260');
    expect(createdPost.content).toContain('2nd Bob B. - $140');
    expect(createdPost.metadata.actual_prizepool).toBe(400);
  });
});

// ============================================================================
// 4. C-15, H-32, H-33, M-07, M-18, M-19, M-20, L-07, L-08 (Leagues & Freerolls)
// ============================================================================
describe('4. C-15, H-32, H-33, M-07, M-18, M-19, M-20, L-07, L-08 Leagues & Freerolls Seal', () => {
  beforeEach(() => {
    harness.db.tables.commander_leagues.push(
      {
        id: LEAGUE_A,
        venue_id: 12,
        venues: [12],
        name: 'Austin Circuit Parent',
        season: 'Winter 2026',
        status: 'active',
        is_public: false,
        scoring_system: {
          version: 2,
          public_standings: false,
          teams_enabled: true,
          team_max_size: 2,
          team_captains: { Sharks: PLAYER_1 },
        },
      },
      {
        id: LEAGUE_SISTER,
        venue_id: 13,
        venues: [13],
        name: 'Sister Feeder League',
        season: 'Winter 2026',
        status: 'active',
        scoring_system: { version: 2, parent_league_id: LEAGUE_A },
      },
      {
        id: LEAGUE_RIVAL,
        venue_id: 99,
        venues: [99],
        name: 'Rival Unrelated League',
        season: 'Winter 2026',
        status: 'active',
        scoring_system: { version: 2, parent_league_id: LEAGUE_A },
      }
    );
    harness.db.tables.commander_league_standings.push(
      { id: 'ls-1', league_id: LEAGUE_A, player_key: `p:${PLAYER_1}`, player_id: PLAYER_1, player_name: 'Alice Anderson', points: 120, events_played: 3, wins: 1, cashes: 2, team_name: 'Sharks' },
      { id: 'ls-2', league_id: LEAGUE_SISTER, player_key: `p:${PLAYER_2}`, player_id: PLAYER_2, player_name: 'Bob Builder', points: 95, events_played: 2, wins: 0, cashes: 1, team_name: 'Sharks' },
      { id: 'ls-ex', league_id: LEAGUE_SISTER, player_key: `p:${PLAYER_EX}`, player_id: PLAYER_EX, player_name: 'Excluded Evan', points: 300, events_played: 4, wins: 2, cashes: 4 },
      { id: 'ls-rival', league_id: LEAGUE_RIVAL, player_key: 'n:rival-spy', player_id: null, player_name: 'Rival Spy', points: 999, events_played: 5, wins: 5, cashes: 5 }
    );
    harness.db.tables.commander_league_memberships.push(
      { id: 'lm-1', league_id: LEAGUE_A, venue_id: 12, player_key: `p:${PLAYER_1}`, player_id: PLAYER_1, player_name: 'Alice Anderson', team_name: 'Sharks', enrolled: true, dues_paid: true },
      { id: 'lm-2', league_id: LEAGUE_A, venue_id: 12, player_key: `p:${PLAYER_2}`, player_id: PLAYER_2, player_name: 'Bob Builder', team_name: 'Jets', enrolled: true, dues_paid: true }
    );
    harness.db.tables.commander_freerolls.push(
      {
        id: FREEROLL_1,
        venue_id: 12,
        name: 'Monthly $10K Freeroll',
        status: 'qualifying',
        is_public: true,
        qualification_type: 'cash_hours',
        qualification_threshold: 20,
        scheduled_date: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
        prize_pool: 10000,
        completed_winners: [{ place: 1, player_name: 'Alice Anderson', player_id: PLAYER_1, gross_amount: 6000 }],
        settings: {
          bonus_chips: { early_bird_enabled: true, early_bird_chips: 3000, early_bird_minutes_before: 15 },
          security_controls: { require_manager_pin_for_overrides: false, pin_chip_threshold: 5000 },
        },
      },
      {
        id: FREEROLL_PRIV,
        venue_id: 12,
        name: 'VIP Secret Invitational',
        status: 'qualifying',
        is_public: false,
        qualification_type: 'vip_tier',
        qualification_threshold: 10,
        prize_pool: 25000,
        settings: { is_public: false },
      }
    );
    harness.db.tables.commander_freeroll_qualifications.push(
      {
        id: QUAL_1,
        freeroll_id: FREEROLL_1,
        player_id: PLAYER_1,
        player_name: 'Alice Anderson',
        hours_logged: 25,
        points_earned: 0,
        is_qualified: true,
        is_alternate: false,
        rsvp_status: 'confirmed',
        starting_chips: 15000,
        bonus_chips: 0,
      },
      {
        id: QUAL_ALT_1,
        freeroll_id: FREEROLL_1,
        player_id: PLAYER_2,
        player_name: 'Bob Builder',
        hours_logged: 20,
        points_earned: 0,
        is_qualified: false,
        is_alternate: true,
        seat_priority: 1,
        rsvp_status: 'pending',
      },
      {
        id: QUAL_ALT_2,
        freeroll_id: FREEROLL_1,
        player_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        player_name: 'Charlie Third',
        hours_logged: 20,
        points_earned: 0,
        is_qualified: false,
        is_alternate: true,
        seat_priority: 2,
        rsvp_status: 'pending',
      }
    );
  });

  it('C-15: blocks cross-venue parent_league_id & push_circuit_rules across unrelated owners, and filters RG self-excluded patrons from regional standings', async () => {
    // 1) Unrelated Venue 99 cannot link parent_league_id to Venue 12's LEAGUE_A
    const linkRivalRes = await call(leagueIndexApi, {
      method: 'PATCH',
      query: { id: LEAGUE_RIVAL },
      headers: await staffHeader(OWNER_99),
      body: { scoring_system: { version: 2, parent_league_id: null } },
    });
    expect(linkRivalRes.statusCode).toBe(200);

    const hijackRes = await call(leagueIndexApi, {
      method: 'PATCH',
      query: { id: LEAGUE_RIVAL },
      headers: await staffHeader(OWNER_99),
      body: { scoring_system: { version: 2, parent_league_id: LEAGUE_A } },
    });
    expect(hijackRes.statusCode).toBe(403);
    expect(hijackRes.body.error.code).toBe('CROSS_VENUE_UNAUTHORIZED');

    // 2) If an unauthorized feeder row exists in DB, push_circuit_rules refuses 403
    harness.db.tables.commander_leagues.find((l) => l.id === LEAGUE_RIVAL).scoring_system.parent_league_id = LEAGUE_A;
    const pushDenied = await call(leagueSeasonApi, {
      method: 'POST',
      query: { id: LEAGUE_A },
      headers: await staffHeader(OWNER_12),
      body: { action: 'push_circuit_rules' },
    });
    expect(pushDenied.statusCode).toBe(403);
    expect(pushDenied.body.error.code).toBe('CROSS_VENUE_UNAUTHORIZED');

    // 3) Cross-venue import_standings from Venue 99 into Venue 12 is refused 403
    const importDenied = await call(leagueSeasonApi, {
      method: 'POST',
      query: { id: LEAGUE_A },
      headers: await staffHeader(OWNER_12),
      body: {
        action: 'import_standings',
        source_venue_id: 99,
        rows: [{ player_name: 'Imported Spy', points: 500 }],
      },
    });
    expect(importDenied.statusCode).toBe(403);

    // 4) loadRegionalCircuitStandings excludes unauthorized Venue 99 feeder AND self-excluded patrons at sister Venue 13
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-sister',
      venue_id: 13,
      player_id: PLAYER_EX,
      exclusion_type: 'self_exclusion',
      lifted_at: null,
      expires_at: null,
    });
    const regional = await loadRegionalCircuitStandings(harness.client(), LEAGUE_A);
    expect(regional.feeder_leagues.map((f) => f.id)).toEqual([LEAGUE_SISTER]);
    const regionalNames = regional.standings.map((s) => s.player_name);
    expect(regionalNames).toContain('Alice Anderson');
    expect(regionalNames).toContain('Bob Builder');
    expect(regionalNames).not.toContain('Rival Spy');
    expect(regionalNames).not.toContain('Excluded Evan');
  });

  it('H-32 & M-07: serializeJsonLd escapes </script> breakout vectors and sanitizeSearchTerm strips dots and quotes for PostgREST .or()', () => {
    const publicFreerollPageSrc = readSrc('pages/commander/freerolls/public/[id].js');
    expect(publicFreerollPageSrc).toContain('dangerouslySetInnerHTML={{ __html: serializeJsonLd(sportsEventJsonLd) }}');
    expect(publicFreerollPageSrc).not.toContain('dangerouslySetInnerHTML={{ __html: JSON.stringify(sportsEventJsonLd) }}');

    const fnStart = publicFreerollPageSrc.indexOf('export function serializeJsonLd(value)');
    const fnEnd = publicFreerollPageSrc.indexOf('\nexport default function PublicFreerollStandingsPage');
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = publicFreerollPageSrc
      .slice(fnStart, fnEnd)
      .replace(/^export\s+function\s+serializeJsonLd/, 'return function serializeJsonLd');
    const serializeJsonLd = new Function(fnBody)();

    const xssPayload = {
      '@type': 'SportsEvent',
      name: 'Freeroll </script><script>alert(1)</script> & Friends\u2028\u2029',
    };
    const serialized = serializeJsonLd(xssPayload);
    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<script>');
    expect(serialized).toContain('\\u003c/script\\u003e');
    expect(serialized).toContain('\\u0026');

    const cleaned = sanitizeSearchTerm('foo",is_active.eq.true,member_number.ilike."%bar%');
    expect(cleaned).not.toContain('"');
    expect(cleaned).not.toContain('.');
    expect(cleaned).not.toContain(',');
    expect(cleaned).not.toContain('%');
  });

  it('H-33 & M-18: freerolls/my.js requires physical venue kiosk/staff presence on kiosk_check_in and hides private freerolls on ?venue_id= discovery', async () => {
    authUserRef.current = { id: PLAYER_1 };

    // 1) Discovery query ?venue_id=12 returns public FREEROLL_1 and hides private FREEROLL_PRIV
    const discRes = await call(freerollsMyApi, {
      method: 'GET',
      query: { venue_id: '12' },
    });
    expect(discRes.statusCode).toBe(200);
    expect(discRes.body.data.freerolls.map((f) => f.id)).toEqual([FREEROLL_1]);

    // 2) Remote player calling kiosk_check_in from home without x-device-credential or staff session gets 403
    const remoteCheckIn = await call(freerollsMyApi, {
      method: 'POST',
      body: { action: 'kiosk_check_in', freeroll_id: FREEROLL_1 },
    });
    expect(remoteCheckIn.statusCode).toBe(403);
    expect(remoteCheckIn.body.error.code).toBe('KIOSK_PRESENCE_REQUIRED');

    // 3) Paired physical kiosk device at Venue 12 succeeds on kiosk_check_in
    harness.db.tables.commander_table_displays.push({
      id: 'disp-kiosk-12',
      venue_id: 12,
      device_id: 'kiosk-front-12',
      device_type: 'kiosk',
      is_active: true,
    });
    harness.db.rpcHandlers.commander_freeroll_mark_attendance = () => ({ data: 'ok', error: null });
    harness.db.rpcHandlers.commander_freeroll_award_bonus = () => ({ data: 'ok', error: null });
    const deviceToken = signDeviceCredential({
      kind: 'kiosk',
      venue_id: 12,
      pairing_id: 'disp-kiosk-12',
    });

    const kioskOk = await call(freerollsMyApi, {
      method: 'POST',
      headers: { [DEVICE_CREDENTIAL_HEADER]: deviceToken },
      body: { action: 'kiosk_check_in', freeroll_id: FREEROLL_1 },
    });
    expect(kioskOk.statusCode).toBe(200);
    expect(kioskOk.body.data.checked_in).toBe(true);
  });

  it('H-33 & L-07: qualifications.js unconditionally requires manager PIN + writes commander_audit_logs on overrides, and GET rsvp_token never mutates state', async () => {
    // 1) Floor attempting manual add without manager PIN is refused 403 EVEN WHEN require_manager_pin_for_overrides is false
    const floorNoPin = await call(freerollQualsApi, {
      method: 'POST',
      query: { id: FREEROLL_1 },
      headers: await staffHeader(FLOOR_12),
      body: { player_name: 'Manual VIP', manually_added: true, is_qualified: true, override_reason: 'Host comp' },
    });
    expect(floorNoPin.statusCode).toBe(403);
    expect(floorNoPin.body.error.code).toBe('PIN_REQUIRED');

    // 2) Floor with verified manager PIN ("2222") succeeds and writes commander_audit_logs entry
    const floorWithPin = await call(freerollQualsApi, {
      method: 'POST',
      query: { id: FREEROLL_1 },
      headers: await staffHeader(FLOOR_12),
      body: {
        player_name: 'Manual VIP',
        manually_added: true,
        is_qualified: true,
        override_reason: 'Host comp',
        manager_pin: '2222',
      },
    });
    expect(floorWithPin.statusCode).toBe(200);
    expect(harness.db.tables.commander_audit_logs.some((a) => a.action === 'freeroll_manual_override')).toBe(true);

    // 3) L-07: GET with signed decline rsvp_token is scanner-safe (does NOT flip confirmed -> declined or promote alternate)
    const declineToken = createSignedRsvpToken({
      freerollId: FREEROLL_1,
      qualificationId: QUAL_1,
      playerId: PLAYER_1,
      venueId: 12,
      status: 'declined',
    });
    const scannerGet = await call(freerollQualsApi, {
      method: 'GET',
      query: { id: FREEROLL_1, rsvp_token: declineToken },
    });
    expect(scannerGet.statusCode).toBe(200);
    expect(scannerGet.body.data.confirmation_required).toBe(true);
    expect(harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_1).rsvp_status).toBe('confirmed');
    expect(harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_ALT_1).is_alternate).toBe(true);

    // POST with the same signed token mutates RSVP state and promotes 1 alternate
    const confirmPost = await call(freerollQualsApi, {
      method: 'POST',
      query: { id: FREEROLL_1 },
      body: { rsvp_token: declineToken },
    });
    expect(confirmPost.statusCode).toBe(200);
    expect(harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_1).rsvp_status).toBe('declined');
    expect(harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_ALT_1).is_alternate).toBe(false);
  });

  it('H-33: sms-reply.js validates Twilio signature before rate limiting and makes NO decline idempotent so 5 repeated NO texts promote only 1 alternate', async () => {
    const prevToken = process.env.TWILIO_AUTH_TOKEN;
    process.env.TWILIO_AUTH_TOKEN = 'twilio-lane-c-secret';
    try {
      const url = 'https://smarter.poker/api/commander/freerolls/sms-reply';
      const params = { From: '+15125550101', Body: 'NO' };
      const sortedKeys = Object.keys(params).sort();
      const paramStr = sortedKeys.reduce((acc, k) => acc + k + params[k], '');
      const validSig = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN).update(url + paramStr).digest('base64');
      expect(verifyTwilioRequestSignature(process.env.TWILIO_AUTH_TOKEN, validSig, [url], params)).toBe(true);

      // Invalid signature rejected 403 before phone rate-limit bucket is touched
      const forged = await call(freerollSmsApi, {
        method: 'POST',
        headers: {
          host: 'smarter.poker',
          'x-forwarded-proto': 'https',
          'x-twilio-signature': 'forged-bad-sig',
        },
        body: params,
      });
      expect(forged.statusCode).toBe(403);

      // Texting NO 5 times promotes ONLY QUAL_ALT_1 (QUAL_ALT_2 remains an alternate!)
      for (let i = 0; i < 5; i += 1) {
        const res = await call(freerollSmsApi, {
          method: 'POST',
          headers: {
            host: 'smarter.poker',
            'x-forwarded-proto': 'https',
            'x-twilio-signature': validSig,
          },
          body: params,
        });
        expect(res.statusCode).toBe(200);
      }

      const alt1 = harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_ALT_1);
      const alt2 = harness.db.tables.commander_freeroll_qualifications.find((q) => q.id === QUAL_ALT_2);
      expect(alt1.is_alternate).toBe(false);
      expect(alt1.is_qualified).toBe(true);
      expect(alt2.is_alternate).toBe(true);
    } finally {
      if (prevToken === undefined) delete process.env.TWILIO_AUTH_TOKEN;
      else process.env.TWILIO_AUTH_TOKEN = prevToken;
    }
  });

  it('M-18: leagues/[id]/public-standings.js blocks random signed-in non-members from private leagues and masks other players last names', async () => {
    // Random logged-in user not enrolled in private LEAGUE_A gets 403
    authUserRef.current = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
    const outsiderRes = await call(leaguePublicStandingsApi, {
      method: 'GET',
      query: { id: LEAGUE_A },
    });
    expect(outsiderRes.statusCode).toBe(403);

    // Enrolled member PLAYER_2 can view private league, sees own full name, and sees Alice's last name masked ("Alice A.")
    harness.db.tables.commander_league_standings.push({
      id: 'ls-p2-a',
      league_id: LEAGUE_A,
      player_key: `p:${PLAYER_2}`,
      player_id: PLAYER_2,
      player_name: 'Bob Builder',
      points: 80,
      events_played: 2,
      wins: 0,
      cashes: 1,
    });
    authUserRef.current = { id: PLAYER_2 };
    const memberRes = await call(leaguePublicStandingsApi, {
      method: 'GET',
      query: { id: LEAGUE_A },
    });
    expect(memberRes.statusCode).toBe(200);
    const aliceRow = memberRes.body.data.standings.find((r) => !r.is_me);
    const bobRow = memberRes.body.data.standings.find((r) => r.is_me);
    expect(aliceRow.player_name).toBe('Alice A.');
    expect(bobRow.player_name).toBe('Bob Builder');
  });

  it('M-19: restricts league financial/dues-comp/integrity views and freeroll closeout-packet & operations tax/finance endpoints to MANAGER_ROLES / CASHIER_VIEW_ROLES', async () => {
    // Floor & dealer cannot access league revenue, integrity, or pay_dues_comp
    for (const staff of [DEALER_12, FLOOR_12]) {
      const headers = await staffHeader(staff);
      expect((await call(leagueSeasonApi, { method: 'GET', query: { id: LEAGUE_A, view: 'revenue' }, headers })).statusCode).toBe(403);
      expect((await call(leagueSeasonApi, { method: 'GET', query: { id: LEAGUE_A, view: 'integrity' }, headers })).statusCode).toBe(403);
      expect((await call(leagueSeasonApi, { method: 'POST', query: { id: LEAGUE_A }, headers, body: { action: 'pay_dues_comp', member_id: PLAYER_1 } })).statusCode).toBe(403);
    }

    // Floor & dealer cannot download W-2G/1099 IRIS tax exports from closeout-packet.js
    for (const staff of [DEALER_12, FLOOR_12, SECURITY_12]) {
      const headers = await staffHeader(staff);
      expect((await call(freerollCloseoutApi, { method: 'GET', query: { id: FREEROLL_1, format: 'iris_csv' }, headers })).statusCode).toBe(403);
      expect((await call(freerollCloseoutApi, { method: 'GET', query: { id: FREEROLL_1, format: 'tax_form_html' }, headers })).statusCode).toBe(403);
    }
    // Cashier & manager ARE allowed on closeout-packet.js
    expect((await call(freerollCloseoutApi, { method: 'GET', query: { id: FREEROLL_1, format: 'iris_csv' }, headers: await staffHeader(CASHIER_12) })).statusCode).toBe(200);

    // Dealer/brush/security blocked 403 on freerolls/[id]/operations GET; floor gets roi redacted (null) and 403 on ?view=roi
    expect((await call(freerollOpsApi, { method: 'GET', query: { id: FREEROLL_1 }, headers: await staffHeader(DEALER_12) })).statusCode).toBe(403);
    expect((await call(freerollOpsApi, { method: 'GET', query: { id: FREEROLL_1, view: 'roi' }, headers: await staffHeader(FLOOR_12) })).statusCode).toBe(403);
    const floorOpsGet = await call(freerollOpsApi, { method: 'GET', query: { id: FREEROLL_1 }, headers: await staffHeader(FLOOR_12) });
    expect(floorOpsGet.statusCode).toBe(200);
    expect(floorOpsGet.body.data.roi).toBeNull();
  });

  it('M-20 & L-08: enforces team captain ownership, finalized-season blocks, and max_team_size on roster requests, plus whitelists freeroll template defaults', async () => {
    // 1) PLAYER_2 (on team Jets) cannot submit a roster request for team Sharks (captain is PLAYER_1)
    authUserRef.current = { id: PLAYER_2, email: 'bob@smarter.poker' };
    const wrongCaptain = await call(leagueRosterReqApi, {
      method: 'POST',
      body: { league_id: LEAGUE_A, team_name: 'Sharks', request_type: 'add_player', target_player_name: 'Sneaky Pete' },
    });
    expect(wrongCaptain.statusCode).toBe(403);
    expect(wrongCaptain.body.error.code).toBe('NOT_TEAM_CAPTAIN');

    // 2) Designated captain PLAYER_1 submits valid add_player request for Sharks (currently 1 of max 2)
    authUserRef.current = { id: PLAYER_1, email: 'alice@smarter.poker' };
    const validReq = await call(leagueRosterReqApi, {
      method: 'POST',
      body: { league_id: LEAGUE_A, team_name: 'Sharks', request_type: 'add_player', target_player_name: 'Teammate Two' },
    });
    expect(validReq.statusCode).toBe(201);

    // Fill Sharks to max_team_size (2) and verify review_roster_request enforces TEAM_FULL (409)
    harness.db.tables.commander_league_memberships.push({
      id: 'lm-sharks-2',
      league_id: LEAGUE_A,
      venue_id: 12,
      player_key: 'n:already-there',
      player_name: 'Already There',
      team_name: 'Sharks',
      enrolled: true,
    });
    const fullApprove = await call(leagueSeasonApi, {
      method: 'POST',
      query: { id: LEAGUE_A },
      headers: await staffHeader(FLOOR_12),
      body: { action: 'review_roster_request', request_id: validReq.body.data.id, decision: 'approved' },
    });
    expect(fullApprove.statusCode).toBe(409);
    expect(fullApprove.body.error.code).toBe('TEAM_FULL');

    // 3) Finalized/completed season blocks roster mutations in both roster-request.js and season.js
    harness.db.tables.commander_leagues.find((l) => l.id === LEAGUE_A).status = 'completed';
    const closedCapReq = await call(leagueRosterReqApi, {
      method: 'POST',
      body: { league_id: LEAGUE_A, team_name: 'Sharks', request_type: 'remove_player', target_player_name: 'Already There' },
    });
    expect(closedCapReq.statusCode).toBe(409);
    expect(closedCapReq.body.error.code).toBe('SEASON_FINALIZED');

    const closedTdMut = await call(leagueSeasonApi, {
      method: 'POST',
      query: { id: LEAGUE_A },
      headers: await staffHeader(FLOOR_12),
      body: { action: 'set_team', player_name: 'Latecomer', team_name: 'Jets' },
    });
    expect(closedTdMut.statusCode).toBe(409);
    expect(closedTdMut.body.error.code).toBe('SEASON_FINALIZED');

    // 4) L-08: freerolls/templates.js rejects unknown keys and out-of-range numbers in defaults
    expect(validateAndSanitizeTemplateDefaults({ evil_script_key: 'boom' }).ok).toBe(false);
    expect(validateAndSanitizeTemplateDefaults({ stack_config: { base_chips: -500 } }).ok).toBe(false);

    const badTplRes = await call(freerollTemplatesApi, {
      method: 'POST',
      headers: await staffHeader(FLOOR_12),
      body: { name: 'Bad Defaults Template', defaults: { arbitrary_key: true } },
    });
    expect(badTplRes.statusCode).toBe(400);

    const goodTplRes = await call(freerollTemplatesApi, {
      method: 'POST',
      headers: await staffHeader(FLOOR_12),
      body: {
        name: 'Clean Validated Template',
        qualification_type: 'cash_hours',
        qualification_threshold: 15,
        prize_pool: 5000,
        defaults: {
          stack_config: { mode: 'flat', base_chips: 20000, max_chips_cap: 40000 },
          bonus_chips: { early_bird_enabled: true, early_bird_chips: 2500 },
        },
      },
    });
    expect(goodTplRes.statusCode).toBe(201);
    expect(goodTplRes.body.data.template.defaults.stack_config.base_chips).toBe(20000);
  });
});
