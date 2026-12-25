/**
 * Hardening Lane 2 Regression Suite:
 * Backend Tournament, Scan-In, Verify, Concurrency, Break-Aware Rebuys,
 * Paired-Device Auth Parity, Floor-View Wave 4 Projection, Audit Actor FK Safety,
 * Fresh Elimination Metadata, and Realtime Broadcast Completeness.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const broadcastFetchSpy = vi.fn(async () => ({ ok: true, status: 202 }));
const logActionSpy = vi.fn(async () => null);
const checkAutoBreakMock = vi.fn(async () => null);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: (...args) => logActionSpy(...args),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({
  notifyNextAlternates: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/commander/tournamentAutoBreak', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    checkAndExecuteAutoBreak: (...args) => checkAutoBreakMock(...args),
  };
});
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const { signStaffSession } = await import('../../src/lib/commander/auth');
const { isWithinConfiguredRebuyWindow } = await import('../../src/lib/commander/tournamentAutoBreak');

const { default: playerScanIn } = await import('../../pages/api/dealer/player-scan-in.js');
const { default: dealerScan } = await import('../../pages/api/dealer/scan.js');
const { default: dealerSeat } = await import('../../pages/api/dealer/seat.js');
const { default: playerUnseat } = await import('../../pages/api/dealer/player-unseat.js');
const { default: sessionEnd } = await import('../../pages/api/dealer/sessions/[id]/end.js');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view.js');
const { default: chipsHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/chips.js');
const { default: verifyEntry } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/verify.js');
const { default: verifyBatch } = await import('../../pages/api/tournaments/[id]/tables/[tableNumber]/verify-batch.js');
const { default: runnerRequest } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/runner-request.js');
const { default: rebuyHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/rebuy.js');
const { default: addonHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/addon.js');
const { default: eliminateHandler } = await import('../../pages/api/tournaments/[id]/eliminate.js');
const { default: registerHandler } = await import('../../pages/api/tournaments/[id]/register.js');

const VENUE_A = 301;
const TOURN_UUID = '11111111-1111-4111-8111-222222222201';
const TABLE_1_UUID = '66666666-6666-4666-8666-222222222201';
const TABLE_3_UUID = '66666666-6666-4666-8666-222222222203';
const TABLE_4_UUID = '66666666-6666-4666-8666-222222222204';
const TABLE_5_UUID = '66666666-6666-4666-8666-222222222205';

const ENTRY_SEATED = '22222222-2222-4222-8222-333333333301';
const ENTRY_UNSEATED = '22222222-2222-4222-8222-333333333302';
const ENTRY_ACTIVE_T3 = '22222222-2222-4222-8222-333333333303';
const ENTRY_T4 = '22222222-2222-4222-8222-333333333304';
const ENTRY_BAGGED = '22222222-2222-4222-8222-333333333305';

const MEMBER_ALICE = '33333333-3333-4333-8333-444444444401';
const MEMBER_BOB = '33333333-3333-4333-8333-444444444402';
const MEMBER_WENDY = '33333333-3333-4333-8333-444444444403';
const MEMBER_CASH = '33333333-3333-4333-8333-444444444404';
const USER_ALICE = '44444444-4444-4444-8444-555555555501';
const USER_BOB = '44444444-4444-4444-8444-555555555502';
const SESSION_CASH = '55555555-5555-4555-8555-666666666601';

// Real commander_staff UUID row vs Path-2 owner-only account (NO commander_staff row)
const REAL_FLOOR_UUID = '77777777-7777-4777-8777-777777777701';
const CASHIER_UUID = '77777777-7777-4777-8777-777777777702';
const PATH2_OWNER_UUID = '88888888-8888-4888-8888-888888888801';

const FLOOR_STAFF = staffRow(REAL_FLOOR_UUID, VENUE_A, 'floor', { display_name: 'Floor Pat' });
const CASHIER_STAFF = staffRow(CASHIER_UUID, VENUE_A, 'cashier', { display_name: 'Cashier Kim' });
const PATH2_OWNER_HEADER = () => ({
  'x-staff-session': JSON.stringify(
    signStaffSession({ user_id: PATH2_OWNER_UUID, venue_id: VENUE_A, role: 'owner' })
  ),
});

const BREAK_BLIND_STRUCTURE = [
  { small_blind: 100, big_blind: 200, duration: 20 },
  { small_blind: 200, big_blind: 400, duration: 20 },
  { small_blind: 300, big_blind: 600, duration: 20 },
  { is_break: true, duration: 15, label: 'Break 1' },
  { small_blind: 400, big_blind: 800, duration: 20 },  // index 4 -> Play Level 4
  { small_blind: 500, big_blind: 1000, duration: 20 }, // index 5 -> Play Level 5
];

const mintTablet = (venueId, tableNumber, version = 1) =>
  dc.signDeviceCredential({
    kind: 'tablet',
    venue_id: venueId,
    table_number: tableNumber,
    version,
  });

function getBroadcastPayloads() {
  return broadcastFetchSpy.mock.calls.map(([, init]) => JSON.parse(init.body).messages[0].payload);
}

function seedLane2Room(overrides = {}) {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Hardening Club', is_active: true, timezone: 'America/Chicago', owner_id: PATH2_OWNER_UUID },
    ],
    // Notice PATH2_OWNER_UUID is intentionally NOT in commander_staff!
    commander_staff: [FLOOR_STAFF, CASHIER_STAFF],
    commander_subscriptions: [
      { id: 'sub-lane2-a', venue_id: VENUE_A, owner_id: PATH2_OWNER_UUID, status: 'active' },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        venue_type: 'texas',
        desk_customization: {
          tc_config: { device_credential_version: 1 },
          tablet_ops: {},
        },
      },
    ],
    commander_tables: [
      {
        id: TABLE_1_UUID,
        venue_id: VENUE_A,
        table_number: 1,
        max_seats: 9,
        status: 'in_use',
        mode: 'cash',
        table_purpose: 'cash_game',
        tournament_id: null,
      },
      {
        id: TABLE_3_UUID,
        venue_id: VENUE_A,
        table_number: 3,
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: TOURN_UUID,
      },
      {
        id: TABLE_4_UUID,
        venue_id: VENUE_A,
        table_number: 4,
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: TOURN_UUID,
      },
      {
        id: TABLE_5_UUID,
        venue_id: VENUE_A,
        table_number: 5,
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: TOURN_UUID,
      },
    ],
    commander_tournaments: [
      {
        id: TOURN_UUID,
        venue_id: VENUE_A,
        name: 'Lane 2 Deepstack',
        status: 'running',
        tournament_type: 'freezeout',
        buyin_amount: 100,
        buyin_fee: 20,
        bounty_amount: 25,
        starting_chips: 20000,
        allows_rebuys: true,
        rebuy_amount: 100,
        rebuy_chips: 20000,
        rebuy_end_level: 4,
        max_rebuys: 3,
        allows_addon: true,
        addon_amount: 100,
        addon_chips: 30000,
        max_entries: 50,
        late_reg_open: true,
        late_registration_levels: 4,
        current_level: 4, // Index 4 in BREAK_BLIND_STRUCTURE = Play Level 4!
        blind_structure: BREAK_BLIND_STRUCTURE,
        settings: {},
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_SEATED,
        tournament_id: TOURN_UUID,
        player_id: USER_ALICE,
        player_name: 'Alice Seated',
        table_number: 3,
        seat_number: 2,
        current_chips: 20000,
        payment_method: 'cash',
        status: 'seated',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 2,
        bounty_value: 25,
        bounty_winnings: 50,
        metadata: {
          member_id: MEMBER_ALICE,
          absent_marked_at: nowIso,
          absent_marked_by: 'Table 3 Tablet',
          blinded_off: true,
          incoming_move: {
            from_table: 4,
            from_seat: 5,
            to_table: 3,
            to_seat: 2,
            moved_at: nowIso,
            moved_by: 'Floor Pat',
            verified_at: null,
          },
        },
      },
      {
        id: ENTRY_UNSEATED,
        tournament_id: TOURN_UUID,
        player_id: USER_BOB,
        player_name: 'Bob Unseated',
        table_number: null,
        seat_number: null,
        current_chips: 0,
        payment_method: 'cash',
        status: 'registered',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        metadata: { member_id: MEMBER_BOB },
      },
      {
        id: ENTRY_ACTIVE_T3,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Carol Active',
        table_number: 3,
        seat_number: 6,
        current_chips: 35000,
        payment_method: 'cash',
        status: 'active',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: null,
        metadata: {
          verified_at: nowIso,
          verified_by: 'Floor Pat',
          bounties_collected: 3,
          incoming_move: {
            from_table: 5,
            from_seat: 1,
            to_table: 3,
            to_seat: 6,
            moved_at: nowIso,
            verified_at: nowIso,
          },
        },
      },
      {
        id: ENTRY_T4,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Dave TableFour',
        table_number: 4,
        seat_number: 3,
        current_chips: 22000,
        payment_method: 'cash',
        status: 'active',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        metadata: { verified_at: nowIso },
      },
      {
        id: ENTRY_BAGGED,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Bagged Ben',
        table_number: null,
        seat_number: null,
        current_chips: 45000,
        payment_method: 'cash',
        status: 'bagged',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        metadata: {},
      },
    ],
    commander_members: [
      {
        id: MEMBER_ALICE,
        venue_id: VENUE_A,
        user_id: USER_ALICE,
        first_name: 'Alice',
        last_name: 'Seated',
        qr_code: 'CMD-301-ALICE',
        member_number: 'M-3001',
        phone: '5125553001',
        membership_status: 'active',
        time_balance_minutes: 120,
      },
      {
        id: MEMBER_BOB,
        venue_id: VENUE_A,
        user_id: USER_BOB,
        first_name: 'Bob',
        last_name: 'Unseated',
        qr_code: 'CMD-301-BOB',
        member_number: 'M-3002',
        phone: '5125553002',
        membership_status: 'active',
        time_balance_minutes: 120,
      },
      {
        id: MEMBER_WENDY,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Walkup',
        last_name: 'Wendy',
        qr_code: 'CMD-301-WENDY',
        member_number: 'M-3003',
        phone: '5125553003',
        membership_status: 'active',
        time_balance_minutes: 120,
      },
      {
        id: MEMBER_CASH,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Cash',
        last_name: 'Carl',
        qr_code: 'CMD-301-CARL',
        member_number: 'M-3004',
        phone: '5125553004',
        membership_status: 'active',
        time_balance_minutes: 90,
      },
    ],
    commander_table_sessions: [
      {
        id: SESSION_CASH,
        venue_id: VENUE_A,
        member_id: MEMBER_CASH,
        player_name: 'Cash Carl',
        table_number: 1,
        seat_number: 1,
        time_allocated_minutes: 90,
        time_added_minutes: 0,
        status: 'active',
        started_at: nowIso,
      },
    ],
    commander_table_seats: [],
    commander_games: [],
    commander_seats: [],
    commander_waitlist: [],
    commander_checkins: [],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_service_requests: [],
    commander_audit_logs: [],
    commander_cash_transactions: [],
    commander_day_closings: [],
    profiles: [
      { id: PATH2_OWNER_UUID, display_name: 'Owner Alex' },
    ],
    social_stories: [],
    ...overrides,
  });

  // Enable JSONB arrow filtering for `details->>...` used by runner-request.js
  const origFrom = db.client.from;
  db.client.from = (table) => {
    const b = origFrom(table);
    const jsonFilters = [];
    const origEq = b.eq.bind(b);
    b.eq = (col, val) => {
      if (typeof col === 'string' && col.includes('->>') && !col.startsWith('metadata->>') && !col.startsWith('config->>')) {
        const [jc, jk] = col.split('->>');
        jsonFilters.push([jc, jk, val]);
        return b;
      }
      return origEq(col, val);
    };
    const applyJson = (res) => {
      if (!res || res.error || !Array.isArray(res.data) || jsonFilters.length === 0) return res;
      return {
        ...res,
        data: res.data.filter((row) =>
          jsonFilters.every(([jc, jk, v]) => {
            const obj = row?.[jc];
            const cell = obj && typeof obj === 'object' ? obj[jk] : undefined;
            return cell !== null && cell !== undefined && String(cell) === String(v);
          })
        ),
      };
    };
    const origThen = b.then.bind(b);
    b.then = (ok, bad) => origThen((res) => (ok ? ok(applyJson(res)) : applyJson(res)), bad);
    return b;
  };

  db.rpcHandlers.commander_claim_member_time_minutes = ({ p_member_id }) => {
    const m = db.tables.commander_members.find((x) => x.id === p_member_id);
    if (!m || !(m.time_balance_minutes > 0)) return { data: 0, error: null };
    const claimed = m.time_balance_minutes;
    m.time_balance_minutes = 0;
    return { data: claimed, error: null };
  };
  db.rpcHandlers.commander_adjust_member_balances = ({ p_member_id, p_time_delta }) => {
    const m = db.tables.commander_members.find((x) => x.id === p_member_id);
    if (m) m.time_balance_minutes = (m.time_balance_minutes || 0) + Number(p_time_delta || 0);
    return { data: { ok: true }, error: null };
  };
  db.rpcHandlers.commander_txn_tournament_rebuy = ({ p_entry_id, p_chips, p_idempotency_key }) => {
    const e = db.tables.commander_tournament_entries.find((x) => x.id === p_entry_id);
    if (!e) return { data: null, error: { code: 'P0002', message: 'not found' } };
    if (p_idempotency_key === 'replay-rebuy') {
      return { data: { entry: { ...e }, replayed: true }, error: null };
    }
    e.rebuy_count = (e.rebuy_count || 0) + 1;
    e.current_chips = (e.current_chips || 0) + Number(p_chips || 0);
    return { data: { entry: { ...e }, replayed: false }, error: null };
  };
  db.rpcHandlers.commander_txn_tournament_addon = ({ p_entry_id, p_chips, p_idempotency_key }) => {
    const e = db.tables.commander_tournament_entries.find((x) => x.id === p_entry_id);
    if (!e) return { data: null, error: { code: 'P0002', message: 'not found' } };
    if (p_idempotency_key === 'replay-addon') {
      return { data: { entry: { ...e }, replayed: true }, error: null };
    }
    e.addon_taken = true;
    e.current_chips = (e.current_chips || 0) + Number(p_chips || 0);
    return { data: { entry: { ...e }, replayed: false }, error: null };
  };
  db.rpcHandlers.commander_claim_finish_position = ({ p_entry_id, p_tournament_id, p_eliminated_by }) => {
    const live = db.tables.commander_tournament_entries.filter(
      (e) =>
        e.tournament_id === p_tournament_id &&
        ['registered', 'seated', 'active', 'bagged'].includes(e.status)
    );
    const target = live.find((e) => e.id === p_entry_id);
    if (!target) return { data: [], error: null };
    const pos = live.length;
    Object.assign(target, {
      status: 'eliminated',
      eliminated_at: new Date().toISOString(),
      eliminated_by: p_eliminated_by || null,
      finish_position: pos,
      table_number: null,
      seat_number: null,
    });
    return {
      data: [{ finish_position: pos, remaining_after: live.length - 1, entry: { ...target } }],
      error: null,
    };
  };

  return db;
}

beforeEach(() => {
  broadcastFetchSpy.mockClear();
  logActionSpy.mockClear();
  checkAutoBreakMock.mockReset().mockResolvedValue(null);
  vi.stubGlobal('fetch', broadcastFetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('1. player-scan-in.js concurrency guards, 23505->409, already_registered, and auditActor FK safety', () => {
  it('emits already_registered: true for Case A (seated), and refuses Case B (no seat yet) and Case D (never bought in)', async () => {
    seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    // Case A: Alice already seated at Table 3 -> already_registered: true
    const caseA = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-ALICE', table_number: 3 },
    });
    expect(caseA.statusCode).toBe(200);
    expect(caseA.body.data.action).toBe('verified_and_seated');
    expect(caseA.body.data.already_registered).toBe(true);

    // Case B: Bob paid at the cage and has no seat -> the Tournament Director seats him
    const caseB = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-BOB', table_number: 3 },
    });
    expect(caseB.statusCode).toBe(409);
    expect(caseB.body.error.code).toBe('SEAT_NOT_ASSIGNED');

    // Case D: Walkup Wendy never bought in -> refused, and nothing is written.
    const caseD = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-WENDY', table_number: 3 },
    });
    expect(caseD.statusCode).toBe(409);
    expect(caseD.body.error.code).toBe('NOT_IN_TOURNAMENT');
  });

  it('Case A returns 409 ENTRY_STATE_CHANGED (no TypeError, no resurrection) when concurrently eliminated before UPDATE', async () => {
    const db = seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    const wrapConcurrentElim = (targetId) => {
      const origFrom = db.client.from;
      let fired = false;
      db.client.from = (table) => {
        const b = origFrom(table);
        if (table === 'commander_tournament_entries') {
          const origUpdate = b.update.bind(b);
          b.update = (payload) => {
            if (!fired) {
              fired = true;
              const row = db.tables.commander_tournament_entries.find((e) => e.id === targetId);
              if (row) row.status = 'eliminated';
            }
            return origUpdate(payload);
          };
        }
        return b;
      };
    };

    // Case A concurrent elimination
    wrapConcurrentElim(ENTRY_SEATED);
    const raceA = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-ALICE', table_number: 3 },
    });
    expect(raceA.statusCode).toBe(409);
    expect(raceA.body.error.code).toBe('ENTRY_STATE_CHANGED');
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_SEATED).status).toBe('eliminated');
  });

  it('guards cash 1-tap move against concurrently ended sessions (409) and maps cash insert 23505 to 409 SEAT_OCCUPIED with time rollback', async () => {
    const db = seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    // 1. Cash 1-tap move race: session ends between SELECT and UPDATE -> 409 SESSION_STATE_CHANGED
    const origFrom = db.client.from;
    let endedRaceFired = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_table_sessions') {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!endedRaceFired) {
            endedRaceFired = true;
            db.tables.commander_table_sessions[0].status = 'ended';
          }
          return origUpdate(payload);
        };
      }
      return b;
    };
    const moveRace = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-CARL', table_number: 1, seat_number: 5, move_existing: true },
    });
    expect(moveRace.statusCode).toBe(409);
    expect(moveRace.body.code).toBe('SESSION_STATE_CHANGED');
    expect(db.tables.commander_table_seats).toHaveLength(0);

    // 2. Cash session insert Postgres 23505 -> rolls back claimed time AND returns 409 SEAT_OCCUPIED
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_table_sessions') {
        b.insert = () => ({
          select: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            }),
          }),
        });
      }
      return b;
    };
    const dupInsert = await call(playerScanIn, {
      method: 'POST',
      headers: floorHeaders,
      body: { qr_code: 'CMD-301-WENDY', table_number: 1, seat_number: 4 },
    });
    expect(dupInsert.statusCode).toBe(409);
    expect(dupInsert.body.code).toBe('SEAT_OCCUPIED');
    // Wendy's 120 claimed minutes were returned atomically!
    const wendy = db.tables.commander_members.find((m) => m.id === MEMBER_WENDY);
    expect(wendy.time_balance_minutes).toBe(120);
  });

  it('uses resolveAuditActor on tournament scan-in so Path-2 owner-only accounts write staff_id=null and user_id=ownerUuid', async () => {
    const db = seedLane2Room();
    const ownerHeaders = PATH2_OWNER_HEADER();

    const res = await call(playerScanIn, {
      method: 'POST',
      headers: ownerHeaders,
      body: { qr_code: 'CMD-301-ALICE', table_number: 3 },
    });
    expect(res.statusCode).toBe(200);
    const auditRow = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_player_verified');
    expect(auditRow).toBeTruthy();
    expect(auditRow.staff_id).toBeNull();
    expect(auditRow.user_id).toBe(PATH2_OWNER_UUID);
    expect(auditRow.actor_type).toBe('staff');
  });
});

describe('A count the database says cannot be true', () => {
  const refusedOnce = () => {
    const real = harness.client.bind(harness);
    const sentence = 'The Players Counted So Far Hold 260,700 Chips, But Only 211,400 Were Issued. Recount, Or Give A Reason To Save It.';
    const writes = [];
    const answer = Promise.resolve({ data: null, error: { code: 'PT409', message: sentence, details: '{"code":"CHIP_TOTAL_MISMATCH","issued":211400,"counted":260700}' } });
    const chain = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? answer.then.bind(answer) : () => chain) });
    return { sentence, writes, spy: vi.spyOn(harness, 'client').mockImplementation(() => {
      const c = real();
      return new Proxy(c, { get: (t, k) => (k !== 'from' ? t[k] : (name) => {
        const table = t.from(name);
        if (name !== 'commander_tournament_entries') return table;
        return new Proxy(table, { get: (q, m) => (m === 'update' ? (row) => { writes.push(row); return row.metadata?.chip_override ? q.update(row) : chain; } : typeof q[m] === 'function' ? q[m].bind(q) : q[m]) });
      }) });
    }) };
  };

  it('staff are told why and may save it with a reason; a tablet is sent to the floor', async () => {
    vi.resetModules();
    const { spy, sentence, writes } = refusedOnce();
    try {
      const { default: handler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/chips.js');
      seedLane2Room();
      const put = (headers, body) => call(handler, { method: 'PUT', query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 }, headers, body });
      const staff = await put(await staffHeader(FLOOR_STAFF), { chips: 125000 });
      expect(staff.statusCode).toBe(409);
      expect(staff.body).toMatchObject({ error: { code: 'CHIP_TOTAL_MISMATCH', message: sentence }, may_give_reason: true });

      const tablet = await put({ 'x-device-credential': mintTablet(VENUE_A, 3, 1) }, { chips: 125000, override_reason: 'Trust me on this' });
      expect(tablet.statusCode).toBe(409);
      expect(tablet.body).toMatchObject({ error: { message: expect.stringContaining('Ask The Floor To Check It.') }, may_give_reason: false });

      logActionSpy.mockClear();
      const reasoned = await put(await staffHeader(FLOOR_STAFF), { chips: 125000, override_reason: 'Two rebuys were not entered' });
      expect(reasoned.statusCode).toBe(200);
      expect(writes.at(-1).metadata.chip_override).toMatchObject({ reason: 'Two rebuys were not entered', by: REAL_FLOOR_UUID });
      expect(logActionSpy.mock.calls[0][1].metadata.override_reason).toBe('Two rebuys were not entered');
    } finally { spy.mockRestore(); }
  });
});

describe('2. Paired Device Auth Parity & Method Checks (chips, dealer/scan, dealer/seat, player-unseat, sessions/[id]/end)', () => {
  it('chips.js checks method BEFORE auth (405 + Allow: PUT), enables table-locked paired tablet auth, blocks cross-table & bagged/unseated (403), validates chip count, uses resolveAuditActor, and broadcasts', async () => {
    const db = seedLane2Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT4 = mintTablet(VENUE_A, 4, 1);

    // 1. Non-PUT without ANY auth -> 405 with Allow: ['PUT'] (NOT 401/403!)
    const getRes = await call(chipsHandler, {
      method: 'GET',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
    });
    expect(getRes.statusCode).toBe(405);
    expect(getRes.headers.allow).toEqual(['PUT']);

    // 2. Paired tablet locked to Table 3 updates seated player on Table 3 -> 200 + broadcast + api audit actor
    const okDev = await call(chipsHandler, {
      method: 'PUT',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: { 'x-device-credential': tokT3 },
      body: { chips: 42500 },
    });
    expect(okDev.statusCode).toBe(200);
    expect(okDev.body.data.current_chips).toBe(42500);
    const updatedRow = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ACTIVE_T3);
    expect(updatedRow.current_chips).toBe(42500);
    expect(logActionSpy).toHaveBeenCalledWith(
      { action: 'correct_chip_count', category: 'tournament' },
      expect.objectContaining({
        staffId: null,
        userId: null,
        actorType: 'api',
      })
    );
    expect(getBroadcastPayloads()).toContainEqual(
      expect.objectContaining({
        venue_id: VENUE_A,
        tournament_id: TOURN_UUID,
        table_number: 3,
        reason: 'chip_count_updated',
      })
    );

    // 3. Cross-table device (Table 4 tablet targeting Table 3 entry) -> 403 TABLE_MISMATCH
    const crossTbl = await call(chipsHandler, {
      method: 'PUT',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: { 'x-device-credential': tokT4 },
      body: { chips: 50000 },
    });
    expect(crossTbl.statusCode).toBe(403);
    expect(crossTbl.body.error.code).toBe('TABLE_MISMATCH');

    // 4. Device targeting bagged/unseated entry -> 403 TABLE_MISMATCH
    const baggedDev = await call(chipsHandler, {
      method: 'PUT',
      query: { id: TOURN_UUID, entryId: ENTRY_BAGGED },
      headers: { 'x-device-credential': tokT3 },
      body: { chips: 50000 },
    });
    expect(baggedDev.statusCode).toBe(403);

    // 5. Validation rejects empty string, negative, float, > MAX_CHIPS
    for (const bad of ['', -1, 12.5, 2000000001, 'abc']) {
      const badRes = await call(chipsHandler, {
        method: 'PUT',
        query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
        headers: { 'x-device-credential': tokT3 },
        body: { chips: bad },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // 6. Staff cashier rejected (403); Path-2 owner accepted (200) with FK-safe resolveAuditActor
    const cashierRes = await call(chipsHandler, {
      method: 'PUT',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: await staffHeader(CASHIER_STAFF),
      body: { chips: 43000 },
    });
    expect(cashierRes.statusCode).toBe(403);

    logActionSpy.mockClear();
    const ownerRes = await call(chipsHandler, {
      method: 'PUT',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: PATH2_OWNER_HEADER(),
      body: { chips: 44000 },
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(logActionSpy).toHaveBeenCalledWith(
      { action: 'correct_chip_count', category: 'tournament' },
      expect.objectContaining({
        staffId: null,
        userId: PATH2_OWNER_UUID,
        actorType: 'staff',
      })
    );
  });

  it('dealer/scan.js enforces 405 before auth, enables table-locked paired tablet physical QR lookup, blocks cross-table & device phone enumeration', async () => {
    seedLane2Room();
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    const getRes = await call(dealerScan, { method: 'GET' });
    expect(getRes.statusCode).toBe(405);
    expect(getRes.headers.allow).toEqual(['POST']);

    // Paired tablet own table + physical QR -> 200
    const okDev = await call(dealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-301-WENDY', table_number: 1 },
    });
    expect(okDev.statusCode).toBe(200);
    expect(okDev.body.data.member.id).toBe(MEMBER_WENDY);

    // Wrong table -> 403
    const wrongTbl = await call(dealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: 'CMD-301-WENDY', table_number: 3 },
    });
    expect(wrongTbl.statusCode).toBe(403);

    // Phone lookup blocked on device (404) but allowed for staff (200)
    const devPhone = await call(dealerScan, {
      method: 'POST',
      headers: { 'x-device-credential': tokT1 },
      body: { qr_code: '5125553003', table_number: 1 },
    });
    expect(devPhone.statusCode).toBe(404);

    const staffPhone = await call(dealerScan, {
      method: 'POST',
      headers: await staffHeader(FLOOR_STAFF),
      body: { qr_code: '5125553003', table_number: 1 },
    });
    expect(staffPhone.statusCode).toBe(200);
    expect(staffPhone.body.data.member.id).toBe(MEMBER_WENDY);
  });

  it('dealer/seat.js checks method before auth (405 + Allow), rejects bare device (401), maps 23505 to 409 SEAT_OCCUPIED with time rollback, and removes dead denyWrongDeviceTable across staff-only dealer routes', async () => {
    const db = seedLane2Room();
    const tokT1 = mintTablet(VENUE_A, 1, 1);

    // 405 before auth
    const getSeat = await call(dealerSeat, { method: 'GET' });
    expect(getSeat.statusCode).toBe(405);
    expect(getSeat.headers.allow).toEqual(['POST']);

    const getUnseat = await call(playerUnseat, { method: 'GET' });
    expect(getUnseat.statusCode).toBe(405);
    expect(getUnseat.headers.allow).toEqual(['POST']);

    const getEnd = await call(sessionEnd, { method: 'GET', query: { id: SESSION_CASH } });
    expect(getEnd.statusCode).toBe(405);
    expect(getEnd.headers.allow).toEqual(['POST']);

    // Bare device rejected on all 3 staff-only routes
    expect(
      (await call(dealerSeat, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { member_id: MEMBER_WENDY, table_number: 1, seat_number: 4 },
      })).statusCode
    ).toBe(401);
    expect(
      (await call(playerUnseat, {
        method: 'POST',
        headers: { 'x-device-credential': tokT1 },
        body: { session_id: SESSION_CASH },
      })).statusCode
    ).toBe(401);
    expect(
      (await call(sessionEnd, {
        method: 'POST',
        query: { id: SESSION_CASH },
        headers: { 'x-device-credential': tokT1 },
      })).statusCode
    ).toBe(401);

    // 23505 on dealer/seat session insert -> 409 SEAT_OCCUPIED + claimed time returned
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_table_sessions') {
        b.insert = () => ({
          select: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            }),
          }),
        });
      }
      return b;
    };
    const seatRace = await call(dealerSeat, {
      method: 'POST',
      headers: await staffHeader(FLOOR_STAFF),
      body: { member_id: MEMBER_WENDY, table_number: 1, seat_number: 4 },
    });
    expect(seatRace.statusCode).toBe(409);
    expect(seatRace.body.code).toBe('SEAT_OCCUPIED');
    expect(db.tables.commander_members.find((m) => m.id === MEMBER_WENDY).time_balance_minutes).toBe(120);

    // Static check: dead unreachable denyWrongDeviceTable removed from staff-only routes
    for (const rel of [
      'pages/api/dealer/seat.js',
      'pages/api/dealer/player-unseat.js',
      'pages/api/dealer/sessions/[id]/end.js',
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src).not.toContain('denyWrongDeviceTable');
    }
  });
});

describe('3. floor-view.js Wave 4 seat projection (incoming_move, incoming_move_from, absent_marked, bounties_collected, verified_at)', () => {
  it('preserves Wave 4 fields on tables[].players for paired devices and staff without leaking staff attribution to devices', async () => {
    seedLane2Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    const devRes = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(devRes.statusCode).toBe(200);
    expect(devRes.body.data.tables).toHaveLength(1);
    const players = devRes.body.data.tables[0].players;
    const alice = players.find((p) => p.entry_id === ENTRY_SEATED);
    const carol = players.find((p) => p.entry_id === ENTRY_ACTIVE_T3);

    // Alice: unverified incoming move from Table 4, absent/blinded_off, 2 bounties, unverified
    expect(alice).toMatchObject({
      entry_id: ENTRY_SEATED,
      incoming_move: true,
      incoming_move_from: 4,
      absent_marked: true,
      bounties_collected: 2,
      verified_at: null,
    });
    expect(alice.verified_by).toBeUndefined();

    // Carol: verified incoming move -> incoming_move false, active -> absent_marked false, metadata.bounties_collected fallback = 3, verified_at present
    expect(carol).toMatchObject({
      entry_id: ENTRY_ACTIVE_T3,
      incoming_move: false,
      incoming_move_from: null,
      absent_marked: false,
      bounties_collected: 3,
    });
    expect(carol.verified_at).toBeTruthy();
    expect(carol.verified_by).toBeUndefined();

    // Staff floor-view also projects the Wave 4 fields on both tables[].players and entries[]
    const staffRes = await call(floorView, {
      method: 'GET',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_STAFF),
    });
    expect(staffRes.statusCode).toBe(200);
    const staffAliceEntry = staffRes.body.data.entries.find((e) => e.entry_id === ENTRY_SEATED);
    expect(staffAliceEntry).toMatchObject({
      incoming_move: true,
      incoming_move_from: 4,
      absent_marked: true,
      bounties_collected: 2,
    });
  });
});

describe('4. Break-Aware Rebuy Window (rebuy.js, runner-request.js, tournamentAutoBreak.js)', () => {
  it('allows rebuys & runner tickets and suppresses auto-break during Play Level 4 after a break (current_level=4, rebuy_end_level=4), then closes at Play Level 5 (current_level=5)', async () => {
    const db = seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tourn = db.tables.commander_tournaments[0];

    // Index 4 in BREAK_BLIND_STRUCTURE is Play Level 4 (because index 3 is a break!)
    // Raw (4 + 1 = 5 > 4) used to falsely reject!
    expect(isWithinConfiguredRebuyWindow(tourn)).toBe(true);

    const rebuyOk = await call(rebuyHandler, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: {},
    });
    expect(rebuyOk.statusCode).toBe(200);
    expect(rebuyOk.body.data.rebuy_number).toBe(1);
    expect(getBroadcastPayloads()).toContainEqual(
      expect.objectContaining({
        venue_id: VENUE_A,
        tournament_id: TOURN_UUID,
        table_number: 3,
        reason: 'tournament_rebuy',
      })
    );

    const runnerOk = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(runnerOk.statusCode).toBe(201);

    // Advance to Index 5 = Play Level 5 -> NOW truly past rebuy_end_level (4)!
    tourn.current_level = 5;
    expect(isWithinConfiguredRebuyWindow(tourn)).toBe(false);

    const rebuyClosed = await call(rebuyHandler, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: {},
    });
    expect(rebuyClosed.statusCode).toBe(400);
    expect(rebuyClosed.body.error.code).toBe('REBUY_WINDOW_CLOSED');

    const runnerClosed = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(runnerClosed.statusCode).toBe(400);
    expect(runnerClosed.body.error.code).toBe('REBUY_PERIOD_ENDED');

    // Graceful fallback when blind_structure is null: current_level=4 -> playLevel=5 > 4 -> closed
    tourn.blind_structure = null;
    tourn.current_level = 4;
    expect(isWithinConfiguredRebuyWindow(tourn)).toBe(false);
    const nullStructRebuy = await call(rebuyHandler, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: {},
    });
    expect(nullStructRebuy.statusCode).toBe(400);
    expect(nullStructRebuy.body.error.code).toBe('REBUY_WINDOW_CLOSED');
  });
});

describe('5. Audit Actor FK Safety, register.js late_reg_open & unregister broadcast, addon broadcast, eliminate fresh metadata + auto-break broadcasts', () => {
  it('writes FK-safe audit rows (staff_id=null, user_id=ownerUuid) for Path-2 owners on verify, verify-batch, runner-request, and eliminate, and real staff_id for commander_staff rows', async () => {
    const db = seedLane2Room();
    const ownerHeaders = PATH2_OWNER_HEADER();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    // 1. verify.js with Path-2 owner
    const verOwner = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_SEATED },
      headers: ownerHeaders,
      body: {},
    });
    expect(verOwner.statusCode).toBe(200);
    const verAudit = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_player_verified');
    expect(verAudit.staff_id).toBeNull();
    expect(verAudit.user_id).toBe(PATH2_OWNER_UUID);
    expect(verAudit.actor_type).toBe('staff');

    // 2. verify-batch.js with Path-2 owner (mark Entry on Table 4 after setting it to seated)
    const dave = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_T4);
    dave.status = 'seated';
    const batchOwner = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '4' },
      headers: ownerHeaders,
      body: { verify_entry_ids: [ENTRY_T4] },
    });
    expect(batchOwner.statusCode).toBe(200);
    const batchAudit = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_table_batch_verify');
    expect(batchAudit.staff_id).toBeNull();
    expect(batchAudit.user_id).toBe(PATH2_OWNER_UUID);

    // 3. runner-request.js with Path-2 owner vs real commander_staff
    const rrOwner = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: ownerHeaders,
      body: { request_type: 'rebuy_runner' },
    });
    expect(rrOwner.statusCode).toBe(201);
    const rrOwnerAudit = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_rebuy_runner_requested');
    expect(rrOwnerAudit.staff_id).toBeNull();
    expect(rrOwnerAudit.user_id).toBe(PATH2_OWNER_UUID);

    const rrStaff = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: { request_type: 'addon_runner' },
    });
    expect(rrStaff.statusCode).toBe(201);
    const rrStaffAudit = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_addon_runner_requested');
    expect(rrStaffAudit.staff_id).toBe(REAL_FLOOR_UUID);
    expect(rrStaffAudit.actor_type).toBe('staff');

    // 4. eliminate.js with Path-2 owner
    const elimOwner = await call(eliminateHandler, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: ownerHeaders,
      body: { entry_id: ENTRY_T4 },
    });
    expect(elimOwner.statusCode).toBe(200);
    const elimAudit = db.tables.commander_audit_logs.find((l) => l.action === 'tournament_player_eliminated');
    expect(elimAudit.staff_id).toBeNull();
    expect(elimAudit.user_id).toBe(PATH2_OWNER_UUID);
    expect(elimAudit.actor_type).toBe('staff');
  });

  it('register.js enforces late_reg_open === false and emits broadcastTableSync in handleUnregister when cancelling a seated player', async () => {
    const db = seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);
    const tourn = db.tables.commander_tournaments[0];

    // 1. Running tournament with late_reg_open === false -> 400 LATE_REG_CLOSED
    tourn.late_reg_open = false;
    tourn.current_level = 0;
    const regBlocked = await call(registerHandler, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: floorHeaders,
      body: { player_name: 'Late Larry', payment_method: 'cash' },
    });
    expect(regBlocked.statusCode).toBe(400);
    expect(regBlocked.body.error.code).toBe('LATE_REG_CLOSED');

    // 2. Unregister a pre-start seated player (Alice at Table 3) -> cancels & broadcasts Table 3!
    tourn.status = 'registration';
    // The unregister reads the event through an embed; the in-memory database does not join.
    db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_SEATED).commander_tournaments = { venue_id: VENUE_A, status: 'registration' };
    broadcastFetchSpy.mockClear();
    const unregRes = await call(registerHandler, {
      method: 'DELETE',
      query: { id: TOURN_UUID },
      headers: floorHeaders,
      body: { player_id: USER_ALICE },
    });
    expect(unregRes.statusCode).toBe(200);
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_SEATED).status).toBe('cancelled');
    expect(getBroadcastPayloads()).toContainEqual(
      expect.objectContaining({
        venue_id: VENUE_A,
        tournament_id: TOURN_UUID,
        table_number: 3,
        reason: 'cage_unregister',
      })
    );
  });

  it('addon.js and rebuy.js emit broadcastTableSync on success and skip duplicate broadcast on idempotent replay', async () => {
    seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    // Add-on success -> emits broadcastTableSync for Table 3
    const addonRes = await call(addonHandler, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: {},
    });
    expect(addonRes.statusCode).toBe(200);
    expect(getBroadcastPayloads()).toContainEqual(
      expect.objectContaining({
        venue_id: VENUE_A,
        tournament_id: TOURN_UUID,
        table_number: 3,
        reason: 'tournament_addon',
      })
    );

    // Replayed rebuy -> does NOT emit redundant broadcast
    broadcastFetchSpy.mockClear();
    const rebuyReplay = await call(rebuyHandler, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ACTIVE_T3 },
      headers: floorHeaders,
      body: { idempotency_key: 'replay-rebuy' },
    });
    expect(rebuyReplay.statusCode).toBe(200);
    expect(rebuyReplay.body.data.replayed).toBe(true);
    expect(broadcastFetchSpy).not.toHaveBeenCalled();
  });

  it('eliminate.js preserves fresh claim.entry.metadata (not stale pre-RPC entry.metadata) and broadcasts eliminated table AND every auto-break source/destination table', async () => {
    const db = seedLane2Room();
    const floorHeaders = await staffHeader(FLOOR_STAFF);

    // Simulate concurrent metadata update landing right before RPC returns claim.entry
    const origClaim = db.rpcHandlers.commander_claim_finish_position;
    db.rpcHandlers.commander_claim_finish_position = (args) => {
      const target = db.tables.commander_tournament_entries.find((e) => e.id === args.p_entry_id);
      if (target) {
        target.metadata = {
          ...(target.metadata || {}),
          concurrent_verified_at: '2026-12-13T08:00:00.000Z',
          concurrent_note: 'must-not-be-clobbered',
        };
      }
      return origClaim(args);
    };

    checkAutoBreakMock.mockResolvedValue({
      executed: true,
      break_table: 5,
      table_closed: true,
      players_moved: 2,
      moves: [
        { entry_id: 'm1', from_table: 5, from_seat: 1, to_table: 3, to_seat: 9 },
        { entry_id: 'm2', from_table: 5, from_seat: 2, to_table: 4, to_seat: 9 },
      ],
      receipts: [],
    });

    const elimRes = await call(eliminateHandler, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: floorHeaders,
      body: { entry_id: ENTRY_SEATED },
    });
    expect(elimRes.statusCode).toBe(200);

    // Fresh metadata from claim.entry was preserved (not wiped by stale pre-RPC entry.metadata!)
    const bustedRow = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_SEATED);
    expect(bustedRow.metadata.concurrent_verified_at).toBe('2026-12-13T08:00:00.000Z');
    expect(bustedRow.metadata.concurrent_note).toBe('must-not-be-clobbered');
    expect(bustedRow.metadata.chips_at_bust).toBe(20000);

    const payloads = getBroadcastPayloads();
    // 1. Eliminated player's table (Table 3)
    expect(payloads).toContainEqual(
      expect.objectContaining({ table_number: 3, reason: 'player_eliminated' })
    );
    // 3. Auto-break touched tables: source Table 5 + destinations Table 3 & Table 4
    const autoBreakTables = payloads
      .filter((p) => p.reason === 'auto_table_break')
      .map((p) => p.table_number)
      .sort((a, b) => a - b);
    expect(autoBreakTables).toEqual([3, 4, 5]);
  });
});
