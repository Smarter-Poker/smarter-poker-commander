/**
 * Wave 4 Lane 1 Unit & Security Regression Suite:
 * Tournament Verification Batch, Cross-Table Moves, Runner Requests,
 * Bounty/Move-Race Eliminations, Free-Roll Walk-Up Opt-In, and Staff-Only Audit Drawer.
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
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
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
vi.mock('../../src/lib/commander/tournamentAutoBreak', () => ({
  checkAndExecuteAutoBreak: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const dc = await import('../../src/lib/commander/deviceCredential');
const { signStaffSession } = await import('../../src/lib/commander/auth');
const { extractEntryVerificationFields } = await import('../../src/lib/commander/tableTabletAuth');

const { default: verifyBatch } = await import(
  '../../pages/api/tournaments/[id]/tables/[tableNumber]/verify-batch.js'
);
const { default: verifyEntry } = await import(
  '../../pages/api/tournaments/[id]/entries/[entryId]/verify.js'
);
const { default: movePlayer } = await import('../../pages/api/tournaments/[id]/move-player.js');
const { default: runnerRequest } = await import(
  '../../pages/api/tournaments/[id]/entries/[entryId]/runner-request.js'
);
const { default: eliminatePlayer } = await import('../../pages/api/tournaments/[id]/eliminate.js');
const { default: restorePlayer } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/restore.js');
const { collectedPrizePool, collectedBountyPool, bountyAwardFor } = await import('../../pages/api/tournaments/[id]/payout.js');
const { default: playerScanIn } = await import('../../pages/api/dealer/player-scan-in.js');
const { default: auditDrawer } = await import('../../pages/api/tables/[id]/audit-drawer.js');

const VENUE_A = 101;
const VENUE_B = 202;

const TOURN_UUID = '11111111-1111-4111-8111-111111111101';
const FREEROLL_UUID = '11111111-1111-4111-8111-111111111102';
const CLOSED_TOURN_UUID = '11111111-1111-4111-8111-111111111103';

const TABLE_3_UUID = '66666666-6666-4666-8666-666666666603';
const TABLE_4_UUID = '66666666-6666-4666-8666-666666666604';
const TABLE_7_UUID = '66666666-6666-4666-8666-666666666607';
const TABLE_8_UUID = '66666666-6666-4666-8666-666666666608';

const ENTRY_ALICE = '22222222-2222-4222-8222-222222222201';
const ENTRY_BOB = '22222222-2222-4222-8222-222222222202';
const ENTRY_CAROL = '22222222-2222-4222-8222-222222222203';
const ENTRY_DAVE = '22222222-2222-4222-8222-222222222204';
const ENTRY_EVE = '22222222-2222-4222-8222-222222222205';
const ENTRY_ELIM = '22222222-2222-4222-8222-222222222206';
const ENTRY_UNSEATED = '22222222-2222-4222-8222-222222222207';

const MEMBER_WALKUP = '33333333-3333-4333-8333-333333333301';
const MEMBER_BUSTED = '33333333-3333-4333-8333-333333333302';
const MEMBER_EXCLUDED = '33333333-3333-4333-8333-333333333303';
const USER_EXCLUDED = '44444444-4444-4444-8444-444444444403';

const DEALER_A = staffRow('staff-dealer-a', VENUE_A, 'dealer', { display_name: 'Dealer Dana' });
const FLOOR_A = staffRow('staff-floor-a', VENUE_A, 'floor', { display_name: 'Floor Frankie' });
const MANAGER_A = staffRow('staff-mgr-a', VENUE_A, 'manager', { display_name: 'Manager Morgan' });
const MANAGER_B = staffRow('staff-mgr-b', VENUE_B, 'manager', { display_name: 'Venue B Mgr' });

const mintTablet = (venueId, tableNumber, version = 1) =>
  dc.signDeviceCredential({
    kind: 'tablet',
    venue_id: venueId,
    table_number: tableNumber,
    version,
  });

function seedWave4Room(overrides = {}) {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Poker Club', is_active: true, timezone: 'America/Chicago' },
      { id: VENUE_B, name: 'Dallas Poker Club', is_active: true, timezone: 'America/Chicago' },
    ],
    commander_staff: [DEALER_A, FLOOR_A, MANAGER_A, MANAGER_B],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        venue_type: 'texas',
        desk_customization: {
          tc_config: { device_credential_version: 1 },
          tablet_ops: { allow_freeroll_tablet_walkup_reg: false },
        },
      },
      {
        venue_id: VENUE_B,
        venue_type: 'texas',
        desk_customization: { tc_config: { device_credential_version: 1 } },
      },
    ],
    commander_tables: [
      {
        id: TABLE_3_UUID,
        venue_id: VENUE_A,
        table_number: 3,
        table_name: 'Table 3',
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
        table_name: 'Table 4',
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: TOURN_UUID,
      },
      {
        id: TABLE_7_UUID,
        venue_id: VENUE_A,
        table_number: 7,
        table_name: 'Table 7 Freeroll',
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: FREEROLL_UUID,
      },
      {
        id: TABLE_8_UUID,
        venue_id: VENUE_A,
        table_number: 8,
        table_name: 'Table 8 Cash',
        max_seats: 9,
        status: 'in_use',
        mode: 'cash',
        table_purpose: 'cash_game',
        tournament_id: null,
      },
    ],
    commander_tournaments: [
      {
        id: TOURN_UUID,
        venue_id: VENUE_A,
        name: 'Saturday Bounty Deepstack',
        status: 'running',
        tournament_type: 'bounty',
        buyin_amount: 150,
        buyin_fee: 30,
        bounty_amount: 50,
        starting_chips: 25000,
        allows_rebuys: true,
        rebuy_amount: 100,
        rebuy_chips: 20000,
        allows_addon: true,
        addon_amount: 100,
        addon_chips: 30000,
        max_entries: 50,
        late_reg_open: true,
        late_registration_levels: 8,
        current_level: 1,
        blind_structure: [
          { small_blind: 100, big_blind: 200, duration: 20 },
          { small_blind: 200, big_blind: 400, duration: 20 },
        ],
        settings: {},
      },
      {
        id: FREEROLL_UUID,
        venue_id: VENUE_A,
        name: 'Sunday Member Freeroll',
        status: 'registration',
        tournament_type: 'freezeout',
        buyin_amount: 0,
        buyin_fee: 0,
        bounty_amount: 0,
        starting_chips: 15000,
        allows_rebuys: false,
        allows_addon: false,
        max_entries: 10,
        late_reg_open: true,
        late_registration_levels: 4,
        current_level: 0,
        blind_structure: [{ small_blind: 50, big_blind: 100, duration: 15 }],
        settings: {},
      },
      {
        id: CLOSED_TOURN_UUID,
        venue_id: VENUE_A,
        name: 'Completed Event',
        status: 'completed',
        tournament_type: 'freezeout',
        buyin_amount: 100,
        buyin_fee: 20,
        starting_chips: 20000,
        allows_rebuys: true,
        allows_addon: true,
        settings: {},
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_ALICE,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Alice Ace',
        table_number: 3,
        seat_number: 2,
        current_chips: 0,
        status: 'seated',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {
          absent_marked_at: nowIso,
          absent_marked_by: 'Table 3 Tablet',
          blinded_off: true,
          incoming_move: {
            from_table: 4,
            from_seat: 1,
            to_table: 3,
            to_seat: 2,
            moved_at: nowIso,
            moved_by: 'Floor Frankie',
            verified_at: null,
          },
        },
      },
      {
        id: ENTRY_BOB,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Bob Blinds',
        table_number: 3,
        seat_number: 5,
        current_chips: 25000,
        status: 'registered',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {},
      },
      {
        id: ENTRY_CAROL,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Carol Cutoff',
        table_number: 3,
        seat_number: 7,
        current_chips: 32000,
        status: 'active',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 1,
        bounty_value: 50,
        bounty_winnings: 50,
        metadata: { verified_at: nowIso, verified_by: 'Dealer Dana' },
      },
      {
        id: ENTRY_DAVE,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Dave Dealer',
        table_number: 4,
        seat_number: 3,
        current_chips: 28000,
        status: 'active',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: { verified_at: nowIso, verified_by: 'Floor Frankie' },
      },
      {
        id: ENTRY_EVE,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Eve Early',
        table_number: 3,
        seat_number: 9,
        current_chips: 25000,
        status: 'seated',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {},
      },
      {
        id: ENTRY_ELIM,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Eliminated Ed',
        table_number: null,
        seat_number: null,
        current_chips: 0,
        status: 'eliminated',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 0,
        bounty_winnings: 0,
        metadata: {},
      },
      {
        id: ENTRY_UNSEATED,
        tournament_id: TOURN_UUID,
        player_id: null,
        player_name: 'Unseated Uma',
        table_number: null,
        seat_number: null,
        current_chips: 0,
        status: 'registered',
        rebuy_count: 0,
        addon_taken: false,
        bounties_collected: 0,
        bounty_value: 50,
        bounty_winnings: 0,
        metadata: {},
      },
    ],
    commander_members: [
      {
        id: MEMBER_WALKUP,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Walkup',
        last_name: 'Wendy',
        qr_code: 'CMD-101-WENDY',
        member_number: 'M-2001',
        phone: '5125550101',
        membership_status: 'active',
        membership_tier: 'standard',
      },
      {
        id: MEMBER_BUSTED,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Busted',
        last_name: 'Ben',
        qr_code: 'CMD-101-BEN',
        member_number: 'M-2002',
        phone: '5125550102',
        membership_status: 'active',
        membership_tier: 'standard',
      },
      {
        id: MEMBER_EXCLUDED,
        venue_id: VENUE_A,
        user_id: USER_EXCLUDED,
        first_name: 'Excluded',
        last_name: 'Eli',
        qr_code: 'CMD-101-ELI',
        member_number: 'M-2003',
        phone: '5125550103',
        membership_status: 'active',
        membership_tier: 'standard',
      },
    ],
    commander_self_exclusions: [
      {
        id: 'excl-1',
        venue_id: VENUE_A,
        player_id: USER_EXCLUDED,
        exclusion_type: 'permanent',
        lifted_at: null,
        expires_at: null,
      },
    ],
    commander_spending_limits: [],
    commander_service_requests: [],
    commander_audit_logs: [],
    commander_floor_calls: [],
    commander_dealer_rotations: [],
    social_stories: [],
    profiles: [],
    ...overrides,
  });

  // Support PostgREST JSONB arrow filters (`details->>key`, etc.) and `.not()`
  // accurately in the in-memory harness, and record query filters for assertions.
  db.recordedFilters = [];
  const origFrom = db.client.from;
  db.client.from = (table) => {
    const b = origFrom(table);
    const jsonFilters = [];
    const eqFilters = [];
    let capturedLimit = null;
    const origEq = b.eq.bind(b);
    const origLimit = b.limit.bind(b);
    b.eq = (col, val) => {
      eqFilters.push([col, val]);
      if (typeof col === 'string' && col.includes('->>') && !col.startsWith('metadata->>') && !col.startsWith('config->>')) {
        const [jsonCol, jsonKey] = col.split('->>');
        jsonFilters.push([jsonCol, jsonKey, val]);
        return b;
      }
      return origEq(col, val);
    };
    b.limit = (n) => {
      capturedLimit = n;
      return b;
    };
    const applyJsonFilters = (res) => {
      if (!res || res.error || !Array.isArray(res.data)) return res;
      let out = res.data;
      if (jsonFilters.length > 0) {
        out = out.filter((row) =>
          jsonFilters.every(([jc, jk, v]) => {
            const obj = row?.[jc];
            const cell = obj && typeof obj === 'object' ? obj[jk] : undefined;
            return cell !== null && cell !== undefined && String(cell) === String(v);
          })
        );
      }
      if (capturedLimit !== null) out = out.slice(0, capturedLimit);
      return { ...res, data: out };
    };
    const origThen = b.then.bind(b);
    b.then = (ok, bad) => {
      db.recordedFilters.push({ table, eqFilters: [...eqFilters] });
      if (jsonFilters.length === 0 && capturedLimit !== null) {
        origLimit(capturedLimit);
      }
      return origThen((res) => (ok ? ok(applyJsonFilters(res)) : applyJsonFilters(res)), bad);
    };
    const origMaybeSingle = b.maybeSingle.bind(b);
    b.maybeSingle = () => {
      db.recordedFilters.push({ table, eqFilters: [...eqFilters] });
      if (jsonFilters.length === 0) {
        if (capturedLimit !== null) origLimit(capturedLimit);
        return origMaybeSingle();
      }
      return new Promise((resolve, reject) => {
        origThen((res) => {
          const filtered = applyJsonFilters(res);
          if (filtered.error) return resolve(filtered);
          const list = filtered.data || [];
          if (list.length > 1) return resolve({ data: null, error: { code: 'PGRST116', message: 'multiple rows' } });
          resolve({ data: list[0] || null, error: null });
        }, reject);
      });
    };
    if (!b.not) {
      b.not = (col, op, val) => {
        if (op === 'is' && val === null) b.neq(col, 'null');
        return b;
      };
    }
    return b;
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
  vi.stubGlobal('fetch', broadcastFetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('1. POST /api/tournaments/[id]/tables/[tableNumber]/verify-batch', () => {
  it('batch-verifies seated players (clearing absent & incoming_move), marks absent/blinded_off, skips wrong-table/eliminated/active-absent, audits once, and is idempotent on replay', async () => {
    const db = seedWave4Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    const res = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: {
        'x-device-credential': tokT3,
        'x-idempotency-key': 'batch-t3-round-1',
      },
      body: {
        verify_entry_ids: [ENTRY_ALICE, ENTRY_CAROL, ENTRY_DAVE, ENTRY_ELIM],
        absent_entry_ids: [ENTRY_BOB, ENTRY_CAROL, ENTRY_EVE],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.table_number).toBe(3);
    // Alice (newly verified) + Carol (already active idempotent)
    expect(res.body.data.verified_count).toBe(2);
    expect(res.body.data.verified.map((v) => v.entry_id)).toEqual([ENTRY_ALICE, ENTRY_CAROL]);
    // Bob + Eve marked absent/blinded_off (Carol excluded from absent because also in verify_entry_ids)
    expect(res.body.data.absent_count).toBe(2);
    expect(res.body.data.absent.map((a) => a.entry_id)).toEqual([ENTRY_BOB, ENTRY_EVE]);
    // Dave (Table 4), Elim (eliminated), Carol (conflict_with_verify) skipped cleanly
    expect(res.body.data.skipped.map((s) => s.entry_id)).toEqual(
      expect.arrayContaining([ENTRY_DAVE, ENTRY_ELIM, ENTRY_CAROL])
    );

    // Alice transitioned to active, backfilled starting_chips, cleared absent flags, stamped incoming_move.verified_at
    const aliceRow = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE);
    expect(aliceRow.status).toBe('active');
    expect(aliceRow.current_chips).toBe(25000);
    expect(aliceRow.metadata.verified_method).toBe('dealer_batch');
    expect(aliceRow.metadata.absent_marked_at).toBeUndefined();
    expect(aliceRow.metadata.absent_marked_by).toBeUndefined();
    expect(aliceRow.metadata.blinded_off).toBeUndefined();
    expect(aliceRow.metadata.incoming_move.verified_at).toBeTruthy();

    // Bob kept at status 'seated' and stamped blinded_off + absent_marked_at
    const bobRow = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_BOB);
    expect(bobRow.status).toBe('seated');
    expect(bobRow.metadata.blinded_off).toBe(true);
    expect(bobRow.metadata.absent_marked_at).toBeTruthy();
    expect(bobRow.metadata.absent_marked_by).toBe('Table 3 Tablet');

    // ONE summary audit log & ONE broadcast
    const batchAudits = db.tables.commander_audit_logs.filter(
      (l) => l.action === 'tournament_table_batch_verify'
    );
    expect(batchAudits).toHaveLength(1);
    expect(batchAudits[0].actor_type).toBe('api');
    expect(batchAudits[0].metadata).toMatchObject({
      table_number: 3,
      verified_ids: [ENTRY_ALICE],
      absent_ids: [ENTRY_BOB, ENTRY_EVE],
      idempotency_key: 'batch-t3-round-1',
    });
    expect(broadcastFetchSpy).toHaveBeenCalledTimes(1);

    // Idempotent replay: zero additional audit rows, zero additional broadcasts!
    const replay = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: {
        'x-device-credential': tokT3,
        'x-idempotency-key': 'batch-t3-round-1',
      },
      body: {
        verify_entry_ids: [ENTRY_ALICE, ENTRY_CAROL],
        absent_entry_ids: [ENTRY_BOB, ENTRY_EVE],
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data.verified_count).toBe(2);
    expect(replay.body.data.absent_count).toBe(2);
    expect(
      db.tables.commander_audit_logs.filter((l) => l.action === 'tournament_table_batch_verify')
    ).toHaveLength(1);
    expect(broadcastFetchSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses wrong table device (403), table not in tournament (403), closed tournament (409), empty body (400), and >20 IDs (400)', async () => {
    seedWave4Room();
    const tokT4 = mintTablet(VENUE_A, 4, 1);
    const staffHdr = await staffHeader(FLOOR_A);

    // Wrong table device
    const wrongDev = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: { 'x-device-credential': tokT4 },
      body: { verify_entry_ids: [ENTRY_ALICE] },
    });
    expect(wrongDev.statusCode).toBe(403);
    expect(wrongDev.body.error.code).toBe('TABLE_MISMATCH');

    // Table 8 is cash, NOT assigned to TOURN_UUID -> 403 TABLE_NOT_IN_TOURNAMENT
    const notInTourn = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '8' },
      headers: staffHdr,
      body: { verify_entry_ids: [ENTRY_ALICE] },
    });
    expect(notInTourn.statusCode).toBe(403);
    expect(notInTourn.body.error.code).toBe('TABLE_NOT_IN_TOURNAMENT');

    // Closed tournament -> 409 TOURNAMENT_CLOSED
    const closed = await call(verifyBatch, {
      method: 'POST',
      query: { id: CLOSED_TOURN_UUID, tableNumber: '3' },
      headers: staffHdr,
      body: { verify_entry_ids: [ENTRY_ALICE] },
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.body.error.code).toBe('TOURNAMENT_CLOSED');

    // Empty arrays -> 400
    const empty = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: staffHdr,
      body: { verify_entry_ids: [], absent_entry_ids: [] },
    });
    expect(empty.statusCode).toBe(400);

    // >20 IDs -> 400
    const tooMany = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: staffHdr,
      body: { verify_entry_ids: Array.from({ length: 21 }, () => ENTRY_ALICE) },
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it('verify-batch skips seat_number == null for paired devices and enforces atomic status guards on verify & absent UPDATEs', async () => {
    const db = seedWave4Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    // Entry on table 3 with seat_number == null -> skipped as seat_not_assigned for device callers
    const NO_SEAT_ENTRY = '22222222-2222-4222-8222-222222222291';
    db.tables.commander_tournament_entries.push({
      id: NO_SEAT_ENTRY,
      tournament_id: TOURN_UUID,
      player_id: null,
      player_name: 'NoSeat Ned',
      table_number: 3,
      seat_number: null,
      current_chips: 25000,
      status: 'seated',
      metadata: {},
    });

    const devRes = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: { 'x-device-credential': tokT3 },
      body: { verify_entry_ids: [NO_SEAT_ENTRY], absent_entry_ids: [] },
    });
    expect(devRes.statusCode).toBe(200);
    expect(devRes.body.data.verified_count).toBe(0);
    expect(devRes.body.data.skipped).toContainEqual({
      entry_id: NO_SEAT_ENTRY,
      reason: 'seat_not_assigned',
    });

    // Simulate concurrent elimination racing between initial SELECT and UPDATE on both verify & absent
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_tournament_entries') {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          // Concurrently eliminate Alice & Bob right before UPDATE executes
          for (const id of [ENTRY_ALICE, ENTRY_BOB]) {
            const row = db.tables.commander_tournament_entries.find((e) => e.id === id);
            if (row) row.status = 'eliminated';
          }
          return origUpdate(payload);
        };
      }
      return b;
    };

    const raceRes = await call(verifyBatch, {
      method: 'POST',
      query: { id: TOURN_UUID, tableNumber: '3' },
      headers: { 'x-device-credential': tokT3 },
      body: { verify_entry_ids: [ENTRY_ALICE], absent_entry_ids: [ENTRY_BOB] },
    });
    expect(raceRes.statusCode).toBe(200);
    expect(raceRes.body.data.verified_count).toBe(0);
    expect(raceRes.body.data.absent_count).toBe(0);
    expect(raceRes.body.data.skipped).toEqual(
      expect.arrayContaining([
        { entry_id: ENTRY_ALICE, reason: 'seat_changed' },
        { entry_id: ENTRY_BOB, reason: 'seat_changed' },
      ])
    );
    // Neither eliminated player was resurrected
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE).status).toBe('eliminated');
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_BOB).status).toBe('eliminated');
  });
});

describe('2. Cross-table move-player (incoming_move & move_order) + verify clearing incoming_move/absent', () => {
  it('cross-table move stamps incoming_move, clears verified_at, sets seated, broadcasts BOTH tables, returns move_order, and destination verify completes arrival', async () => {
    const db = seedWave4Room();
    const staffHdr = await staffHeader(FLOOR_A);

    // Move Carol from Table 3 Seat 7 -> Table 4 Seat 6 (cross-table live move)
    const moveRes = await call(movePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: staffHdr,
      body: {
        entry_id: ENTRY_CAROL,
        to_table: 4,
        to_seat: 6,
        expected_seat: { table: 3, seat: 7 },
      },
    });
    expect(moveRes.statusCode).toBe(200);
    expect(moveRes.body.data.move_order).toMatchObject({
      entry_id: ENTRY_CAROL,
      player_name: 'Carol Cutoff',
      from_table: 3,
      from_seat: 7,
      to_table: 4,
      to_seat: 6,
    });
    expect(moveRes.body.data.move_order.moved_at).toBeTruthy();

    const movedCarol = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_CAROL);
    expect(movedCarol.status).toBe('seated');
    expect(movedCarol.metadata.verified_at).toBeUndefined();
    expect(movedCarol.metadata.incoming_move).toMatchObject({
      from_table: 3,
      from_seat: 7,
      to_table: 4,
      to_seat: 6,
      moved_by: 'Floor Frankie',
      verified_at: null,
    });
    expect(extractEntryVerificationFields(movedCarol).pending_verification).toBe(true);

    // Broadcast fired to BOTH destination Table 4 and source Table 3 with reason 'move_order'
    expect(broadcastFetchSpy).toHaveBeenCalledTimes(2);
    const broadcastedTables = broadcastFetchSpy.mock.calls.map(
      ([, init]) => JSON.parse(init.body).messages[0].payload
    );
    expect(broadcastedTables.map((p) => p.table_number).sort()).toEqual([3, 4]);
    expect(broadcastedTables.every((p) => p.reason === 'move_order')).toBe(true);

    // Destination Table 4 tablet taps Verify -> stamps incoming_move.verified_at & restores active
    const tokT4 = mintTablet(VENUE_A, 4, 1);
    const verRes = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT4, 'x-idempotency-key': 'ver-carol-1' },
      body: {},
    });
    expect(verRes.statusCode).toBe(200);
    expect(verRes.body.already_verified).toBe(false);
    const verifiedCarol = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_CAROL);
    expect(verifiedCarol.status).toBe('active');
    expect(verifiedCarol.metadata.verified_at).toBeTruthy();
    expect(verifiedCarol.metadata.incoming_move.verified_at).toBeTruthy();

    // Replay with x-idempotency-key -> already_verified: true
    const replayVer = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT4, 'x-idempotency-key': 'ver-carol-1' },
      body: {},
    });
    expect(replayVer.statusCode).toBe(200);
    expect(replayVer.body.already_verified).toBe(true);
  });

  it('verify clears absent flags AND stamps incoming_move.verified_at even if entry is already active with unverified incoming_move', async () => {
    const db = seedWave4Room();
    const staffHdr = await staffHeader(DEALER_A);

    // Edge case: Alice somehow active with unverified incoming_move and absent flags
    const alice = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE);
    alice.status = 'active';
    alice.metadata.verified_at = new Date().toISOString();

    const res = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ALICE },
      headers: staffHdr,
      body: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.already_verified).toBe(false);
    expect(alice.metadata.absent_marked_at).toBeUndefined();
    expect(alice.metadata.absent_marked_by).toBeUndefined();
    expect(alice.metadata.blinded_off).toBeUndefined();
    expect(alice.metadata.incoming_move.verified_at).toBeTruthy();
  });

  it('move-player supports staff auto_verify: true keeping status active and stamping incoming_move.verified_at', async () => {
    const db = seedWave4Room();
    const res = await call(movePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: { entry_id: ENTRY_CAROL, to_table: 4, to_seat: 8, auto_verify: true },
    });
    expect(res.statusCode).toBe(200);
    const carol = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_CAROL);
    expect(carol.status).toBe('active');
    expect(carol.metadata.verified_at).toBeTruthy();
    expect(carol.metadata.incoming_move.verified_at).toBeTruthy();
  });

  it('verify.js returns 409 ENTRY_STATUS_CHANGED instead of resurrecting an entry eliminated concurrently', async () => {
    const db = seedWave4Room();
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_tournament_entries') {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          const row = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE);
          if (row) row.status = 'eliminated';
          return origUpdate(payload);
        };
      }
      return b;
    };

    const res = await call(verifyEntry, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ALICE },
      headers: { 'x-device-credential': mintTablet(VENUE_A, 3, 1) },
      body: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('ENTRY_STATUS_CHANGED');
    expect(db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE).status).toBe('eliminated');
  });
});

describe('3. POST /api/tournaments/[id]/entries/[entryId]/runner-request', () => {
  it('creates high-priority rebuy/addon runner tickets, deduplicates open requests, rejects disabled rebuys (400), and enforces table lock', async () => {
    const db = seedWave4Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tokT4 = mintTablet(VENUE_A, 4, 1);

    // 1. Table 3 device dispatches rebuy_runner for Carol -> 201
    const first = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner', notes: 'Needs $100 rebuy chips at seat 7' },
    });
    expect(first.statusCode).toBe(201);
    expect(first.body.success).toBe(true);
    expect(first.body.data.deduplicated).toBe(false);
    expect(first.body.data.request.request_type).toBe('chips');
    expect(first.body.data.request.priority).toBe(2);
    expect(first.body.data.request.runner_type).toBe('rebuy_runner');
    expect(first.body.data.request.details).toMatchObject({
      runner_type: 'rebuy_runner',
      tournament_id: TOURN_UUID,
      entry_id: ENTRY_CAROL,
      table_number: 3,
      seat_number: 7,
      amount: 100,
      chips: 20000,
    });
    expect(db.tables.commander_service_requests).toHaveLength(1);
    expect(broadcastFetchSpy).toHaveBeenCalledTimes(1);

    // 2. Duplicate rebuy_runner while pending -> 200 deduplicated: true, NO second row
    const dup = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(dup.statusCode).toBe(200);
    expect(dup.body.data.deduplicated).toBe(true);
    expect(dup.body.data.request.id).toBe(first.body.data.request.id);
    expect(db.tables.commander_service_requests).toHaveLength(1);

    // 3. Add-on runner for same entry creates separate ticket -> 201
    const addonRes = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'addon_runner' },
    });
    expect(addonRes.statusCode).toBe(201);
    expect(addonRes.body.data.request.details.runner_type).toBe('addon_runner');
    expect(addonRes.body.data.request.details.chips).toBe(30000);
    expect(db.tables.commander_service_requests).toHaveLength(2);

    // 4. Wrong-table device -> 403 TABLE_MISMATCH
    const wrongTbl = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT4 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(wrongTbl.statusCode).toBe(403);
    expect(wrongTbl.body.error.code).toBe('TABLE_MISMATCH');

    // 5. Disabled rebuys/addons on freeroll -> 400 NOT_ALLOWED
    const disabled = await call(runnerRequest, {
      method: 'POST',
      query: { id: FREEROLL_UUID, entryId: ENTRY_CAROL },
      headers: await staffHeader(FLOOR_A),
      body: { request_type: 'rebuy_runner' },
    });
    expect(disabled.statusCode).toBe(400);
    expect(disabled.body.error.code).toBe('NOT_ALLOWED');

    // 6. Invalid request_type -> 400 VALIDATION_ERROR
    const badType = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: await staffHeader(FLOOR_A),
      body: { request_type: 'drink' },
    });
    expect(badType.statusCode).toBe(400);

    // 7. Closed tournament -> 409 TOURNAMENT_CLOSED
    const closed = await call(runnerRequest, {
      method: 'POST',
      query: { id: CLOSED_TOURN_UUID, entryId: ENTRY_CAROL },
      headers: await staffHeader(FLOOR_A),
      body: { request_type: 'rebuy_runner' },
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.body.error.code).toBe('TOURNAMENT_CLOSED');

    // 8. Device cannot request runner for unseated entry -> 409 SEAT_NOT_ASSIGNED
    const unseatedDev = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_UNSEATED },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(unseatedDev.statusCode).toBe(409);
    expect(unseatedDev.body.error.code).toBe('SEAT_NOT_ASSIGNED');

    // 9. Eliminated entry is rejected for BOTH rebuy_runner (400 ENTRY_NOT_ELIGIBLE) and addon_runner (409)
    const bustedRebuy = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ELIM },
      headers: await staffHeader(FLOOR_A),
      body: { request_type: 'rebuy_runner' },
    });
    expect(bustedRebuy.statusCode).toBe(400);
    expect(bustedRebuy.body.error.code).toBe('ENTRY_NOT_ELIGIBLE');
    const bustedAddon = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_ELIM },
      headers: await staffHeader(FLOOR_A),
      body: { request_type: 'addon_runner' },
    });
    expect(bustedAddon.statusCode).toBe(409);
  });

  it('enforces max_rebuys, rebuy_end_level, addon_taken, filtered SQL dedupe across >100 venue tickets, X-Idempotency-Key, and post-insert race cleanup', async () => {
    const db = seedWave4Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const tourn = db.tables.commander_tournaments.find((t) => t.id === TOURN_UUID);
    const carol = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_CAROL);

    // 1. max_rebuys reached -> 400 MAX_REBUYS_REACHED
    tourn.max_rebuys = 2;
    carol.rebuy_count = 2;
    const maxRebuyRes = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(maxRebuyRes.statusCode).toBe(400);
    expect(maxRebuyRes.body.error.code).toBe('MAX_REBUYS_REACHED');

    // 2. rebuy_end_level exceeded ((current_level + 1) > rebuy_end_level) -> 400 REBUY_PERIOD_ENDED
    carol.rebuy_count = 0;
    tourn.current_level = 4; // level 5
    tourn.rebuy_end_level = 4;
    const endedRes = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'rebuy_runner' },
    });
    expect(endedRes.statusCode).toBe(400);
    expect(endedRes.body.error.code).toBe('REBUY_PERIOD_ENDED');

    // 3. addon_taken === true -> 400 ADDON_ALREADY_TAKEN
    carol.addon_taken = true;
    const addonTakenRes = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3 },
      body: { request_type: 'addon_runner' },
    });
    expect(addonTakenRes.statusCode).toBe(400);
    expect(addonTakenRes.body.error.code).toBe('ADDON_ALREADY_TAKEN');

    // 4. Filtered SQL dedupe finds existing ticket even with 120 unrelated open venue tickets ahead of it
    tourn.current_level = 1;
    tourn.rebuy_end_level = 6;
    const olderTicket = {
      id: 100,
      venue_id: VENUE_A,
      request_type: 'chips',
      status: 'pending',
      created_at: '2026-12-13T04:00:00.000Z',
      details: {
        runner_type: 'rebuy_runner',
        tournament_id: TOURN_UUID,
        entry_id: ENTRY_CAROL,
        idempotency_key: 'idem-carol-orig',
      },
    };
    db.tables.commander_service_requests.push(olderTicket);
    for (let i = 0; i < 120; i++) {
      db.tables.commander_service_requests.push({
        id: 200 + i,
        venue_id: VENUE_A,
        request_type: 'drink',
        status: 'pending',
        created_at: `2026-12-13T04:10:${String(i % 60).padStart(2, '0')}.000Z`,
        details: { entry_id: 'other-entry', tournament_id: 'other-tourn' },
      });
    }
    db.recordedFilters.length = 0;
    const dedupOver100 = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3, 'x-idempotency-key': 'idem-carol-retry' },
      body: { request_type: 'rebuy_runner' },
    });
    expect(dedupOver100.statusCode).toBe(200);
    expect(dedupOver100.body.data.deduplicated).toBe(true);
    expect(dedupOver100.body.data.request.id).toBe(100);
    const srQueries = db.recordedFilters.filter((q) => q.table === 'commander_service_requests');
    expect(srQueries.length).toBeGreaterThanOrEqual(1);
    expect(srQueries[0].eqFilters).toEqual(
      expect.arrayContaining([
        ['request_type', 'chips'],
        ['details->>entry_id', ENTRY_CAROL],
        ['details->>tournament_id', TOURN_UUID],
      ])
    );

    // 5. Post-insert concurrent double-tap reconciliation deletes newer duplicate and returns oldest winner
    db.tables.commander_service_requests.length = 0;
    const origFrom = db.client.from;
    let injectedRace = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_service_requests') {
        const origInsert = b.insert.bind(b);
        b.insert = (payload) => {
          if (!injectedRace) {
            injectedRace = true;
            // Concurrent request wins the DB with an earlier created_at & smaller id right before our insert
            db.tables.commander_service_requests.push({
              id: 50,
              venue_id: VENUE_A,
              request_type: 'chips',
              status: 'pending',
              created_at: '2026-12-13T03:59:59.000Z',
              details: {
                runner_type: 'rebuy_runner',
                tournament_id: TOURN_UUID,
                entry_id: ENTRY_CAROL,
                idempotency_key: 'race-winner-key',
              },
            });
          }
          return origInsert({ created_at: '2026-12-13T04:00:05.000Z', ...payload });
        };
      }
      return b;
    };

    const raceRes = await call(runnerRequest, {
      method: 'POST',
      query: { id: TOURN_UUID, entryId: ENTRY_CAROL },
      headers: { 'x-device-credential': tokT3, 'x-idempotency-key': 'race-loser-key' },
      body: { request_type: 'rebuy_runner' },
    });
    expect(raceRes.statusCode).toBe(200);
    expect(raceRes.body.data.deduplicated).toBe(true);
    expect(raceRes.body.data.request.id).toBe(50);
    // Duplicate row was cleaned up so only ONE open ticket remains
    expect(db.tables.commander_service_requests).toHaveLength(1);
    expect(db.tables.commander_service_requests[0].id).toBe(50);
  });
});

describe('4. POST /api/tournaments/[id]/eliminate (Bounty Tracking + Move-vs-Bust Race Guard)', () => {
  it('separates Mystery Bounty funds from the ladder and never awards a flat prize', () => {
    const event = { tournament_type: 'mystery_bounty', buyin_amount: 350, bounty_amount: 100 };
    const counts = { entries: 100 };
    expect(collectedPrizePool(event, counts)).toBe(25000);
    expect(collectedBountyPool(event, counts)).toBe(10000);
    expect(bountyAwardFor(event, 100)).toBeNull();
    expect(collectedPrizePool({ ...event, settings: { bounty: { on_top: true } } }, counts)).toBe(35000);
  });

  it('routes a dealer mystery knockout to the atomic claim once and defers credit until the chest pick', async () => {
    const db = seedWave4Room();
    db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    db.rpcHandlers.commander_claim_mystery_finish = db.rpcHandlers.commander_claim_finish_position;
    const headers = await staffHeader(DEALER_A);
    const submit = () => call(eliminatePlayer, {
      method: 'POST', query: { id: TOURN_UUID }, headers,
      body: { entry_id: ENTRY_ALICE, expected_seat: { table: 3, seat: 2 },
        eliminated_by_entry_id: ENTRY_CAROL, eliminated_by_seat: 7 },
    });
    const result = await submit();
    expect(result.statusCode).toBe(200);
    expect(result.body.data.bountiesAwarded).toBe(0);
    expect((await submit()).body.error.code).toBe('ALREADY_ELIMINATED');
    expect(db.rpcCalls.filter(c => c.fn.startsWith('commander_claim_'))).toEqual([{
      fn: 'commander_claim_mystery_finish',
      args: { p_tournament_id: TOURN_UUID, p_entry_id: ENTRY_ALICE, p_eliminated_by: ENTRY_CAROL,
        p_table_number: 3, p_seat_number: 2, p_winner_seat: 7 },
    }]);
    expect(db.tables.commander_tournament_entries.find(e => e.id === ENTRY_CAROL))
      .toMatchObject({ bounties_collected: 1, bounty_winnings: 50 });
  });

  it('refuses a mystery winner from another table even when supplied by entry ID alone', async () => {
    const db = seedWave4Room();
    db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    const result = await call(eliminatePlayer, {
      method: 'POST', query: { id: TOURN_UUID }, headers: await staffHeader(DEALER_A),
      body: { entry_id: ENTRY_ALICE, eliminated_by_entry_id: ENTRY_DAVE },
    });
    expect(result.statusCode).toBe(409);
    expect(result.body.error.code).toBe('MYSTERY_WINNER_INVALID');
    expect(db.rpcCalls.some(c => c.fn.startsWith('commander_claim_'))).toBe(false);
  });

  it.each(['MYSTERY_WINNER_REQUIRED', 'MYSTERY_SEAT_CHANGED', 'MYSTERY_WINNER_INVALID', 'MYSTERY_POOL_EMPTY'])(
    'surfaces atomic refusal %s and never retries as a regular elimination', async code => {
      const db = seedWave4Room();
      db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
      db.rpcHandlers.commander_claim_mystery_finish = () => ({ data: null, error: { code: 'P0001', message: code } });
      const result = await call(eliminatePlayer, {
        method: 'POST', query: { id: TOURN_UUID }, headers: await staffHeader(DEALER_A),
        body: { entry_id: ENTRY_ALICE },
      });
      expect(result.statusCode).toBe(409);
      expect(result.body.error.code).toBe(code);
      expect(db.tables.commander_tournament_entries[0].status).toBe('seated');
      expect(db.rpcCalls.some(c => c.fn === 'commander_claim_finish_position')).toBe(false);
    }
  );

  it('reports a settled chest refusal even on a director force restore', async () => {
    const db = seedWave4Room();
    db.tables.commander_tournaments[0].tournament_type = 'mystery_bounty';
    const row = db.tables.commander_tournament_entries.find(e => e.id === ENTRY_ELIM);
    row.payout_amount = 0;
    const from = db.client.from;
    db.client.from = table => {
      const builder = from(table);
      if (table === 'commander_tournament_entries') {
        builder.update = () => {
          builder.maybeSingle = async () => ({ error: { code: 'P0001', message: 'MYSTERY_PRIZE_SETTLED' } });
          return builder;
        };
      }
      return builder;
    };
    const result = await call(restorePlayer, {
      method: 'POST', query: { id: TOURN_UUID, entryId: ENTRY_ELIM }, headers: await staffHeader(FLOOR_A),
      body: { force: true },
    });
    expect(result.statusCode).toBe(409);
    expect(result.body.error.code).toBe('MYSTERY_PRIZE_SETTLED');
    expect(row.status).toBe('eliminated');
  });

  it('blocks Move-vs-Bust race with 409 SEAT_CHANGED before claiming finish position', async () => {
    const db = seedWave4Room();
    const res = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: {
        entry_id: ENTRY_ALICE,
        expected_seat: { table: 4, seat: 9 }, // Alice is actually at Table 3, Seat 2
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('SEAT_CHANGED');
    expect(db.rpcCalls.some((c) => c.fn === 'commander_claim_finish_position')).toBe(false);
  });

  it('rejects invalid knockout sources (self, eliminated killer, empty seat) with 400 INVALID_KNOCKOUT_SOURCE', async () => {
    const db = seedWave4Room();
    const headers = await staffHeader(FLOOR_A);

    // Self-elimination
    const selfRes = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers,
      body: { entry_id: ENTRY_ALICE, eliminated_by_entry_id: ENTRY_ALICE },
    });
    expect(selfRes.statusCode).toBe(400);
    expect(selfRes.body.error.code).toBe('INVALID_KNOCKOUT_SOURCE');

    // Eliminated killer entry
    const deadKiller = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers,
      body: { entry_id: ENTRY_ALICE, eliminated_by_entry_id: ENTRY_ELIM },
    });
    expect(deadKiller.statusCode).toBe(400);
    expect(deadKiller.body.error.code).toBe('INVALID_KNOCKOUT_SOURCE');

    // Empty seat at same table
    const emptySeat = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers,
      body: { entry_id: ENTRY_ALICE, eliminated_by_seat: 1 },
    });
    expect(emptySeat.statusCode).toBe(400);
    expect(emptySeat.body.error.code).toBe('INVALID_KNOCKOUT_SOURCE');

    expect(db.rpcCalls.some((c) => c.fn === 'commander_claim_finish_position')).toBe(false);
  });

  it('resolves killer by eliminated_by_seat, increments bounties_collected + bounty_winnings once, stores metadata, audits, and broadcasts', async () => {
    const db = seedWave4Room();
    const res = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: {
        entry_id: ENTRY_ALICE,
        expected_seat: { table: 3, seat: 2 },
        eliminated_by_seat: 7, // Carol Cutoff at Table 3 Seat 7 (starts with 1 bounty, $50 winnings)
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.bountiesAwarded).toBe(1);
    expect(res.body.data.eliminated_by).toMatchObject({
      entry_id: ENTRY_CAROL,
      player_name: 'Carol Cutoff',
      seat_number: 7,
    });

    const busted = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE);
    expect(busted.status).toBe('eliminated');
    expect(busted.eliminated_by).toBe(ENTRY_CAROL);
    expect(busted.metadata.eliminated_by_entry_id).toBe(ENTRY_CAROL);
    expect(busted.metadata.eliminated_by_name).toBe('Carol Cutoff');

    const killer = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_CAROL);
    expect(killer.bounties_collected).toBe(2); // 1 -> 2 (no double increment!)
    expect(killer.bounty_winnings).toBe(100); // 50 + 50

    expect(
      db.tables.commander_audit_logs.some((l) => l.action === 'tournament_player_eliminated')
    ).toBe(true);
    expect(broadcastFetchSpy).toHaveBeenCalled();
  });

  it('tracks knockout count via eliminated_by_entry_id on non-bounty tournaments as well', async () => {
    const db = seedWave4Room();
    const tourn = db.tables.commander_tournaments.find((t) => t.id === TOURN_UUID);
    tourn.tournament_type = 'freezeout';
    tourn.bounty_amount = 0;

    const res = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: await staffHeader(FLOOR_A),
      body: {
        entry_id: ENTRY_ALICE,
        eliminated_by_entry_id: ENTRY_DAVE,
      },
    });
    expect(res.statusCode).toBe(200);
    const dave = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_DAVE);
    expect(dave.bounties_collected).toBe(1);
    const busted = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_ALICE);
    expect(busted.metadata.eliminated_by_entry_id).toBe(ENTRY_DAVE);
    expect(busted.metadata.eliminated_by_name).toBe('Dave Dealer');
  });

  it('rejects empty/malformed expected_seat (400 INVALID_EXPECTED_SEAT), never awards bounty_winnings on non-bounty events even if bounty_amount > 0, and retries CAS on concurrent knockout count changes', async () => {
    const db = seedWave4Room();
    const hdrs = await staffHeader(FLOOR_A);

    // 1. Empty / malformed expected_seat -> 400 INVALID_EXPECTED_SEAT before RPC
    for (const badExpected of [{}, [], 'table3', { table: 'abc' }, { table: null, seat: null }, { seat: 99 }]) {
      const badRes = await call(eliminatePlayer, {
        method: 'POST',
        query: { id: TOURN_UUID },
        headers: hdrs,
        body: { entry_id: ENTRY_ALICE, expected_seat: badExpected },
      });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.body.error.code).toBe('INVALID_EXPECTED_SEAT');
    }
    expect(db.rpcCalls.some((c) => c.fn === 'commander_claim_finish_position')).toBe(false);

    // 2. Non-bounty freezeout with stray bounty_amount > 0 MUST NOT award bounty_winnings,
    //    and concurrent knockout count bump during CAS triggers bounded retry cleanly!
    const tourn = db.tables.commander_tournaments.find((t) => t.id === TOURN_UUID);
    tourn.tournament_type = 'freezeout';
    tourn.bounty_amount = 75; // stray non-zero bounty_amount on a freezeout!

    const origFrom = db.client.from;
    let simulatedConcurrentKo = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_tournament_entries') {
        const origUpdate = b.update.bind(b);
        b.update = (payload) => {
          if (!simulatedConcurrentKo && payload && Object.keys(payload).length === 1 && payload.bounties_collected !== undefined) {
            simulatedConcurrentKo = true;
            // Concurrent bust bumps Dave's bounties_collected from 0 -> 1 right before first CAS write
            const daveRow = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_DAVE);
            if (daveRow) daveRow.bounties_collected = 1;
          }
          return origUpdate(payload);
        };
      }
      return b;
    };

    const res = await call(eliminatePlayer, {
      method: 'POST',
      query: { id: TOURN_UUID },
      headers: hdrs,
      body: {
        entry_id: ENTRY_ALICE,
        expected_seat: { table_number: 3, seat_number: 2 },
        eliminated_by_entry_id: ENTRY_DAVE,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.bounty).toBeUndefined();
    const dave = db.tables.commander_tournament_entries.find((e) => e.id === ENTRY_DAVE);
    // Concurrent KO (0->1) PLUS our retried CAS (1->2) = 2 knockouts, $0 bounty_winnings!
    expect(dave.bounties_collected).toBe(2);
    expect(dave.bounty_winnings).toBe(0);
  });
});

describe('5. POST /api/dealer/player-scan-in (Per-Venue Free-Roll Walk-Up Opt-In)', () => {
  it('ALWAYS refuses paired device walk-up registration on paid events even when freeroll opt-in is enabled', async () => {
    const db = seedWave4Room();
    db.tables.commander_venue_settings[0].desk_customization.tablet_ops.allow_freeroll_tablet_walkup_reg = true;

    const tokT3 = mintTablet(VENUE_A, 3, 1);
    const paidRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT3 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 3 },
    });
    expect(paidRes.statusCode).toBe(403);
    expect(paidRes.body.error.code).toBe('STAFF_REQUIRED_FOR_REGISTRATION');

    // Fee-only ($0 buyin + $10 fee) is STILL a paid event -> refused 403!
    const freeroll = db.tables.commander_tournaments.find((t) => t.id === FREEROLL_UUID);
    freeroll.buyin_fee = 10;
    const tokT7 = mintTablet(VENUE_A, 7, 1);
    const feeOnlyRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 7 },
    });
    expect(feeOnlyRes.statusCode).toBe(403);
    expect(feeOnlyRes.body.error.code).toBe('STAFF_REQUIRED_FOR_REGISTRATION');

    // Bounty-only ($0 buyin + $0 fee + $25 bounty) is STILL a paid event -> refused 403!
    freeroll.buyin_fee = 0;
    freeroll.bounty_amount = 25;
    const bountyOnlyRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 7 },
    });
    expect(bountyOnlyRes.statusCode).toBe(403);
    expect(bountyOnlyRes.body.error.code).toBe('STAFF_REQUIRED_FOR_REGISTRATION');
  });

  it('refuses $0 freeroll device walk-up when venue opted out (403) or settings fail (503), and allows when explicitly opted in while preserving reentry/capacity/self-exclusion guards', async () => {
    const db = seedWave4Room();
    const tokT7 = mintTablet(VENUE_A, 7, 1);

    // 1. Default opt-out -> 403 STAFF_REQUIRED_FOR_REGISTRATION
    const optOut = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 7 },
    });
    expect(optOut.statusCode).toBe(403);
    expect(optOut.body.error.code).toBe('STAFF_REQUIRED_FOR_REGISTRATION');

    // 2. Settings lookup DB error -> fail closed 503
    db.failTables.commander_venue_settings = true;
    const errRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 7 },
    });
    expect(errRes.statusCode).toBe(503);
    delete db.failTables.commander_venue_settings;

    // 3. Enable opt-in -> paired device registers Wendy into $0 freeroll cleanly
    db.tables.commander_venue_settings[0].desk_customization.tablet_ops.allow_freeroll_tablet_walkup_reg = true;
    const okRes = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-WENDY', table_number: 7, seat_number: 2 },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data).toMatchObject({
      mode: 'tournament',
      action: 'registered_and_seated',
      tournament_id: FREEROLL_UUID,
      table_number: 7,
      seat_number: 2,
      cage_settlement_pending: false,
      verified: true,
    });
    const created = db.tables.commander_tournament_entries.find(
      (e) => e.tournament_id === FREEROLL_UUID && e.player_name === 'Walkup Wendy'
    );
    expect(created.registration_method).toBe('walk_in');
    expect(created.metadata.registered_via).toBe('tablet_freeroll_qr');
    const walkupAudit = db.tables.commander_audit_logs.find(
      (l) => l.action === 'tournament_player_walkup_registered' && l.target_id === String(created.id)
    );
    expect(walkupAudit.actor_type).toBe('api');
    expect(walkupAudit.metadata.registration_method).toBe('tablet_freeroll_qr');

    // 4. Previously eliminated player -> still blocked with 409 REENTRY_USE_REGISTER_FLOW
    db.tables.commander_tournament_entries.push({
      id: '22222222-2222-4222-8222-222222222299',
      tournament_id: FREEROLL_UUID,
      player_id: null,
      player_name: 'Busted Ben',
      status: 'eliminated',
      metadata: { member_id: MEMBER_BUSTED },
    });
    const reentryBlocked = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-BEN', table_number: 7 },
    });
    expect(reentryBlocked.statusCode).toBe(409);
    expect(reentryBlocked.body.error.code).toBe('REENTRY_USE_REGISTER_FLOW');

    // 5. Self-excluded member -> still blocked 403
    const exclBlocked = await call(playerScanIn, {
      method: 'POST',
      headers: { 'x-device-credential': tokT7 },
      body: { qr_code: 'CMD-101-ELI', table_number: 7 },
    });
    expect(exclBlocked.statusCode).toBe(403);
  });
});

describe('6. GET /api/tables/[id]/audit-drawer (Staff-Only Unified Sanitized Timeline)', () => {
  it('strictly refuses bare paired device credentials (401) and cross-venue staff (403)', async () => {
    seedWave4Room();
    const tokT3 = mintTablet(VENUE_A, 3, 1);

    const devRes = await call(auditDrawer, {
      method: 'GET',
      query: { id: TABLE_3_UUID },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(devRes.statusCode).toBe(401);

    const crossVenue = await call(auditDrawer, {
      method: 'GET',
      query: { id: TABLE_3_UUID },
      headers: await staffHeader(MANAGER_B),
    });
    expect(crossVenue.statusCode).toBe(403);
  });

  it('merges audit logs, floor calls, and dealer rotations descending, caps at 25 default, supports numeric table_number and override PIN session, and scrubs PII/secrets', async () => {
    const baseMs = Date.parse('2026-12-13T04:00:00.000Z');
    const audits = [];
    for (let i = 0; i < 20; i++) {
      audits.push({
        id: `aud-${i}`,
        venue_id: VENUE_A,
        actor_type: 'staff',
        actor_name: i === 0 ? 'Floor Frankie (frankie@club.com)' : 'Floor Frankie',
        action: 'tournament_player_verified',
        action_category: 'tournament',
        target_type: 'commander_tournament_entries',
        target_id: `ent-${i}`,
        target_name: i === 0 ? 'Alice 512-555-0199 pin=9482' : `Player ${i}`,
        metadata: { table_number: 3, seat_number: (i % 9) + 1, secret_pin: '9482', email: 'a@b.com' },
        status: 'success',
        created_at: new Date(baseMs + i * 60_000).toISOString(),
      });
    }
    // Noise row for Table 4 that MUST NOT appear in Table 3 drawer
    audits.push({
      id: 'aud-other-table',
      venue_id: VENUE_A,
      actor_type: 'staff',
      actor_name: 'Other Staff',
      action: 'table_update',
      action_category: 'table',
      target_type: 'commander_tables',
      target_id: TABLE_4_UUID,
      target_name: 'Table 4',
      metadata: { table_number: 4 },
      status: 'success',
      created_at: new Date(baseMs + 99 * 60_000).toISOString(),
    });

    const floorCalls = Array.from({ length: 5 }, (_, i) => ({
      id: `fc-${i}`,
      venue_id: VENUE_A,
      table_number: 3,
      reason: 'floor_ruling',
      description:
        i === 0
          ? 'Call player@example.com or (512) 555-8888 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk'
          : i === 1
            ? `Cred leak ${mintTablet(VENUE_A, 3, 1)} and ${dc.signPairingCode({ venueId: VENUE_A, tableNumber: 3, version: 1, deviceId: 'paired-42-table-3-v1-leaktest-1' })}`
            : `Ruling #${i}`,
      status: 'resolved',
      called_by: 'Table 3 Tablet',
      created_at: new Date(baseMs + (20 + i) * 60_000).toISOString(),
    }));

    const rotations = Array.from({ length: 5 }, (_, i) => ({
      id: `rot-${i}`,
      venue_id: VENUE_A,
      table_id: TABLE_3_UUID,
      table_number: 3,
      dealer_name: `Dealer #${i}`,
      started_at: new Date(baseMs + (25 + i) * 60_000).toISOString(),
      ended_at: i < 4 ? new Date(baseMs + (25 + i) * 60_000 + 30_000).toISOString() : null,
      hands_dealt: 18,
    }));

    seedWave4Room({
      commander_audit_logs: audits,
      commander_floor_calls: floorCalls,
      commander_dealer_rotations: rotations,
    });

    // Test with 15-minute override-scoped PIN session and numeric table_number "3"
    const overrideSession = signStaffSession({
      id: MANAGER_A.id,
      venue_id: VENUE_A,
      role: 'manager',
      scope: 'override',
      expires_at: Date.now() + 15 * 60_000,
    });

    const res = await call(auditDrawer, {
      method: 'GET',
      query: { id: '3' },
      headers: { 'x-staff-session': JSON.stringify(overrideSession) },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.table).toMatchObject({ id: TABLE_3_UUID, table_number: 3 });
    // 20 audits + 5 floor calls + 5 rotations = 30 matched, capped to default limit 25
    expect(res.body.data.total_matched).toBe(30);
    expect(res.body.data.events).toHaveLength(25);

    // Strictly sorted descending by created_at
    const timestamps = res.body.data.events.map((e) => Date.parse(e.created_at));
    for (let i = 1; i < timestamps.length; i++) {
      expect(timestamps[i - 1]).toBeGreaterThanOrEqual(timestamps[i]);
    }

    // Never includes Table 4 row
    expect(res.body.data.events.some((e) => e.id === 'audit:aud-other-table')).toBe(false);

    // Strict allowlisted 7-field shape on EVERY event
    const expectedKeys = ['action', 'actor_name', 'created_at', 'id', 'kind', 'status', 'summary'];
    for (const ev of res.body.data.events) {
      expect(Object.keys(ev).sort()).toEqual(expectedKeys);
    }

    // Request limit=50 to also inspect oldest redacted rows -> ZERO emails, phones, PINs, or JWTs!
    const fullRes = await call(auditDrawer, {
      method: 'GET',
      query: { id: TABLE_3_UUID, limit: '50' },
      headers: await staffHeader(FLOOR_A),
    });
    expect(fullRes.statusCode).toBe(200);
    expect(fullRes.body.data.events).toHaveLength(30);
    const serialized = JSON.stringify(fullRes.body.data.events);
    expect(serialized).not.toContain('frankie@club.com');
    expect(serialized).not.toContain('player@example.com');
    expect(serialized).not.toContain('512-555-0199');
    expect(serialized).not.toContain('555-8888');
    expect(serialized).not.toContain('9482');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(serialized).not.toContain('eyJ2Ijox');
    expect(serialized).not.toContain('pair1.');
  });
});
