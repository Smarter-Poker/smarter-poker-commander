/**
 * Wave 3 Lane 1: Physical Tablet Client, Wake Lock, Battery Telemetry, Ping,
 * Revocation Recovery & Floor-To-Table Directives
 *
 * Covers:
 *   1. Shared tablet hooks & pure helpers (`src/lib/commander/tabletDeviceHooks.js`)
 *      including Battery Status telemetry, 90s/20s ping alert logic, race-safe
 *      stale-401 revocation guard, and visibility-aware wake lock.
 *   2. `pages/api/dealer/tablet-data.js` battery config merge (feeding both
 *      readiness-check and floorAttention <15% unplugged alerts), ping_requested_at,
 *      active_directives, preview/public isolation, and `code: 'device_revoked'`
 *      + `reassigned_to_table` propagation.
 *   3. `pages/api/floor/directives.js` GET / POST / PATCH (acknowledge + dismiss)
 *      with CAS persistence, 60-min auto-expiry, 50-item bounding, strict device
 *      table/venue binding (403 on mismatch), floor permission gating, and audit log.
 *   4. UI rendering & wiring for `TableDirectiveModal.jsx`, `TabletFleetPanels.jsx`,
 *      `pages/commander/table-tablets.js`, `pages/commander/tablet/[tableNumber].js`,
 *      and `pages/commander/dealer/[tableNumber].js`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';
import { deskPatch } from './helpers/cmdRpcHarness';

globalThis.React = React;
process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave3-lane1-test-staff-session-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'wave3-lane1-test-service-key';

const auditSpy = vi.fn(async () => {});
let db = makeDb();

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (t) => db.client.from(t),
    rpc: (f, p) => db.client.rpc(f, p),
    auth: { getUser: (t) => db.client.auth.getUser(t) },
  }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t) => db.client.from(t),
    rpc: (f, p) => db.client.rpc(f, p),
    auth: { getUser: (t) => db.client.auth.getUser(t) },
  }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: (...args) => auditSpy(...args) }));

const { signStaffSession } = await import('../../src/lib/commander/auth');
const dc = await import('../../src/lib/commander/deviceCredential');
const {
  normalizeBatteryReading,
  appendBatteryQueryParams,
  buildBatteryHeaders,
  isFreshPingTimestamp,
  parseRevocationResponse,
  createGuardedTabletFetch,
  useTabletBatteryTelemetry,
  useTabletPingAlert,
  useTabletRevocationGuard,
  useScreenWakeLock,
  useTabletOnlineStatus,
} = await import('../../src/lib/commander/tabletDeviceHooks.js');
const { getDeviceCredential } = await import('../../src/lib/commander/deviceCredentialClient.js');
const { default: deviceToken } = await import('../../pages/api/dealer/device-token.js');
const {
  default: tabletData,
  parseBatteryTelemetry,
  resolveTablePing,
} = await import('../../pages/api/dealer/tablet-data.js');
const {
  default: directivesApi,
  compactDirectives,
  filterActiveDirectivesForTable,
  MAX_STORED_DIRECTIVES,
} = await import('../../pages/api/floor/directives.js');
const { evaluateTabletFleet } = await import('../../pages/api/floor/readiness-check.js');
const { lowBatteryTabletRows } = await import('../../src/lib/commander/floorAttention.js');
const {
  default: TableDirectiveModal,
  DIRECTIVE_QUICK_PRESETS,
  resolveDirectiveTargetTables,
} = await import('../../src/components/commander/tablets/TableDirectiveModal.jsx');
const { default: TabletFleetPanels } = await import('../../src/components/commander/tablets/TabletFleetPanels.jsx');

const ROOT = join(__dirname, '..', '..');
const ROOM_A = 77;
const ROOM_B = 88;

const DEALER_A = { id: '11111111-1111-4111-8111-111111111111', venue_id: ROOM_A, role: 'dealer', display_name: 'Dealer Dana' };
const BRUSH_A = { id: '44444444-4444-4444-8444-444444444444', venue_id: ROOM_A, role: 'brush', display_name: 'Brush Blair' };
const FLOOR_A = { id: '22222222-2222-4222-8222-222222222222', venue_id: ROOM_A, role: 'floor', display_name: 'Floor Frankie' };
const MANAGER_A = { id: '33333333-3333-4333-8333-333333333333', venue_id: ROOM_A, role: 'manager', display_name: 'Manager Morgan' };

const staffHeader = (row) => JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role }));

function createRoomStore(initialDesk = {}) {
  return {
    tables: {
      commander_venue_settings: [
        {
          venue_id: ROOM_A,
          room_open: true,
          venue_type: 'texas',
          updated_at: '2026-12-12T00:00:00.000Z',
          desk_customization: {
            keep_unrelated: 'preserved',
            tc_config: { device_credential_version: 1, ...(initialDesk.tc_config || {}) },
            ...initialDesk,
          },
        },
      ],
    },
  };
}

function seedRoom(store, { existingDisplayConfig = null, auditRows = [] } = {}) {
  db = makeDb();
  auditSpy.mockClear();
  db.on('commander_staff', staffRows([DEALER_A, BRUSH_A, FLOOR_A, MANAGER_A]));
  db.on('commander_venue_settings', () => {
    const row = store.tables.commander_venue_settings[0];
    return { data: row ? JSON.parse(JSON.stringify(row)) : null, error: null };
  });
  db.rpcHandler = (fn, params) => (
    fn === 'fn_commander_desk_patch'
      ? { data: deskPatch(store, params), error: null }
      : { data: null, error: null }
  );
  db.on('commander_tables', (calls) => {
    const tNum = filterValue(calls, 'eq', 'table_number') || 3;
    return {
      data: [{ id: `tbl-${tNum}`, venue_id: ROOM_A, table_number: tNum, max_seats: 9, mode: 'cash', status: 'in_use', game_type: 'NLH', stakes: '1/3' }],
      error: null,
    };
  });
  db.on('commander_table_sessions', () => ({ data: [], error: null }));
  db.on('commander_dealer_rotations', () => ({ data: [], error: null }));
  db.on('commander_high_hands', () => ({ data: [], error: null }));
  db.on('commander_table_seats', () => ({ data: [], error: null }));
  db.on('commander_promotions', () => ({ data: [], error: null }));
  db.on('commander_club_announcements', () => ({ data: [], error: null }));
  db.on('commander_waitlist', () => ({ data: [], error: null }));
  db.on('commander_floor_calls', () => ({ data: [], error: null }));
  db.on('commander_service_requests', () => ({ data: [], error: null }));
  db.on('poker_venues', () => ({ data: { name: 'Wave 3 Room' }, error: null }));
  db.on('commander_audit_logs', () => ({ data: auditRows, error: null }));
  db.on('commander_table_displays', (_calls, op) => (
    op === 'select'
      ? { data: existingDisplayConfig ? { config: existingDisplayConfig } : null, error: null }
      : { data: null, error: null }
  ));
}

const callApi = (handler, { method = 'GET', headers = {}, body, query = {}, url = '/api/test' } = {}) => {
  const res = makeRes();
  return handler({ method, headers, body, query, url }, res).then(() => res);
};

const mintTablet = (venueId, tableNumber, version = 1, pairingId = null) => dc.signDeviceCredential({
  kind: 'tablet',
  venue_id: venueId,
  table_number: tableNumber,
  version,
  pairing_id: pairingId,
});

describe('1. Shared tablet hooks & race-safe revocation helpers (tabletDeviceHooks.js)', () => {
  it('exports all 5 required hooks and normalizes battery telemetry with clean Safari fallback', () => {
    expect(typeof useTabletBatteryTelemetry).toBe('function');
    expect(typeof useTabletPingAlert).toBe('function');
    expect(typeof useTabletRevocationGuard).toBe('function');
    expect(typeof useScreenWakeLock).toBe('function');
    expect(typeof useTabletOnlineStatus).toBe('function');

    expect(normalizeBatteryReading({ level: 0.424, charging: false })).toEqual({ batteryPct: 42, isCharging: false });
    expect(normalizeBatteryReading({ level: 1.5, charging: true })).toEqual({ batteryPct: 100, isCharging: true });
    expect(normalizeBatteryReading(null)).toEqual({ batteryPct: null, isCharging: null });

    expect(appendBatteryQueryParams('/api/commander/dealer/tablet-data?table=3', { batteryPct: 14, isCharging: false }))
      .toBe('/api/commander/dealer/tablet-data?table=3&battery_pct=14&is_charging=0');
    expect(appendBatteryQueryParams('/api/commander/dealer/tablet-data?table=3', { batteryPct: null, isCharging: null }))
      .toBe('/api/commander/dealer/tablet-data?table=3');
    expect(buildBatteryHeaders({ batteryPct: 88, isCharging: true })).toEqual({
      'x-tablet-battery-pct': '88',
      'x-tablet-charging': '1',
    });
  });

  it('isFreshPingTimestamp accepts unseen pings within 90s and ignores acked or stale pings', () => {
    const now = Date.parse('2026-12-12T16:00:00.000Z');
    const fresh = '2026-12-12T15:59:15.000Z'; // 45s ago
    const stale = '2026-12-12T15:58:00.000Z'; // 120s ago
    expect(isFreshPingTimestamp(fresh, null, now)).toBe(true);
    expect(isFreshPingTimestamp(fresh, fresh, now)).toBe(false);
    expect(isFreshPingTimestamp(stale, null, now)).toBe(false);
    expect(isFreshPingTimestamp('', null, now)).toBe(false);
    expect(isFreshPingTimestamp('not-a-date', null, now)).toBe(false);
  });

  it('parseRevocationResponse recognizes machine-readable revocation and reassignment metadata', () => {
    expect(parseRevocationResponse(401, {
      code: 'device_revoked',
      reassigned_to_table: 9,
      error: { code: 'DEVICE_CREDENTIAL_REVOKED', message: 'Tablet Unpaired' },
    })).toEqual({
      isRevoked: true,
      code: 'device_revoked',
      reason: 'Tablet Unpaired',
      reassignedToTable: 9,
    });
    expect(parseRevocationResponse(403, { error: { code: 'WRONG_TABLE', message: 'Wrong Table' } }).isRevoked).toBe(true);
    expect(parseRevocationResponse(200, { success: true }).isRevoked).toBe(false);
    expect(parseRevocationResponse(403, { error: { code: 'FORBIDDEN', message: 'Other' } }).isRevoked).toBe(false);
  });

  it('createGuardedTabletFetch never lets a stale delayed 401 overwrite a freshly paired credential', async () => {
    const storage = new Map();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, v),
      },
    });
    const setTok = (tok) => storage.set('commander_device_credentials_v1', JSON.stringify({ '77:3': { token: tok } }));

    try {
      // Case A: fresh token paired while old request was in flight -> ignore stale 401 and retry with fresh token
      setTok('old-token');
      const onRevokedA = vi.fn();
      const fetchA = vi.fn()
        .mockImplementationOnce(async () => {
          setTok('fresh-token');
          return Response.json({ success: false, code: 'device_revoked', error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 });
        })
        .mockResolvedValueOnce(Response.json({ success: true, data: { access: 'device' } }, { status: 200 }));

      const resA = await createGuardedTabletFetch({ venueId: 77, tableNumber: 3, onRevoked: onRevokedA, fetchImpl: fetchA })('/api/test');
      expect(resA.status).toBe(200);
      expect(onRevokedA).not.toHaveBeenCalled();
      expect(getDeviceCredential(77, 3)).toBe('fresh-token');
      expect(fetchA.mock.calls[1][1].headers['x-device-credential']).toBe('fresh-token');

      // Case B: active token itself revoked -> notifies onRevoked and returns 401 so UI enters revoked screen
      setTok('revoked-active-token');
      const onRevokedB = vi.fn();
      const fetchB = vi.fn().mockResolvedValueOnce(
        Response.json({ success: false, code: 'device_revoked', reassigned_to_table: 8, error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 })
      );
      const resB = await createGuardedTabletFetch({ venueId: 77, tableNumber: 3, onRevoked: onRevokedB, fetchImpl: fetchB })('/api/test');
      expect(resB.status).toBe(401);
      expect(onRevokedB).toHaveBeenCalledTimes(1);
      expect(onRevokedB).toHaveBeenCalledWith(401, expect.objectContaining({ code: 'device_revoked', reassigned_to_table: 8 }), 'revoked-active-token');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('2. GET /api/dealer/tablet-data battery telemetry, ping, directives & revocation', () => {
  it('merges validated battery telemetry into commander_table_displays.config and lights up readiness + floorAttention', async () => {
    const store = createRoomStore();
    seedRoom(store, { existingDisplayConfig: { custom_flag: true } });
    const token = mintTablet(ROOM_A, 3, 1, 'abcd1111ef222233');

    const res = await callApi(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A), battery_pct: '12', is_charging: '0' },
      headers: { 'x-device-credential': token },
    });
    expect(res.statusCode).toBe(200);

    const writes = db.writes('commander_table_displays');
    expect(writes).toHaveLength(1);
    const upsertedRow = writes[0].calls.find((c) => c[0] === 'upsert')?.[1];
    expect(upsertedRow.config).toMatchObject({
      custom_flag: true,
      battery_pct: 12,
      battery_level: 12,
      is_charging: false,
      battery_charging: false,
    });
    expect(upsertedRow.config.battery_reported_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // End-to-end consumer check: readiness-check + floorAttention both trigger <15% unplugged low-battery alerts!
    const fleet = evaluateTabletFleet({
      venueId: ROOM_A,
      settingsRow: store.tables.commander_venue_settings[0],
      displayRows: [upsertedRow],
    });
    expect(fleet.low_battery).toBe(1);
    expect(fleet.details[0]).toMatchObject({ table_number: 3, battery_pct: 12, low_battery: true });

    const attnLow = lowBatteryTabletRows([upsertedRow]);
    expect(attnLow).toHaveLength(1);
    expect(attnLow[0].label).toBe('Table 3 Tablet Low Battery (12%)');

    // Also accepts header-based battery telemetry and clamps values 0..100
    expect(parseBatteryTelemetry({ query: {}, headers: { 'x-tablet-battery-pct': '135', 'x-tablet-charging': 'true' } }))
      .toEqual({ hasBattery: true, battery_pct: 100, is_charging: true });
    expect(parseBatteryTelemetry({ query: { battery_pct: '-10', is_charging: 'false' }, headers: {} }))
      .toEqual({ hasBattery: true, battery_pct: 0, is_charging: false });
  });

  it('never writes battery telemetry on preview=1 or anonymous/staff requests', async () => {
    const store = createRoomStore();
    seedRoom(store);
    const token = mintTablet(ROOM_A, 4, 1, 'eeee4444ffff5555');

    const previewRes = await callApi(tabletData, {
      query: { table: '4', venue_id: String(ROOM_A), preview: '1', battery_pct: '9', is_charging: '0' },
      headers: { 'x-device-credential': token },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body.data.dealer_requests).toBeUndefined();
    expect(db.writes('commander_table_displays')).toHaveLength(0);

    const anonRes = await callApi(tabletData, {
      query: { table: '4', venue_id: String(ROOM_A), battery_pct: '9', is_charging: '0' },
    });
    expect(anonRes.statusCode).toBe(200);
    expect(anonRes.body.data.dealer_requests).toBeUndefined();
    expect(anonRes.body.data.ping_requested_at).toBeNull();
    expect(anonRes.body.data.active_directives).toEqual([]);
    expect(db.writes('commander_table_displays')).toHaveLength(0);
  });

  it('returns ping_requested_at matching device-token PATCH ping and filters active_directives for this table', async () => {
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 30 * 60_000).toISOString();
    const expiredIso = new Date(Date.now() - 5 * 60_000).toISOString();
    const store = createRoomStore({
      floor_directives: [
        { id: 'd-all', target_tables: 'all', message: 'Last 3 Hands Before Table Break', priority: 'urgent', status: 'active', acks: {}, created_at: nowIso, expires_at: futureIso, sent_by_name: 'Floor Frankie' },
        { id: 'd-t3', target_tables: [3], message: 'Hold Seat - Player At Cage', priority: 'normal', status: 'active', acks: {}, created_at: nowIso, expires_at: futureIso, sent_by_name: 'Floor Frankie' },
        { id: 'd-acked', target_tables: [3], message: 'Already Acked', priority: 'normal', status: 'active', acks: { '3': { table_number: 3, acknowledged_at: nowIso } }, created_at: nowIso, expires_at: futureIso, sent_by_name: 'Floor Frankie' },
        { id: 'd-other', target_tables: [9], message: 'Table 9 Only', priority: 'normal', status: 'active', acks: {}, created_at: nowIso, expires_at: futureIso, sent_by_name: 'Floor Frankie' },
        { id: 'd-expired', target_tables: [3], message: 'Old Expired', priority: 'normal', status: 'active', acks: {}, created_at: expiredIso, expires_at: expiredIso, sent_by_name: 'Floor Frankie' },
      ],
    });
    seedRoom(store);

    db.on('commander_floor_calls', calls => {
      if (Number(filterValue(calls, 'eq', 'venue_id')) === ROOM_A &&
          filterValue(calls, 'eq', 'table_number') === 3 &&
          filterValue(calls, 'in', 'reason')?.includes('brush') &&
          filterValue(calls, 'in', 'status')?.includes('acknowledged')) {
        return { data: [{ id: 'request', reason: 'brush', status: 'acknowledged' }], error: null };
      }
      return { data: [], error: null };
    });
    // Issue real ping via device-token PATCH
    const pingRes = await callApi(deviceToken, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { action: 'ping', table_number: 3 },
    });
    expect(pingRes.statusCode).toBe(200);

    const token3 = mintTablet(ROOM_A, 3, 1, '1234abcd5678ef90');
    const res = await callApi(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A) },
      headers: { 'x-device-credential': token3 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.dealer_requests).toEqual([{ id: 'request', reason: 'brush', status: 'acknowledged' }]);
    expect(res.body.data.ping_requested_at).toBe(pingRes.body.data.ping_requested_at);
    expect(res.body.data.active_directives.map((d) => d.id)).toEqual(['d-all', 'd-t3']);

    // Device-targeted ping only matches that pairing id
    expect(resolveTablePing({ tc_config: { tablet_pings: { '3': { device_id: 'other11122223333', ping_requested_at: nowIso } } } }, 3, '1234abcd5678ef90')).toBeNull();
    expect(resolveTablePing({ tc_config: { tablet_pings: { '3': { device_id: '1234abcd5678ef90', ping_requested_at: nowIso } } } }, 3, '1234abcd5678ef90')).toBe(nowIso);
  });

  it('propagates machine-readable code: device_revoked and reassigned_to_table while keeping error.code DEVICE_CREDENTIAL_REVOKED', async () => {
    const store = createRoomStore({
      tc_config: {
        device_credential_version: 1,
        revoked_device_ids: { 'deadbeef12345678': new Date().toISOString() },
      },
    });
    seedRoom(store, {
      auditRows: [
        { metadata: { revoked_device_id: 'deadbeef12345678', from_table: 3, to_table: 11 }, created_at: new Date().toISOString() },
      ],
    });

    const revokedTok = mintTablet(ROOM_A, 3, 1, 'deadbeef12345678');
    const res = await callApi(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A) },
      headers: { 'x-device-credential': revokedTok },
    });
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('device_revoked');
    expect(res.body.revoked).toBe(true);
    expect(res.body.reassigned_to_table).toBe(11);
    expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(res.body.error.reassigned_to_table).toBe(11);
  });

  it('never leaks table ping_requested_at or active_directives to lobby kiosk credentials and skips config overwrite on display read error', async () => {
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 30 * 60_000).toISOString();
    const store = createRoomStore({
      tc_config: {
        device_credential_version: 1,
        tablet_pings: { '3': { ping_requested_at: nowIso } },
      },
      floor_directives: [
        { id: 'd-t3', target_tables: [3], message: 'Secret Floor Note', priority: 'urgent', status: 'active', acks: {}, created_at: nowIso, expires_at: futureIso, sent_by_name: 'Floor Frankie' },
      ],
    });
    seedRoom(store);

    // 1. Lobby kiosk credential must NOT receive table-scoped ping or directives
    const kioskToken = dc.signDeviceCredential({
      venue_id: ROOM_A,
      kind: 'kiosk',
      version: 1,
      pairing_id: 'abcd1234ef567890',
    });
    const kioskRes = await callApi(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A) },
      headers: { 'x-device-credential': kioskToken },
    });
    expect(kioskRes.statusCode).toBe(200);
    expect(kioskRes.body.data.dealer_requests).toBeUndefined();
    expect(kioskRes.body.data.ping_requested_at).toBeNull();
    expect(kioskRes.body.data.active_directives).toEqual([]);

    // 2. Transient display config read error must NOT overwrite config with {}
    const origFrom = db.client.from.bind(db.client);
    const writes = [];
    db.client.from = (table) => {
      if (table === 'commander_table_displays') {
        const b = {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: { message: 'transient read failure' } }),
              }),
              maybeSingle: async () => ({ data: null, error: { message: 'transient read failure' } }),
            }),
          }),
          upsert: (payload) => {
            writes.push({ op: 'upsert', payload });
            return Promise.resolve({ data: [payload], error: null });
          },
          update: (payload) => {
            writes.push({ op: 'update', payload });
            return {
              eq: () => ({
                eq: () => ({
                  lt: () => Promise.resolve({ data: [payload], error: null }),
                  then: (r) => r({ data: [payload], error: null }),
                }),
              }),
            };
          },
        };
        return b;
      }
      return origFrom(table);
    };
    const tokErr = mintTablet(ROOM_A, 3, 1, '9988776655443322');
    const errRes = await callApi(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A), battery_pct: '42', is_charging: '0' },
      headers: { 'x-device-credential': tokErr },
    });
    expect(errRes.statusCode).toBe(200);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes[0].payload.config).toBeUndefined();
  });
});

describe('3. GET / POST / PATCH /api/floor/directives', () => {
  beforeEach(() => {
    const store = createRoomStore();
    seedRoom(store);
  });

  it('POST enforces floor permissions, validates payload, persists via CAS, preserves desk keys, and audits floor_directive_sent', async () => {
    const store = createRoomStore();
    seedRoom(store);

    // Unauthenticated rejected 401
    const unauth = await callApi(directivesApi, { method: 'POST', body: { target_tables: [3], message: 'Test' } });
    expect(unauth.statusCode).toBe(401);

    // Dealer & Brush denied 403 by default floor permissions
    const dealerDenied = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(DEALER_A) },
      body: { target_tables: [3], message: 'Dealer Attempt' },
    });
    expect(dealerDenied.statusCode).toBe(403);

    const brushDenied = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(BRUSH_A) },
      body: { target_tables: [3], message: 'Brush Attempt' },
    });
    expect(brushDenied.statusCode).toBe(403);

    // Cross-venue rejected 403
    const crossVenue = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { venue_id: ROOM_B, target_tables: [3], message: 'Wrong Room' },
    });
    expect(crossVenue.statusCode).toBe(403);

    // Validation guards (empty message, >200 chars, bad ttl)
    expect((await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { target_tables: [3], message: '   ' },
    })).statusCode).toBe(400);

    expect((await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { target_tables: [3], message: 'x'.repeat(201) },
    })).statusCode).toBe(400);

    expect((await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { target_tables: [3], message: 'Hold Seat', ttl_minutes: 999 },
    })).statusCode).toBe(400);

    // Floor staff sends valid urgent directive
    const okRes = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: {
        target_tables: [5, 3, 5],
        message: 'Last 3 Hands Before Table Break',
        priority: 'urgent',
        preset_key: 'last_three_hands',
        ttl_minutes: 45,
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.getHeader('cache-control')).toBe('private, no-store');
    expect(okRes.body.data.directive).toMatchObject({
      target_tables: [3, 5],
      message: 'Last 3 Hands Before Table Break',
      priority: 'urgent',
      preset_key: 'last_three_hands',
      status: 'active',
      sent_by_name: 'Floor Frankie',
    });
    expect(store.tables.commander_venue_settings[0].desk_customization.keep_unrelated).toBe('preserved');
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'floor_directive_sent' }),
      expect.objectContaining({ venueId: ROOM_A, targetId: okRes.body.data.directive.id })
    );
  });

  it('enforces strict device-token scoping on GET & PATCH acknowledge (403 on wrong table/venue/dismiss) and supports staff dismiss', async () => {
    const store = createRoomStore();
    seedRoom(store);

    const postRes = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(MANAGER_A) },
      body: { target_tables: [3, 4], message: 'Color Up Green Chips', priority: 'normal' },
    });
    const dirId = postRes.body.data.directive.id;

    const tokT3 = mintTablet(ROOM_A, 3, 1, 'aaaa111122223333');
    const tokT9 = mintTablet(ROOM_A, 9, 1, 'bbbb444455556666');

    // Table 3 device reads its own directive
    const getT3 = await callApi(directivesApi, {
      method: 'GET',
      headers: { 'x-device-credential': tokT3 },
    });
    expect(getT3.statusCode).toBe(200);
    expect(getT3.body.data.active).toHaveLength(1);
    expect(getT3.body.data.active[0].id).toBe(dirId);

    // Table 3 device cannot read Table 4 or another venue
    const wrongTableGet = await callApi(directivesApi, {
      method: 'GET',
      query: { table_number: '4' },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(wrongTableGet.statusCode).toBe(403);

    const wrongVenueGet = await callApi(directivesApi, {
      method: 'GET',
      query: { venue_id: String(ROOM_B) },
      headers: { 'x-device-credential': tokT3 },
    });
    expect(wrongVenueGet.statusCode).toBe(403);

    // Table 3 device cannot acknowledge Table 4 (403 fail closed)
    const wrongTableAck = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'acknowledge', directive_id: dirId, table_number: 4 },
    });
    expect(wrongTableAck.statusCode).toBe(403);

    // Table 9 device cannot acknowledge a directive not targeting Table 9 (403)
    const untargetedAck = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT9 },
      body: { action: 'acknowledge', directive_id: dirId, table_number: 9 },
    });
    expect(untargetedAck.statusCode).toBe(403);

    // Device token cannot dismiss room-wide (401 - staff session required)
    const deviceDismiss = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'dismiss', directive_id: dirId },
    });
    expect(deviceDismiss.statusCode).toBe(401);

    // Table 3 device acknowledges its own table cleanly!
    const ackOk = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT3 },
      body: { action: 'acknowledge', directive_id: dirId, table_number: 3 },
    });
    expect(ackOk.statusCode).toBe(200);
    expect(ackOk.body.data.directive.acks['3']).toMatchObject({
      table_number: 3,
      acknowledged_by: 'Table 3 Tablet',
      acknowledged_by_type: 'device',
    });

    // Now tablet-data for Table 3 hides it, while Table 4 still sees it!
    const td3 = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tokT3 } });
    expect(td3.body.data.active_directives).toEqual([]);
    const tokT4 = mintTablet(ROOM_A, 4, 1, 'cccc777788889999');
    const td4 = await callApi(tabletData, { query: { table: '4' }, headers: { 'x-device-credential': tokT4 } });
    expect(td4.body.data.active_directives.map((d) => d.id)).toEqual([dirId]);

    // Staff dismisses room-wide; Table 4 no longer sees it
    const dismissRes = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { action: 'dismiss', directive_id: dirId },
    });
    expect(dismissRes.statusCode).toBe(200);
    expect(dismissRes.body.data.active).toEqual([]);
    expect(dismissRes.body.data.recent[0].status).toBe('dismissed');

    // Acknowledging an already dismissed directive fails closed 409
    const ackDismissed = await callApi(directivesApi, {
      method: 'PATCH',
      headers: { 'x-device-credential': tokT4 },
      body: { action: 'acknowledge', directive_id: dirId, table_number: 4, venue_id: ROOM_A },
    });
    expect(ackDismissed.statusCode).toBe(409);

    // Non-string message payload rejected 400
    const badMsg = await callApi(directivesApi, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { target_tables: [4], message: { nested: 'bad' } },
    });
    expect(badMsg.statusCode).toBe(400);
  });

  it('compactDirectives auto-expires past expires_at and bounds total stored entries to 50', () => {
    const now = Date.parse('2026-12-12T18:00:00.000Z');
    const items = Array.from({ length: 65 }, (_, i) => ({
      id: `dir-${i}`,
      target_tables: 'all',
      message: `Directive ${i}`,
      priority: i === 2 ? 'urgent' : 'normal',
      status: 'active',
      acks: {},
      created_at: new Date(now - i * 1000).toISOString(),
      expires_at: i < 10 ? new Date(now + 30 * 60_000).toISOString() : new Date(now - 60_000).toISOString(),
    }));
    const { active, recent, compacted } = compactDirectives(items, now);
    expect(active).toHaveLength(10);
    expect(active[0].id).toBe('dir-2'); // urgent sorted first
    expect(compacted).toHaveLength(MAX_STORED_DIRECTIVES);
    expect(recent).toHaveLength(40);
    expect(filterActiveDirectivesForTable(items, 5, { nowMs: now })).toHaveLength(10);
  });
});

describe('4. UI Components & Standalone Tablet Pages Wiring', () => {
  it('TableDirectiveModal renders all 4 presets, priority toggle, target selector, and Acknowledged vs Pending chips', () => {
    expect(DIRECTIVE_QUICK_PRESETS.map((p) => p.label)).toEqual([
      'Hold Seat - Player At Cage',
      'Last 3 Hands Before Table Break',
      'Color Up Green Chips',
      'Rake Drop Change',
    ]);
    const tables = [
      { id: 't1', table_number: 1, status: 'in_use' },
      { id: 't2', table_number: 2, status: 'in_use' },
    ];
    const activeDirectives = [
      {
        id: 'dir-live-1',
        target_tables: 'all',
        message: 'Last 3 Hands Before Table Break',
        priority: 'urgent',
        status: 'active',
        sent_by_name: 'Floor Frankie',
        acks: { '1': { table_number: 1, acknowledged_at: new Date().toISOString() } },
      },
    ];
    expect(resolveDirectiveTargetTables(activeDirectives[0], tables)).toEqual([1, 2]);

    const html = renderToStaticMarkup(
      React.createElement(TableDirectiveModal, {
        open: true,
        initialTargetTable: null,
        tables,
        activeDirectives,
        onSendDirective: () => {},
        onDismissDirective: () => {},
        onClose: () => {},
      })
    );
    expect(html).toContain('Hold Seat - Player At Cage');
    expect(html).toContain('Last 3 Hands Before Table Break');
    expect(html).toContain('Color Up Green Chips');
    expect(html).toContain('Rake Drop Change');
    expect(html).toContain('Single Table');
    expect(html).toContain('All Active Tables');
    expect(html).toContain('Table 1 · Acknowledged');
    expect(html).toContain('Table 2 · Pending');
    expect(html).toContain('cmd-satin-btn');
  });

  it('TabletFleetPanels renders Send Directive button and pending directive badge per table card', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletFleetPanels, {
        tables: [{ id: 't5', table_number: 5 }],
        venueId: ROOM_A,
        displayStatus: { 5: [] },
        registryError: false,
        focusTableId: null,
        copiedTable: null,
        canUnpair: true,
        canManageFleet: true,
        pingTimestamps: {},
        pingingTable: null,
        activeDirectives: [
          { id: 'd5', target_tables: [5], message: 'Color Up Green Chips', priority: 'normal', status: 'active', acks: {} },
        ],
        onOpenDirective: () => {},
      })
    );
    expect(html).toContain('Send Directive');
    expect(html).toContain('1 Pending Directive');
  });

  it('table-tablets.js, tablet/[tableNumber].js, and dealer/[tableNumber].js wire Wave 3 features cleanly with zero em dashes', () => {
    const tableTablets = readFileSync(join(ROOT, 'pages/commander/table-tablets.js'), 'utf8');
    expect(tableTablets).toMatch(/TableDirectiveModal\s*=\s*dynamic\([\s\S]*?tablets\/TableDirectiveModal['"][\s\S]*?ssr:\s*false/);
    expect(tableTablets).toContain('useFloorWriteRecovery');
    expect(tableTablets).toContain('FloorWriteRecoveryBanner');
    expect(tableTablets).toContain('Send Directive');
    expect(tableTablets).not.toMatch(/fontFamily:\s*['"]Inter/);

    for (const rel of ['pages/commander/tablet/[tableNumber].js', 'pages/commander/dealer/[tableNumber].js']) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, rel).toContain('useTabletBatteryTelemetry');
      expect(src, rel).toContain('useTabletPingAlert');
      expect(src, rel).toContain('useTabletRevocationGuard');
      expect(src, rel).toContain('useScreenWakeLock');
      expect(src, rel).toContain('/api/commander/floor/directives');
      expect(src, rel).toContain('Offline - Queued Actions Will Sync');
      expect(src, rel).toContain('Reconnected - Syncing Table');
    }

    const tabletSrc = readFileSync(join(ROOT, 'pages/commander/tablet/[tableNumber].js'), 'utf8');
    expect(tabletSrc).toMatch(/TabletWave3Overlays\s*=\s*dynamic\([\s\S]*?tablets\/TabletWave3Overlays['"][\s\S]*?ssr:\s*false/);

    for (const rel of ['src/components/commander/tablets/TabletWave3Overlays.jsx', 'pages/commander/dealer/[tableNumber].js']) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, rel).toContain('Identify This Tablet - Table');
      expect(src, rel).toContain('Dismiss Ping');
      expect(src, rel).toContain('This Tablet Was Revoked Or Reassigned');
      expect(src, rel).toContain('Re-Pair Tablet');
      expect(src, rel).toContain('Got It');
    }

    // Zero em dashes in all new/updated files we created
    const ownedNew = [
      'src/lib/commander/tabletDeviceHooks.js',
      'pages/api/floor/directives.js',
      'src/components/commander/tablets/TableDirectiveModal.jsx',
      'src/components/commander/tablets/TabletWave3Overlays.jsx',
      'tests/unit/floor-wave3-tablets-directives.test.js',
    ];
    for (const rel of ownedNew) {
      expect(readFileSync(join(ROOT, rel), 'utf8'), `${rel} must have no em dash`).not.toContain('\u2014');
    }
  });
});
