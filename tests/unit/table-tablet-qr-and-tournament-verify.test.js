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
const { default: sessionAction } = await import('../../pages/api/dealer/session-action.js');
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
    commander_staff: [DEALER_A, FLOOR_A, MANAGER_A, DUAL_A, ADMIN_A, MANAGER_B],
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

    // Case D: Walk-up not yet registered (Wendy) -> registered + seated + verified active!
    const caseD = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 3, seat_number: 4 },
    });
    expect(caseD.statusCode).toBe(200);
    expect(caseD.body.data).toMatchObject({
      mode: 'tournament',
      action: 'registered_and_seated',
      status: 'active',
      verified: true,
      table_number: 3,
      seat_number: 4,
      current_chips: 25000,
      cage_settlement_pending: true,
    });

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

  it('hardens Cash table scan-in: checks commander_table_seats occupancy (409), supports UUID & formatted phone, clears waitlist, returns both time keys, and fails closed on session query error', async () => {
    const db = seedFullRoom({ commander_table_sessions: [] });
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // Seat 2 is occupied in commander_table_seats (desk-seated Sam, no session row) -> 409 SEAT_OCCUPIED!
    const conflict = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: MEMBER_CASH_UUID, table_number: 1, seat_number: 2 },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.error.code).toBe('SEAT_OCCUPIED');

    // Auto-seat by member UUID skips occupied seats 1 & 2, lands in seat 3, clears waitlist, returns both time keys
    const seated = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: MEMBER_CASH_UUID, table_number: 1 },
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

    // Formatted phone fallback on dealer/scan finds Bob whose phone is "(512) 555-0199" when given digits "5125550199"
    const phoneScan = await call(dealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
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

  it('floor-view accepts paired device auth, includes seated registered players, preserves verification fields, and reports verification stats', async () => {
    seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    const res = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(res.statusCode).toBe(200);
    const t3 = res.body.data.tables.find((t) => t.table_number === 3);
    expect(t3.players).toHaveLength(2);
    expect(t3.players.map((p) => p.entry_id)).toEqual([ENTRY_A_UUID, ENTRY_B_UUID]);
    expect(t3.players[1]).toMatchObject({
      status: 'registered',
      verified: false,
      pending_verification: true,
    });
    expect(res.body.data.stats.players_verified).toBe(1); // Carol on Table 4
    expect(res.body.data.stats.players_pending_verification).toBe(2); // Alice + Bob on Table 3
    // Paired device receives scrubbed entries without member_id / user_id
    expect(res.body.data.entries.every((e) => e.member_id === undefined && e.user_id === undefined)).toBe(true);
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
  it('player-unseat refunds unused time when time_allocated_minutes === 0 && time_added_minutes > 0, and handles synthetic session_id cleanly', async () => {
    // Move SESSION_1_UUID onto cash table 1 with time_allocated_minutes = 0, time_added_minutes = 60
    const db = seedFullRoom();
    const sess = db.tables.commander_table_sessions[0];
    sess.table_number = 1;
    sess.seat_number = 4;
    const beforeBal = db.tables.commander_members.find((m) => m.id === MEMBER_CASH_UUID).time_balance_minutes;
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    const res = await call(playerUnseat, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { session_id: SESSION_1_UUID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unused_minutes_returned).toBeGreaterThan(40);
    const afterBal = db.tables.commander_members.find((m) => m.id === MEMBER_CASH_UUID).time_balance_minutes;
    expect(afterBal).toBe(beforeBal + res.body.data.unused_minutes_returned);

    // Synthetic 'seat-1-2' clears commander_table_seats cleanly without 500 22P02
    const synthSeat = await call(playerUnseat, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { session_id: 'seat-1-2' },
    });
    expect(synthSeat.statusCode).toBe(200);
    expect(synthSeat.body.data.player_name).toBe('Desk Seated Sam');
    expect(db.tables.commander_table_seats.find((s) => s.table_number === 1 && s.seat_number === 2).status).toBe('empty');

    // Synthetic 'tournament-...' cleanly returns 404 (never 500)
    const synthTourn = await call(playerUnseat, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { session_id: `tournament-${ENTRY_A_UUID}` },
    });
    expect(synthTourn.statusCode).toBe(404);
  });

  it('add-time and session-action add_time roll back session minutes when commander_adjust_member_balances fails with a DB error', async () => {
    const db = seedFullRoom();
    const sess = db.tables.commander_table_sessions[0];
    sess.table_number = 1;
    sess.seat_number = 4;
    sess.time_added_minutes = 60;
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    db.rpcHandlers.commander_adjust_member_balances = () => ({
      data: null,
      error: { code: '53300', message: 'too many connections' },
    });

    const addRes = await call(addTime, {
      method: 'POST',
      query: { id: SESSION_1_UUID },
      headers: { 'x-device-credential': tokT1 },
      body: { minutes: 30 },
    });
    expect(addRes.statusCode).toBe(500);
    // Session minutes rolled back from +30 -> -30, net unchanged at 60!
    expect(sess.time_added_minutes).toBe(60);

    // Same rollback protection on dealer/session-action action='add_time'
    const actRes = await call(sessionAction, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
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

  it('table-concierge PATCH, tables/by-number, tables/house-rules, tables/dealer-scan, dealer/hand-count, dealer/seat-change, and dealer/seat support paired table tablets cleanly', async () => {
    const db = seedFullRoom();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // Concierge: Table 3 device acknowledges Table 3 request (200), refused on Table 7 request (403 TABLE_MISMATCH)
    const concOk = await call(tableConcierge, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT3 },
      body: { request_id: 'conc-t3', status: 'acknowledged' },
    });
    expect(concOk.statusCode).toBe(200);
    expect(concOk.body.data.request.status).toBe('acknowledged');

    const concWrong = await call(tableConcierge, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT3 },
      body: { request_id: 'conc-t7', status: 'acknowledged' },
    });
    expect(concWrong.statusCode).toBe(403);
    expect(concWrong.body.error.code).toBe('TABLE_MISMATCH');

    // tables/by-number hydrates house_rules & returns live tournament entries with verification fields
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

    // tables/house-rules POST works for paired Table 1 device, refused for Table 3 device targeting Table 1
    const hrOk = await call(houseRules, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { table_number: 1, rules: ['straddle', 'kill_pot'] },
    });
    expect(hrOk.statusCode).toBe(200);
    expect(hrOk.body.data.active_rules).toEqual(['straddle', 'kill_pot']);

    const hrWrong = await call(houseRules, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { table_number: 1, rules: ['straddle'] },
    });
    expect(hrWrong.statusCode).toBe(403);

    // tables/dealer-scan accepts dualrate and admin roles + paired tablet fallback from stale staff session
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

    // seat-change works for paired table tablet and rejects wrong table
    const scOk = await call(seatChange, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { from_table: 1, from_seat: 1, player_name: 'Early Bird', request_kind: 'seat_change' },
    });
    expect(scOk.statusCode).toBe(201);
    expect(
      (await call(seatChange, { method: 'POST', headers: { 'x-device-credential': tokT1 }, body: { from_table: 4, player_name: 'Carol' } })).statusCode
    ).toBe(403);

    // dealer/seat respects charity venue_type (no Texas time deduction required for Wendy who has 0 minutes)
    db.tables.commander_venue_settings[0].venue_type = 'charity';
    const charitySeat = await call(dealerSeat, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { member_id: MEMBER_WALKUP_UUID, table_number: 1, seat_number: 6 },
    });
    expect(charitySeat.statusCode).toBe(200);
    expect(charitySeat.body.data.time_allocated_minutes).toBe(0);

    // sessions/[id]/end rejects synthetic ID with 400 and distinguishes DB error (500) from not-found (404)
    expect(
      (await call(endSession, { method: 'POST', query: { id: 'seat-1-2' }, headers: { 'x-device-credential': tokT1 } })).statusCode
    ).toBe(400);
    db.failTables.commander_table_sessions = true;
    expect(
      (await call(endSession, { method: 'POST', query: { id: SESSION_1_UUID }, headers: { 'x-device-credential': tokT1 } })).statusCode
    ).toBe(500);
  });
});
