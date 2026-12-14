/**
 * Comprehensive Unit & Security Regression Suite:
 * Club Commander Table Tablets, QR Scan-In & Tournament Dealer Verification (Lane 1)
 *
 * Runs REAL route handlers and REAL auth.js / deviceCredential.js / tableTabletAuth.js
 * against the in-memory database harness (w2cHarness).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const broadcastFetchSpy = vi.fn(async () => ({ ok: true, status: 202 }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: { TABLE_UPDATE: 'table_update', TABLE_DELETE: 'table_delete' } }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  sendSeatNotification: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const {
  isTournamentTableRow,
  extractEntryVerificationFields,
  resolveTableTabletCaller,
  broadcastTableSync,
} = await import('../../src/lib/commander/tableTabletAuth');
const {
  occupyGameSeatForTableSeat,
  releaseGameSeatForTableSeat,
} = await import('../../src/lib/commander/tableSeatMirror');

const { default: verifyEntry } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/verify.js');
const { default: playerScanIn } = await import('../../pages/api/dealer/player-scan-in.js');
const { default: dealerSeat } = await import('../../pages/api/dealer/seat.js');
const { default: dealerScan } = await import('../../pages/api/dealer/scan.js');
const { default: tabletData } = await import('../../pages/api/dealer/tablet-data.js');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view.js');
const { default: registerTournament } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: playerUnseat } = await import('../../pages/api/dealer/player-unseat.js');
const { default: addTime } = await import('../../pages/api/dealer/sessions/[id]/add-time.js');
const { default: endSession } = await import('../../pages/api/dealer/sessions/[id]/end.js');
const { default: sessionAction, moveSeatOnlyPlayer } = await import('../../pages/api/dealer/session-action.js');
const { default: dealerSessions } = await import('../../pages/api/dealer/sessions/index.js');
const { default: tablesById } = await import('../../pages/api/tables/[id].js');
const { default: tablesByNumber } = await import('../../pages/api/tables/by-number.js');
const { default: houseRules } = await import('../../pages/api/tables/house-rules.js');
const { default: tablesDealerScan } = await import('../../pages/api/tables/dealer-scan.js');
const { default: handForHand } = await import('../../pages/api/tournaments/[id]/hand-for-hand.js');
const { default: tableConcierge } = await import('../../pages/api/player/table-concierge.js');
const { default: handCount } = await import('../../pages/api/dealer/hand-count.js');
const { default: seatChange } = await import('../../pages/api/dealer/seat-change.js');

const VENUE_A = 101;
const VENUE_B = 202;

const TOURN_UUID = '11111111-1111-4111-8111-111111111111';
const ENTRY_A_UUID = '22222222-2222-4222-8222-222222222201';
const ENTRY_B_UUID = '22222222-2222-4222-8222-222222222202';
const ENTRY_C_UUID = '22222222-2222-4222-8222-222222222203';
const ENTRY_ELIM_UUID = '22222222-2222-4222-8222-222222222204';
const ENTRY_UNSEATED_UUID = '22222222-2222-4222-8222-222222222205';

const MEMBER_ALICE_UUID = '33333333-3333-4333-8333-333333333301';
const MEMBER_BOB_UUID = '33333333-3333-4333-8333-333333333302';
const MEMBER_CAROL_UUID = '33333333-3333-4333-8333-333333333303';
const MEMBER_WALKUP_UUID = '33333333-3333-4333-8333-333333333304';
const MEMBER_CASH_UUID = '33333333-3333-4333-8333-333333333305';
const USER_ALICE_UUID = '44444444-4444-4444-8444-444444444401';
const USER_CASH_UUID = '44444444-4444-4444-8444-444444444405';
const SESSION_1_UUID = '55555555-5555-4555-8555-555555555501';

const DEALER_A = staffRow('staff-dealer-a', VENUE_A, 'dealer', { display_name: 'Dealer Dana' });
const FLOOR_A = staffRow('staff-floor-a', VENUE_A, 'floor', { display_name: 'Floor Frankie' });
const MANAGER_A = staffRow('staff-mgr-a', VENUE_A, 'manager', { display_name: 'Manager Morgan' });
const DUAL_A = staffRow('staff-dual-a', VENUE_A, 'dualrate', { display_name: 'Dual Casey', qr_code: 'STAFF-101-DUAL' });
const ADMIN_A = staffRow('staff-admin-a', VENUE_A, 'admin', { display_name: 'Admin Riley', qr_code: 'STAFF-101-ADMIN' });
const CASHIER_A = staffRow('staff-cashier-a', VENUE_A, 'cashier', { display_name: 'Cashier Chris' });
const SECURITY_A = staffRow('staff-sec-a', VENUE_A, 'security', { display_name: 'Security Sam' });
const MANAGER_B = staffRow('staff-mgr-b', VENUE_B, 'manager', { display_name: 'Other Room Mgr' });

const mintTablet = (venueId, tableNumber, version = 1, pairingId = null) =>
  dc.signDeviceCredential({
    kind: 'tablet',
    venue_id: venueId,
    table_number: tableNumber,
    version,
    pairing_id: pairingId,
  });

function seedFullRoom(overrides = {}) {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Poker Club', is_active: true, timezone: 'America/Chicago' },
      { id: VENUE_B, name: 'Dallas Poker Club', is_active: true, timezone: 'America/Chicago' },
    ],
    commander_staff: [DEALER_A, FLOOR_A, MANAGER_A, DUAL_A, ADMIN_A, CASHIER_A, SECURITY_A, MANAGER_B],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        venue_type: 'texas',
        time_billing_rate: 12,
        auto_comp_rate: 0,
        updated_at: nowIso,
        desk_customization: {
          tc_config: {
            device_credential_version: 1,
            table_house_rules: {
              '1': ['straddle', 'bomb_pots'],
              '3': ['run_it_twice'],
            },
            concierge_queue: [
              {
                id: 'conc-t3',
                venue_id: VENUE_A,
                table_number: 3,
                seat_number: 2,
                request_type: 'chips',
                label: 'Chip Runner',
                category: 'cage',
                priority: 1,
                status: 'pending',
                created_at: nowIso,
                updated_at: nowIso,
              },
              {
                id: 'conc-t7',
                venue_id: VENUE_A,
                table_number: 7,
                seat_number: 4,
                request_type: 'floor_ruling',
                label: 'Floor Assistance',
                category: 'floor',
                priority: 1,
                status: 'pending',
                created_at: nowIso,
                updated_at: nowIso,
              },
            ],
          },
        },
      },
      {
        venue_id: VENUE_B,
        venue_type: 'texas',
        updated_at: nowIso,
        desk_customization: { tc_config: { device_credential_version: 1 } },
      },
    ],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_A, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash', table_purpose: 'cash_game', game_type: 'NLH', stakes: '1/3', tournament_id: null, hands_dealt: 10 },
      { id: 'tbl-3', venue_id: VENUE_A, table_number: 3, table_name: 'Table 3', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: TOURN_UUID, hands_dealt: 0 },
      { id: 'tbl-4', venue_id: VENUE_A, table_number: 4, table_name: 'Table 4', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: TOURN_UUID, hands_dealt: 0 },
      { id: 'tbl-empty-tourn', venue_id: VENUE_A, table_number: 5, table_name: 'Table 5', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: TOURN_UUID, hands_dealt: 0 },
      { id: 'tbl-unlinked-tourn', venue_id: VENUE_A, table_number: 6, table_name: 'Table 6', max_seats: 9, status: 'available', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: null, hands_dealt: 0 },
    ],
    commander_tournaments: [
      {
        id: TOURN_UUID,
        venue_id: VENUE_A,
        name: 'Saturday Deepstack',
        status: 'registration',
        tournament_type: 'freezeout',
        buyin_amount: 150,
        buyin_fee: 30,
        starting_chips: 25000,
        max_entries: 50,
        late_reg_open: true,
        late_registration_levels: 6,
        current_level: 0,
        blind_structure: [{ small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
        settings: {},
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_A_UUID,
        tournament_id: TOURN_UUID,
        player_id: USER_ALICE_UUID,
        player_name: 'Alice Ace',
        table_number: 3,
        seat_number: 2,
        current_chips: 0,
        status: 'seated',
        rebuy_count: 0,
        addon_taken: false,
        metadata: { member_id: MEMBER_ALICE_UUID, cage_registered_at: nowIso },
      },
      {
        id: ENTRY_B_UUID,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Bob Blinds',
        table_number: 3,
        seat_number: 5,
        current_chips: 25000,
        status: 'registered',
        rebuy_count: 0,
        addon_taken: false,
        metadata: { member_id: MEMBER_BOB_UUID },
      },
      {
        id: ENTRY_C_UUID,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Carol Cutoff',
        table_number: 4,
        seat_number: 1,
        current_chips: 25000,
        status: 'active',
        rebuy_count: 0,
        addon_taken: false,
        metadata: { member_id: MEMBER_CAROL_UUID, verified_at: nowIso, verified_by: 'Floor Frankie' },
      },
      {
        id: ENTRY_ELIM_UUID,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Eliminated Ed',
        table_number: 3,
        seat_number: 8,
        current_chips: 0,
        status: 'eliminated',
        rebuy_count: 0,
        addon_taken: false,
        metadata: {},
      },
      {
        id: ENTRY_UNSEATED_UUID,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Unseated Uma',
        table_number: null,
        seat_number: null,
        current_chips: 0,
        status: 'registered',
        rebuy_count: 0,
        addon_taken: false,
        metadata: { member_id: '33333333-3333-4333-8333-333333333399' },
      },
    ],
    commander_members: [
      {
        id: MEMBER_ALICE_UUID,
        venue_id: VENUE_A,
        user_id: USER_ALICE_UUID,
        first_name: 'Alice',
        last_name: 'Ace',
        qr_code: 'CMD-101-ALICE',
        member_number: 'M-1001',
        phone: '5551112222',
        membership_status: 'active',
        membership_tier: 'vip',
        time_balance_minutes: 180,
        total_visits: 5,
      },
      {
        id: MEMBER_BOB_UUID,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Bob',
        last_name: 'Blinds',
        qr_code: 'CMD-101-BOB',
        member_number: 'M-1002',
        phone: '(512) 555-0199',
        membership_status: 'active',
        membership_tier: 'standard',
        time_balance_minutes: 60,
        total_visits: 2,
      },
      {
        id: MEMBER_CAROL_UUID,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Carol',
        last_name: 'Cutoff',
        qr_code: 'CMD-101-CAROL',
        member_number: 'M-1003',
        phone: '15125550144',
        membership_status: 'active',
        membership_tier: 'standard',
        time_balance_minutes: 120,
        total_visits: 3,
      },
      {
        id: MEMBER_WALKUP_UUID,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Walkup',
        last_name: 'Wendy',
        qr_code: 'CMD-101-WENDY',
        member_number: 'M-1004',
        phone: '5125550177',
        membership_status: 'active',
        membership_tier: 'standard',
        time_balance_minutes: 0,
        total_visits: 1,
      },
      {
        id: '33333333-3333-4333-8333-333333333399',
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Unseated',
        last_name: 'Uma',
        qr_code: 'CMD-101-UMA',
        member_number: 'M-1099',
        phone: '5125550198',
        membership_status: 'active',
        membership_tier: 'standard',
        time_balance_minutes: 0,
        total_visits: 1,
      },
      {
        id: MEMBER_CASH_UUID,
        venue_id: VENUE_A,
        user_id: USER_CASH_UUID,
        first_name: 'Cash',
        last_name: 'Carter',
        qr_code: 'CMD-101-CARTER',
        member_number: 'M-1005',
        phone: '5125550155',
        membership_status: 'active',
        membership_tier: 'monthly',
        time_balance_minutes: 120,
        total_visits: 4,
      },
    ],
    commander_games: [
      { id: 'game-1', venue_id: VENUE_A, table_id: 'tbl-1', game_type: 'NLH', stakes: '1/3', status: 'waiting', current_players: 1, max_players: 9, created_at: nowIso },
    ],
    commander_seats: [
      { id: 'gseat-1', game_id: 'game-1', seat_number: 1, status: 'occupied', player_id: null, player_name: 'Early Bird' },
      { id: 'gseat-2', game_id: 'game-1', seat_number: 2, status: 'empty', player_id: null, player_name: null },
      { id: 'gseat-3', game_id: 'game-1', seat_number: 3, status: 'empty', player_id: null, player_name: null },
    ],
    commander_table_seats: [
      { venue_id: VENUE_A, table_number: 1, seat_number: 1, status: 'occupied', player_name: 'Early Bird', member_id: null },
      { venue_id: VENUE_A, table_number: 1, seat_number: 2, status: 'occupied', player_name: 'Desk Seated Sam', member_id: null },
    ],
    commander_table_sessions: [
      {
        id: SESSION_1_UUID,
        venue_id: VENUE_A,
        member_id: MEMBER_CASH_UUID,
        player_name: 'Cash Carter',
        table_number: 5, // Stale cash session sitting on empty tournament table 5!
        seat_number: 1,
        status: 'active',
        time_allocated_minutes: 0,
        time_added_minutes: 60,
        started_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        paused_at: null,
        total_paused_minutes: 0,
      },
    ],
    commander_waitlist: [
      {
        id: 'wl-carter',
        venue_id: VENUE_A,
        player_id: USER_CASH_UUID,
        player_name: 'Cash Carter',
        game_type: 'NLH',
        stakes: '1/3',
        status: 'waiting',
      },
    ],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_cash_transactions: [],
    commander_checkins: [],
    commander_audit_logs: [],
    commander_time_purchases: [],
    commander_club_announcements: [],
    commander_high_hands: [],
    commander_promotions: [],
    commander_dealer_rotations: [],
    commander_table_displays: [],
    commander_player_sessions: [],
    commander_comp_rates: [],
    commander_member_comp_log: [],
    social_stories: [],
    profiles: [],
    ...overrides,
  });

  // Add .not() support on memoryDb builders for tablet-data / register queries
  const origFrom = db.client.from;
  db.client.from = (table) => {
    const b = origFrom(table);
    if (!b.not) {
      b.not = (col, op, val) => {
        if (op === 'is' && val === null) {
          // filter non-null via neq(col, null) approximation handled cleanly
          b.neq(col, 'null');
        }
        return b;
      };
    }
    return b;
  };

  db.rpcHandlers.commander_claim_member_time_minutes = ({ p_member_id }) => {
    const m = db.tables.commander_members.find((x) => x.id === p_member_id);
    if (!m || !(m.time_balance_minutes > 0)) return { data: 0, error: null };
    const claimed = m.time_balance_minutes;
    m.time_balance_minutes = 0;
    return { data: claimed, error: null };
  };
  db.rpcHandlers.commander_adjust_member_balances = ({ p_member_id, p_time_delta = 0 }) => {
    const m = db.tables.commander_members.find((x) => x.id === p_member_id);
    if (!m) return { data: null, error: { code: 'P0002', message: 'member not found' } };
    if ((m.time_balance_minutes || 0) + p_time_delta < 0) {
      return { data: null, error: { code: 'P0001', message: 'insufficient time balance' } };
    }
    m.time_balance_minutes = (m.time_balance_minutes || 0) + p_time_delta;
    return { data: m.time_balance_minutes, error: null };
  };
  db.rpcHandlers.commander_adjust_session_added_minutes = ({ p_session_id, p_delta }) => {
    const s = db.tables.commander_table_sessions.find((x) => x.id === p_session_id);
    if (!s) return { data: null, error: { message: 'session not found' } };
    s.time_added_minutes = (s.time_added_minutes || 0) + p_delta;
    return { data: s.time_added_minutes, error: null };
  };
  db.rpcHandlers.commander_end_table_session = ({ p_session_id }) => {
    const s = db.tables.commander_table_sessions.find((x) => x.id === p_session_id && x.status !== 'ended');
    if (!s) return { data: null, error: null };
    s.status = 'ended';
    return { data: { ...s }, error: null };
  };
  db.rpcHandlers.commander_claim_open_seat = ({ p_entry_id, p_tournament_id }) => {
    const e = db.tables.commander_tournament_entries.find(
      (x) => x.id === p_entry_id && x.tournament_id === p_tournament_id
    );
    if (!e) return { data: null, error: null };
    e.table_number = 4;
    e.seat_number = 3;
    e.status = 'seated';
    return { data: [{ table_number: 4, seat_number: 3 }], error: null };
  };
  db.rpcHandlers.increment_table_hands = ({ p_table_id }) => {
    const tbl = db.tables.commander_tables.find((t) => t.id === p_table_id);
    if (!tbl) return { data: null, error: { message: 'table not found' } };
    tbl.hands_dealt = (tbl.hands_dealt || 0) + 1;
    return { data: tbl.hands_dealt, error: null };
  };

  return db;
}

beforeEach(() => {
  broadcastFetchSpy.mockClear();
  vi.stubGlobal('fetch', broadcastFetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('1. Shared helpers (tableTabletAuth & tableSeatMirror)', () => {
  it('isTournamentTableRow and extractEntryVerificationFields classify state accurately', () => {
    expect(isTournamentTableRow({ mode: 'tournament' })).toBe(true);
    expect(isTournamentTableRow({ mode: 'cash', table_purpose: 'tournament' })).toBe(true);
    expect(isTournamentTableRow({ mode: 'cash', tournament_id: TOURN_UUID })).toBe(true);
    expect(isTournamentTableRow({ mode: 'cash', table_purpose: 'cash_game', tournament_id: null })).toBe(false);
    expect(isTournamentTableRow(null)).toBe(false);

    expect(extractEntryVerificationFields({ id: 'e1', status: 'seated', metadata: {} })).toEqual({
      entry_id: 'e1',
      status: 'seated',
      tournament_status: 'seated',
      verified: false,
      verified_at: null,
      verified_by: null,
      pending_verification: true,
    });
    expect(
      extractEntryVerificationFields({
        id: 'e2',
        status: 'active',
        metadata: { verified_at: '2026-12-13T01:00:00.000Z', verified_by: 'Table 3 Tablet' },
      })
    ).toEqual({
      entry_id: 'e2',
      status: 'active',
      tournament_status: 'active',
      verified: true,
      verified_at: '2026-12-13T01:00:00.000Z',
      verified_by: 'Table 3 Tablet',
      pending_verification: false,
    });
  });

  it('broadcastTableSync fires zero-PII Realtime broadcast without throwing', async () => {
    broadcastTableSync({ venueId: VENUE_A, tournamentId: TOURN_UUID, tableNumber: 3, reason: 'player_verified' });
    expect(broadcastFetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = broadcastFetchSpy.mock.calls[0];
    expect(url).toContain('/realtime/v1/api/broadcast');
    const parsed = JSON.parse(init.body);
    expect(parsed.messages[0]).toMatchObject({
      topic: `commander-table-sync-${VENUE_A}`,
      event: 'table_sync',
      payload: {
        venue_id: VENUE_A,
        tournament_id: TOURN_UUID,
        table_number: 3,
        reason: 'player_verified',
      },
    });
  });

  it('tableSeatMirror includes waiting games when occupying and releasing game seats', async () => {
    const db = seedFullRoom();
    const occ = await occupyGameSeatForTableSeat(harness.client(), {
      venueId: VENUE_A,
      tableNumber: 1,
      seatNumber: 3,
      player: { player_id: USER_CASH_UUID, player_name: 'Cash Carter' },
    });
    expect(occ.occupied).toBe(1);
    expect(db.tables.commander_games[0].current_players).toBe(2);

    const rel = await releaseGameSeatForTableSeat(harness.client(), {
      venueId: VENUE_A,
      tableNumber: 1,
      seatNumber: 3,
    });
    expect(rel.released).toBe(1);
    expect(db.tables.commander_games[0].current_players).toBe(1);
  });
});

describe('2. POST /api/tournaments/[id]/entries/[entryId]/verify', () => {
  it('verifies a seated player with staff auth, backfills starting_chips, audits, broadcasts, and is idempotent on double-tap', async () => {
    const db = seedFullRoom();
    const headers = await staffHeader(DEALER_A);

    const res = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_A_UUID },
      headers,
      body: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.already_verified).toBe(false);
    expect(res.body.data).toMatchObject({
      entry_id: ENTRY_A_UUID,
      status: 'active',
      tournament_status: 'active',
      verified: true,
      pending_verification: false,
      current_chips: 25000,
      table_number: 3,
      seat_number: 2,
    });
    expect(res.body.data.verified_at).toBeTruthy();
    expect(res.body.data.verified_by).toBe('Dealer Dana');
    expect(db.tables.commander_audit_logs.some((l) => l.action === 'tournament_player_verified')).toBe(true);
    expect(broadcastFetchSpy).toHaveBeenCalled();

    // Idempotent second tap returns already_verified: true
    const second = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_A_UUID },
      headers,
      body: {},
    });
    expect(second.statusCode).toBe(200);
    expect(second.body.already_verified).toBe(true);
    expect(second.body.data.verified).toBe(true);
  });

  it('accepts paired table-locked device credential for its own table and refuses wrong-table (403), revoked (401 device_revoked), and terminal status (409)', async () => {
    const db = seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT4 = mintTablet(VENUE_A, 4, 1);
    const tokRevoked = mintTablet(VENUE_A, 3, 0);

    // Wrong table -> 403 TABLE_MISMATCH
    const wrongTbl = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_B_UUID },
      headers: { 'x-device-credential': tokT4 },
      body: {},
    });
    expect(wrongTbl.statusCode).toBe(403);
    expect(wrongTbl.body.error.code).toBe('TABLE_MISMATCH');

    // Revoked credential -> 401 device_revoked
    const revokedRes = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_B_UUID },
      headers: { 'x-device-credential': tokRevoked },
      body: {},
    });
    expect(revokedRes.statusCode).toBe(401);
    expect(revokedRes.body.revoked).toBe(true);
    expect(revokedRes.body.error.code).toBe('device_revoked');

    // Terminal status -> 409 ENTRY_NOT_VERIFIABLE
    const elimRes = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ELIM_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: {},
    });
    expect(elimRes.statusCode).toBe(409);
    expect(elimRes.body.error.code).toBe('ENTRY_NOT_VERIFIABLE');

    // Own table device verifies 'registered' seated player Bob -> 'active'
    const okRes = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_B_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: {},
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data).toMatchObject({
      entry_id: ENTRY_B_UUID,
      status: 'active',
      verified: true,
      verified_by: 'Table 3 Tablet',
    });
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_B_UUID).status).toBe('active');
  });
});

describe('3. POST /api/dealer/player-scan-in (Tournament & Cash)', () => {
  it('keeps pending kiosk reservations out of scans, single verification and both roster actions', async () => {
    const db = seedFullRoom();
    const headers = { 'x-device-credential': mintTablet(VENUE_A, 3, 1) };
    const rows = db.tables.commander_tournament_entries.filter(e => [ENTRY_A_UUID,ENTRY_B_UUID].includes(e.id));
    for (const entry of rows) entry.metadata = { ...entry.metadata, payment_pending_at_cage:true };
    const before = JSON.stringify(rows);
    const scan = await call(playerScanIn, {method:'POST', headers, body:{qr_code:'CMD-101-ALICE',table_number:3}});
    const one = await call(verifyEntry, {method:'POST', headers, query:{id:TOURN_UUID,entryId:ENTRY_B_UUID}, body:{}});
    for (const response of [scan,one]) {
      expect(response.statusCode).toBe(409);
      expect(response.body.error.code).toBe('CAGE_PAYMENT_PENDING');
    }
    const {default:batch} = await import('../../pages/api/tournaments/[id]/tables/[tableNumber]/verify-batch.js');
    const roster = await call(batch, {method:'POST', headers, query:{id:TOURN_UUID,tableNumber:'3'},
      body:{verify_entry_ids:[ENTRY_A_UUID], absent_entry_ids:[ENTRY_B_UUID]}});
    expect(roster.statusCode).toBe(200);
    expect(roster.body.data.skipped.map(s => s.reason)).toEqual(['payment_pending_at_cage','payment_pending_at_cage']);
    expect(JSON.stringify(db.tables.commander_tournament_entries.filter(e => [ENTRY_A_UUID,ENTRY_B_UUID].includes(e.id)))).toBe(before);
  });

  it('handles Tournament Cases A, B, C, D without ever creating commander_table_sessions, and falls back from stale x-staff-session to valid x-device-credential', async () => {
    const db = seedFullRoom();
    const initialSessionsCount = db.tables.commander_table_sessions.length;
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    // Case A: Already at THIS table (Alice at Table 3 Seat 2) — sent with STALE x-staff-session + valid x-device-credential!
    const caseA = await call(playerScanIn, {
      method: 'POST',
      headers: {
        'x-staff-session': JSON.stringify({ id: 'expired', venue_id: VENUE_A, role: 'dealer', session_ts: 1, sig: 'bad-sig' }),
        'x-device-credential': tokT3,
      },
      body: { qr_code: 'CMD-101-ALICE', table_number: 3 },
    });
    expect(caseA.statusCode).toBe(200);
    expect(caseA.body.data).toMatchObject({
      mode: 'tournament',
      action: 'verified_and_seated',
      status: 'active',
      verified: true,
      table_number: 3,
      seat_number: 2,
      current_chips: 25000,
    });

    // Case B: Registered & unseated (Uma) -> seated & verified at first open seat (seat 1)
    const caseB = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-UMA', table_number: 3 },
    });
    expect(caseB.statusCode).toBe(200);
    expect(caseB.body.data).toMatchObject({
      mode: 'tournament',
      action: 'seated_and_verified',
      status: 'active',
      verified: true,
      table_number: 3,
      seat_number: 1,
      current_chips: 25000,
    });

    // Case C: Already seated at a DIFFERENT table (Carol at Table 4) -> 409 ALREADY_SEATED_OTHER_TABLE
    const caseC = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-CAROL', table_number: 3 },
    });
    expect(caseC.statusCode).toBe(409);
    expect(caseC.body.error.code).toBe('ALREADY_SEATED_OTHER_TABLE');

    // Case D: Walk-up not yet registered (Wendy) -> device refused 403 CAGE_REQUIRED;
    // a staff session also has to refer a walk-up to the cage.
    const caseDDevice = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 3, seat_number: 4 },
    });
    expect(caseDDevice.statusCode).toBe(403);
    expect(caseDDevice.body.error.code).toBe('CAGE_REQUIRED');

    const caseD = await call(playerScanIn, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { qr_code: 'CMD-101-WENDY', table_number: 3, seat_number: 4 },
    });
    expect(caseD.statusCode).toBe(403);
    expect(caseD.body.error.code).toBe('CAGE_REQUIRED');

    // Unlinked tournament table -> 409 TOURNAMENT_NOT_LINKED
    const unlinked = await call(playerScanIn, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { qr_code: 'CMD-101-WENDY', table_number: 6 },
    });
    expect(unlinked.statusCode).toBe(409);
    expect(unlinked.body.error.code).toBe('TOURNAMENT_NOT_LINKED');

    // Wrong table device -> 403 TABLE_MISMATCH
    const wrongTable = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 4 },
    });
    expect(wrongTable.statusCode).toBe(403);
    expect(wrongTable.body.error.code).toBe('TABLE_MISMATCH');

    // NEVER wrote any cash commander_table_sessions row!
    expect(db.tables.commander_table_sessions).toHaveLength(initialSessionsCount);
  });

  it('hardens Cash table scan-in: checks commander_table_seats occupancy (409), blocks UUID/phone on device while allowing physical QR & staff UUID/phone, clears waitlist, returns both time keys, and fails closed on session query error', async () => {
    const db = seedFullRoom({ commander_table_sessions: [] });
    const tokT1 = mintTablet(VENUE_A, 1, 1);
    const dealerHeaders = await staffHeader(DEALER_A);

    // Paired device CANNOT enumerate members by UUID or phone (requires physical QR/card)
    expect(
      (await call(playerScanIn, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { qr_code: MEMBER_CASH_UUID, table_number: 1 },
      })).statusCode
    ).toBe(404);
    expect(
      (await call(playerScanIn, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { qr_code: '5125550155', table_number: 1 },
      })).statusCode
    ).toBe(404);

    // Seat 2 is occupied in commander_table_seats (desk-seated Sam, no session row) -> 409 SEAT_OCCUPIED!
    const conflict = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-101-CARTER', table_number: 1, seat_number: 2 },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('SEAT_OCCUPIED');

    // Physical QR on paired device auto-seats skipping occupied seats 1 & 2, lands in seat 3, clears waitlist, returns both time keys
    const seated = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-101-CARTER', table_number: 1 },
    });
    expect(seated.statusCode).toBe(200);
    expect(seated.body.data).toMatchObject({
      mode: 'cash',
      table_number: 1,
      seat_number: 3,
      time_allocated_minutes: 120,
      time_minutes: 120,
      waitlist_cleared: true,
    });
    expect(db.tables.commander_waitlist[0].status).toBe('seated');

    // dealer/scan supports paired table tablets (physical QR only, table-locked) and staff (including formatted phone lookup)
    // Paired device cannot enumerate by phone (404), is rejected on wrong table (403), and succeeds with physical QR on its own table (200)
    expect(
      (await call(dealerScan, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { qr_code: '5125550199', table_number: 1 },
      })).statusCode
    ).toBe(404);
    expect(
      (await call(dealerScan, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { qr_code: 'CMD-101-BOB', table_number: 3 },
      })).statusCode
    ).toBe(403);
    const deviceQrScan = await call(dealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-101-BOB', table_number: 1 },
    });
    expect(deviceQrScan.statusCode).toBe(200);
    expect(deviceQrScan.body.data.member.id).toBe(MEMBER_BOB_UUID);
    const phoneScan = await call(dealerScan, {
      method: 'POST',
      headers: dealerHeaders,
      body: { qr_code: '5125550199', table_number: 1 },
    });
    expect(phoneScan.statusCode).toBe(200);
    expect(phoneScan.body.data.member.id).toBe(MEMBER_BOB_UUID);

    // Fail-closed existing-session DB error returns 500 instead of silently swallowing
    db.failTables.commander_table_sessions = true;
    const failClosed = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-101-BOB', table_number: 1, seat_number: 4 },
    });
    expect(failClosed.statusCode).toBe(500);
  });
});

describe('4. GET /api/dealer/tablet-data & GET /api/tournaments/[id]/floor-view', () => {
  it('tablet-data includes registered seated players with verification fields, hydrates house_rules, and never leaks cash sessions onto empty tournament tables', async () => {
    seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT5 = mintTablet(VENUE_A, 5, 1);

    // Table 3 has Alice ('seated') and Bob ('registered') — BOTH must appear with verification fields!
    const t3Res = await call(tabletData, {
      method: 'GET',
      query: { table: '3', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(t3Res.statusCode).toBe(200);
    expect(t3Res.body.data.table.house_rules).toEqual(['run_it_twice']);
    expect(t3Res.body.data.players).toHaveLength(2);
    expect(t3Res.body.data.players[0]).toMatchObject({
      entry_id: ENTRY_A_UUID,
      tournament_id: TOURN_UUID,
      status: 'seated',
      tournament_status: 'seated',
      verified: false,
      pending_verification: true,
      is_tournament_player: true,
    });
    expect(t3Res.body.data.players[1]).toMatchObject({
      entry_id: ENTRY_B_UUID,
      status: 'registered',
      tournament_status: 'registered',
      verified: false,
      pending_verification: true,
    });

    // Empty tournament Table 5 MUST return 0 players (NOT leak Cash Carter's stale cash session!)
    const t5Res = await call(tabletData, {
      method: 'GET',
      query: { table: '5', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tokT5 },
    });
    expect(t5Res.statusCode).toBe(200);
    expect(t5Res.body.data.players).toEqual([]);
  });

  it('floor-view accepts paired tournament-table device auth, scopes tables to caller table, strips staff fields & omits entries/alternates/eliminated', async () => {
    seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    const res = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tables).toHaveLength(1);
    const t3 = res.body.data.tables[0];
    expect(t3.table_number).toBe(3);
    expect(t3.players).toHaveLength(2);
    expect(t3.players.map((p) => p.entry_id)).toEqual([ENTRY_A_UUID, ENTRY_B_UUID]);
    expect(t3.players[1]).toMatchObject({
      status: 'registered',
      verified: false,
      pending_verification: true,
    });
    expect(t3.players.every((p) => p.verified_by === undefined && p.last_chip_correction === undefined)).toBe(true);
    expect(res.body.data.stats.players_verified).toBe(1); // Carol on Table 4
    expect(res.body.data.stats.players_pending_verification).toBe(2); // Alice + Bob on Table 3
    expect(res.body.data.entries).toBeUndefined();
    expect(res.body.data.alternates).toBeUndefined();
    expect(res.body.data.eliminated).toBeUndefined();
  });
});

describe('5. POST /api/tournaments/[id]/register (Auto-Seat & Walk-In Member Duplicate Check)', () => {
  it('auto-seats during registration when tables are assigned (leaving verified_at null) and blocks duplicate walk-in member_id', async () => {
    const db = seedFullRoom();
    const headers = await staffHeader(MANAGER_A);

    // Duplicate walk-in member_id (Bob is already live with player_id = null, metadata.member_id = MEMBER_BOB_UUID) -> 400 ALREADY_REGISTERED
    const dupRes = await call(registerTournament, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers,
      body: { member_id: MEMBER_BOB_UUID, player_name: 'Bob Blinds', payment_method: 'cash' },
    });
    expect(dupRes.statusCode).toBe(400);
    expect(dupRes.body.error.code).toBe('ALREADY_REGISTERED');

    // New walk-in Wendy registers during 'registration' when tables are assigned -> auto-seated with starting_chips & verified_at unset!
    const okRes = await call(registerTournament, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers,
      body: { member_id: MEMBER_WALKUP_UUID, player_name: 'Walkup Wendy', payment_method: 'cash' },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.data.seat_assignment).toEqual({ table_number: 4, seat_number: 3 });
    expect(okRes.body.data.entry.status).toBe('seated');
    expect(okRes.body.data.entry.current_chips).toBe(25000);
    expect(okRes.body.data.entry.metadata?.verified_at).toBeUndefined();
    expect(okRes.body.data.entry.metadata?.cage_registered_at).toBeTruthy();
    expect(db.tables.commander_tournament_entries.some((e) => e.player_name === 'Walkup Wendy' && e.status === 'seated')).toBe(true);
  });
});

describe('6. Financial, Unseat, Mode-Conflict, Hand-for-Hand & Concierge Hardening', () => {
  it('player-unseat requires staff auth (401 for bare device), refunds unused prepaid time when time_allocated_minutes === 0 && time_added_minutes > 0, and handles synthetic session_id cleanly', async () => {
    // Move SESSION_1_UUID onto cash table 1 with time_allocated_minutes = 0, time_added_minutes = 60
    const db = seedFullRoom();
    const sess = db.tables.commander_table_sessions[0];
    sess.table_number = 1;
    sess.seat_number = 4;
    const beforeBal = db.tables.commander_members.find((m) => m.id === MEMBER_CASH_UUID).time_balance_minutes;
    const tokT1 = mintTablet(VENUE_A, 1, 1);
    const dealerHeaders = await staffHeader(DEALER_A);

    // Bare device credential MUST be refused 401
    expect(
      (await call(playerUnseat, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { session_id: SESSION_1_UUID },
      })).statusCode
    ).toBe(401);

    const res = await call(playerUnseat, {
      method: 'POST',
      headers: dealerHeaders,
      body: { session_id: SESSION_1_UUID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unused_minutes_returned).toBeGreaterThan(40);
    const afterBal = db.tables.commander_members.find((m) => m.id === MEMBER_CASH_UUID).time_balance_minutes;
    expect(afterBal).toBe(beforeBal + res.body.data.unused_minutes_returned);

    // Synthetic 'seat-1-2' clears commander_table_seats cleanly without 500 22P02
    const synthSeat = await call(playerUnseat, {
      method: 'POST',
      headers: dealerHeaders,
      body: { session_id: 'seat-1-2' },
    });
    expect(synthSeat.statusCode).toBe(200);
    expect(synthSeat.body.data.player_name).toBe('Desk Seated Sam');
    expect(db.tables.commander_table_seats.find((s) => s.table_number === 1 && s.seat_number === 2).status).toBe('empty');

    // Synthetic 'tournament-...' cleanly returns 404 (never 500)
    const synthTourn = await call(playerUnseat, {
      method: 'POST',
      headers: dealerHeaders,
      body: { session_id: `tournament-${ENTRY_A_UUID}` },
    });
    expect(synthTourn.statusCode).toBe(404);
  });

  it('add-time and session-action add_time require staff auth (401 for bare device) and roll back session minutes when commander_adjust_member_balances fails with a DB error', async () => {
    const db = seedFullRoom();
    const sess = db.tables.commander_table_sessions[0];
    sess.table_number = 1;
    sess.seat_number = 4;
    sess.time_added_minutes = 60;
    const tokT1 = mintTablet(VENUE_A, 1, 1);
    const dealerHeaders = await staffHeader(DEALER_A);

    // Bare device credential MUST be refused 401 on both endpoints
    expect(
      (await call(addTime, {
        method: 'POST',
        query: { id: SESSION_1_UUID },
        headers: { 'x-device-credential': tokT1 },
        body: { minutes: 30 },
      })).statusCode
    ).toBe(401);
    expect(
      (await call(sessionAction, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { table_number: 1, seat_number: 4, action: 'add_time', minutes: 45 },
      })).statusCode
    ).toBe(401);

    db.rpcHandlers.commander_adjust_member_balances = () => ({
      data: null,
      error: { code: '53300', message: 'too many connections' },
    });

    const addRes = await call(addTime, {
      method: 'POST',
      query: { id: SESSION_1_UUID },
      headers: dealerHeaders,
      body: { minutes: 30 },
    });
    expect(addRes.statusCode).toBe(500);
    // Session minutes rolled back from +30 -> -30, net unchanged at 60!
    expect(sess.time_added_minutes).toBe(60);

    // Same rollback protection on dealer/session-action action='add_time'
    const actRes = await call(sessionAction, {
      method: 'POST',
      headers: dealerHeaders,
      body: { table_number: 1, seat_number: 4, action: 'add_time', minutes: 45 },
    });
    expect(actRes.statusCode).toBe(500);
    expect(sess.time_added_minutes).toBe(60);
  });

  it('tables/[id] PATCH returns 409 MODE_CONFLICT when flipping a tournament table to cash while live tournament players are seated', async () => {
    seedFullRoom();
    const res = await call(tablesById, {
      method: 'PATCH',
      query: { id: 'tbl-3' },
      headers: await staffHeader(MANAGER_A),
      body: { mode: 'cash' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('MODE_CONFLICT');
  });

  it('hand-for-hand allows dealer and table-locked device for table_complete/table_reset while keeping start/stop/advance director-only', async () => {
    seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    // Dealer/device CANNOT start H4H -> 403
    expect(
      (await call(handForHand, { method: 'POST', query: { id: TOURN_UUID }, headers: { 'x-device-credential': tokT3 }, body: { action: 'start' } })).statusCode
    ).toBe(403);
    expect(
      (await call(handForHand, { method: 'POST', query: { id: TOURN_UUID }, headers: await staffHeader(DEALER_A), body: { action: 'start' } })).statusCode
    ).toBe(403);

    // Floor director starts H4H -> 200 and active_tables includes Table 3 (with 'registered'/'seated') and Table 4
    const startRes = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: { action: 'start' },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.body.data.active_tables).toEqual([3, 4]);

    // Table 3 device marks Table 3 complete -> 200; wrong Table 4 -> 403 TABLE_MISMATCH
    const wrongTbl = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'table_complete', table_number: 4 },
    });
    expect(wrongTbl.statusCode).toBe(403);
    expect(wrongTbl.body.error.code).toBe('TABLE_MISMATCH');

    const okComplete = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'table_complete', table_number: 3 },
    });
    expect(okComplete.statusCode).toBe(200);
    expect(okComplete.body.data.completed_tables).toEqual([3]);

    // Dealer staff can call table_reset -> 200
    const resetRes = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(DEALER_A),
      body: { action: 'table_reset', table_number: 3 },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.body.data.completed_tables).toEqual([]);
  });

  it('enforces staff-only auth on concierge PATCH, house-rules POST, dealer/seat, and sessions/end while preserving paired tablet support for by-number, house-rules GET, dealer-scan, hand-count, and seat-change', async () => {
    const db = seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT1 = mintTablet(VENUE_A, 1, 1);
    const dealerHeaders = await staffHeader(DEALER_A);
    const floorHeaders = await staffHeader(FLOOR_A);

    // Concierge PATCH is staff-only (401 for bare device, 200 for staff)
    expect(
      (await call(tableConcierge, {
        method: 'PATCH',
        headers: { 'x-device-credential': tokT3 },
        body: { request_id: 'conc-t3', status: 'acknowledged' },
      })).statusCode
    ).toBe(401);
    const concOk = await call(tableConcierge, {
      method: 'PATCH',
      headers: floorHeaders,
      body: { request_id: 'conc-t3', status: 'acknowledged' },
    });
    expect(concOk.statusCode).toBe(200);
    expect(concOk.body.data.request.status).toBe('acknowledged');

    // tables/by-number hydrates house_rules & returns live tournament entries with verification fields (verified_by stripped on device)
    const byNumT3 = await call(tablesByNumber, {
      method: 'GET',
      query: { tableNumber: '3' },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(byNumT3.statusCode).toBe(200);
    expect(byNumT3.body.data.house_rules).toEqual(['run_it_twice']);
    expect(byNumT3.body.data.seats).toHaveLength(2);
    expect(byNumT3.body.data.seats[0]).toMatchObject({
      entry_id: ENTRY_A_UUID,
      verified: false,
      pending_verification: true,
    });
    expect(byNumT3.body.data.seats[0].verified_by).toBeUndefined();

    // tables/house-rules GET works for paired tablet; POST is staff-only + RBAC gated (401 device, 403 cashier, 200 dealer)
    const hrGet = await call(houseRules, {
      method: 'GET',
      query: { table_number: '1' },
      headers: { 'x-device-credential': tokT1 },
    });
    expect(hrGet.statusCode).toBe(200);
    expect(hrGet.body.data.active_rules).toEqual(['straddle', 'bomb_pots']);

    expect(
      (await call(houseRules, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { table_number: 1, rules: ['straddle', 'kill_pot'] },
      })).statusCode
    ).toBe(401);

    expect(
      (await call(houseRules, {
        method: 'POST',
        headers: await staffHeader(CASHIER_A),
        body: { table_number: 1, rules: ['straddle'] },
      })).statusCode
    ).toBe(403);

    const hrOk = await call(houseRules, {
      method: 'POST',
      headers: dealerHeaders,
      body: { table_number: 1, rules: ['straddle', 'kill_pot'] },
    });
    expect(hrOk.statusCode).toBe(200);
    expect(hrOk.body.data.active_rules).toEqual(['straddle', 'kill_pot']);

    // tables/dealer-scan accepts dualrate and admin roles with active commander_dealers rows
    // + paired tablet fallback from stale staff session
    harness.db.tables.commander_dealers = [
      ...(harness.db.tables.commander_dealers || []),
      { id: DUAL_A.id, venue_id: VENUE_A, name: DUAL_A.display_name, is_active: true, current_status: 'available' },
      { id: ADMIN_A.id, venue_id: VENUE_A, name: ADMIN_A.display_name, is_active: true, current_status: 'available' },
    ];
    const scanDual = await call(tablesDealerScan, {
      method: 'POST',
      headers: {
        'x-staff-session': 'invalid-stale',
        'x-device-credential': tokT1,
      },
      body: { qr_code: 'STAFF-101-DUAL' },
    });
    expect(scanDual.statusCode).toBe(200);
    expect(scanDual.body.data.dealer_role).toBe('dualrate');

    const scanAdmin = await call(tablesDealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'STAFF-101-ADMIN' },
    });
    expect(scanAdmin.statusCode).toBe(200);
    expect(scanAdmin.body.data.dealer_role).toBe('admin');

    // hand-count validates positive integer and enforces device table lock
    expect(
      (await call(handCount, { method: 'POST', headers: { 'x-device-credential': tokT1 }, body: { table_number: 'abc', action: 'increment' } })).statusCode
    ).toBe(400);
    expect(
      (await call(handCount, { method: 'POST', headers: { 'x-device-credential': tokT1 }, body: { table_number: 3, action: 'increment' } })).statusCode
    ).toBe(403);
    const hcOk = await call(handCount, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { table_number: 1, action: 'increment' },
    });
    expect(hcOk.statusCode).toBe(200);
    expect(hcOk.body.hands_dealt).toBe(11);

    // seat-change works for paired table tablet when player is actually seated and rejects wrong table
    const scOk = await call(seatChange, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { from_table: 1, from_seat: 1, player_name: 'Early Bird', request_kind: 'seat_change' },
    });
    expect(scOk.statusCode).toBe(201);
    expect(
      (await call(seatChange, { method: 'POST', headers: { 'x-device-credential': tokT1 }, body: { from_table: 4, player_name: 'Carol' } })).statusCode
    ).toBe(403);

    // dealer/seat is staff-only (401 for bare device) and respects charity venue_type for staff
    db.tables.commander_venue_settings[0].venue_type = 'charity';
    expect(
      (await call(dealerSeat, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { member_id: MEMBER_WALKUP_UUID, table_number: 1, seat_number: 6 },
      })).statusCode
    ).toBe(401);
    const charitySeat = await call(dealerSeat, {
      method: 'POST',
      headers: dealerHeaders,
      body: { member_id: MEMBER_WALKUP_UUID, table_number: 1, seat_number: 6 },
    });
    expect(charitySeat.statusCode).toBe(200);
    expect(charitySeat.body.data.time_allocated_minutes).toBe(0);

    // sessions/[id]/end is staff-only (401 for bare device), rejects synthetic ID with 400, and distinguishes DB error (500)
    expect(
      (await call(endSession, { method: 'POST', query: { id: SESSION_1_UUID }, headers: { 'x-device-credential': tokT1 } })).statusCode
    ).toBe(401);
    expect(
      (await call(endSession, { method: 'POST', query: { id: 'seat-1-2' }, headers: dealerHeaders })).statusCode
    ).toBe(400);
    db.failTables.commander_table_sessions = true;
    expect(
      (await call(endSession, { method: 'POST', query: { id: SESSION_1_UUID }, headers: dealerHeaders })).statusCode
    ).toBe(500);
  });
});

describe('7. Adversarial Security Hardening Regressions (Findings 1-8, 9.2, 9.3)', () => {
  it('Finding 1: blocks P0001 free-time minting unless explicit cash_at_table opt-in is passed, logs audit, and prevents unseat/end from refunding unpaid cash_at_table minutes into prepaid balance', async () => {
    const db = seedFullRoom();
    const sess = db.tables.commander_table_sessions[0];
    sess.table_number = 1;
    sess.seat_number = 4;
    sess.time_allocated_minutes = 0;
    sess.time_added_minutes = 0;
    const member = db.tables.commander_members.find((m) => m.id === MEMBER_CASH_UUID);
    member.time_balance_minutes = 0; // Triggers P0001 on any deduction
    const dealerHeaders = await staffHeader(DEALER_A);

    // Without allow_cash_at_table: add-time rolls back and returns 400 INSUFFICIENT_TIME_BALANCE
    const blockedAdd = await call(addTime, {
      method: 'POST',
      query: { id: SESSION_1_UUID },
      headers: dealerHeaders,
      body: { minutes: 60 },
    });
    expect(blockedAdd.statusCode).toBe(400);
    expect(blockedAdd.body.code).toBe('INSUFFICIENT_TIME_BALANCE');
    expect(sess.time_added_minutes).toBe(0);

    // Same on session-action add_time
    const blockedAct = await call(sessionAction, {
      method: 'POST',
      headers: dealerHeaders,
      body: { table_number: 1, seat_number: 4, action: 'add_time', minutes: 60 },
    });
    expect(blockedAct.statusCode).toBe(400);
    expect(blockedAct.body.code).toBe('INSUFFICIENT_TIME_BALANCE');
    expect(sess.time_added_minutes).toBe(0);

    // Explicit allow_cash_at_table: true succeeds for staff, writes audit + time_purchase row
    const allowedCash = await call(addTime, {
      method: 'POST',
      query: { id: SESSION_1_UUID },
      headers: dealerHeaders,
      body: { minutes: 60, allow_cash_at_table: true },
    });
    expect(allowedCash.statusCode).toBe(200);
    expect(sess.time_added_minutes).toBe(60);
    expect(db.tables.commander_audit_logs.some((l) => l.action === 'time_added_cash_at_table')).toBe(true);
    expect(db.tables.commander_time_purchases.some((p) => p.payment_method === 'cash_at_table' && p.minutes_purchased === 60)).toBe(true);

    // Immediately unseating MUST NOT mint unpaid cash_at_table minutes into member.time_balance_minutes!
    const unseatRes = await call(playerUnseat, {
      method: 'POST',
      headers: dealerHeaders,
      body: { session_id: SESSION_1_UUID },
    });
    expect(unseatRes.statusCode).toBe(200);
    expect(unseatRes.body.data.unused_minutes_returned).toBe(0);
    expect(member.time_balance_minutes).toBe(0);
  });

  it('Finding 2: moveSeatOnlyPlayer enforces denyWrongDeviceTable defense-in-depth when caller is a device targeting another table', async () => {
    const db = seedFullRoom();
    db.tables.commander_tables.push({
      id: 'tbl-2',
      venue_id: VENUE_A,
      table_number: 2,
      table_name: 'Table 2',
      max_seats: 9,
      status: 'in_use',
      mode: 'cash',
    });
    const fakeRes = {
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await moveSeatOnlyPlayer(fakeRes, harness.client(), {
      venueId: VENUE_A,
      fromTable: 1,
      fromSeat: 2,
      targetTable: 2,
      targetSeat: 4,
      caller: { access: 'device', tableNumber: 1, device: { kind: 'tablet', table_number: 1 } },
    });
    expect(fakeRes.statusCode).toBe(403);
    expect(fakeRes.body.error.code).toBe('TABLE_MISMATCH');
    expect(db.tables.commander_table_seats.find((s) => s.table_number === 1 && s.seat_number === 2).status).toBe('occupied');
  });

  it('Finding 3: player-scan-in blocks alternate/bagged auto-seating (409), eliminated re-entry bypass (409), and daily spend limit breach (403) + fail-closed 503', async () => {
    const db = seedFullRoom();
    const dealerHeaders = await staffHeader(DEALER_A);
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    // Alternate player -> 409 ALTERNATE_REQUIRES_STAFF_PROMOTE
    db.tables.commander_tournament_entries.push({
      id: '22222222-2222-4222-8222-222222222211',
      tournament_id: TOURN_UUID,
      player_id: null,
      player_name: 'Walkup Wendy',
      table_number: null,
      seat_number: null,
      current_chips: 0,
      status: 'alternate',
      metadata: { member_id: MEMBER_WALKUP_UUID },
    });
    const altRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 3 },
    });
    expect(altRes.statusCode).toBe(409);
    expect(altRes.body.error.code).toBe('ALTERNATE_REQUIRES_STAFF_PROMOTE');

    // Bagged player -> 409 BAGGED_REQUIRES_DAY_RESUME
    db.tables.commander_tournament_entries.at(-1).status = 'bagged';
    const bagRes = await call(playerScanIn, {
      method: 'POST',
      headers: dealerHeaders,
      body: { qr_code: 'CMD-101-WENDY', table_number: 3 },
    });
    expect(bagRes.statusCode).toBe(409);
    expect(bagRes.body.error.code).toBe('BAGGED_REQUIRES_DAY_RESUME');

    // Eliminated player on Case D -> 403 CAGE_REQUIRED (preserves finish_position / freezeout)
    db.tables.commander_tournament_entries.at(-1).status = 'eliminated';
    db.tables.commander_tournament_entries.at(-1).finish_position = 12;
    const elimRes = await call(playerScanIn, {
      method: 'POST',
      headers: dealerHeaders,
      body: { qr_code: 'CMD-101-WENDY', table_number: 3 },
    });
    expect(elimRes.statusCode).toBe(403);
    expect(elimRes.body.error.code).toBe('CAGE_REQUIRED');

    // Daily spending limit exceeded on Case D (Cash Carter buyin+fee = 180 > daily_limit 100) -> 403 CAGE_REQUIRED
    db.tables.commander_spending_limits.push({
      id: 'lim-carter',
      player_id: USER_CASH_UUID,
      daily_limit: 100,
    });
    const limitRes = await call(playerScanIn, {
      method: 'POST',
      headers: dealerHeaders,
      body: { qr_code: 'CMD-101-CARTER', table_number: 3 },
    });
    expect(limitRes.statusCode).toBe(403);
    expect(limitRes.body.error.code).toBe('CAGE_REQUIRED');

    // Spending limit DB failure -> still cage only
    db.failTables.commander_spending_limits = true;
    const failLimRes = await call(playerScanIn, {
      method: 'POST',
      headers: dealerHeaders,
      body: { qr_code: 'CMD-101-CARTER', table_number: 3 },
    });
    expect(failLimRes.statusCode).toBe(403);
    expect(failLimRes.body.error.code).toBe('CAGE_REQUIRED');
  });

  it('Finding 4: session-action tournament_chip_update enforces staff-only & table-staff RBAC, live tournament & entry, chip_corrections history, and audit log', async () => {
    const db = seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    // Device -> 401; Cashier & Security -> 403
    expect(
      (await call(sessionAction, {
        method: 'POST',
        headers: { 'x-device-credential': tokT3 },
        body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_A_UUID, chip_count: 50000 },
      })).statusCode
    ).toBe(401);
    expect(
      (await call(sessionAction, {
        method: 'POST',
        headers: await staffHeader(CASHIER_A),
        body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_A_UUID, chip_count: 50000 },
      })).statusCode
    ).toBe(403);
    expect(
      (await call(sessionAction, {
        method: 'POST',
        headers: await staffHeader(SECURITY_A),
        body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_A_UUID, chip_count: 50000 },
      })).statusCode
    ).toBe(403);

    // Eliminated entry -> 409 ENTRY_NOT_ACTIVE
    const dealerHeaders = await staffHeader(DEALER_A);
    const elimChip = await call(sessionAction, {
      method: 'POST',
      headers: dealerHeaders,
      body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_ELIM_UUID, chip_count: 50000 },
    });
    expect(elimChip.statusCode).toBe(409);
    expect(elimChip.body.error.code).toBe('ENTRY_NOT_ACTIVE');

    // Valid dealer update -> 200, writes metadata.chip_corrections + commander_audit_logs
    const okChip = await call(sessionAction, {
      method: 'POST',
      headers: dealerHeaders,
      body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_A_UUID, chip_count: 42000 },
    });
    expect(okChip.statusCode).toBe(200);
    const updatedEntry = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_A_UUID);
    expect(updatedEntry.current_chips).toBe(42000);
    expect(updatedEntry.metadata.chip_corrections).toHaveLength(1);
    expect(updatedEntry.metadata.chip_corrections[0]).toMatchObject({ from: 0, to: 42000, delta: 42000 });
    expect(db.tables.commander_audit_logs.some((l) => l.action === 'correct_chip_count' && l.target_id === ENTRY_A_UUID)).toBe(true);

    // Closed tournament -> 409 TOURNAMENT_CLOSED
    db.tables.commander_tournaments[0].status = 'completed';
    const closedChip = await call(sessionAction, {
      method: 'POST',
      headers: dealerHeaders,
      body: { action: 'tournament_chip_update', tournament_id: TOURN_UUID, entry_id: ENTRY_A_UUID, chip_count: 99999 },
    });
    expect(closedChip.statusCode).toBe(409);
    expect(closedChip.body.error.code).toBe('TOURNAMENT_CLOSED');
  });

  it('Finding 5: strips PII from dealer/sessions & tables/by-number on device callers, and strips entry_id from tablet-data VIEW_PUBLIC', async () => {
    const db = seedFullRoom();
    db.tables.commander_table_sessions[0].table_number = 1;
    db.tables.commander_table_sessions[0].seat_number = 4;
    db.tables.commander_table_sessions[0].member_number = 'M-1005';
    db.tables.commander_table_seats[0].member_id = MEMBER_CASH_UUID;
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // dealer/sessions device response strips member_id, member_number, time_balance_minutes
    const devSessions = await call(dealerSessions, {
      method: 'GET',
      query: { table: '1' },
      headers: { 'x-device-credential': tokT1 },
    });
    expect(devSessions.statusCode).toBe(200);
    expect(devSessions.body.data.length).toBeGreaterThan(0);
    for (const p of devSessions.body.data) {
      expect(p).not.toHaveProperty('member_id');
      expect(p).not.toHaveProperty('member_number');
      expect(p).not.toHaveProperty('time_balance_minutes');
    }

    // Staff still gets member_id on dealer/sessions
    const staffSessions = await call(dealerSessions, {
      method: 'GET',
      query: { table: '1' },
      headers: await staffHeader(DEALER_A),
    });
    expect(staffSessions.statusCode).toBe(200);
    expect(staffSessions.body.data.find((p) => p.seat_number === 4).member_id).toBe(MEMBER_CASH_UUID);

    // tables/by-number cash table strips member_id on device
    const byNumT1 = await call(tablesByNumber, {
      method: 'GET',
      query: { tableNumber: '1' },
      headers: { 'x-device-credential': tokT1 },
    });
    expect(byNumT1.statusCode).toBe(200);
    for (const s of byNumT1.body.data.seats) {
      expect(s).not.toHaveProperty('member_id');
      expect(s).not.toHaveProperty('member_number');
      expect(s).not.toHaveProperty('time_balance_minutes');
      expect(s).not.toHaveProperty('verified_by');
    }

    // tablet-data VIEW_PUBLIC (anonymous) strips entry_id AND verified_by on tournament table
    const pubT3 = await call(tabletData, {
      method: 'GET',
      query: { table: '3', venue_id: String(VENUE_A) },
      headers: {},
    });
    expect(pubT3.statusCode).toBe(200);
    expect(pubT3.body.data.access).toBe('public');
    expect(pubT3.body.data.players).toHaveLength(2);
    for (const p of pubT3.body.data.players) {
      expect(p).not.toHaveProperty('entry_id');
      expect(p).not.toHaveProperty('verified_by');
    }
    expect(JSON.stringify(pubT3.body)).not.toContain(ENTRY_A_UUID);
  });

  it('Finding 6: hand-for-hand refuses table_complete when H4H is inactive (409), refuses non-tournament cash table (403), and audits valid table_complete', async () => {
    const db = seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // H4H not active -> 409 H4H_NOT_ACTIVE and NEVER activates clock_state.hand_for_hand!
    const inactiveRes = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'table_complete', table_number: 3 },
    });
    expect(inactiveRes.statusCode).toBe(409);
    expect(inactiveRes.body.error.code).toBe('H4H_NOT_ACTIVE');
    expect(db.tables.commander_tournaments[0].settings?.clock_state?.hand_for_hand).toBeFalsy();

    // Start H4H as floor director
    const started = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: { action: 'start' },
    });
    expect(started.statusCode).toBe(200);

    // Cash Table 1 device attempting table_complete -> 403 TABLE_NOT_IN_TOURNAMENT, NOT injected into active_tables!
    const cashTblRes = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT1 },
      body: { action: 'table_complete', table_number: 1 },
    });
    expect(cashTblRes.statusCode).toBe(403);
    expect(cashTblRes.body.error.code).toBe('TABLE_NOT_IN_TOURNAMENT');
    expect(db.tables.commander_tournaments[0].settings.hand_for_hand_state.active_tables).toEqual([3, 4]);

    // Valid Table 3 table_complete writes an audit log entry
    const okRes = await call(handForHand, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'table_complete', table_number: 3 },
    });
    expect(okRes.statusCode).toBe(200);
    expect(db.tables.commander_audit_logs.some((l) => l.action === 'hand_for_hand_table_complete')).toBe(true);
  });

  it('Finding 7: verify.js rejects closed tournaments, alternate/bagged entries, unseated device claims, and unassigned tables; floor-view refuses cash-table device and strips admin settings', async () => {
    const db = seedFullRoom();
    db.tables.commander_tournaments[0].settings = {
      clock_state: { isRunning: true },
      clock_color: '#1877F2',
      secret_admin_webhook: 'https://internal.example.invalid/hook',
      internal_notes: 'VIP comp override',
    };
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT1 = mintTablet(VENUE_A, 1, 1);
    const dealerHeaders = await staffHeader(DEALER_A);

    // floor-view refuses cash-table device (Table 1 not assigned to TOURN_UUID) -> 403 TABLE_MISMATCH
    const badFloor = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT1 },
    });
    expect(badFloor.statusCode).toBe(403);
    expect(badFloor.body.error.code).toBe('TABLE_MISMATCH');

    // floor-view for assigned Table 3 device strips arbitrary admin keys from tournament.settings
    const goodFloor = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(goodFloor.statusCode).toBe(200);
    expect(goodFloor.body.data.tournament.settings.clock_color).toBe('#1877F2');
    expect(goodFloor.body.data.tournament.settings.secret_admin_webhook).toBeUndefined();
    expect(goodFloor.body.data.tournament.settings.internal_notes).toBeUndefined();

    // verify.js: device CANNOT claim unseated entry -> 409 SEAT_NOT_ASSIGNED
    const unseatedDev = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_UNSEATED_UUID },
      headers: { 'x-device-credential': tokT3 },
      body: { table_number: 3, seat_number: 6 },
    });
    expect(unseatedDev.statusCode).toBe(409);
    expect(unseatedDev.body.error.code).toBe('SEAT_NOT_ASSIGNED');

    // verify.js: staff attempting to verify unseated entry onto unassigned cash Table 1 -> 403 TABLE_NOT_IN_TOURNAMENT
    const badTblStaff = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_UNSEATED_UUID },
      headers: dealerHeaders,
      body: { table_number: 1, seat_number: 6 },
    });
    expect(badTblStaff.statusCode).toBe(403);
    expect(badTblStaff.body.error.code).toBe('TABLE_NOT_IN_TOURNAMENT');

    // verify.js: rejects 'alternate' and 'bagged' statuses with 409 ENTRY_NOT_VERIFIABLE
    db.tables.commander_tournament_entries.push({
      id: '22222222-2222-4222-8222-222222222212',
      tournament_id: TOURN_UUID,
      player_name: 'Alt Al',
      table_number: 3,
      seat_number: 7,
      status: 'alternate',
      metadata: {},
    });
    expect(
      (await call(verifyEntry, {
        method: 'POST',
        query: { id: TOURN_UUID, entryId: '22222222-2222-4222-8222-222222222212' },
        headers: dealerHeaders,
        body: {},
      })).statusCode
    ).toBe(409);
    db.tables.commander_tournament_entries.at(-1).status = 'bagged';
    expect(
      (await call(verifyEntry, {
        method: 'POST',
        query: { id: TOURN_UUID, entryId: '22222222-2222-4222-8222-222222222212' },
        headers: dealerHeaders,
        body: {},
      })).statusCode
    ).toBe(409);

    // verify.js: closed tournament -> 409 TOURNAMENT_CLOSED
    db.tables.commander_tournaments[0].status = 'completed';
    const closedVer = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_A_UUID },
      headers: dealerHeaders,
      body: {},
    });
    expect(closedVer.statusCode).toBe(409);
    expect(closedVer.body.error.code).toBe('TOURNAMENT_CLOSED');
  });

  it('Finding 8: register.js catches cross-channel walk-in/QR double-registration, enforces daily spend limits via hydrated member.user_id, and blocks member_id-scoped self-exclusions', async () => {
    const db = seedFullRoom();
    const mgrHeaders = await staffHeader(MANAGER_A);

    // 1. Cross-channel duplicate: Bob is live as walk-in (player_id: null, metadata.member_id: MEMBER_BOB_UUID).
    // Now link Bob to a user_id and scan his QR -> BOTH player_id & venueMemberId exist, MUST still catch 400 ALREADY_REGISTERED!
    const bob = db.tables.commander_members.find((m) => m.id === MEMBER_BOB_UUID);
    bob.user_id = '44444444-4444-4444-8444-444444444402';
    const crossDupQr = await call(registerTournament, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: mgrHeaders,
      body: { qr_code: 'CMD-101-BOB', payment_method: 'cash' },
    });
    expect(crossDupQr.statusCode).toBe(400);
    expect(crossDupQr.body.error.code).toBe('ALREADY_REGISTERED');

    // 2. Walk-in with member_id hydrates member.user_id BEFORE spending limit gate -> 403 LIMIT_EXCEEDED!
    db.tables.commander_spending_limits.push({
      id: 'lim-cash-1',
      player_id: USER_CASH_UUID,
      daily_limit: 50,
    });
    const limWalkIn = await call(registerTournament, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: mgrHeaders,
      body: { member_id: MEMBER_CASH_UUID, player_name: 'Cash Carter', payment_method: 'cash' },
    });
    expect(limWalkIn.statusCode).toBe(403);
    expect(limWalkIn.body.error.code).toBe('LIMIT_EXCEEDED');

    // 3. Walk-in with member_id who has a commander_self_exclusions row keyed on member_id -> 403 SELF_EXCLUDED!
    db.tables.commander_self_exclusions.push({
      id: 'ex-wendy-member',
      venue_id: VENUE_A,
      member_id: MEMBER_WALKUP_UUID,
      player_id: null,
      scope: 'venue',
      exclusion_type: 'permanent',
      exclusion_status: 'active',
      lifted_at: null,
      expires_at: null,
    });
    const exclWalkIn = await call(registerTournament, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: mgrHeaders,
      body: { member_id: MEMBER_WALKUP_UUID, player_name: 'Walkup Wendy', payment_method: 'cash' },
    });
    expect(exclWalkIn.statusCode).toBe(403);
    expect(exclWalkIn.body.error.code).toBe('SELF_EXCLUDED');
  });

  it('Finding 9.2: resolveTableTabletCaller fails closed on missing device.kind and propagates 503/401 staffError without running guardStaff bridge', async () => {
    const makeMockRes = () => ({
      statusCode: 200,
      headers: {},
      body: null,
      headersSent: false,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; this.headersSent = true; return this; },
    });

    // Missing device.kind -> 403 TABLE_MISMATCH
    const resKind = makeMockRes();
    const outKind = await resolveTableTabletCaller(
      { headers: { 'x-device-credential': 'tok' } },
      resKind,
      harness.client(),
      {
        resolveFloorCallerImpl: async () => ({
          kind: 'device',
          venue_id: VENUE_A,
          device: { table_number: 3, venue_id: VENUE_A }, // kind missing!
        }),
      }
    );
    expect(outKind.ok).toBe(false);
    expect(resKind.statusCode).toBe(403);
    expect(resKind.body.error.code).toBe('TABLE_MISMATCH');

    // 503 staffError propagated verbatim without calling guardStaff bridge
    const bridgeSpy = vi.fn(async () => ({ id: 'should-not-run', venue_id: VENUE_A }));
    const res503 = makeMockRes();
    const out503 = await resolveTableTabletCaller(
      { headers: { 'x-staff-session': '{}' } },
      res503,
      harness.client(),
      {
        resolveFloorCallerImpl: async () => ({
          kind: 'none',
          staffError: { status: 503, code: 'SESSION_CHECK_UNAVAILABLE', message: 'DB unavailable' },
        }),
        guardStaffImpl: bridgeSpy,
      }
    );
    expect(out503.ok).toBe(false);
    expect(bridgeSpy).not.toHaveBeenCalled();
    expect(res503.statusCode).toBe(503);
    expect(res503.body.error.code).toBe('SESSION_CHECK_UNAVAILABLE');
  });

  it('preserves earlier table preferences when another table requests a seat change at venue capacity', async () => {
    const db = seedFullRoom();
    const settings = db.tables.commander_venue_settings[0];
    const rows = Array.from({ length: 200 }, (_, i) => ({
      id: String(i), status: 'waiting', from_table: i + 2, player_name: 'Player ' + i,
    }));
    settings.desk_customization.tc_config = { table_changes: rows };
    const add = async name => call(seatChange, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { from_table: 1, player_name: name, request_kind: 'table_change' },
    });
    const refused = await add('Late Player');
    expect(refused.statusCode).toBe(409);
    expect(refused.body.code).toBe('TABLE_CHANGE_BOARD_FULL');
    expect(settings.desk_customization.tc_config.table_changes).toEqual(rows);
    rows[30].status = 'cancelled';
    expect((await add('Late Player')).statusCode).toBe(201);
    const stored = db.tables.commander_venue_settings[0].desk_customization.tc_config.table_changes;
    expect(stored).toHaveLength(200);
    expect(stored[0].id).toBe('0');
    expect(stored.some(r => r.id === '30')).toBe(false);
    expect(stored.at(-1).player_name).toBe('Late Player');
  });

  it('Finding 9.3: seat-change blocks fabricated players on device (409), deduplicates (from_table, from_seat, request_kind), and caps active requests per table at 12 (429)', async () => {
    const db = seedFullRoom();
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // Fabricated player not seated at Table 1 -> 409 PLAYER_NOT_SEATED
    const ghost = await call(seatChange, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { from_table: 1, from_seat: 5, player_name: 'Ghost Spammer', request_kind: 'seat_change' },
    });
    expect(ghost.statusCode).toBe(409);
    expect(ghost.body.code).toBe('PLAYER_NOT_SEATED');

    // Seated player Early Bird at seat 1 succeeds; a second request for same seat/kind with different spelling deduplicates
    const first = await call(seatChange, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { from_table: 1, from_seat: 1, player_name: 'Early Bird', request_kind: 'seat_change' },
    });
    expect(first.statusCode).toBe(201);

    const dupSeat = await call(seatChange, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { from_table: 1, from_seat: 1, player_name: 'Different Label Same Seat', request_kind: 'seat_change' },
    });
    expect(dupSeat.statusCode).toBe(200);
    expect(dupSeat.body.duplicate).toBe(true);

    // Seed 12 waiting requests on Table 1 -> 13th is refused 429 TABLE_QUEUE_FULL
    db.tables.commander_venue_settings[0].desk_customization.tc_config.table_changes = Array.from({ length: 12 }, (_, idx) => ({
      id: `tc-cap-${idx}`,
      from_table: 1,
      from_seat: null,
      player_name: `Player ${idx}`,
      request_kind: 'table_change',
      status: 'waiting',
    }));
    const capped = await call(seatChange, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { from_table: 1, from_seat: 1, player_name: 'Early Bird', request_kind: 'table_change' },
    });
    expect(capped.statusCode).toBe(429);
    expect(capped.body.code).toBe('TABLE_QUEUE_FULL');
  });
});

describe('Table portraits follow the authorized seat roster', () => {
  it('resolves tournament and cash profiles but excludes enrollment photos and anonymized viewers', async () => {
    const db = seedFullRoom({ profiles: [
      { id: USER_ALICE_UUID, avatar_url: '/avatars/free/fox.webp' },
      { id: USER_CASH_UUID, avatar_url: 'https://smarter.poker/avatars/free/lion.webp' },
    ] });
    db.tables.commander_table_sessions[0].table_number = 1;
    db.tables.commander_members.forEach(m => {
      m.photo_url = 'https://example.test/enrollment.webp';
      m.membership_status = 'active';
      m.membership_tier = 'daily';
      m.membership_expires = '2001-01-01T00:00:00Z';
    });
    for (const [table, art] of [[3, 'fox'], [1, 'lion']]) {
      const query = { table: String(table), venue_id: String(VENUE_A) };
      const paired = await call(tabletData, { method: 'GET', query,
        headers: { 'x-device-credential': mintTablet(VENUE_A, table, 1) } });
      expect(paired.statusCode).toBe(200);
      expect(paired.body.data.players[0].avatar_url).toBe('https://smarter.poker/avatars/free/' + art + '.webp');
      if (table === 1) expect(paired.body.data.players[0].membership_expired).toBe(true);
      expect(JSON.stringify(paired.body.data.players)).not.toMatch(/enrollment|user_id|member_id|membership_expires/);
      const publicRead = await call(tabletData, { method: 'GET', query, headers: {} });
      expect(publicRead.statusCode).toBe(200);
      expect(publicRead.body.data.players.length).toBeGreaterThan(0);
      expect(JSON.stringify(publicRead.body.data.players)).not.toMatch(/avatar_url|enrollment|user_id|member_id|membership_expired|membership_expires/);
    }
  });
});
