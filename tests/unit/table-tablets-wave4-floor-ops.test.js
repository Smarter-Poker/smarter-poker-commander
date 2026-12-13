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
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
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

    // Valid floor request returns exact locked shape with 15-min expiry and signed credentials
    const okSheet = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_pairing_sheet', venue_id: VENUE_A, table_numbers: [3, 1] },
    });
    expect(okSheet.statusCode).toBe(200);
    expect(okSheet.body.data.venue_id).toBe(VENUE_A);
    expect(Date.parse(okSheet.body.data.expires_at) - Date.now()).toBeGreaterThan(10 * MIN);
    expect(Date.parse(okSheet.body.data.expires_at) - Date.now()).toBeLessThanOrEqual(16 * MIN);
    expect(okSheet.body.data.items).toHaveLength(2);
    expect(okSheet.body.data.items[0]).toMatchObject({
      table_number: 1,
      table_name: 'Table 1',
      expires_at: okSheet.body.data.expires_at,
    });
    expect(okSheet.body.data.items[0].qr_url).toContain('/commander/tablet/1?venue=42&pair=');
    const parsedCred = dc.parseDeviceCredential(okSheet.body.data.items[0].pairing_code);
    expect(parsedCred.credential.table_number).toBe(1);

    // Fleet power mode dim + broadcast
    const powerRes = await call(deviceTokenHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'fleet_power_mode', venue_id: VENUE_A, mode: 'dim', table_numbers: [1, 2] },
    });
    expect(powerRes.statusCode).toBe(200);
    expect(powerRes.body.data).toMatchObject({ mode: 'dim', count: 2 });
    expect(broadcastPayloads().at(-1)?.payload?.reason).toBe('fleet_power_mode:dim');
  });
});

// ---------------------------------------------------------------------------
// 2. tablet-data.js: Moves, Runners, Holds, High Hand Ticker, Next Tournament, Ops & PII
// ---------------------------------------------------------------------------
describe('2. pages/api/dealer/tablet-data.js (Wave 4 Feeds & VIEW_PUBLIC PII Stripping)', () => {
  it('returns tournament moves, runner_requests, high_hand_ticker, tablet_ops and strips PII on VIEW_PUBLIC', async () => {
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
          id: 'hh-1',
          venue_id: VENUE_A,
          player_name: 'Charlie Clark',
          hand_rank: 'Four Of A Kind Aces',
          prize_amount: 500,
          table_number: 1,
          status: 'verified',
          verified_at: recentIso,
          created_at: recentIso,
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
    // Broadcast fired
    expect(broadcastPayloads().at(-1)?.payload).toMatchObject({
      table_number: 1,
      reason: 'dealer_push_in',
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
        { venue_id: VENUE_A, table_number: 1, seat_number: 5, status: 'reserved', player_name: 'Diana Davis', away_status: 'held', away_since: new Date(now - 8 * MIN).toISOString() },
        { venue_id: VENUE_A, table_number: 1, seat_number: 8, status: 'reserved', player_name: 'Evan Evans', away_status: 'held', away_since: new Date(now - 1 * MIN).toISOString() },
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

    // Staff CAN release an unexpired hold early
    const wl3 = '44444444-4444-4444-8444-444444444403';
    db.tables.commander_waitlist.push({
      id: wl3,
      venue_id: VENUE_A,
      player_name: 'Frank Early',
      game_id: UUID_GAME_1,
      status: 'called',
      notes: '[SEAT_HOLD:T1:S9]',
      hold_expires_at: futureIso,
    });
    const staffEarlyRelease = await call(seatHoldActionHandler, {
      method: 'POST',
      headers: await staffHeader(FLOOR_A),
      body: { action: 'hold_release_expired', table_number: 1, seat_number: 9, waitlist_id: wl3 },
    });
    expect(staffEarlyRelease.statusCode).toBe(200);
    expect(db.tables.commander_waitlist.find((w) => w.id === wl3).status).toBe('waiting');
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
    expect(settingsSrc).toContain("<SettingsTabletOpsPanel");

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
      allow_freeroll_tablet_walkup_reg: false,
      unverified_alert_minutes: 10,
      auto_print_seat_ticket: false,
      idle_tablet_dim_minutes: 15,
      default_tablet_language: 'en',
    });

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
  });
});
