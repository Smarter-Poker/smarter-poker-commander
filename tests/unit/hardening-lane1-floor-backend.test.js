/**
 * Hardening Lane 1: Floor Ops, Device Auth, Telemetry, Audit Actor & Settings Backend
 *
 * Comprehensive real-handler regression suite verifying all Lane 1 permanent root-cause fixes:
 *   - A1-C1 / A1-H4: pages/api/floor/seat-hold-action.js (default 'passed', P0001 -> 409 WAITLIST_CHANGED,
 *     atomic seatWaitlistAtomic + reserved-seat restore, status='reserved', seat_number: null handling)
 *   - A1-C2 / A1-L1 / A3-H1 / A3-H3 / A1-M1: deviceCredential.js & pages/api/dealer/device-token.js
 *     (mandatory deviceId on signPairingCode, fail-closed single-use redeem, TV '.'/':' revocation preservation,
 *     idle-only global dim, same-table reassign reject, reassigned_to_table realtime broadcast,
 *     single-use reassign pairing_code, ping broadcastTableSync)
 *   - A1-H6 / A3-C2 / A3-H7 / A4-H1: tvPairing.js, displays/status.js, readiness-check.js,
 *     floorAttentionServer.js, floorAttention.js, floor/attention.js (pairing_pending exclusion,
 *     parseHeartbeatDeviceId + full revocation filtering, <= 15% alignment, enriched calls, TV-safe attention)
 *   - A1-H1 / A1-H4: pages/api/tables/dealer-scan.js (422 DEALER_RECORD_NOT_FOUND, rotation error
 *     compensation, commander_dealers.current_status sync, status='reserved')
 *   - A1-H4 / A1-H5 / A1-H6 / A2-C5 / A1-L2: pages/api/dealer/tablet-data.js (status='reserved',
 *     scoped tournament runner_requests including in_progress, 6-field live telemetry dual-write)
 *   - A1-M2 / A3-M1: pages/api/settings.js (tablet_ops validation, shallow merge, CAS key protection)
 *   - A1-C4 / A1-M1 / A1-M4: resolveAuditActor FK safety (Path-2 owner UUID), broadcastTableSync parity
 *     across directives, table-changes, swap, undo-push, push-string, rotation, rotations, and
 *     TV employee_id stripping on push-string GET.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';
import { deskPatch } from './helpers/cmdRpcHarness';

const broadcastFetchSpy = vi.fn(async () => ({ ok: true, status: 202 }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: 'settings_update' },
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 4,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const { signStaffSession } = await import('../../src/lib/commander/auth');
const dc = await import('../../src/lib/commander/deviceCredential');
const { isInternalPairingRow } = await import('../../src/lib/commander/tvPairing');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings');
const { floorFeeds, floorAttentionRows, lowBatteryTabletRows } = await import('../../src/lib/commander/floorAttention');

const { default: seatHoldActionHandler } = await import('../../pages/api/floor/seat-hold-action.js');
const { default: deviceTokenHandler } = await import('../../pages/api/dealer/device-token.js');
const { default: tabletDataHandler } = await import('../../pages/api/dealer/tablet-data.js');
const { default: displaysStatusHandler } = await import('../../pages/api/displays/status.js');
const { evaluateTabletFleet } = await import('../../pages/api/floor/readiness-check.js');
const { default: attentionHandler } = await import('../../pages/api/floor/attention.js');
const { default: dealerScanHandler } = await import('../../pages/api/tables/dealer-scan.js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: directivesHandler } = await import('../../pages/api/floor/directives.js');
const { default: tableChangesHandler } = await import('../../pages/api/floor/table-changes.js');
const { default: dealerSwapHandler } = await import('../../pages/api/dealers/swap.js');
const { default: undoPushHandler } = await import('../../pages/api/dealers/undo-push.js');
const { default: pushStringHandler } = await import('../../pages/api/dealers/push-string.js');
const { default: dealerRotationHandler } = await import('../../pages/api/dealers/rotation.js');
const { default: dealerRotationsHandler } = await import('../../pages/api/dealers/rotations.js');

const VENUE_A = 42;
const VENUE_B = 99;
const MIN = 60 * 1000;

const UUID_FLOOR = '11111111-1111-4111-8111-111111111101';
const UUID_MGR = '11111111-1111-4111-8111-111111111102';
const UUID_OWNER_PATH2 = '11111111-1111-4111-8111-111111111199';
const UUID_DEALER_1 = '11111111-1111-4111-8111-111111111103';
const UUID_DEALER_2 = '11111111-1111-4111-8111-111111111104';
const UUID_NO_ROSTER_STAFF = '11111111-1111-4111-8111-111111111105';
const UUID_TOURN_A = '22222222-2222-4222-8222-222222222201';
const UUID_TOURN_B = '22222222-2222-4222-8222-222222222202';
const UUID_GAME_1 = '33333333-3333-4333-8333-333333333301';
const UUID_TBL_1 = '55555555-5555-4555-8555-555555555501';
const UUID_TBL_2 = '55555555-5555-4555-8555-555555555502';
const UUID_TBL_3 = '55555555-5555-4555-8555-555555555503';
const UUID_TBL_4 = '55555555-5555-4555-8555-555555555504';
const UUID_WL_1 = '44444444-4444-4444-8444-444444444401';
const UUID_WL_2 = '44444444-4444-4444-8444-444444444402';

const FLOOR_A = staffRow(UUID_FLOOR, VENUE_A, 'floor', { display_name: 'Floor Frankie' });
const MGR_A = staffRow(UUID_MGR, VENUE_A, 'manager', { display_name: 'Manager Morgan' });
const DEALER_1_STAFF = staffRow(UUID_DEALER_1, VENUE_A, 'dealer', { display_name: 'Dealer Dana', qr_code: 'DEALER-42-DANA' });
const DEALER_2_STAFF = staffRow(UUID_DEALER_2, VENUE_A, 'dealer', { display_name: 'Dealer Devon', qr_code: 'DEALER-42-DEVON' });
const NO_ROSTER_STAFF = staffRow(UUID_NO_ROSTER_STAFF, VENUE_A, 'dualrate', { display_name: 'Unrostered Uma', qr_code: 'DEALER-42-UMA' });
const OWNER_PATH2_HEADER = () => ({
  'x-staff-session': JSON.stringify(signStaffSession({
    user_id: UUID_OWNER_PATH2,
    venue_id: VENUE_A,
    role: 'owner',
    display_name: 'Owner Olivia',
  })),
});

const mintTablet = (venueId, tableNumber, version = 2, pairingId = null, issuedAt = Date.now()) =>
  dc.signDeviceCredential({
    kind: 'tablet',
    venue_id: venueId,
    table_number: tableNumber,
    version,
    pairing_id: pairingId,
    issued_at: issuedAt,
  });

const mintTv = (venueId, deviceId = 'tv.lobby:1', version = 2) =>
  dc.signDeviceCredential({
    kind: 'tv',
    venue_id: venueId,
    device_id: deviceId,
    version,
  });

function installWaitlistAtomicRpc(db) {
  db.rpcHandlers.commander_seat_waitlist_atomic = (args) => {
    const wl = (db.tables.commander_waitlist || []).find(
      (r) => String(r.id) === String(args.p_entry) && String(r.venue_id) === String(args.p_venue)
    );
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    if (!wl || wl.status !== args.p_seen_status || !['waiting', 'called'].includes(wl.status)) {
      return { data: null, error: { code: 'P0001', message: 'WAITLIST_CHANGED' } };
    }
    const deadlineIso = wl.call_expires_at || wl.hold_expires_at || null;
    if (deadlineIso && Date.parse(deadlineIso) <= nowMs) {
      return { data: null, error: { code: 'P0001', message: 'WAITLIST_DEADLINE_ELAPSED' } };
    }
    const game = (db.tables.commander_games || []).find(
      (g) => String(g.id) === String(args.p_game) && String(g.venue_id) === String(args.p_venue)
    );
    if (!game || !['waiting', 'running'].includes(game.status)) {
      return { data: null, error: { code: 'P0001', message: 'GAME_CHANGED' } };
    }
    const tbl = (db.tables.commander_tables || []).find((t) => String(t.id) === String(args.p_table));
    const seatNum = Number(args.p_seat);
    db.tables.commander_seats = db.tables.commander_seats || [];
    const existingSeat = db.tables.commander_seats.find(
      (s) => String(s.game_id) === String(game.id) && Number(s.seat_number) === seatNum
    );
    if (existingSeat) {
      if (existingSeat.status !== 'empty') return { data: null, error: { code: 'P0001', message: 'SEAT_TAKEN' } };
      Object.assign(existingSeat, { status: 'occupied', player_name: wl.player_name || 'Player', seated_at: nowIso });
    } else {
      db.tables.commander_seats.push({
        id: `seat-${seatNum}`,
        game_id: game.id,
        seat_number: seatNum,
        status: 'occupied',
        player_name: wl.player_name || 'Player',
        seated_at: nowIso,
      });
    }
    if (tbl) {
      db.tables.commander_table_seats = db.tables.commander_table_seats || [];
      const existingTs = db.tables.commander_table_seats.find(
        (s) => String(s.venue_id) === String(args.p_venue)
          && Number(s.table_number) === Number(tbl.table_number)
          && Number(s.seat_number) === seatNum
      );
      if (existingTs) {
        if (existingTs.status !== 'empty') return { data: null, error: { code: 'P0001', message: 'SEAT_TAKEN' } };
        Object.assign(existingTs, { status: 'occupied', player_name: wl.player_name || 'Player', seated_at: nowIso, away_status: null, away_since: null });
      } else {
        db.tables.commander_table_seats.push({
          venue_id: args.p_venue,
          table_number: tbl.table_number,
          seat_number: seatNum,
          status: 'occupied',
          player_name: wl.player_name || 'Player',
          seated_at: nowIso,
          away_status: null,
          away_since: null,
        });
      }
    }
    wl.status = 'seated';
    wl.seated_at = nowIso;
    const occupied = db.tables.commander_seats.filter(
      (s) => String(s.game_id) === String(game.id) && ['occupied', 'away'].includes(s.status)
    ).length;
    game.current_players = occupied;
    return { data: { entry: { ...wl }, current_players: occupied, seated_at: nowIso }, error: null };
  };
}

function attachExtensions(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const origEq = b.eq;
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.eq = (col, val) => {
      if (typeof col === 'string' && col.startsWith('details->>')) {
        const jsonKey = col.slice(10);
        const ids = (db.tables[name] || [])
          .filter((row) => row?.details && row.details[jsonKey] !== undefined && row.details[jsonKey] !== null && String(row.details[jsonKey]) === String(val))
          .map((row) => row.id);
        return b.in('id', ids);
      }
      return origEq.call(b, col, val);
    };
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    b.not = (col, op, val) => {
      if (op === 'is' && val === null) {
        return b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined'));
      }
      return b;
    };
    return b;
  };
  db.rpcHandlers.fn_commander_desk_patch = (args) => ({ data: deskPatch(db, args), error: null });
  installWaitlistAtomicRpc(db);
  return db;
}

function seedBase(overrides = {}) {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', commander_tier: 'club', is_active: true, owner_id: UUID_OWNER_PATH2 },
      { id: VENUE_B, name: 'Dallas Card House', commander_tier: 'club', is_active: true },
    ],
    commander_subscriptions: [
      { id: 'sub-1', venue_id: VENUE_A, owner_id: UUID_OWNER_PATH2, tier: 'club', status: 'active', created_at: new Date(Date.now() - 86400000).toISOString() },
    ],
    commander_staff: [FLOOR_A, MGR_A, DEALER_1_STAFF, DEALER_2_STAFF, NO_ROSTER_STAFF],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        venue_type: 'texas',
        call_timeout_minutes: 5,
        updated_at: nowIso,
        desk_customization: {
          headerColor: '#0A1829',
          tablet_ops: {
            default_tablet_language: 'en',
            idle_tablet_dim_minutes: 15,
            allow_freeroll_tablet_walkup_reg: false,
            auto_print_seat_ticket: false,
            unverified_alert_minutes: 10,
            floor_alert_unverified_seats: true,
          },
          floor_directives: [{ id: 'dir-existing', status: 'active', target_tables: 'all', message: 'Keep Me' }],
          table_change_queue: [{ id: 'tc-existing', status: 'waiting', player_name: 'Queued Quinn', from_table: 1 }],
          open_game_presets: [{ id: 'preset-1', label: '1/3 NLH' }],
          floor_layout_templates: [{ id: 'lay-1', name: 'Main Room' }],
          floor_map_annotations: [{ id: 'ann-1', text: 'VIP' }],
          floor_call_fills: [{ id: 'fill-1', amount: 500 }],
          tc_config: {
            device_credential_version: 2,
            paired_devices: [],
          },
        },
      },
    ],
    commander_venue_reward_rules: [{ venue_id: VENUE_A, max_session_hours: 24 }],
    commander_tables: [
      { id: UUID_TBL_1, venue_id: VENUE_A, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash', table_purpose: 'cash_game', game_type: 'NLH', stakes: '1/3' },
      { id: UUID_TBL_2, venue_id: VENUE_A, table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'available', mode: 'cash', table_purpose: 'cash_game', game_type: 'NLH', stakes: '1/3' },
      { id: UUID_TBL_3, venue_id: VENUE_A, table_number: 3, table_name: 'Table 3', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: UUID_TOURN_A },
      { id: UUID_TBL_4, venue_id: VENUE_A, table_number: 4, table_name: 'Table 4', max_seats: 9, status: 'available', mode: 'cash', table_purpose: 'cash_game', game_type: 'PLO', stakes: '2/5' },
    ],
    commander_games: [
      { id: UUID_GAME_1, venue_id: VENUE_A, table_id: UUID_TBL_1, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 1, max_players: 9 },
    ],
    commander_seats: [
      { id: 'seat-1', game_id: UUID_GAME_1, seat_number: 1, status: 'occupied', player_name: 'Seated Sam' },
    ],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_table_displays: [],
    commander_dealers: [
      { id: UUID_DEALER_1, venue_id: VENUE_A, name: 'Dealer Dana', employee_id: 'EMP-1001', is_active: true, current_status: 'dealing', certified_games: ['NLH'] },
      { id: UUID_DEALER_2, venue_id: VENUE_A, name: 'Dealer Devon', employee_id: 'EMP-1002', is_active: true, current_status: 'available', certified_games: ['NLH', 'PLO'] },
    ],
    commander_dealer_rotations: [],
    commander_floor_calls: [],
    commander_service_requests: [],
    commander_high_hands: [],
    commander_promotions: [],
    commander_club_announcements: [],
    commander_waitlist: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_audit_logs: [],
    ...overrides,
  });
  attachExtensions(db);
  clearVenueSettingsCache();
  return db;
}

function allBroadcasts() {
  return broadcastFetchSpy.mock.calls.map(([, init]) => {
    const parsed = JSON.parse(init.body);
    return parsed.messages?.[0] || parsed;
  });
}

// Table tablets and TD screens (commander-table-sync-<venue>). Dealer writes
// also signal the wall TVs on their own channel: see tvBroadcasts().
function broadcastPayloads() {
  return allBroadcasts().filter((m) => !String(m.topic || '').startsWith('commander-tv-venue-'));
}

function tvBroadcasts() {
  return allBroadcasts().filter((m) => String(m.topic || '').startsWith('commander-tv-venue-'));
}

beforeEach(() => {
  broadcastFetchSpy.mockClear();
  vi.stubGlobal('fetch', broadcastFetchSpy);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ============================================================================
// 1. seat-hold-action.js (A1-C1 + A1-H4)
// ============================================================================
describe('Lane 1.1: pages/api/floor/seat-hold-action.js (A1-C1, A1-H4)', () => {
  it('defaults hold_release_expired to passed, maps P0001/WAITLIST_DEADLINE_ELAPSED to 409 WAITLIST_CHANGED on both actions, and handles seat_number: null gracefully', async () => {
    const now = Date.now();
    const pastIso = new Date(now - 3 * MIN).toISOString();
    const futureIso = new Date(now + 5 * MIN).toISOString();

    const db = seedBase({
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: 1, seat_number: 5, status: 'reserved', player_name: 'Expired Eva', away_status: null, away_since: pastIso },
      ],
      commander_waitlist: [
        // Game-matched waitlist entry with NO seat tag (seat_number: null)
        { id: UUID_WL_1, venue_id: VENUE_A, player_name: 'Game Matched Gabe', game_id: UUID_GAME_1, status: 'called', notes: '', hold_expires_at: pastIso },
        // Game-matched active waitlist entry for hold_arrived with seat_number: null
        { id: UUID_WL_2, venue_id: VENUE_A, player_name: 'Arriving Alex', game_id: UUID_GAME_1, status: 'called', notes: '', hold_expires_at: futureIso },
      ],
    });

    const tok1 = mintTablet(VENUE_A, 1, 2);

    // 1. hold_release_expired with seat_number: null and omitted release_status -> 200, status='passed' (NOT 'waiting'!)
    const relNullSeat = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_release_expired', table_number: 1, seat_number: null, waitlist_id: UUID_WL_1 },
    });
    expect(relNullSeat.statusCode).toBe(200);
    expect(relNullSeat.body).toMatchObject({
      released: true,
      seat_number: null,
      waitlist_status: 'passed',
      marked_no_show: true,
    });
    expect(db.tables.commander_waitlist.find((w) => w.id === UUID_WL_1).status).toBe('passed');

    // 2. hold_arrived with seat_number: null NEVER casts Number(null) -> 0 (no 400!); resolves open seat & seats atomically
    const arriveNullSeat = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: null, waitlist_id: UUID_WL_2 },
    });
    expect(arriveNullSeat.statusCode).toBe(200);
    expect(arriveNullSeat.body.arrived).toBe(true);
    expect(arriveNullSeat.body.seat_number).toBeGreaterThanOrEqual(2);
    expect(db.tables.commander_waitlist.find((w) => w.id === UUID_WL_2).status).toBe('seated');
    expect(db.rpcCalls.some((c) => c.fn === 'commander_seat_waitlist_atomic')).toBe(true);

    // 3. hold_arrived when RPC raises P0001 WAITLIST_DEADLINE_ELAPSED -> 409 WAITLIST_CHANGED AND restores reserved seat!
    const wlExpired = '44444444-4444-4444-8444-444444444491';
    db.tables.commander_waitlist.push({
      id: wlExpired,
      venue_id: VENUE_A,
      player_name: 'Expired Eva',
      game_id: UUID_GAME_1,
      status: 'called',
      notes: '[SEAT_HOLD:T1:S5]',
      hold_expires_at: pastIso,
    });
    const arriveExpired = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 5, waitlist_id: wlExpired },
    });
    expect(arriveExpired.statusCode).toBe(409);
    expect(arriveExpired.body.code).toBe('WAITLIST_CHANGED');
    expect(arriveExpired.body.error.code).toBe('WAITLIST_CHANGED');
    // Reserved seat was restored after RPC failure!
    expect(db.tables.commander_table_seats.find((s) => s.seat_number === 5).status).toBe('reserved');

    // 4. hold_release_expired when DB trigger raises P0001 WAITLIST_DEADLINE_ELAPSED -> 409 WAITLIST_CHANGED
    const origFrom = db.client.from;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_waitlist') {
        const origUpdate = b.update;
        b.update = (...uArgs) => {
          origUpdate.apply(b, uArgs);
          const origSelect = b.select;
          b.select = () => Promise.resolve({
            data: null,
            error: { code: 'P0001', message: 'WAITLIST_DEADLINE_ELAPSED' },
          });
          void origSelect;
          return b;
        };
      }
      return b;
    };
    const relTriggerErr = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 5, waitlist_id: wlExpired, release_status: 'waiting' },
    });
    expect(relTriggerErr.statusCode).toBe(409);
    expect(relTriggerErr.body.code).toBe('WAITLIST_CHANGED');
  });
});

// ============================================================================
// 2. deviceCredential.js & device-token.js (A1-C2, A1-L1, A3-H1, A3-H3, A1-M1)
// ============================================================================
describe('Lane 1.2: deviceCredential.js & pages/api/dealer/device-token.js', () => {
  it('requires non-empty deviceId in signPairingCode, fails closed on missing/non-pending display rows, and preserves TV device IDs with . and :', async () => {
    // 1. signPairingCode throws without deviceId
    expect(() => dc.signPairingCode({ venueId: VENUE_A, tableNumber: 1, version: 2 })).toThrow(/device_id required/i);
    expect(() => dc.signPairingCode({ deviceId: '   ', venueId: VENUE_A, tableNumber: 1, version: 2 })).toThrow(/device_id required/i);

    // 2. TV device IDs with '.' and ':' are preserved in extractPairingId, pruneRevokedDeviceIds, and revokeSingleDeviceCredential
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    expect(dc.extractPairingId('tv.lobby:1')).toBe('tv.lobby:1');
    expect(dc.extractPairingId('wallboard.east:02')).toBe('wallboard.east:02');
    expect(dc.extractPairingId('..')).toBeNull();
    expect(dc.extractPairingId('__proto__')).toBeNull();
    const pruned = dc.pruneRevokedDeviceIds({
      'tv.lobby:1': nowIso,
      'wallboard.east:02': nowIso,
      'abcd1234efgh5678': nowIso,
      'bad id spaces': nowIso,
    }, now);
    expect(pruned).toEqual({
      'tv.lobby:1': nowIso,
      'wallboard.east:02': nowIso,
      'abcd1234efgh5678': nowIso,
    });

    const db = seedBase();
    const revTv = await dc.revokeSingleDeviceCredential(db.client, VENUE_A, 'tv.lobby:1', { now });
    expect(revTv.error).toBeUndefined();
    expect(revTv.device_id).toBe('tv.lobby:1');
    const savedMap = db.tables.commander_venue_settings[0].desk_customization.tc_config.revoked_device_ids;
    expect(savedMap['tv.lobby:1']).toBeTruthy();

    // 3. handleRedeemPairingCode fails closed if display row is not pairing_pending: true
    const devId = `paired-${VENUE_A}-table-2-v2-abcd1234ef567890-${now}`;
    const code = dc.signPairingCode({
      deviceId: devId,
      venueId: VENUE_A,
      tableNumber: 2,
      version: 2,
      nonce: 'abcd1234ef567890',
      now,
    });
    // Non-pending row -> 401 INVALID_PAIRING_CODE (cannot redeem active row!)
    db.tables.commander_table_displays.push({
      device_id: devId,
      venue_id: VENUE_A,
      device_type: 'tablet',
      is_online: true,
      last_heartbeat: nowIso,
      config: { pairing_pending: false, pairing_nonce: 'abcd1234ef567890' },
    });
    const nonPendingRes = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: code, table_number: 2 },
    });
    expect(nonPendingRes.statusCode).toBe(401);
    expect(nonPendingRes.body.error.code).toBe('INVALID_PAIRING_CODE');
  });

  it('dims ONLY idle tables on global fleet_power_mode dim, rejects same-table reassign unconditionally, broadcasts reassigned_to_table + ping, and returns single-use reassign pairing_code', async () => {
    const db = seedBase();
    const mgrHdrs = await staffHeader(MGR_A);

    // Tables 1 (in_use + active game) & 3 (in_use tournament) must NEVER be dimmed;
    // Tables 2 & 4 (available, no active game) ARE idle and dimmed.
    const dimIdle = await call(deviceTokenHandler, {
      method: 'POST',
      headers: mgrHdrs,
      body: { action: 'fleet_power_mode', mode: 'dim' },
    });
    expect(dimIdle.statusCode).toBe(200);
    expect(dimIdle.body.data).toMatchObject({
      mode: 'dim',
      count: 2,
      table_numbers: [2, 4],
    });
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      event_type: 'fleet_power_mode',
      mode: 'dim',
      table_numbers: [2, 4],
    });

    // When ALL tables are occupied/in_use, global dim returns count: 0, table_numbers: [], and sends NO dim broadcast!
    broadcastFetchSpy.mockClear();
    for (const t of db.tables.commander_tables) t.status = 'in_use';
    const dimNoneIdle = await call(deviceTokenHandler, {
      method: 'POST',
      headers: mgrHdrs,
      body: { action: 'fleet_power_mode', mode: 'dim', table_numbers: [] },
    });
    expect(dimNoneIdle.statusCode).toBe(200);
    expect(dimNoneIdle.body.data).toMatchObject({ mode: 'dim', count: 0, table_numbers: [] });
    expect(broadcastPayloads()).toHaveLength(0);

    // Reassign: reject from_table === to_table EVEN WHEN device_id is passed!
    const sameWithDev = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: mgrHdrs,
      body: { action: 'reassign', device_id: 'aaaa1111bbbb2222', from_table: 1, to_table: 1 },
    });
    expect(sameWithDev.statusCode).toBe(400);

    // Reassign: reject when device_id resolves to same table as to_table (without explicit from_table)
    const sameFromHb = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: mgrHdrs,
      body: { action: 'reassign', device_id: `paired-${VENUE_A}-table-2-v2-bbbb2222cccc3333-${Date.now()}`, to_table: 2 },
    });
    expect(sameFromHb.statusCode).toBe(400);

    // Valid reassign Table 1 -> Table 2: broadcasts reassigned_to_table: 2, pre-seeds pairing_pending: true,
    // does NOT insert unredeemed paired_devices, and returns single-use pairing_code + pairing_url!
    broadcastFetchSpy.mockClear();
    const reassignRes = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: mgrHdrs,
      body: { action: 'reassign', device_id: 'aaaa1111bbbb2222', from_table: 1, to_table: 2 },
    });
    expect(reassignRes.statusCode).toBe(200);
    expect(reassignRes.body.data).toMatchObject({
      action: 'reassign',
      from_table: 1,
      to_table: 2,
      reassigned_to_table: 2,
      revoked_device_id: 'aaaa1111bbbb2222',
    });
    expect(reassignRes.body.data.pairing_code.startsWith('pair1.')).toBe(true);
    expect(reassignRes.body.data.pairing_url).toContain('/commander/tablet/2');
    expect(reassignRes.body.data.token).toBeUndefined();
    // Unredeemed paired_devices MUST NOT contain the reassigned destination device yet
    const pairedBeforeRedeem = db.tables.commander_venue_settings[0].desk_customization.tc_config.paired_devices || [];
    expect(pairedBeforeRedeem.some((d) => d.device_id === reassignRes.body.data.device_id)).toBe(false);
    // Broadcast contains BOTH reassigned_to_table and to_table!
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      event_type: 'device_revoked',
      reason: 'device_revoked',
      table_number: 1,
      to_table: 2,
      reassigned_to_table: 2,
      device_id: 'aaaa1111bbbb2222',
    });

    // Redeem works ONCE and replay is rejected with 401 PAIRING_CODE_ALREADY_USED
    const redeem1 = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: reassignRes.body.data.pairing_code, table_number: 2 },
    });
    expect(redeem1.statusCode).toBe(200);
    const redeem2 = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: reassignRes.body.data.pairing_code, table_number: 2 },
    });
    expect(redeem2.statusCode).toBe(401);
    expect(redeem2.body.error.code).toBe('PAIRING_CODE_ALREADY_USED');

    // PATCH ping emits broadcastTableSync!
    broadcastFetchSpy.mockClear();
    const pingRes = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: mgrHdrs,
      body: { action: 'ping', table_number: 2, device_id: redeem1.body.data.pairing_id },
    });
    expect(pingRes.statusCode).toBe(200);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      table_number: 2,
      reason: 'tablet_ping',
      event_type: 'tablet_ping',
      device_id: redeem1.body.data.pairing_id,
    });
  });
});

// ============================================================================
// 3. Fleet Registry, Battery <= 15%, Enriched Calls & TV-Safe Floor Attention
// ============================================================================
describe('Lane 1.3: tvPairing, displays/status, readiness-check, floorAttention & TV attention', () => {
  it('excludes pairing_pending and revoked devices across displays/status, readiness-check, and floorAttentionServer, and aligns battery <= 15%', async () => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const olderIssued = now - 60_000;
    const newerIssued = now - 2_000;

    expect(isInternalPairingRow({ device_id: 'paired-42-table-1-v2-aaaa1111-123', config: { pairing_pending: true } })).toBe(true);
    expect(isInternalPairingRow({ device_id: 'paired-42-table-1-v2-aaaa1111-123', config: { pairing_pending: false } })).toBe(false);

    const db = seedBase({
      commander_venue_settings: [
        {
          venue_id: VENUE_A,
          venue_type: 'texas',
          updated_at: nowIso,
          desk_customization: {
            tc_config: {
              device_credential_version: 2,
              revoked_device_ids: { revdev11223344: new Date(now - 5_000).toISOString() },
              revoked_table_versions: { '3': now - 30_000 },
            },
          },
        },
      ],
      commander_table_displays: [
        { venue_id: VENUE_A, device_type: 'tablet', device_id: `paired-${VENUE_A}-table-1-v2-pend11112222-${newerIssued}`, is_online: true, last_heartbeat: nowIso, config: { pairing_pending: true, battery_pct: 5, battery_charging: false } },
        { venue_id: VENUE_A, device_type: 'tablet', device_id: `paired-${VENUE_A}-table-2-v2-revdev11223344-${newerIssued}`, is_online: true, last_heartbeat: nowIso, config: { pairing_pending: false, battery_pct: 5, battery_charging: false } },
        { venue_id: VENUE_A, device_type: 'tablet', device_id: `paired-${VENUE_A}-table-3-v2-tblrev112233-${olderIssued}`, is_online: true, last_heartbeat: nowIso, config: { pairing_pending: false, battery_pct: 5, battery_charging: false } },
        { venue_id: VENUE_A, device_type: 'tablet', device_id: `paired-${VENUE_A}-table-4-v2-live99998888-${newerIssued}`, is_online: true, last_heartbeat: nowIso, config: { pairing_pending: false, battery_pct: 15, battery_charging: false } },
      ],
    });

    // displays/status kind=paired_tablets returns ONLY Table 4 live tablet
    const dispRes = await call(displaysStatusHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), kind: 'paired_tablets' },
      headers: await staffHeader(FLOOR_A),
    });
    expect(dispRes.statusCode).toBe(200);
    expect(dispRes.body.data).toHaveLength(1);
    expect(dispRes.body.data[0].pairing_label).toBe('99998888');

    // readiness-check evaluateTabletFleet skips pairing_pending & revoked and flags 15% unplugged!
    const fleet = evaluateTabletFleet({
      venueId: VENUE_A,
      settingsRow: db.tables.commander_venue_settings[0],
      displayRows: db.tables.commander_table_displays,
      now,
    });
    expect(fleet.total_paired).toBe(1);
    expect(fleet.low_battery).toBe(1);
    expect(fleet.details[0]).toMatchObject({ table_number: 4, battery_pct: 15, low_battery: true });

    // floorAttention lowBatteryTabletRows flags 15% unplugged and ignores 16% unplugged & 15% charging
    const lowRows = lowBatteryTabletRows([
      { device_id: `paired-${VENUE_A}-table-4-v2-live99998888-${newerIssued}`, config: { battery_pct: 15, battery_charging: false } },
      { device_id: `paired-${VENUE_A}-table-5-v2-live99997777-${newerIssued}`, config: { battery_pct: 16, battery_charging: false } },
      { device_id: `paired-${VENUE_A}-table-6-v2-live99996666-${newerIssued}`, config: { battery_pct: 15, battery_charging: true } },
    ]);
    expect(lowRows).toHaveLength(1);
    expect(lowRows[0].label).toBe('Table 4 Tablet Low Battery (15%)');
  });

  it('enriches floorAttention calls rows and serves a TV-safe redacted wallboard payload on GET /api/floor/attention', async () => {
    const now = Date.now();
    const callCreated = new Date(now - 6 * MIN).toISOString();
    const callsFeed = floorFeeds.find((f) => f.key === 'calls');
    const enrichedRows = floorAttentionRows(
      callsFeed,
      [
        {
          id: 'fc-wall-1',
          table_number: 4,
          priority: 'urgent',
          reason: 'chip_fill',
          status: 'pending',
          created_at: callCreated,
          responded_by_name: 'Frankie Floor',
        },
      ],
      true,
      now
    );
    expect(enrichedRows[0]).toMatchObject({
      id: 'fc-wall-1',
      table_number: 4,
      priority: 'urgent',
      reason: 'chip_fill',
      status: 'pending',
      created_at: callCreated,
      responded_by_name: 'Frankie Floor',
      href: '/commander/floor-calls?callId=fc-wall-1',
      rank: 0,
    });

    // Seed room with floor call, overdue hold (with full player name), and TV credential
    seedBase({
      commander_floor_calls: [
        {
          id: 'fc-wall-1',
          venue_id: VENUE_A,
          table_number: 4,
          priority: 'urgent',
          reason: 'chip_fill',
          status: 'pending',
          description: 'Private phone 512-555-9999 email secret@example.com',
          responded_by: UUID_FLOOR,
          created_at: callCreated,
        },
      ],
      commander_table_sessions: [
        {
          id: 'sess-hold-1',
          venue_id: VENUE_A,
          table_number: 1,
          seat_number: 3,
          player_name: 'Jonathan Secretname',
          status: 'paused',
          started_at: new Date(now - 60 * MIN).toISOString(),
          paused_at: new Date(now - 35 * MIN).toISOString(),
        },
      ],
    });

    const tvTok = mintTv(VENUE_A, 'tv.wallboard:1', 2);
    const tvRes = await call(attentionHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), handoff: '1' },
      headers: { 'x-device-credential': tvTok },
    });
    expect(tvRes.statusCode).toBe(200);
    expect(tvRes.body.success).toBe(true);
    expect(tvRes.body.anomaly_alerts).toBeUndefined();
    expect(tvRes.body.system_alerts).toBeUndefined();
    expect(tvRes.body.feeds.clocks).toBeUndefined();
    expect(tvRes.body.feeds.calls.rows[0]).toMatchObject({
      id: 'fc-wall-1',
      table_number: 4,
      priority: 'urgent',
      reason: 'chip_fill',
      status: 'pending',
      responded_by_name: 'Floor F.',
    });
    expect(tvRes.body.overdue_hold_alerts.rows[0].playerName).toBe('Jonathan S.');
    expect(tvRes.body.counts).toMatchObject({ calls: 1, overdue_holds: 1 });
    const serialized = JSON.stringify(tvRes.body);
    expect(serialized).not.toContain('Secretname');
    expect(serialized).not.toContain('secret@example.com');
    expect(serialized).not.toContain('512-555-9999');

    // Paired table tablet is rejected (403) on /api/floor/attention
    const tabletTok = mintTablet(VENUE_A, 1, 2);
    const tabletRes = await call(attentionHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tabletTok },
    });
    expect(tabletRes.statusCode).toBe(403);
  });
});

// ============================================================================
// 4. dealer-scan.js (A1-H1 + A1-H4)
// ============================================================================
describe('Lane 1.4: pages/api/tables/dealer-scan.js (A1-H1, A1-H4)', () => {
  it('returns 422 DEALER_RECORD_NOT_FOUND on a failed roster write before closing outgoing rotation, compensates on insert failure, syncs current_status, and counts status=reserved', async () => {
    const now = Date.now();
    const db = seedBase({
      commander_dealer_rotations: [
        {
          id: 'rot-active-1',
          venue_id: VENUE_A,
          dealer_id: UUID_DEALER_1,
          dealer_name: 'Dealer Dana',
          table_id: UUID_TBL_1,
          table_number: 1,
          started_at: new Date(now - 25 * MIN).toISOString(),
          ended_at: null,
        },
      ],
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: 1, seat_number: 7, status: 'reserved', away_status: null, player_name: 'Hold Hannah' },
      ],
    });
    const tok1 = mintTablet(VENUE_A, 1, 2);

    // 1. Verified staff badge with NO commander_dealers row whose roster enrolment cannot be
    //    written -> 422 DEALER_RECORD_NOT_FOUND, outgoing rotation untouched! (Since 2026-12-22 a
    //    verified employee is enrolled on scan; only a failed roster write refuses.)
    const origFrom = db.client.from;
    let failRosterInsert = true;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_dealers' && failRosterInsert) {
        b.insert = () => ({
          select: () => ({
            maybeSingle: async () => ({ data: null, error: { code: 'XX000', message: 'roster write refused' } }),
          }),
        });
      }
      return b;
    };
    const dealerCountBefore = db.tables.commander_dealers.length;
    const missingDealer = await call(dealerScanHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { qr_code: 'DEALER-42-UMA', table_number: 1 },
    });
    failRosterInsert = false;
    expect(missingDealer.statusCode).toBe(422);
    expect(missingDealer.body.code).toBe('DEALER_RECORD_NOT_FOUND');
    expect(db.tables.commander_dealers.length).toBe(dealerCountBefore);
    expect(db.tables.commander_dealer_rotations[0].ended_at).toBeNull();

    // 2. Rotation insert fails with 23505 -> 409 AND compensates outgoing rotation back to ended_at: null!
    let failInsertOnce = true;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_dealer_rotations' && failInsertOnce) {
        const origInsert = b.insert;
        b.insert = (...args) => {
          if (failInsertOnce) {
            failInsertOnce = false;
            return {
              select: () => ({
                maybeSingle: async () => ({ data: null, error: { code: '23505', message: 'duplicate active rotation' } }),
              }),
            };
          }
          return origInsert.apply(b, args);
        };
      }
      return b;
    };
    const conflictScan = await call(dealerScanHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { qr_code: 'DEALER-42-DEVON', table_number: 1 },
    });
    expect(conflictScan.statusCode).toBe(409);
    expect(conflictScan.body.code).toBe('ROTATION_CONFLICT');
    // Outgoing rotation compensated cleanly!
    expect(db.tables.commander_dealer_rotations[0].ended_at).toBeNull();

    // 3. Valid push-in succeeds -> syncs outgoing current_status='available', incoming='dealing', and counts status='reserved'
    const okScan = await call(dealerScanHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { qr_code: 'DEALER-42-DEVON', table_number: 1 },
    });
    expect(okScan.statusCode).toBe(200);
    expect(okScan.body.data.handoff_summary.incoming_holds).toBe(1);
    expect(db.tables.commander_dealers.find((d) => d.id === UUID_DEALER_1).current_status).toBe('available');
    expect(db.tables.commander_dealers.find((d) => d.id === UUID_DEALER_2).current_status).toBe('dealing');
  });
});

// ============================================================================
// 5. tablet-data.js (A1-H4, A1-H5, A1-H6, A2-C5, A1-L2)
// ============================================================================
describe('Lane 1.5: pages/api/dealer/tablet-data.js (reserved holds, scoped runner_requests, 6-field telemetry)', () => {
  it('reads status=reserved holds, scopes tournament runner_requests (including in_progress) without cross-tournament leak, and persists all 6 telemetry fields', async () => {
    const nowIso = new Date().toISOString();
    const db = seedBase({
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: 1, seat_number: 6, status: 'reserved', away_status: null, player_name: 'Reserved Rita', seated_at: nowIso },
      ],
      commander_service_requests: [
        {
          id: 'sr-inprog',
          venue_id: VENUE_A,
          request_type: 'chips',
          status: 'in_progress',
          created_at: nowIso,
          details: { runner_type: 'rebuy_runner', table_number: 3, tournament_id: UUID_TOURN_A, seat_number: 2, player_name: 'Alice Ace', amount: 100 },
        },
        {
          id: 'sr-other-tourn',
          venue_id: VENUE_A,
          request_type: 'chips',
          status: 'pending',
          created_at: nowIso,
          details: { runner_type: 'rebuy_runner', table_number: 3, tournament_id: UUID_TOURN_B, seat_number: 4, player_name: 'Leak Larry', amount: 500 },
        },
      ],
    });

    // Cash Table 1: gets reserved hold, NO runner_requests
    const tok1 = mintTablet(VENUE_A, 1, 2, 'tele111122223333');
    const cashRes = await call(tabletDataHandler, {
      method: 'GET',
      query: {
        table: '1',
        venue_id: String(VENUE_A),
        battery_pct: '15',
        is_charging: 'false',
        wake_lock: 'true',
      },
      headers: {
        'x-device-credential': tok1,
        'x-tablet-camera-permission': 'granted',
        'x-tablet-sync-mode': 'live',
        'x-tablet-app-version': '4.3.1',
      },
    });
    expect(cashRes.statusCode).toBe(200);
    expect(cashRes.body.data.incoming_holds).toEqual([
      expect.objectContaining({ seat_number: 6, player_name: 'Reserved Rita' }),
    ]);
    expect(cashRes.body.data.runner_requests).toEqual([]);

    // All 6 telemetry fields persisted in BOTH config.telemetry.* AND top-level config.*
    const dispRow = db.tables.commander_table_displays.find((r) => r.device_id.includes('tele111122223333'));
    expect(dispRow).toBeTruthy();
    expect(dispRow.config).toMatchObject({
      battery_pct: 15,
      battery_charging: false,
      wake_lock: true,
      camera_permission: 'granted',
      sync_mode: 'live',
      app_version: '4.3.1',
      telemetry: {
        battery_pct: 15,
        battery_charging: false,
        wake_lock: true,
        camera_permission: 'granted',
        sync_mode: 'live',
        app_version: '4.3.1',
      },
    });

    // Tournament Table 3: includes in_progress runner_request for UUID_TOURN_A and EXCLUDES UUID_TOURN_B!
    const tok3 = mintTablet(VENUE_A, 3, 2, 'tourn11112222333');
    const tournRes = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '3', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tok3 },
    });
    expect(tournRes.statusCode).toBe(200);
    expect(tournRes.body.data.runner_requests).toHaveLength(1);
    expect(tournRes.body.data.runner_requests[0]).toMatchObject({
      id: 'sr-inprog',
      status: 'in_progress',
      player_name: 'Alice Ace',
    });
  });
});

// ============================================================================
// 6. settings.js (A1-M2 + A3-M1)
// ============================================================================
describe('Lane 1.6: pages/api/settings.js (tablet_ops validation, shallow merge & CAS key protection)', () => {
  it('validates tablet_ops bounds, shallow-merges preserving floor_alert_unverified_seats, and prevents general PUT from overwriting CAS operational keys', async () => {
    const db = seedBase();
    const mgrHdrs = await staffHeader(MGR_A);

    // Invalid tablet_ops -> 400
    for (const badOps of [
      { unverified_alert_minutes: 2 },
      { unverified_alert_minutes: 61 },
      { idle_tablet_dim_minutes: 4 },
      { idle_tablet_dim_minutes: 121 },
      { default_tablet_language: 'fr' },
      { auto_print_seat_ticket: 'yes' },
      'not-an-object',
    ]) {
      const badRes = await call(settingsHandler, {
        method: 'PUT',
        headers: mgrHdrs,
        body: { desk_customization: { tablet_ops: badOps } },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // Valid partial tablet_ops + attempted overwrite of all 6 CAS keys
    const okRes = await call(settingsHandler, {
      method: 'PUT',
      headers: mgrHdrs,
      body: {
        desk_customization: {
          tablet_ops: {
            default_tablet_language: 'es',
            idle_tablet_dim_minutes: 25,
            allow_freeroll_tablet_walkup_reg: true,
            auto_print_seat_ticket: true,
            unverified_alert_minutes: 12,
          },
          floor_directives: [],
          table_change_queue: [],
          open_game_presets: [],
          floor_layout_templates: [],
          floor_map_annotations: [],
          floor_call_fills: [],
        },
      },
    });
    expect(okRes.statusCode).toBe(200);

    const desk = db.tables.commander_venue_settings[0].desk_customization;
    // Preserved floor_alert_unverified_seats via shallow merge!
    expect(desk.tablet_ops).toEqual({
      default_tablet_language: 'es',
      idle_tablet_dim_minutes: 25,
      allow_freeroll_tablet_walkup_reg: true,
      auto_print_seat_ticket: true,
      unverified_alert_minutes: 12,
      floor_alert_unverified_seats: true,
    });
    // All 6 CAS operational keys untouched!
    expect(desk.floor_directives).toHaveLength(1);
    expect(desk.table_change_queue).toHaveLength(1);
    expect(desk.open_game_presets).toHaveLength(1);
    expect(desk.floor_layout_templates).toHaveLength(1);
    expect(desk.floor_map_annotations).toHaveLength(1);
    expect(desk.floor_call_fills).toHaveLength(1);
  });
});

// ============================================================================
// 7. Audit Actor FK Safety (Path-2 Owner), Broadcast Parity & TV Push-String Redaction
// ============================================================================
describe('Lane 1.7: resolveAuditActor, broadcastTableSync parity & push-string TV redaction', () => {
  it('writes FK-safe staff_id: null + user_id: ownerId and emits broadcastTableSync across directives, table-changes, swap, undo-push, push-string, rotation, and rotations', async () => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const db = seedBase({
      commander_dealer_rotations: [
        { id: 'rot-a', venue_id: VENUE_A, dealer_id: UUID_DEALER_1, dealer_name: 'Dealer Dana', table_id: UUID_TBL_1, table_number: 1, started_at: new Date(now - 60_000).toISOString(), ended_at: null },
        { id: 'rot-b', venue_id: VENUE_A, dealer_id: UUID_DEALER_2, dealer_name: 'Dealer Devon', table_id: UUID_TBL_2, table_number: 2, started_at: new Date(now - 60_000).toISOString(), ended_at: null },
        { id: 'rot-prev-a', venue_id: VENUE_A, dealer_id: UUID_DEALER_2, dealer_name: 'Dealer Devon', table_id: UUID_TBL_1, table_number: 1, started_at: new Date(now - 1800_000).toISOString(), ended_at: new Date(now - 60_000).toISOString() },
        { id: 'rot-prev-b', venue_id: VENUE_A, dealer_id: UUID_DEALER_1, dealer_name: 'Dealer Dana', table_id: UUID_TBL_2, table_number: 2, started_at: new Date(now - 1800_000).toISOString(), ended_at: new Date(now - 60_000).toISOString() },
      ],
    });
    // Ensure Table 2 is in_use for swap
    db.tables.commander_tables[1].status = 'in_use';

    db.rpcHandlers.commander_floor_swap_dealers = () => ({
      data: {
        swapped_at: nowIso,
        table_a: { table_id: UUID_TBL_1, table_number: 1, new_rotation_id: 'rot-new-a', dealer_id: UUID_DEALER_2, dealer_name: 'Dealer Devon' },
        table_b: { table_id: UUID_TBL_2, table_number: 2, new_rotation_id: 'rot-new-b', dealer_id: UUID_DEALER_1, dealer_name: 'Dealer Dana' },
      },
      error: null,
    });
    db.rpcHandlers.commander_floor_undo_push = () => ({
      data: {
        undone_at: nowIso,
        restored_count: 2,
        restored: [
          { rotation_id: 'rot-rest-1', table_number: 1, dealer_id: UUID_DEALER_2 },
          { rotation_id: 'rot-rest-2', table_number: 2, dealer_id: UUID_DEALER_1 },
        ],
      },
      error: null,
    });
    db.rpcHandlers.commander_floor_push = () => ({
      data: { pushed_at: nowIso, moved: 2 },
      error: null,
    });
    db.rpcHandlers.commander_floor_dealer = () => ({
      data: { table_number: 1, rotation: { id: 'rot-assign-1', table_number: 1 } },
      error: null,
    });

    const ownerHdrs = OWNER_PATH2_HEADER();

    // 1. table-changes POST & PATCH (Path-2 owner -> staff_id: null, user_id: UUID_OWNER_PATH2 + broadcastTableSync)
    broadcastFetchSpy.mockClear();
    const tcAdd = await call(tableChangesHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: { player_name: 'Player Pete', from_table: 1, to_table: 2, game_type: 'NLH', stakes: '1/3' },
    });
    expect(tcAdd.statusCode).toBe(201);
    expect(db.tables.commander_audit_logs.at(-1)).toMatchObject({
      staff_id: null,
      user_id: UUID_OWNER_PATH2,
      action: 'table_change_queue_added',
    });
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      table_number: 1,
      to_table: 2,
      reason: 'table_change_added',
    });

    broadcastFetchSpy.mockClear();
    const tcCancel = await call(tableChangesHandler, {
      method: 'PATCH',
      headers: ownerHdrs,
      body: { id: tcAdd.body.data.request.id, action: 'cancel' },
    });
    expect(tcCancel.statusCode).toBe(200);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      table_number: 1,
      reason: 'table_change_cancel',
    });

    // 2. dealers/swap POST (Path-2 owner -> FK-safe audit + 2 table sync broadcasts)
    broadcastFetchSpy.mockClear();
    const swapRes = await call(dealerSwapHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: { table_a: UUID_TBL_1, table_b: UUID_TBL_2 },
    });
    expect(swapRes.statusCode).toBe(200);
    expect(db.tables.commander_audit_logs.at(-1)).toMatchObject({
      staff_id: null,
      user_id: UUID_OWNER_PATH2,
      action: 'dealer_swap',
    });
    expect(broadcastPayloads().map((m) => m.payload.table_number)).toEqual([1, 2]);
    // 2026-12-22: the same write reaches the wall TVs, once, on the channel they listen to.
    expect(tvBroadcasts()).toHaveLength(1);
    expect(tvBroadcasts()[0]).toMatchObject({ event: 'dealer_rotation', payload: { event: 'dealer_rotation', reason: 'dealer_swap' } });

    // 3. dealers/undo-push POST (Path-2 owner -> FK-safe audit + broadcastTableSync)
    broadcastFetchSpy.mockClear();
    const undoRes = await call(undoPushHandler, {
      method: 'POST',
      headers: ownerHdrs,
      body: { venue_id: VENUE_A },
    });
    expect(undoRes.statusCode).toBe(200);
    expect(db.tables.commander_audit_logs.at(-1)).toMatchObject({
      staff_id: null,
      user_id: UUID_OWNER_PATH2,
      action: 'dealer_push_undo',
    });
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      reason: 'dealer_push_undo',
      table_numbers: [1, 2],
    });

    // 4. floor/directives POST, PATCH acknowledge, PATCH dismiss -> broadcastTableSync on all 3
    broadcastFetchSpy.mockClear();
    const dirPost = await call(directivesHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { target_tables: [1], message: 'Color up green chips', priority: 'normal' },
    });
    expect(dirPost.statusCode).toBe(201);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ table_number: 1, reason: 'floor_directive_sent' });

    const dirId = dirPost.body.data.directive.id;
    const dirAck = await call(directivesHandler, {
      method: 'PATCH',
      headers: { 'x-device-credential': mintTablet(VENUE_A, 1, 2) },
      body: { action: 'acknowledge', directive_id: dirId, table_number: 1 },
    });
    expect(dirAck.statusCode).toBe(200);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ table_number: 1, reason: 'floor_directive_acknowledged' });

    const dirDismiss = await call(directivesHandler, {
      method: 'PATCH',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'dismiss', directive_id: dirId },
    });
    expect(dirDismiss.statusCode).toBe(200);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ table_number: 1, reason: 'floor_directive_dismissed' });

    // 5. dealers/push-string POST -> broadcastTableSync
    broadcastFetchSpy.mockClear();
    const pushRes = await call(pushStringHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'advance', venue_id: VENUE_A },
    });
    expect(pushRes.statusCode).toBe(200);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ reason: 'dealer_push_string' });
    expect(tvBroadcasts().at(-1)).toMatchObject({ event: 'dealer_rotation', payload: { reason: 'dealer_push_string' } });

    // 6. dealers/rotation POST -> broadcastTableSync
    broadcastFetchSpy.mockClear();
    const rotPost = await call(dealerRotationHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { venue_id: VENUE_A, dealer_id: UUID_DEALER_1, table_number: 1, duration_minutes: 30 },
    });
    expect(rotPost.statusCode).toBe(201);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ table_number: 1, reason: 'dealer_rotation_recorded' });
    expect(tvBroadcasts().at(-1)).toMatchObject({ event: 'dealer_rotation', payload: { reason: 'dealer_rotation_recorded' } });

    // 7. dealers/rotations POST -> broadcastTableSync
    broadcastFetchSpy.mockClear();
    const rotsPost = await call(dealerRotationsHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { venue_id: VENUE_A, dealer_id: UUID_DEALER_1, table_id: UUID_TBL_1, action: 'assign' },
    });
    expect(rotsPost.statusCode).toBe(201);
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({ table_number: 1, reason: 'dealer_rotation_assign' });
    expect(tvBroadcasts().at(-1)).toMatchObject({ event: 'dealer_rotation', payload: { reason: 'dealer_rotation_assign' } });

    // 8. dealers/push-string GET strips employee_id for TV callers, preserves for staff!
    db.tables.commander_dealer_rotations = [];
    db.tables.commander_dealers[0].current_status = 'available';
    db.tables.commander_dealers[1].current_status = 'on_break';

    const tvPushGet = await call(pushStringHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': mintTv(VENUE_A, 'tv.rotation:1', 2) },
    });
    expect(tvPushGet.statusCode).toBe(200);
    expect(tvPushGet.body.data.on_deck[0]).not.toHaveProperty('employee_id');
    expect(tvPushGet.body.data.on_break[0]).not.toHaveProperty('employee_id');
    expect(JSON.stringify(tvPushGet.body)).not.toContain('EMP-1001');
    expect(JSON.stringify(tvPushGet.body)).not.toContain('EMP-1002');

    const staffPushGet = await call(pushStringHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(FLOOR_A),
    });
    expect(staffPushGet.statusCode).toBe(200);
    expect(staffPushGet.body.data.on_deck[0].employee_id).toBe('EMP-1001');
    expect(staffPushGet.body.data.on_break[0].employee_id).toBe('EMP-1002');
  });

  it('Security Audit LOW-1, LOW-2, LOW-3 & INFO-5: reassign contradicts device table -> 400, own-property revoked lookup, settings allowlists tablet_ops keys, and rotations GET strips employee_id for TVs', async () => {
    const db = seedBase();
    // LOW-1: contradictory from_table vs device_id embedded table rejected with 400
    const badReassignSame = await call(deviceTokenHandler, {
      method: 'PATCH',
      body: {
        action: 'reassign',
        venue_id: VENUE_A,
        from_table: 1,
        to_table: 2,
        device_id: `paired-${VENUE_A}-table-2-v1-pairabc-${Date.now()}`,
      },
      headers: await staffHeader(MGR_A),
    });
    expect(badReassignSame.statusCode).toBe(400);

    const badReassignMismatch = await call(deviceTokenHandler, {
      method: 'PATCH',
      body: {
        action: 'reassign',
        venue_id: VENUE_A,
        from_table: 1,
        to_table: 3,
        device_id: `paired-${VENUE_A}-table-2-v1-pairdef-${Date.now()}`,
      },
      headers: await staffHeader(MGR_A),
    });
    expect(badReassignMismatch.statusCode).toBe(400);

    // LOW-2: Object.prototype keys like toString do not trigger false revocation
    const cred = {
      venue_id: VENUE_A,
      table_number: 2,
      version: 1,
      pairing_id: 'toString',
      issued_at: Date.now(),
      kind: 'tablet',
    };
    const revResult = dc.isDeviceCredentialRevoked(cred, {
      version: 1,
      revoked_table_versions: {},
      revoked_device_ids: {},
    });
    expect(revResult.revoked).toBe(false);

    // LOW-3: PUT /api/settings allowlist-picks only known tablet_ops keys
    const putExtra = await call(settingsHandler, {
      method: 'PUT',
      body: {
        venue_id: VENUE_A,
        desk_customization: {
          tablet_ops: {
            unverified_alert_minutes: 15,
            injected_arbitrary_key: 'should-not-persist',
          },
        },
      },
      headers: await staffHeader(MGR_A),
    });
    expect(putExtra.statusCode).toBe(200);
    const savedOps = db.tables.commander_venue_settings[0].desk_customization.tablet_ops;
    expect(savedOps.unverified_alert_minutes).toBe(15);
    expect(savedOps).not.toHaveProperty('injected_arbitrary_key');

    // INFO-5: GET /api/dealers/rotations strips employee_id for paired TV callers
    db.tables.commander_dealer_rotations = [{
      id: 'rot-tv-1',
      venue_id: VENUE_A,
      table_id: UUID_TBL_1,
      table_number: 1,
      dealer_id: UUID_DEALER_1,
      dealer_name: 'Alice Dealer',
      started_at: new Date().toISOString(),
      ended_at: null,
      commander_dealers: {
        id: UUID_DEALER_1,
        name: 'Alice Dealer',
        employee_id: 'EMP-SECRET-99',
        certified_games: ['NLH'],
        current_status: 'dealing',
      },
    }];
    const tvRots = await call(dealerRotationsHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': mintTv(VENUE_A, 'tv.rotation:2', 2) },
    });
    expect(tvRots.statusCode).toBe(200);
    expect(tvRots.body.data.rotations[0].commander_dealers).not.toHaveProperty('employee_id');
    expect(JSON.stringify(tvRots.body)).not.toContain('EMP-SECRET-99');
  });
});
