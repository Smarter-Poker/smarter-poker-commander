/**
 * Wave 4 Lane 2: Floor Ops APIs Comprehensive Unit & Security Test Suite
 *
 * Covers:
 *   1. pages/api/dealer/device-token.js:
 *      - Heartbeat telemetry validation/bounds, persistence in commander_table_displays.config,
 *        GET exposure with derived low_battery & sync_degraded
 *      - Instant Realtime Broadcast (`device_revoked`) on single revoke, table revoke,
 *        room-wide unpair_all, and reassign
 *      - Staff-only `fleet_pairing_sheet` (50-table cap, venue table ownership, 15-min expiry)
 *      - Staff-only `fleet_power_mode` (`dim` | `wake`, broadcast + count)
 *   2. pages/api/dealer/tablet-data.js:
 *      - Enhanced tournament player fields (incoming_move, incoming_move_from, absent_marked, bounties_collected)
 *      - `outgoing_move_orders`, `runner_requests`, `incoming_holds`, `high_hand_ticker` (0 extra queries),
 *        `next_tournament` (idle available tables only), `tablet_ops`, and strict VIEW_PUBLIC PII stripping
 *   3. pages/api/tables/dealer-scan.js:
 *      - Paired tablet badge push-in, wrong-table 403, outgoing rotation clock-out with duration_minutes,
 *        incoming rotation insert, `dealer_push_in` broadcast, and zero-PII `handoff_summary`
 *   4. pages/api/floor/seat-hold-action.js:
 *      - Paired tablet `hold_arrived` & `hold_release_expired` (device blocked 409 on unexpired hold,
 *        staff allowed early release, wrong-table 403, existing `extend`/`pickup` reject device 401)
 *   5. src/lib/commander/floorAttention.js + floorAttentionServer.js + pages/api/floor/attention.js:
 *      - `unverified_tournament_seat` past `tablet_ops.unverified_alert_minutes`
 *      - `tablet_low_battery` (<= 15% unplugged, priority high) & `tablet_sync_degraded` (offline, priority medium)
 *   6. src/components/commander/settings/SettingsTabletOpsPanel.jsx + pages/commander/settings.js:
 *      - Dynamic lazy mount, Title Case controls, zero em-dashes, and sibling-preserving PUT /api/settings persistence
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';
import { deskPatch } from './helpers/cmdRpcHarness';
import { matchesDeviceRevokePayload } from '../../src/lib/commander/tabletBroadcastClient';

globalThis.React = React;

const broadcastFetchSpy = vi.fn(async () => ({ ok: true, status: 202 }));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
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

const dc = await import('../../src/lib/commander/deviceCredential');
const { businessDateKey } = await import('../../src/lib/commander/businessDate');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings');
const {
  default: deviceTokenHandler,
  validateDeviceTelemetry,
  deriveTelemetryHealth,
} = await import('../../pages/api/dealer/device-token.js');
const {
  default: tabletDataHandler,
  normalizeTabletOps,
} = await import('../../pages/api/dealer/tablet-data.js');
const { default: dealerScanHandler } = await import('../../pages/api/tables/dealer-scan.js');
const { default: seatHoldActionHandler } = await import('../../pages/api/floor/seat-hold-action.js');
const {
  floorFeeds,
  floorAttentionRows,
  lowBatteryTabletRows,
  syncDegradedTabletRows,
  unverifiedTournamentSeatRows,
} = await import('../../src/lib/commander/floorAttention.js');
const { default: attentionHandler } = await import('../../pages/api/floor/attention.js');
const { default: settingsApiHandler } = await import('../../pages/api/settings.js');
const {
  default: SettingsTabletOpsPanel,
  normalizeTabletOpsConfig,
} = await import('../../src/components/commander/settings/SettingsTabletOpsPanel.jsx');

const ROOT = join(__dirname, '..', '..');
const VENUE_A = 42;
const VENUE_B = 99;
const MIN = 60 * 1000;

const UUID_FLOOR = '11111111-1111-4111-8111-111111111101';
const UUID_MGR = '11111111-1111-4111-8111-111111111102';
const UUID_DEALER = '11111111-1111-4111-8111-111111111103';
const UUID_DEALER_2 = '11111111-1111-4111-8111-111111111104';
const UUID_TOURN = '22222222-2222-4222-8222-222222222201';
const UUID_GAME_1 = '33333333-3333-4333-8333-333333333301';
const UUID_WL_1 = '44444444-4444-4444-8444-444444444401';
const UUID_WL_2 = '44444444-4444-4444-8444-444444444402';

const FLOOR_A = staffRow(UUID_FLOOR, VENUE_A, 'floor', { display_name: 'Floor Frankie' });
const MGR_A = staffRow(UUID_MGR, VENUE_A, 'manager', { display_name: 'Manager Morgan' });
const DEALER_A = staffRow(UUID_DEALER, VENUE_A, 'dealer', { display_name: 'Dealer Dana', qr_code: 'DEALER-42-DANA' });
const DEALER_B = staffRow(UUID_DEALER_2, VENUE_A, 'dealer', { display_name: 'Dealer Devon', qr_code: 'DEALER-42-DEVON' });
const MGR_B = staffRow('11111111-1111-4111-8111-111111111199', VENUE_B, 'manager', { display_name: 'Other Mgr' });

const mintTablet = (venueId, tableNumber, version = 2, pairingId = null) => dc.signDeviceCredential({
  kind: 'tablet',
  venue_id: venueId,
  table_number: tableNumber,
  version,
  pairing_id: pairingId,
});

function attachHarnessExtensions(db) {
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const origEq = b.eq;
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.eq = (col, val) => {
      if (typeof col === 'string' && col.startsWith('details->>')) {
        const jsonKey = col.slice(10);
        const matchingIds = (db.tables[name] || [])
          .filter((row) => row?.details && row.details[jsonKey] !== undefined && row.details[jsonKey] !== null && String(row.details[jsonKey]) === String(val))
          .map((row) => row.id);
        return b.in('id', matchingIds);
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
  db.rpcHandlers.fn_commander_desk_patch = (args) => ({
    data: deskPatch(db, args),
    error: null,
  });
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
    const maxSeats = Number(tbl?.max_seats || game.max_players || 9);
    const seatNum = Number(args.p_seat);
    if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > maxSeats) {
      return { data: null, error: { code: 'P0001', message: 'INVALID_SEAT' } };
    }
    db.tables.commander_seats = db.tables.commander_seats || [];
    const existingSeat = db.tables.commander_seats.find(
      (s) => String(s.game_id) === String(game.id) && Number(s.seat_number) === seatNum
    );
    if (existingSeat) {
      if (existingSeat.status !== 'empty') {
        return { data: null, error: { code: 'P0001', message: 'SEAT_TAKEN' } };
      }
      Object.assign(existingSeat, {
        status: 'occupied',
        player_name: wl.player_name || 'Player',
        player_id: wl.player_id || null,
        seated_at: nowIso,
        away_since: null,
      });
    } else {
      db.tables.commander_seats.push({
        id: `seat-${game.id}-${seatNum}`,
        game_id: game.id,
        seat_number: seatNum,
        status: 'occupied',
        player_name: wl.player_name || 'Player',
        player_id: wl.player_id || null,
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
        if (existingTs.status !== 'empty') {
          return { data: null, error: { code: 'P0001', message: 'SEAT_TAKEN' } };
        }
        Object.assign(existingTs, {
          status: 'occupied',
          player_name: wl.player_name || 'Player',
          member_id: null,
          seated_at: nowIso,
          away_status: null,
          away_since: null,
        });
      } else {
        db.tables.commander_table_seats.push({
          venue_id: args.p_venue,
          table_number: tbl.table_number,
          seat_number: seatNum,
          status: 'occupied',
          player_name: wl.player_name || 'Player',
          member_id: null,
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
    game.status = 'running';
    return { data: { entry: { ...wl }, current_players: occupied, seated_at: nowIso }, error: null };
  };
  return db;
}

function seedRoom(overrides = {}) {
  const nowIso = new Date().toISOString();
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', commander_tier: 'club', is_active: true },
      { id: VENUE_B, name: 'Dallas Card House', commander_tier: 'club', is_active: true },
    ],
    commander_subscriptions: [
      { venue_id: VENUE_A, tier: 'club', status: 'active', created_at: new Date(Date.now() - 86400000).toISOString() },
    ],
    commander_staff: [FLOOR_A, MGR_A, DEALER_A, DEALER_B, MGR_B],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        venue_type: 'texas',
        call_timeout_minutes: 5,
        updated_at: nowIso,
        desk_customization: {
          headerColor: '#0A1829',
          gameTypes: ['1/3 NLH'],
          tablet_ops: {
            default_tablet_language: 'es',
            idle_tablet_dim_minutes: 20,
            allow_freeroll_tablet_walkup_reg: true,
            auto_print_seat_ticket: true,
            unverified_alert_minutes: 10,
          },
          tc_config: {
            device_credential_version: 2,
            paired_devices: [],
          },
        },
      },
    ],
    commander_venue_reward_rules: [{ venue_id: VENUE_A, max_session_hours: 24 }],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_A, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash', table_purpose: 'cash_game', game_type: 'NLH', stakes: '1/3' },
      { id: 'tbl-2', venue_id: VENUE_A, table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'available', mode: 'cash', table_purpose: 'cash_game', game_type: 'NLH', stakes: '1/3' },
      { id: 'tbl-3', venue_id: VENUE_A, table_number: 3, table_name: 'Table 3', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: UUID_TOURN },
      { id: 'tbl-4', venue_id: VENUE_A, table_number: 4, table_name: 'Table 4', max_seats: 9, status: 'in_use', mode: 'tournament', table_purpose: 'tournament', game_type: 'NLH', stakes: '', tournament_id: UUID_TOURN },
    ],
    commander_games: [
      { id: UUID_GAME_1, venue_id: VENUE_A, table_id: 'tbl-1', game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 1, max_players: 9 },
    ],
    commander_seats: [
      { id: 'seat-1', game_id: UUID_GAME_1, seat_number: 1, status: 'occupied', player_name: 'Seated Sam' },
    ],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_table_displays: [],
    commander_dealers: [
      { id: UUID_DEALER, venue_id: VENUE_A, name: 'Dealer Dana', is_active: true, current_status: 'dealing' },
      { id: UUID_DEALER_2, venue_id: VENUE_A, name: 'Dealer Devon', is_active: true, current_status: 'available' },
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
  attachHarnessExtensions(db);
  clearVenueSettingsCache();
  return db;
}

function broadcastPayloads() {
  return broadcastFetchSpy.mock.calls.map(([, init]) => {
    const parsed = JSON.parse(init.body);
    return parsed.messages?.[0] || parsed;
  });
}

beforeEach(() => {
  broadcastFetchSpy.mockClear();
  vi.stubGlobal('fetch', broadcastFetchSpy);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// 1. device-token.js: Telemetry, Low-Battery, Sync Degraded, Revoke Broadcast & Fleet Tools
// ---------------------------------------------------------------------------
describe('1. pages/api/dealer/device-token.js (Telemetry, Revoke Broadcast, Fleet QR Sheet & Power Mode)', () => {
  it('validates & persists heartbeat telemetry, bounds bad inputs, and exposes low_battery + sync_degraded on GET', async () => {
    const db = seedRoom();
    const tok1 = mintTablet(VENUE_A, 1, 2, 'aaaa1111bbbb2222');
    const tok2 = mintTablet(VENUE_A, 2, 2, 'cccc3333dddd4444');

    // Validation unit checks
    expect(validateDeviceTelemetry({ battery_pct: 101 }).ok).toBe(false);
    expect(validateDeviceTelemetry({ battery_pct: -1 }).ok).toBe(false);
    expect(validateDeviceTelemetry({ battery_charging: 'yes' }).ok).toBe(false);
    expect(validateDeviceTelemetry({ wake_lock: 1 }).ok).toBe(false);
    expect(validateDeviceTelemetry({ camera_permission: 'always' }).ok).toBe(false);
    expect(validateDeviceTelemetry({ sync_mode: 'websockets' }).ok).toBe(false);
    expect(validateDeviceTelemetry({ app_version: 'x'.repeat(33) }).ok).toBe(false);

    expect(deriveTelemetryHealth({ battery_pct: 15, battery_charging: false, sync_mode: 'live' })).toEqual({
      low_battery: true,
      sync_degraded: false,
    });
    expect(deriveTelemetryHealth({ battery_pct: 15, battery_charging: true, sync_mode: 'polling' })).toEqual({
      low_battery: false,
      sync_degraded: true,
    });

    // Reject out-of-bounds telemetry over HTTP
    const badHb = await call(deviceTokenHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'heartbeat', telemetry: { battery_pct: 140 } },
    });
    expect(badHb.statusCode).toBe(400);

    // Reject wrong table on heartbeat
    const wrongTableHb = await call(deviceTokenHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'heartbeat', table_number: 4, telemetry: { battery_pct: 12, battery_charging: false } },
    });
    expect(wrongTableHb.statusCode).toBe(403);

    // Valid heartbeat on Table 1: low battery (14%, unplugged) + offline sync
    const okHb1 = await call(deviceTokenHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: {
        action: 'heartbeat',
        telemetry: {
          battery_pct: 14,
          battery_charging: false,
          wake_lock: true,
          camera_permission: 'granted',
          sync_mode: 'offline',
          app_version: '4.2.0',
          telemetry_at: '1999-01-01T00:00:00Z', // server must overwrite!
        },
      },
    });
    expect(okHb1.statusCode).toBe(200);
    expect(okHb1.body.data).toMatchObject({
      low_battery: true,
      sync_degraded: true,
      telemetry: {
        battery_pct: 14,
        battery_charging: false,
        wake_lock: true,
        camera_permission: 'granted',
        sync_mode: 'offline',
        app_version: '4.2.0',
      },
    });
    expect(okHb1.body.data.telemetry.telemetry_at).not.toBe('1999-01-01T00:00:00Z');
    expect(db.tables.commander_table_displays).toHaveLength(1);

    // Valid heartbeat on Table 2: healthy battery charging + live sync
    const okHb2 = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: { 'x-device-credential': tok2 },
      body: {
        action: 'heartbeat',
        telemetry: {
          battery_pct: 10,
          battery_charging: true,
          wake_lock: true,
          camera_permission: 'prompt',
          sync_mode: 'live',
          app_version: '4.2.0',
        },
      },
    });
    expect(okHb2.statusCode).toBe(200);
    expect(okHb2.body.data).toMatchObject({ low_battery: false, sync_degraded: false });

    // GET rejects device credential (staff only)
    const devGet = await call(deviceTokenHandler, {
      method: 'GET',
      headers: { 'x-device-credential': tok1 },
    });
    expect(devGet.statusCode).toBe(401);

    // GET returns staff fleet list with telemetry + derived health flags
    const staffGet = await call(deviceTokenHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_A),
    });
    expect(staffGet.statusCode).toBe(200);
    expect(staffGet.body.data.devices).toHaveLength(2);
    expect(staffGet.body.data.devices[0]).toMatchObject({
      table_number: 1,
      low_battery: true,
      sync_degraded: true,
      telemetry: expect.objectContaining({
        battery_pct: 14,
        battery_charging: false,
        wake_lock: true,
        camera_permission: 'granted',
        sync_mode: 'offline',
        app_version: '4.2.0',
      }),
    });
    expect(staffGet.body.data.devices[1]).toMatchObject({
      table_number: 2,
      low_battery: false,
      sync_degraded: false,
    });
  });

  it('broadcasts instant device_revoked on single revoke, table revoke, unpair_all, and reassign', async () => {
    seedRoom();
    const mgrHdrs = await staffHeader(MGR_A);

    // Single device revoke
    const r1 = await call(deviceTokenHandler, {
      method: 'DELETE',
      headers: mgrHdrs,
      body: { device_id: 'aaaa1111bbbb2222', table_number: 1 },
    });
    expect(r1.statusCode).toBe(200);

    // Per-table revoke
    const r2 = await call(deviceTokenHandler, {
      method: 'DELETE',
      headers: mgrHdrs,
      body: { table_number: 3 },
    });
    expect(r2.statusCode).toBe(200);

    // Room-wide unpair_all
    const r3 = await call(deviceTokenHandler, {
      method: 'DELETE',
      headers: mgrHdrs,
    });
    expect(r3.statusCode).toBe(200);

    // Reassign tablet
    const r4 = await call(deviceTokenHandler, {
      method: 'PATCH',
      headers: mgrHdrs,
      body: { action: 'reassign', from_table: 1, to_table: 2 },
    });
    expect(r4.statusCode).toBe(200);

    const sent = broadcastPayloads();
    expect(sent).toHaveLength(4);
    for (const msg of sent) {
      expect(msg.topic).toBe(`commander-table-sync-${VENUE_A}`);
      expect(msg.event).toBe('table_sync');
      expect(msg.payload.reason).toBe('device_revoked');
    }
    expect(sent[0].payload.table_number).toBe(1);
    expect(sent[1].payload.table_number).toBe(3);
    expect(sent[2].payload.table_number).toBeNull();
    expect(sent[3].payload.table_number).toBe(1);
  });

  it('issues staff-only fleet_pairing_sheet (capped at 50, venue-verified) and broadcasts fleet_power_mode', async () => {
    seedRoom();
    const tok1 = mintTablet(VENUE_A, 1, 2);

    // Paired device rejected (401)
    const devSheet = await call(deviceTokenHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'fleet_pairing_sheet', venue_id: VENUE_A, table_numbers: [1, 2] },
    });
    expect(devSheet.statusCode).toBe(401);

    // Dealer rejected (403)
    const dealerSheet = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(DEALER_A),
      body: { action: 'fleet_pairing_sheet', venue_id: VENUE_A, table_numbers: [1, 2] },
    });
    expect(dealerSheet.statusCode).toBe(403);

    // Over 50 tables rejected (400)
    const tooMany = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_pairing_sheet', table_numbers: Array.from({ length: 51 }, (_, i) => i + 1) },
    });
    expect(tooMany.statusCode).toBe(400);

    // Non-existent venue table rejected (404)
    const missingTbl = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_pairing_sheet', table_numbers: [1, 99] },
    });
    expect(missingTbl.statusCode).toBe(404);

    // Valid floor request returns exact locked shape with 15-min expiry and short-lived domain-separated pairing codes
    const okSheet = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_pairing_sheet', venue_id: VENUE_A, table_numbers: [3, 1] },
    });
    expect(okSheet.statusCode).toBe(200);
    expect(okSheet.body.data.venue_id).toBe(VENUE_A);
    expect(okSheet.body.data.expires_in_seconds).toBe(900);
    expect(Date.parse(okSheet.body.data.expires_at) - Date.now()).toBeGreaterThan(10 * MIN);
    expect(Date.parse(okSheet.body.data.expires_at) - Date.now()).toBeLessThanOrEqual(16 * MIN);
    expect(okSheet.body.data.items).toHaveLength(2);
    expect(okSheet.body.data.tables).toHaveLength(2);
    expect(okSheet.body.data.items[0]).toMatchObject({
      table_number: 1,
      table_name: 'Table 1',
      expires_at: okSheet.body.data.expires_at,
      expires_in_seconds: 900,
    });
    expect(okSheet.body.data.items[0].token).toBeUndefined();
    expect(okSheet.body.data.items[0].device_token).toBeUndefined();
    expect(okSheet.body.data.items[0].device_id).toContain(`paired-${VENUE_A}-table-1-`);
    expect(okSheet.body.data.items[0].pairing_label).toMatch(/^T01-[A-F0-9]{4}$/);
    expect(okSheet.body.data.items[0].pairing_code.startsWith('pair1.')).toBe(true);
    expect(okSheet.body.data.items[0].qr_url).toContain('/commander/tablet/1?venue=42&pair=pair1.');
    expect(okSheet.body.data.items[0].pairing_url).toBe(okSheet.body.data.items[0].qr_url);

    // Pairing code MUST be strictly rejected as an API bearer credential (both raw and with prefix stripped!)
    const rawCode = okSheet.body.data.items[0].pairing_code;
    expect(dc.parseDeviceCredential(rawCode).error).toBe('MALFORMED');
    expect(dc.parseDeviceCredential(rawCode.slice('pair1.'.length)).error).toBe('BAD_SIGNATURE');
    const verifiedCode = dc.verifyPairingCode(rawCode);
    expect(verifiedCode.ok).toBe(true);
    expect(verifiedCode.payload).toMatchObject({
      typ: 'pairing-v1',
      purpose: 'pairing-v1',
      venue_id: String(VENUE_A),
      table_number: 1,
      device_id: okSheet.body.data.items[0].device_id,
    });

    // Fleet power mode dim + broadcast
    const powerRes = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_power_mode', venue_id: VENUE_A, mode: 'dim', table_numbers: [1, 2] },
    });
    expect(powerRes.statusCode).toBe(200);
    expect(powerRes.body.data).toMatchObject({ mode: 'dim', count: 2 });
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      reason: 'fleet_power_mode:dim',
      event_type: 'fleet_power_mode',
      mode: 'dim',
      table_numbers: [1, 2],
    });
  });

  it('redeems short-lived pairing codes into 180-day device credentials, blocks replay/expiry/wrong-table/revoked/deleted display, and resolves table_number on DELETE without table_number', async () => {
    const db = seedRoom();

    // 1. Mint sheet for Tables 1 and 2
    const sheetRes = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_pairing_sheet', venue_id: VENUE_A, table_numbers: [1, 2] },
    });
    expect(sheetRes.statusCode).toBe(200);
    const [t1Item, t2Item] = sheetRes.body.data.tables;

    // Unredeemed pending sheet rows MUST NOT pollute GET /api/dealer/device-token
    const beforeRedeemList = await call(deviceTokenHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR_A),
    });
    expect(beforeRedeemList.statusCode).toBe(200);
    expect(beforeRedeemList.body.data.devices).toHaveLength(0);

    // Using pairing_code directly on tablet-data as x-device-credential -> 401 DEVICE_CREDENTIAL_INVALID
    const directUse = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '1', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': t1Item.pairing_code },
    });
    expect(directUse.statusCode).toBe(401);

    // Wrong table_number on redeem -> 401 TABLE_MISMATCH
    const wrongTableRedeem = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: t1Item.pairing_code, table_number: 2 },
    });
    expect(wrongTableRedeem.statusCode).toBe(401);
    expect(wrongTableRedeem.body.error.code).toBe('TABLE_MISMATCH');

    // Invalid / expired pairing codes -> 401
    const badRedeem = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: 'pair1.tampered.sig', table_number: 1 },
    });
    expect(badRedeem.statusCode).toBe(401);
    expect(badRedeem.body.error.code).toBe('INVALID_PAIRING_CODE');

    const expiredCode = dc.signPairingCode({
      deviceId: t1Item.device_id,
      venueId: VENUE_A,
      tableNumber: 1,
      version: 2,
      ttlSeconds: 900,
      now: Date.now() - 20 * MIN,
    });
    expect(dc.verifyPairingCode(expiredCode)).toEqual({ ok: false, code: 'PAIRING_CODE_EXPIRED' });
    const expiredRedeem = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: expiredCode, table_number: 1 },
    });
    expect(expiredRedeem.statusCode).toBe(401);
    expect(expiredRedeem.body.error.code).toBe('PAIRING_CODE_EXPIRED');

    // TTL > 900s is strictly clamped to 900s max
    const clampedCode = dc.signPairingCode({ deviceId: t1Item.device_id, venueId: VENUE_A, tableNumber: 1, version: 2, ttlSeconds: 86400 });
    const clampedParsed = dc.verifyPairingCode(clampedCode);
    expect(clampedParsed.ok).toBe(true);
    expect(clampedParsed.payload.exp - clampedParsed.payload.iat).toBe(900_000);

    // 2. Valid redeem (NO staff session!) mints real 180-day device_token
    const redeemOk = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: t1Item.pairing_code, table_number: 1 },
    });
    expect(redeemOk.statusCode).toBe(200);
    expect(redeemOk.body.success).toBe(true);
    expect(redeemOk.body.data).toMatchObject({
      device_id: t1Item.device_id,
      venue_id: VENUE_A,
      table_number: 1,
    });
    expect(redeemOk.body.data.device_token).toBeTruthy();
    expect(redeemOk.body.data.token).toBe(redeemOk.body.data.device_token);
    expect(redeemOk.body.data.credential).toBe(redeemOk.body.data.device_token);
    const parsedMinted = dc.parseDeviceCredential(redeemOk.body.data.device_token);
    expect(parsedMinted.credential).toMatchObject({
      kind: 'tablet',
      venue_id: String(VENUE_A),
      table_number: 1,
      version: 2,
    });

    // Minted credential authenticates tablet-data as access='device'
    const authFeed = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '1', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': redeemOk.body.data.device_token },
    });
    expect(authFeed.statusCode).toBe(200);
    expect(authFeed.body.data.access).toBe('device');

    // Replay of already-redeemed pairing code -> 401 PAIRING_CODE_ALREADY_USED
    const replayRedeem = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: t1Item.pairing_code, table_number: 1 },
    });
    expect(replayRedeem.statusCode).toBe(401);
    expect(replayRedeem.body.error.code).toBe('PAIRING_CODE_ALREADY_USED');

    // Deleted display row before redemption -> 401 PAIRING_CODE_REVOKED
    db.tables.commander_table_displays = db.tables.commander_table_displays.filter(
      (r) => r.device_id !== t2Item.device_id
    );
    const deletedDisplayRedeem = await call(deviceTokenHandler, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: t2Item.pairing_code, table_number: 2 },
    });
    expect(deletedDisplayRedeem.statusCode).toBe(401);
    expect(deletedDisplayRedeem.body.error.code).toBe('PAIRING_CODE_REVOKED');

    // 3. DELETE with ONLY device_id (no table_number!) resolves real table_number BEFORE deletion
    //    so instant device_revoked broadcast includes BOTH table_number and device_id!
    broadcastFetchSpy.mockClear();
    const delByIdOnly = await call(deviceTokenHandler, {
      method: 'DELETE',
      headers: await staffHeader(MGR_A),
      body: { device_id: redeemOk.body.data.pairing_id },
    });
    expect(delByIdOnly.statusCode).toBe(200);
    expect(delByIdOnly.body.data).toMatchObject({
      revoked: true,
      scope: 'device',
      device_id: redeemOk.body.data.pairing_id,
      table_number: 1,
    });
    const singleRevokePayload = broadcastPayloads().at(-1)?.payload;
    expect(singleRevokePayload).toMatchObject({
      event_type: 'device_revoked',
      reason: 'device_revoked',
      table_number: 1,
      device_id: redeemOk.body.data.pairing_id,
      scope: 'device',
    });
    expect(matchesDeviceRevokePayload(singleRevokePayload, {
      tableNumber: 1,
      localDeviceId: redeemOk.body.data.pairing_id,
    })).toBe(true);
    expect(matchesDeviceRevokePayload(singleRevokePayload, {
      tableNumber: 2,
      localDeviceId: 'unrelated-device-id',
    })).toBe(false);

    // 4. Room-wide DELETE (Unpair All Devices) broadcasts scope='venue', all_devices=true
    //    so EVERY subscribed tablet passes matchesDeviceRevokePayload immediately (<1s zero-PII wipe).
    broadcastFetchSpy.mockClear();
    const unpairAllRes = await call(deviceTokenHandler, {
      method: 'DELETE',
      headers: await staffHeader(MGR_A),
      body: {},
    });
    expect(unpairAllRes.statusCode).toBe(200);
    expect(unpairAllRes.body.data).toMatchObject({ unpaired: true });
    const venueRevokePayload = broadcastPayloads().at(-1)?.payload;
    expect(venueRevokePayload).toMatchObject({
      event_type: 'device_revoked',
      reason: 'device_revoked',
      table_number: null,
      scope: 'venue',
      all_devices: true,
    });
    expect(matchesDeviceRevokePayload(venueRevokePayload, {
      tableNumber: 4,
      localDeviceId: 'any-paired-tablet-device',
    })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. tablet-data.js: Moves, Runners, Holds, High Hand Ticker, Next Tournament, Ops & PII
// ---------------------------------------------------------------------------
describe('2. pages/api/dealer/tablet-data.js (Wave 4 Feeds & VIEW_PUBLIC PII Stripping)', () => {
  it('returns tournament moves, runner_requests, high_hand_ticker, tablet_ops and strips PII on VIEW_PUBLIC', async () => {
    // Two minutes after Chicago midnight, a three-minute-old move is recent
    // but a high hand from the same instant belongs to the previous day.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T06:02:00Z'));
    const now = Date.now();
    const recentIso = new Date(now - 3 * MIN).toISOString();
    const staleIso = new Date(now - 25 * MIN).toISOString();
    seedRoom({
      commander_tournament_entries: [
        {
          id: 'ent-1',
          tournament_id: UUID_TOURN,
          player_name: 'Alice Anderson',
          table_number: 3,
          seat_number: 2,
          current_chips: 32000,
          status: 'seated',
          bounties_collected: 3,
          metadata: {
            incoming_move: { from_table: 1, from_seat: 5, moved_at: recentIso },
            absent_marked_at: recentIso,
            verified_by: 'Floor Frankie',
          },
        },
        {
          id: 'ent-out-fresh',
          tournament_id: UUID_TOURN,
          player_name: 'Bob Baker',
          table_number: 4,
          seat_number: 7,
          current_chips: 20000,
          status: 'seated',
          metadata: {
            incoming_move: { from_table: 3, from_seat: 4, to_table: 4, to_seat: 7, moved_at: recentIso },
          },
        },
        {
          id: 'ent-out-stale',
          tournament_id: UUID_TOURN,
          player_name: 'Stale Steve',
          table_number: 4,
          seat_number: 8,
          current_chips: 20000,
          status: 'seated',
          metadata: {
            incoming_move: { from_table: 3, from_seat: 9, to_table: 4, to_seat: 8, moved_at: staleIso },
          },
        },
      ],
      commander_service_requests: [
        {
          id: 'sr-1',
          venue_id: VENUE_A,
          request_type: 'chips',
          status: 'pending',
          created_at: recentIso,
          details: {
            runner_type: 'rebuy_runner',
            table_number: 3,
            seat_number: 2,
            entry_id: 'ent-1',
            tournament_id: UUID_TOURN,
            player_name: 'Alice Anderson',
            amount: 100,
            chips: 15000,
          },
        },
        {
          id: 'sr-other-table',
          venue_id: VENUE_A,
          request_type: 'chips',
          status: 'pending',
          created_at: recentIso,
          details: { runner_type: 'addon_runner', table_number: 4, seat_number: 1, player_name: 'Other Player' },
        },
      ],
      commander_high_hands: [
        {
          id: 'hh-previous-day',
          venue_id: VENUE_A,
          player_name: 'Prior Winner',
          hand_rank: 'Royal Flush',
          prize_amount: 900,
          table_number: 1,
          status: 'verified',
          verified_at: recentIso,
          created_at: recentIso,
        },
        {
          id: 'hh-1',
          venue_id: VENUE_A,
          player_name: 'Charlie Clark',
          hand_rank: 'Four Of A Kind Aces',
          prize_amount: 500,
          table_number: 1,
          status: 'verified',
          verified_at: '2026-12-21T06:01:00Z',
          created_at: '2026-12-21T06:00:00Z',
        },
      ],
    });

    const tok3 = mintTablet(VENUE_A, 3, 2, '1111aaaa2222bbbb');
    const pairedRes = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '3', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tok3 },
    });
    expect(pairedRes.statusCode).toBe(200);
    const d = pairedRes.body.data;
    expect(d.players[0]).toMatchObject({
      player_name: 'Alice Anderson',
      incoming_move: true,
      incoming_move_from: 1,
      absent_marked: true,
      bounties_collected: 3,
    });
    expect(d.outgoing_move_orders).toEqual([
      {
        entry_id: 'ent-out-fresh',
        player_name: 'Bob Baker',
        from_seat: 4,
        to_table: 4,
        to_seat: 7,
        moved_at: recentIso,
      },
    ]);
    expect(d.runner_requests).toHaveLength(1);
    expect(d.runner_requests[0]).toMatchObject({
      id: 'sr-1',
      runner_type: 'rebuy_runner',
      request_type: 'rebuy_runner',
      status: 'pending',
      seat_number: 2,
      player_name: 'Alice Anderson',
      amount: 100,
      chips: 15000,
    });
    expect(d.high_hand_ticker).toMatchObject({
      player_name: 'Charlie Clark',
      hand_rank: 'Four Of A Kind Aces',
      prize_amount: 500,
    });
    expect(d.tablet_ops).toEqual({
      table_theme: 'cobalt-edge',
      table_background: 'black-diamond',
      default_tablet_language: 'es',
      idle_tablet_dim_minutes: 20,
      allow_freeroll_tablet_walkup_reg: true,
      auto_print_seat_ticket: true,
      unverified_alert_minutes: 10,
    });
    expect(d.next_tournament).toBeNull();

    // VIEW_PUBLIC strips entry_id, id, verified_by, and abbreviates names
    const pubRes = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '3', venue_id: String(VENUE_A) },
    });
    expect(pubRes.statusCode).toBe(200);
    const pd = pubRes.body.data;
    expect(pd.access).toBe('public');
    expect(pd.players[0].player_name).toBe('Alice A.');
    expect(pd.players[0].entry_id).toBeUndefined();
    expect(pd.players[0].verified_by).toBeUndefined();
    expect(pd.outgoing_move_orders[0].entry_id).toBeUndefined();
    expect(pd.outgoing_move_orders[0].player_name).toBe('Bob B.');
    expect(pd.runner_requests[0].id).toBeUndefined();
    expect(pd.runner_requests[0].details.entry_id).toBeUndefined();
    expect(pd.runner_requests[0].player_name).toBe('Alice A.');
    expect(pd.high_hand_ticker.player_name).toBe('Charlie C.');
  });

  it('returns incoming_holds for cash tables and next_tournament ONLY on idle available tables', async () => {
    const now = Date.now();
    const pastIso = new Date(now - 2 * MIN).toISOString();
    const futureIso = new Date(now + 4 * MIN).toISOString();
    const upcomingIso = new Date(now + 60 * MIN).toISOString();

    seedRoom({
      commander_waitlist: [
        {
          id: UUID_WL_1,
          venue_id: VENUE_A,
          player_name: 'Diana Davis',
          game_id: UUID_GAME_1,
          status: 'called',
          notes: '[SEAT_HOLD:T1:S5]',
          hold_expires_at: pastIso,
        },
        {
          id: UUID_WL_2,
          venue_id: VENUE_A,
          player_name: 'Evan Evans',
          game_id: UUID_GAME_1,
          status: 'called',
          notes: '[SEAT_HOLD:T1:S8] [MUST_MOVE]',
          hold_expires_at: futureIso,
        },
      ],
      commander_tournaments: [
        {
          id: 'tourn-next',
          venue_id: VENUE_A,
          name: 'Nightly Bounty',
          status: 'registration',
          scheduled_start: upcomingIso,
          buyin_amount: 120,
          buyin_fee: 25,
          variant: 'NLH',
        },
      ],
    });

    // Cash Table 1 (in_use, has players): gets incoming_holds, NO next_tournament
    const tok1 = mintTablet(VENUE_A, 1, 2, '2222bbbb3333cccc');
    const t1Res = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '1', venue_id: String(VENUE_A) },
      headers: { 'x-device-credential': tok1 },
    });
    expect(t1Res.statusCode).toBe(200);
    expect(t1Res.body.data.next_tournament).toBeNull();
    expect(t1Res.body.data.incoming_holds).toEqual([
      expect.objectContaining({ id: UUID_WL_1, seat_number: 5, player_name: 'Diana Davis', source: 'waitlist', expired: true }),
      expect.objectContaining({ id: UUID_WL_2, seat_number: 8, player_name: 'Evan Evans', source: 'must_move', expired: false }),
    ]);

    // VIEW_PUBLIC strips waitlist id & abbreviates player names on incoming_holds
    const t1Pub = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '1', venue_id: String(VENUE_A) },
    });
    expect(t1Pub.body.data.incoming_holds[0].id).toBeUndefined();
    expect(t1Pub.body.data.incoming_holds[0].player_name).toBe('Diana D.');

    // Idle Table 2 (status === 'available', 0 players): gets next_tournament!
    const t2Res = await call(tabletDataHandler, {
      method: 'GET',
      query: { table: '2', venue_id: String(VENUE_A) },
    });
    expect(t2Res.statusCode).toBe(200);
    expect(t2Res.body.data.next_tournament).toEqual({
      name: 'Nightly Bounty',
      scheduled_start: upcomingIso,
      buyin_amount: 120,
      buyin_fee: 25,
      variant: 'NLH',
    });

    // Helper defaults check
    expect(normalizeTabletOps(null)).toEqual({
      table_theme: 'cobalt-edge',
      table_background: 'black-diamond',
      default_tablet_language: 'en',
      idle_tablet_dim_minutes: 15,
      allow_freeroll_tablet_walkup_reg: false,
      auto_print_seat_ticket: false,
      unverified_alert_minutes: 10,
    });
  });
});

// ---------------------------------------------------------------------------
// 3. dealer-scan.js: Paired Tablet Push-In, Outgoing Clock-Out & Handoff Strip
// ---------------------------------------------------------------------------
describe('3. pages/api/tables/dealer-scan.js (One-Tap Badge Push-In & Handoff Summary)', () => {
  it('clocks out outgoing dealer rotation, starts incoming rotation, broadcasts dealer_push_in, returns handoff_summary, and enforces table lock', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T18:00:00Z'));
    const now = Date.now();
    const bizDate = businessDateKey(new Date(now), 'America/Chicago', 4);
    const db = seedRoom({
      commander_dealer_rotations: [
        {
          id: 'rot-out',
          venue_id: VENUE_A,
          dealer_id: UUID_DEALER,
          dealer_name: 'Dealer Dana',
          table_id: 'tbl-1',
          table_number: 1,
          started_at: new Date(now - 32 * MIN).toISOString(),
          ended_at: null,
          rotation_date: bizDate,
        },
        {
          id: 'rot-prev-today',
          venue_id: VENUE_A,
          dealer_id: UUID_DEALER_2,
          dealer_name: 'Dealer Devon',
          table_id: 'tbl-2',
          table_number: 2,
          started_at: new Date(now - 90 * MIN).toISOString(),
          ended_at: new Date(now - 60 * MIN).toISOString(),
          duration_minutes: 30,
          rotation_date: bizDate,
        },
      ],
      commander_table_sessions: [
        { id: 's-meal', venue_id: VENUE_A, table_number: 1, seat_number: 4, status: 'meal_break' },
      ],
      commander_floor_calls: [
        { id: 'fc-1', venue_id: VENUE_A, table_number: 1, status: 'pending', priority: 'normal', reason: 'chip_fill' },
      ],
      commander_waitlist: [
        { id: UUID_WL_1, venue_id: VENUE_A, status: 'called', notes: '[SEAT_HOLD:T1:S6]', player_name: 'Incoming Ivy' },
      ],
    });

    const tok1 = mintTablet(VENUE_A, 1, 2);

    // Wrong table rejected with 403
    const wrongTbl = await call(dealerScanHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { qr_code: 'DEALER-42-DEVON', table_number: 3 },
    });
    expect(wrongTbl.statusCode).toBe(403);

    // Valid push-in on Table 1
    const ok = await call(dealerScanHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { qr_code: 'DEALER-42-DEVON', table_number: 1 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data).toMatchObject({
      dealer_name: 'Dealer Devon',
      table_number: 1,
      handoff_summary: {
        outgoing_dealer_name: 'Dealer Dana',
        down_number: 2,
        meal_breaks: 1,
        pending_verify_count: 0,
        open_floor_calls: 1,
        incoming_holds: 1,
      },
    });
    // Outgoing rotation clocked out with duration_minutes
    const closedRot = db.tables.commander_dealer_rotations.find((r) => r.id === 'rot-out');
    expect(closedRot.ended_at).toBeTruthy();
    expect(closedRot.duration_minutes).toBeGreaterThanOrEqual(31);
    // New active rotation created for incoming dealer
    const activeNew = db.tables.commander_dealer_rotations.find((r) => r.dealer_id === UUID_DEALER_2 && r.ended_at === null);
    expect(activeNew).toBeTruthy();
    expect(activeNew.table_number).toBe(1);
    // Broadcast fired: the table tablets, then (2026-12-22) the wall TVs.
    const sent = broadcastPayloads();
    const isTv = (m) => String(m.topic || '').startsWith('commander-tv-venue-');
    expect(sent.filter((m) => !isTv(m)).at(-1)?.payload).toMatchObject({
      table_number: 1,
      reason: 'dealer_push_in',
    });
    expect(sent.filter(isTv).at(-1)).toMatchObject({
      event: 'dealer_rotation',
      payload: { event: 'dealer_rotation', reason: 'dealer_push_in' },
    });
  });
});

// ---------------------------------------------------------------------------
// 4. seat-hold-action.js: Tablet hold_arrived & hold_release_expired
// ---------------------------------------------------------------------------
describe('4. pages/api/floor/seat-hold-action.js (Tablet Incoming Holds & Security Boundaries)', () => {
  it('supports hold_arrived and hold_release_expired from paired tablet while blocking unexpired device releases, wrong tables, and device extend/pickup', async () => {
    const now = Date.now();
    const futureIso = new Date(now + 4 * MIN).toISOString();
    const pastIso = new Date(now - 3 * MIN).toISOString();

    const db = seedRoom({
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: 1, seat_number: 5, status: 'reserved', player_name: 'Diana Davis', away_status: null, away_since: new Date(now - 8 * MIN).toISOString() },
        { venue_id: VENUE_A, table_number: 1, seat_number: 8, status: 'reserved', player_name: 'Evan Evans', away_status: null, away_since: new Date(now - 1 * MIN).toISOString() },
      ],
      commander_waitlist: [
        { id: UUID_WL_1, venue_id: VENUE_A, player_name: 'Diana Davis', game_id: UUID_GAME_1, status: 'called', notes: '[SEAT_HOLD:T1:S5]', hold_expires_at: pastIso },
        { id: UUID_WL_2, venue_id: VENUE_A, player_name: 'Evan Evans', game_id: UUID_GAME_1, status: 'called', notes: '[SEAT_HOLD:T1:S8]', hold_expires_at: futureIso },
      ],
    });

    const tok1 = mintTablet(VENUE_A, 1, 2);
    const tok3 = mintTablet(VENUE_A, 3, 2);

    // Existing staff-only actions (`extend` and `pickup`) MUST reject paired devices with 401
    const devExtend = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'extend', table_number: 1, seat_number: 5 },
    });
    expect(devExtend.statusCode).toBe(401);

    const devPickup = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'pickup', table_number: 1, seat_number: 5 },
    });
    expect(devPickup.statusCode).toBe(401);

    // Wrong table rejected with 403
    const wrongTable = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok3 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 5, waitlist_id: UUID_WL_1 },
    });
    expect(wrongTable.statusCode).toBe(403);

    // Device CANNOT release an unexpired hold (409 HOLD_NOT_EXPIRED)
    const earlyDevRelease = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 8, waitlist_id: UUID_WL_2 },
    });
    expect(earlyDevRelease.statusCode).toBe(409);
    expect(earlyDevRelease.body.code).toBe('HOLD_NOT_EXPIRED');

    // Device CAN release an expired hold (marks waitlist 'passed' when release_status === 'no_show')
    const expiredDevRelease = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 5, waitlist_id: UUID_WL_1, release_status: 'no_show' },
    });
    expect(expiredDevRelease.statusCode).toBe(200);
    expect(expiredDevRelease.body).toMatchObject({
      released: true,
      waitlist_status: 'passed',
      marked_no_show: true,
    });
    expect(db.tables.commander_waitlist.find((w) => w.id === UUID_WL_1).status).toBe('passed');
    expect(db.tables.commander_table_seats.find((s) => s.seat_number === 5).status).toBe('empty');
    expect(db.tables.commander_audit_logs.at(-1).actor_type).toBe('api');
    expect(db.tables.commander_audit_logs.at(-1).metadata.actor_access).toBe('device');

    // Device CAN mark incoming hold arrived on Seat 8
    const arrivedRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 8, waitlist_id: UUID_WL_2 },
    });
    expect(arrivedRes.statusCode).toBe(200);
    expect(arrivedRes.body).toMatchObject({ arrived: true, table_number: 1, seat_number: 8, player_name: 'Evan Evans' });
    expect(db.tables.commander_waitlist.find((w) => w.id === UUID_WL_2).status).toBe('seated');
    expect(db.tables.commander_table_seats.find((s) => s.seat_number === 8)).toMatchObject({
      status: 'occupied',
      away_status: null,
    });
    expect(broadcastPayloads().at(-1)?.payload?.reason).toBe('seat_hold_arrived');

    // Staff CAN release an unexpired hold early; default release_status is 'passed'
    // (safe against Postgres commander_set_waitlist_deadlines() trigger) and explicit 'waiting' works on unexpired holds.
    const wl3 = '44444444-4444-4444-8444-444444444403';
    const wl4 = '44444444-4444-4444-8444-444444444404';
    db.tables.commander_waitlist.push(
      {
        id: wl3,
        venue_id: VENUE_A,
        player_name: 'Frank Early',
        game_id: UUID_GAME_1,
        status: 'called',
        notes: '[SEAT_HOLD:T1:S9]',
        hold_expires_at: futureIso,
      },
      {
        id: wl4,
        venue_id: VENUE_A,
        player_name: 'Grace BackToWait',
        game_id: UUID_GAME_1,
        status: 'called',
        notes: '[SEAT_HOLD:T1:S7]',
        hold_expires_at: futureIso,
      }
    );
    const staffEarlyRelease = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 9, waitlist_id: wl3 },
    });
    expect(staffEarlyRelease.statusCode).toBe(200);
    expect(db.tables.commander_waitlist.find((w) => w.id === wl3).status).toBe('passed');

    const staffReleaseToWaiting = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 7, waitlist_id: wl4, release_status: 'waiting' },
    });
    expect(staffReleaseToWaiting.statusCode).toBe(200);
    expect(db.tables.commander_waitlist.find((w) => w.id === wl4).status).toBe('waiting');
  });

  it('rejects tournament tables (400), fails closed on unlinked waitlist rows (403 WAITLIST_NOT_ON_TABLE), and blocks hold_arrived on live/paused/meal_break timed sessions or occupied/away seats (409 SEAT_OCCUPIED / 503)', async () => {
    const now = Date.now();
    const futureIso = new Date(now + 5 * MIN).toISOString();
    const wlUnlinked = '44444444-4444-4444-8444-444444444410';
    const wlTimedSeat = '44444444-4444-4444-8444-444444444411';
    const wlAwaySeat = '44444444-4444-4444-8444-444444444412';
    const wlPausedTableSeat = '44444444-4444-4444-8444-444444444413';

    const db = seedRoom({
      commander_waitlist: [
        { id: wlUnlinked, venue_id: VENUE_A, player_name: 'Unlinked Uli', game_id: null, status: 'called', notes: '', hold_expires_at: futureIso },
        { id: wlTimedSeat, venue_id: VENUE_A, player_name: 'Incoming Ian', game_id: UUID_GAME_1, status: 'called', notes: '[SEAT_HOLD:T1:S3]', hold_expires_at: futureIso },
        { id: wlAwaySeat, venue_id: VENUE_A, player_name: 'Incoming Ida', game_id: UUID_GAME_1, status: 'called', notes: '[SEAT_HOLD:T1:S4]', hold_expires_at: futureIso },
        { id: wlPausedTableSeat, venue_id: VENUE_A, player_name: 'Incoming Ira', game_id: UUID_GAME_1, status: 'called', notes: '[SEAT_HOLD:T1:S6]', hold_expires_at: futureIso },
      ],
      commander_table_sessions: [
        { id: 'sess-meal-3', venue_id: VENUE_A, table_number: 1, seat_number: 3, status: 'meal_break', player_name: 'Meal Break Mike' },
      ],
      commander_seats: [
        { id: 'seat-1', game_id: UUID_GAME_1, seat_number: 1, status: 'occupied', player_name: 'Seated Sam' },
        { id: 'seat-4', game_id: UUID_GAME_1, seat_number: 4, status: 'away', player_name: 'Away Alex' },
      ],
      commander_table_seats: [
        { venue_id: VENUE_A, table_number: 1, seat_number: 6, status: 'occupied', away_status: 'paused', player_name: 'Paused Pat' },
      ],
    });

    const tok1 = mintTablet(VENUE_A, 1, 2);
    const tok3 = mintTablet(VENUE_A, 3, 2);

    // 1. Tournament table (Table 3 has tournament_id) -> 400 TOURNAMENT_TABLE_UNSUPPORTED
    for (const act of ['hold_arrived', 'hold_release_expired']) {
      const tournRes = await call(seatHoldActionHandler, {
        method: 'POST',
        headers: { 'x-device-credential': tok3 },
        body: { action: act, table_number: 3, seat_number: 2, waitlist_id: wlUnlinked },
      });
      expect(tournRes.statusCode).toBe(400);
      expect(tournRes.body.code).toBe('TOURNAMENT_TABLE_UNSUPPORTED');
    }

    // 2. Unlinked waitlist row (no tag AND game_id === null) -> fail-closed 403 WAITLIST_NOT_ON_TABLE
    const unlinkedRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 2, waitlist_id: wlUnlinked },
    });
    expect(unlinkedRes.statusCode).toBe(403);
    expect(unlinkedRes.body.code).toBe('WAITLIST_NOT_ON_TABLE');

    // 3. Seat with live timed session (meal_break) -> 409 SEAT_OCCUPIED
    const mealBreakRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 3, waitlist_id: wlTimedSeat },
    });
    expect(mealBreakRes.statusCode).toBe(409);
    expect(mealBreakRes.body.code).toBe('SEAT_OCCUPIED');

    // 4. Seat with commander_seats.status === 'away' -> 409 SEAT_OCCUPIED
    const awaySeatRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 4, waitlist_id: wlAwaySeat },
    });
    expect(awaySeatRes.statusCode).toBe(409);
    expect(awaySeatRes.body.code).toBe('SEAT_OCCUPIED');

    // 5. Seat with commander_table_seats occupied + away_status='paused' (not 'held') -> 409 SEAT_OCCUPIED
    const pausedSeatRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 6, waitlist_id: wlPausedTableSeat },
    });
    expect(pausedSeatRes.statusCode).toBe(409);
    expect(pausedSeatRes.body.code).toBe('SEAT_OCCUPIED');

    // 6. Session query error -> fail closed 503
    db.failTables.commander_table_sessions = true;
    const dbErrRes = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: { 'x-device-credential': tok1 },
      body: { action: 'hold_arrived', table_number: 1, seat_number: 3, waitlist_id: wlTimedSeat },
    });
    expect(dbErrRes.statusCode).toBe(503);
    delete db.failTables.commander_table_sessions;
  });
});

// ---------------------------------------------------------------------------
// 5. floorAttention + attention.js: unverified_tournament_seat & tablet telemetry alerts
// ---------------------------------------------------------------------------
describe('5. Floor Attention Escalations (unverified_tournament_seat, tablet_low_battery, tablet_sync_degraded)', () => {
  it('flags unverified seated tournament entries past unverified_alert_minutes and low-battery/offline tablets on open tables', async () => {
    const now = Date.now();
    const issued = now - 3600000;
    const minAgo = (m) => new Date(now - m * MIN).toISOString();

    // Pure function tests
    const unvRows = unverifiedTournamentSeatRows({
      tournaments: [
        { id: UUID_TOURN, name: 'Main Event', status: 'running', actual_start: minAgo(30) },
        { id: 't-sched', name: 'Not Started', status: 'scheduled', actual_start: null },
      ],
      entries: [
        { id: 'e-overdue', tournament_id: UUID_TOURN, player_name: 'Overdue Owen', table_number: 3, seat_number: 4, status: 'seated', registered_at: minAgo(14), metadata: {} },
        { id: 'e-fresh', tournament_id: UUID_TOURN, player_name: 'Fresh Fran', table_number: 3, seat_number: 5, status: 'seated', registered_at: minAgo(5), metadata: {} },
        { id: 'e-verified', tournament_id: UUID_TOURN, player_name: 'Verified Val', table_number: 3, seat_number: 6, status: 'seated', registered_at: minAgo(20), metadata: { verified_at: minAgo(10) } },
        { id: 'e-sched', tournament_id: 't-sched', player_name: 'Scheduled Sam', table_number: 4, seat_number: 1, status: 'seated', registered_at: minAgo(20), metadata: {} },
      ],
    }, now, { unverifiedAlertMinutes: 10 });
    expect(unvRows).toHaveLength(1);
    expect(unvRows[0]).toMatchObject({
      kind: 'unverified_tournament_seat',
      href: `/commander/td/${UUID_TOURN}/tables?table=3`,
      tableNumber: 3,
      seatNumber: 4,
      elapsedMinutes: 14,
    });

    // Low-battery (<= 15% unplugged, priority high) & sync offline (priority medium) on open tables only
    const tabletsFeed = floorFeeds.find((f) => f.key === 'tablets');
    const devices = [
      { device_id: `paired-${VENUE_A}-table-1-v2-aaaa1111-${issued}`, last_heartbeat: minAgo(1), config: { telemetry: { battery_pct: 15, battery_charging: false, sync_mode: 'offline' } } },
      { device_id: `paired-${VENUE_A}-table-2-v2-bbbb2222-${issued}`, last_heartbeat: minAgo(1), config: { telemetry: { battery_pct: 8, battery_charging: false, sync_mode: 'offline' } } },
    ];
    const tables = [
      { id: 'tbl-1', table_number: 1, status: 'in_use' },
      { id: 'tbl-2', table_number: 2, status: 'available' }, // idle -> ignored
    ];
    const tabletAlerts = floorAttentionRows(tabletsFeed, { devices, tables }, false, now);
    expect(tabletAlerts).toEqual([
      expect.objectContaining({
        kind: 'tablet_low_battery',
        priority: 'high',
        href: '/commander/table-tablets?table=1',
      }),
      expect.objectContaining({
        kind: 'tablet_sync_degraded',
        priority: 'medium',
        href: '/commander/table-tablets?table=1',
      }),
    ]);
    expect(lowBatteryTabletRows(devices, null, tables)).toHaveLength(1);
    expect(syncDegradedTabletRows(devices, tables)).toHaveLength(1);

    // End-to-end GET /api/floor/attention returns both categories cleanly
    seedRoom({
      commander_tournaments: [
        { id: UUID_TOURN, venue_id: VENUE_A, name: 'Main Event', status: 'running', actual_start: minAgo(25) },
      ],
      commander_tournament_entries: [
        { id: 'e-1', tournament_id: UUID_TOURN, player_name: 'Unverified Uma', table_number: 3, seat_number: 2, status: 'seated', registered_at: minAgo(12), metadata: {} },
      ],
      commander_table_displays: [
        {
          venue_id: VENUE_A,
          device_id: `paired-${VENUE_A}-table-1-v2-aaaa1111-${issued}`,
          device_type: 'tablet',
          is_online: true,
          last_heartbeat: minAgo(1),
          config: { telemetry: { battery_pct: 11, battery_charging: false, sync_mode: 'offline' } },
        },
      ],
    });

    const attnRes = await call(attentionHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers: await staffHeader(FLOOR_A),
    });
    expect(attnRes.statusCode).toBe(200);
    expect(attnRes.body.unverified_tournament_alerts.rows).toHaveLength(1);
    expect(attnRes.body.unverified_tournament_alerts.rows[0].kind).toBe('unverified_tournament_seat');
    expect(attnRes.body.feeds.tablets.rows.map((r) => r.kind)).toEqual(
      expect.arrayContaining(['tablet_low_battery', 'tablet_sync_degraded'])
    );
  });
});

// ---------------------------------------------------------------------------
// 6. SettingsTabletOpsPanel + settings.js dynamic mount & sibling-preserving PUT
// ---------------------------------------------------------------------------
describe('6. SettingsTabletOpsPanel & pages/commander/settings.js', () => {
  it('mounts SettingsTabletOpsPanel dynamically in settings.js, renders all 5 Title Case controls, and preserves desk_customization siblings on PUT', async () => {
    const settingsSrc = readFileSync(join(ROOT, 'pages/commander/settings.js'), 'utf8');
    expect(settingsSrc).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\.\/\.\.\/src\/components\/commander\/settings\/SettingsTabletOpsPanel['"]\)/);
    expect(settingsSrc).toContain('SettingsTabletOpsPanel,');
    expect(readFileSync(join(ROOT, 'src/components/commander/settings/SettingsSecondarySections.jsx'), 'utf8')).toContain('<SettingsTabletOpsPanel');

    const panelSrc = readFileSync(join(ROOT, 'src/components/commander/settings/SettingsTabletOpsPanel.jsx'), 'utf8');
    expect(panelSrc).not.toContain('\u2014'); // zero em-dashes
    expect(panelSrc).not.toContain('\u2013'); // zero en-dashes

    const html = renderToStaticMarkup(
      React.createElement(SettingsTabletOpsPanel, {
        initialTabletOps: {
          allow_freeroll_tablet_walkup_reg: true,
          unverified_alert_minutes: 12,
          auto_print_seat_ticket: false,
          idle_tablet_dim_minutes: 30,
          default_tablet_language: 'es',
        },
        canManageSettings: true,
        settingsLoaded: true,
      })
    );
    expect(html).toContain('Allow Free-Roll Walk-Up QR Registration On Paired Tablets ($0 Events Only)');
    expect(html).toContain('Unverified Tournament Seat Alert (Minutes)');
    expect(html).toContain('Auto-Print Seat Ticket On Cage Tournament Registration');
    expect(html).toContain('Idle Table Tablet Dim Delay (Minutes)');
    expect(html).toContain('Default Table Tablet Language');
    expect(html).toContain('English');
    expect(html).toContain('Español');

    expect(normalizeTabletOpsConfig({ unverified_alert_minutes: 2, idle_tablet_dim_minutes: 500, default_tablet_language: 'fr' })).toEqual({
      table_theme: 'cobalt-edge',
      allow_freeroll_tablet_walkup_reg: false,
      unverified_alert_minutes: 10,
      auto_print_seat_ticket: false,
      idle_tablet_dim_minutes: 15,
      default_tablet_language: 'en',
    });

    expect(normalizeTabletOps({ tablet_ops: { table_background: '../bad' } }).table_background).toBe('black-diamond');
    expect(normalizeTabletOps({ tablet_ops: { table_background: 'emerald' } }).table_background).toBe('emerald');
    // End-to-end PUT /api/settings preserves sibling keys in desk_customization!
    const db = seedRoom();
    const putRes = await call(settingsApiHandler, {
      method: 'PUT',
      headers: await staffHeader(MGR_A),
      body: {
        desk_customization: {
          tablet_ops: {
            allow_freeroll_tablet_walkup_reg: false,
            unverified_alert_minutes: 15,
            auto_print_seat_ticket: true,
            idle_tablet_dim_minutes: 25,
            default_tablet_language: 'en',
          },
        },
      },
    });
    expect(putRes.statusCode).toBe(200);
    const storedDesk = db.tables.commander_venue_settings[0].desk_customization;
    expect(storedDesk.tablet_ops).toEqual({
      allow_freeroll_tablet_walkup_reg: false,
      unverified_alert_minutes: 15,
      auto_print_seat_ticket: true,
      idle_tablet_dim_minutes: 25,
      default_tablet_language: 'en',
    });
    expect(storedDesk.headerColor).toBe('#0A1829');
    expect(storedDesk.gameTypes).toEqual(['1/3 NLH']);
    expect(storedDesk.tc_config.device_credential_version).toBe(2);
    for (const [value, status] of [['../bad', 400], ['emerald', 200]]) {
      const saved = await call(settingsApiHandler, {
        method: 'PUT', headers: await staffHeader(MGR_A),
        body: { desk_customization: { tablet_ops: { table_background: value } } },
      });
      expect(saved.statusCode).toBe(status);
    }
    expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops)
      .toEqual({ ...storedDesk.tablet_ops, table_background: 'emerald' });
  });
});

describe('Club tablet preference write isolation', () => {
  const put = async (ops, venue = VENUE_A, staff = MGR_A) => call(settingsApiHandler, {
    method: 'PUT', headers: await staffHeader(staff), query: { venue_id: String(venue) },
    body: { desk_customization: { tablet_ops: ops } },
  });

  it('prevents a stale tab from applying artwork to a different signed-in club', async () => {
    const db = seedRoom();
    expect((await put({table_background: 'emerald'}, VENUE_B)).statusCode).toBe(409);
    expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops.table_background).toBeUndefined();
    expect((await put({table_background: 'emerald'}, VENUE_A, DEALER_A)).statusCode).toBe(403);
    expect((await put({idle_tablet_dim_minutes: [12]})).statusCode).toBe(400);
  });

  it('a single background change preserves a racing language preference and reaches the paired tablet', async () => {
    const db = seedRoom();
    const rpc = db.rpcHandlers.fn_commander_desk_patch;
    db.rpcHandlers.fn_commander_desk_patch = (args) => {
      if (args.p_path[0] === 'tablet_ops') {
        deskPatch(db, {p_venue_id: VENUE_A, p_path: ['tablet_ops','default_tablet_language'], p_value: 'en'});
      }
      return rpc(args);
    };
    const res = await put({table_background: 'emerald'});
    expect(res.statusCode).toBe(200);
    expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops)
      .toMatchObject({table_background: 'emerald', default_tablet_language: 'en'});
    const read = await call(tabletDataHandler, {method: 'GET', headers: await staffHeader(MGR_A), query: {table: '1', venue_id: String(VENUE_A)}});
    expect(read.statusCode).toBe(200);
    expect(read.body.data.tablet_ops).toMatchObject({table_background: 'emerald', default_tablet_language: 'en'});
  });

  it('a multi-setting save reports a conflict instead of overwriting a competing artwork choice', async () => {
    const db = seedRoom();
    const rpc = db.rpcHandlers.fn_commander_desk_patch;
    db.rpcHandlers.fn_commander_desk_patch = (args) => {
      if (args.p_path[0] === 'tablet_ops') {
        const row = db.tables.commander_venue_settings[0];
        row.desk_customization.tablet_ops.table_background = 'sapphire';
        row.updated_at = new Date(Date.now() + 1500).toISOString();
      }
      return rpc(args);
    };
    expect((await put({idle_tablet_dim_minutes: 40, default_tablet_language: 'en'})).statusCode).toBe(409);
    expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops)
      .toMatchObject({table_background: 'sapphire', default_tablet_language: 'es', idle_tablet_dim_minutes: 20});
  });

  it('persists all five table designs and rejects unsupported values without changing other settings', async () => {
    const db = seedRoom();
    const originalDesk = structuredClone(db.tables.commander_venue_settings[0].desk_customization);
    const designs = ['cobalt-edge', 'midnight-reserve', 'arena-command', 'emerald-club', 'arctic-steel'];
    for (const design of designs) {
      const result = await put({ table_theme: design });
      expect(result.statusCode).toBe(200);
      expect(result.body.data.desk_customization.tablet_ops.table_theme).toBe(design);
      expect(db.tables.commander_venue_settings[0].desk_customization).toEqual({
        ...originalDesk,
        tablet_ops: { ...originalDesk.tablet_ops, table_theme: design },
      });
    }
    for (const value of ['old-theme', '../arena-command', 'toString', null, {}, ['cobalt-edge']]) {
      expect((await put({ table_theme: value })).statusCode).toBe(400);
      expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops.table_theme).toBe('arctic-steel');
    }
  });

  it('preserves a concurrent background edit while saving the design and delivers the choice to tablet readers', async () => {
    const db = seedRoom();
    const rpc = db.rpcHandlers.fn_commander_desk_patch;
    db.rpcHandlers.fn_commander_desk_patch = (args) => {
      if (args.p_path[0] === 'tablet_ops') {
        deskPatch(db, { p_venue_id: VENUE_A, p_path: ['tablet_ops', 'table_background'], p_value: 'walnut' });
      }
      return rpc(args);
    };
    const saved = await put({ table_theme: 'midnight-reserve' });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.desk_customization.tablet_ops).toMatchObject({ table_theme: 'midnight-reserve', table_background: 'walnut' });
    const read = await call(tabletDataHandler, {
      method: 'GET', headers: await staffHeader(MGR_A), query: { table: '1', venue_id: String(VENUE_A) },
    });
    expect(read.statusCode).toBe(200);
    expect(read.body.data.tablet_ops).toMatchObject({ table_theme: 'midnight-reserve', table_background: 'walnut' });
  });

  it('keeps venue design changes manager-scoped and never writes defaults on an ordinary tablet read', async () => {
    const db = seedRoom();
    expect((await put({ table_theme: 'emerald-club' }, VENUE_B)).statusCode).toBe(409);
    expect((await put({ table_theme: 'emerald-club' }, VENUE_A, DEALER_A)).statusCode).toBe(403);
    const read = await call(tabletDataHandler, {
      method: 'GET', headers: await staffHeader(MGR_A), query: { table: '1', venue_id: String(VENUE_A) },
    });
    expect(read.statusCode).toBe(200);
    expect(read.body.data.tablet_ops.table_theme).toBe('cobalt-edge');
    expect(db.tables.commander_venue_settings[0].desk_customization.tablet_ops.table_theme).toBeUndefined();
  });
});
