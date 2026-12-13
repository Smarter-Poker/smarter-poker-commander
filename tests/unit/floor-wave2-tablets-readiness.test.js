/**
 * Wave 2 Lane 1: Tablet Fleet, Per-Tablet/Per-Table Revocation & Floor Readiness Diagnostics
 *
 * Covers:
 *   1. Per-tablet (`revoked_device_ids`) & per-table (`revoked_table_versions`)
 *      revocation in src/lib/commander/deviceCredential.js, including legacy
 *      tokens without `d`, 180-day TTL pruning, and fail-closed DB errors.
 *   2. Granular DELETE (device_id / table_number / room-wide) and PATCH
 *      (ping / reassign) in pages/api/dealer/device-token.js with real
 *      tablet-data verification and audit log assertions.
 *   3. Pre-shift readiness API pages/api/floor/readiness-check.js (DB RTT,
 *      VAPID config, staff push presence, >5m offline, <15% unplugged battery,
 *      overall ready/warn/error, fail-closed on Supabase errors).
 *   4. FloorReadinessDiagnosticModal Realtime WebSocket probe + UI contracts
 *      and TabletFleetPanels / table-tablets.js dynamic decomposition & a11y.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';
import { deskPatch } from './helpers/cmdRpcHarness';

globalThis.React = React;
process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave2-lane1-test-staff-session-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'wave2-lane1-test-service-key';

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

const { signStaffSession, deriveSessionSubkey } = await import('../../src/lib/commander/auth');
const dc = await import('../../src/lib/commander/deviceCredential');
const { default: deviceToken } = await import('../../pages/api/dealer/device-token.js');
const { default: tabletData } = await import('../../pages/api/dealer/tablet-data.js');
const {
  default: readinessCheck,
  evaluateTabletFleet,
  computeOverallStatus,
} = await import('../../pages/api/floor/readiness-check.js');
const { probeRealtimeWebSocket } = await import('../../src/components/commander/tablets/FloorReadinessDiagnosticModal.jsx');
const { default: TabletFleetPanels } = await import('../../src/components/commander/tablets/TabletFleetPanels.jsx');

const ROOT = join(__dirname, '..', '..');
const ROOM_A = 42;
const ROOM_B = 99;

const DEALER_A = { id: '11111111-1111-4111-8111-111111111111', venue_id: ROOM_A, role: 'dealer', display_name: 'Dealer Dana' };
const FLOOR_A = { id: '22222222-2222-4222-8222-222222222222', venue_id: ROOM_A, role: 'floor', display_name: 'Floor Frankie' };
const MANAGER_A = { id: '33333333-3333-4333-8333-333333333333', venue_id: ROOM_A, role: 'manager', display_name: 'Manager Morgan' };

const staffHeader = (row) => JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role }));

function createRoomStore(initialTcConfig = {}, { roomOpen = true } = {}) {
  return {
    tables: {
      commander_venue_settings: [
        {
          venue_id: ROOM_A,
          room_open: roomOpen,
          venue_type: 'texas',
          updated_at: '2026-12-12T00:00:00.000Z',
          desk_customization: {
            keep_me: 'untouched',
            tc_config: { ...initialTcConfig },
          },
        },
      ],
    },
  };
}

function seedInteractiveRoom(store, { displays = [], pushTableRows = [] } = {}) {
  db = makeDb();
  auditSpy.mockClear();
  db.on('commander_staff', staffRows([DEALER_A, FLOOR_A, MANAGER_A]));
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
  db.on('poker_venues', () => ({ data: { name: 'Bellagio Test Room' }, error: null }));
  const displayRows = displays.map((d) => ({ ...d }));
  db.on('commander_table_displays', (calls, op) => {
    const devFilter = filterValue(calls, 'eq', 'device_id');
    const pendingFilter = filterValue(calls, 'eq', 'config->>pairing_pending');
    const nonceFilter = filterValue(calls, 'eq', 'config->>pairing_nonce');
    const matchesRow = (r) => {
      if (devFilter !== undefined && String(r.device_id) !== String(devFilter)) return false;
      if (pendingFilter !== undefined && String(r.config?.pairing_pending) !== String(pendingFilter)) return false;
      if (nonceFilter !== undefined && String(r.config?.pairing_nonce) !== String(nonceFilter)) return false;
      return true;
    };
    if (op === 'select') {
      const matched = displayRows.filter(matchesRow);
      const isSingle = calls.some((c) => c[0] === 'maybeSingle' || c[0] === 'single');
      return { data: isSingle ? (matched[0] || null) : matched, error: null };
    }
    if (op === 'upsert') {
      const payload = calls.find((c) => c[0] === 'upsert')?.[1];
      const items = Array.isArray(payload) ? payload : [payload];
      for (const item of items) {
        if (!item) continue;
        const idx = displayRows.findIndex((r) => r.device_id === item.device_id);
        if (idx >= 0) displayRows[idx] = { ...displayRows[idx], ...item };
        else displayRows.push({ ...item });
      }
      return { data: items, error: null };
    }
    if (op === 'update') {
      const patch = calls.find((c) => c[0] === 'update')?.[1] || {};
      const matched = displayRows.filter(matchesRow);
      for (const row of matched) Object.assign(row, patch);
      const isSingle = calls.some((c) => c[0] === 'maybeSingle' || c[0] === 'single');
      return { data: isSingle ? (matched[0] || null) : matched, error: null };
    }
    return { data: null, error: null };
  });
  db.on('commander_push_subscriptions', () => ({ data: pushTableRows, error: null }));
}

const callApi = (handler, { method = 'GET', headers = {}, body, query = {}, url = '/api/test' } = {}) => {
  const res = makeRes();
  return handler({ method, headers, body, query, url }, res).then(() => res);
};

async function mintLegacyTokenWithoutD({ venueId, tableNumber, version = 0, issuedAt = Date.now() }) {
  const crypto = await import('crypto');
  const payload = { v: 1, k: 'tablet', vn: String(venueId), t: tableNumber, r: version, i: issuedAt };
  const payloadPart = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', deriveSessionSubkey('floor-device-credential-v1'))
    .update(payloadPart)
    .digest('base64url');
  return `${payloadPart}.${sig}`;
}

const originalVapidPub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
const originalVapidPriv = process.env.VAPID_PRIVATE_KEY;

afterEach(() => {
  if (originalVapidPub === undefined) delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  else process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = originalVapidPub;
  if (originalVapidPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
  else process.env.VAPID_PRIVATE_KEY = originalVapidPriv;
});

describe('Per-tablet & per-table credential revocation (deviceCredential.js)', () => {
  it('mints unique pairing ids (d) and stays backwards compatible with legacy tokens lacking d', async () => {
    const t1 = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3 });
    const t2 = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3 });
    const p1 = dc.parseDeviceCredential(t1);
    const p2 = dc.parseDeviceCredential(t2);
    expect(p1.credential.pairing_id).toMatch(/^[a-f0-9]{16}$/);
    expect(p2.credential.pairing_id).toMatch(/^[a-f0-9]{16}$/);
    expect(p1.credential.pairing_id).not.toBe(p2.credential.pairing_id);

    const legacy = await mintLegacyTokenWithoutD({ venueId: ROOM_A, tableNumber: 3 });
    const parsedLegacy = dc.parseDeviceCredential(legacy);
    expect(parsedLegacy.error).toBeUndefined();
    expect(parsedLegacy.credential.pairing_id).toMatch(/^[a-f0-9]{16}$/);
    expect(parsedLegacy.credential.table_number).toBe(3);

    // Kiosk tokens also receive unique pairing ids
    const kioskTok = dc.signDeviceCredential({ kind: 'kiosk', venue_id: ROOM_A });
    expect(dc.parseDeviceCredential(kioskTok).credential.pairing_id).toMatch(/^[a-f0-9]{16}$/);
  });

  it('extracts pairing ids from raw ids and full heartbeat device_ids', () => {
    expect(dc.extractPairingId('abcdef0123456789')).toBe('abcdef0123456789');
    expect(dc.extractPairingId('paired-42-table-7-v2-abcdef0123456789-1765370000000')).toBe('abcdef0123456789');
    expect(dc.extractPairingId('bad id with spaces')).toBeNull();
    expect(dc.parseHeartbeatDeviceId('paired-42-table-7-v2-abcdef0123456789-1765370000000')).toEqual({
      table_number: 7,
      version: 2,
      pairing_id: 'abcdef0123456789',
      issued_at: 1765370000000,
    });
  });

  it('prunes revoked_device_ids older than the 180-day TTL window', () => {
    const now = Date.now();
    const recentIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
    const expiredIso = new Date(now - dc.DEVICE_CREDENTIAL_TTL_MS - 60_000).toISOString();
    const pruned = dc.pruneRevokedDeviceIds({
      fresh12345678901: recentIso,
      stale12345678901: expiredIso,
      'invalid-ts-id001': 'not-a-date',
    }, now);
    expect(pruned).toEqual({ fresh12345678901: recentIso });
  });

  it('verifyDeviceCredential enforces room-wide, per-table, and per-device revocation and fails closed on DB error', async () => {
    const now = Date.now();
    const t3a = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 1, issued_at: now - 5000 });
    const t3b = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 1, issued_at: now - 5000 });
    const t4 = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 4, version: 1, issued_at: now - 5000 });
    const t3New = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 1, issued_at: now });
    const pidA = dc.parseDeviceCredential(t3a, now).credential.pairing_id;

    // (1) Per-device revocation rejects ONLY t3a
    const storeDevice = createRoomStore({
      device_credential_version: 1,
      revoked_device_ids: { [pidA]: new Date(now).toISOString() },
    });
    seedInteractiveRoom(storeDevice);
    expect((await dc.verifyDeviceCredential(t3a, db.client, { now })).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect((await dc.verifyDeviceCredential(t3b, db.client, { now })).device?.table_number).toBe(3);
    expect((await dc.verifyDeviceCredential(t4, db.client, { now })).device?.table_number).toBe(4);

    // (2) Per-table revocation rejects prior tokens for Table 3, allows newer Table 3 token AND Table 4
    const storeTable = createRoomStore({
      device_credential_version: 1,
      revoked_table_versions: { '3': now - 2000 },
    });
    seedInteractiveRoom(storeTable);
    expect((await dc.verifyDeviceCredential(t3a, db.client, { now })).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect((await dc.verifyDeviceCredential(t3b, db.client, { now })).error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect((await dc.verifyDeviceCredential(t3New, db.client, { now })).device?.table_number).toBe(3);
    expect((await dc.verifyDeviceCredential(t4, db.client, { now })).device?.table_number).toBe(4);

    // (3) Fail closed on DB error
    db.on('commander_venue_settings', () => ({ data: null, error: { message: 'connection refused' } }));
    const failed = await dc.verifyDeviceCredential(t4, db.client, { now });
    expect(failed.error?.status).toBe(503);
    expect(failed.error?.code).toBe('DEVICE_CHECK_UNAVAILABLE');
  });
});

describe('POST / DELETE / PATCH /api/dealer/device-token', () => {
  beforeEach(() => {
    const store = createRoomStore({ device_credential_version: 2 });
    seedInteractiveRoom(store);
  });

  it('DELETE with { table_number } revokes ONLY that table without bumping room-wide version, cleans registries, and audits revoke_table_device', async () => {
    const store = createRoomStore({
      device_credential_version: 2,
      paired_devices: [
        { pairing_id: 'aaaa1111bbbb2222', table_number: 3, status: 'active' },
        { pairing_id: 'cccc3333dddd4444', table_number: 4, status: 'active' },
      ],
      table_devices: { '3': { device_id: 'aaaa1111bbbb2222' }, '4': { device_id: 'cccc3333dddd4444' } },
    });
    seedInteractiveRoom(store);

    const oldT3 = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 2, issued_at: Date.now() - 1000 });
    const oldT4 = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 4, version: 2, issued_at: Date.now() - 1000 });

    const delRes = await callApi(deviceToken, {
      method: 'DELETE',
      headers: { 'x-staff-session': staffHeader(MANAGER_A) },
      body: { table_number: 3 },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.data).toMatchObject({ revoked: true, scope: 'table', table_number: 3 });

    const tc = store.tables.commander_venue_settings[0].desk_customization.tc_config;
    expect(tc.device_credential_version).toBe(2); // Room-wide version untouched!
    expect(tc.revoked_table_versions['3']).toBeGreaterThan(0);
    expect(tc.paired_devices.map((d) => d.table_number)).toEqual([4]);
    expect(tc.table_devices['3']).toBeUndefined();
    expect(tc.table_devices['4']).toBeDefined();
    expect(store.tables.commander_venue_settings[0].desk_customization.keep_me).toBe('untouched');

    // Old Table 3 token rejected; Table 4 still valid!
    const feedT3 = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': oldT3 } });
    expect(feedT3.statusCode).toBe(401);
    expect(feedT3.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    const feedT4 = await callApi(tabletData, { query: { table: '4' }, headers: { 'x-device-credential': oldT4 } });
    expect(feedT4.statusCode).toBe(200);
    expect(feedT4.body.data.access).toBe('device');

    // Re-pairing Table 3 immediately issues a token strictly after the cutoff and works!
    const pairRes = await callApi(deviceToken, {
      method: 'POST',
      headers: { 'x-staff-session': staffHeader(DEALER_A) },
      body: { table_number: 3 },
    });
    expect(pairRes.statusCode).toBe(200);
    const feedT3Fresh = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': pairRes.body.data.token } });
    expect(feedT3Fresh.statusCode).toBe(200);
    expect(feedT3Fresh.body.data.access).toBe('device');

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'revoke_table_device' }),
      expect.objectContaining({ venueId: ROOM_A, metadata: expect.objectContaining({ table_number: 3 }) })
    );
  });

  it('DELETE with { device_id } revokes ONLY that pairing ID (supporting heartbeat device_id too) and audits revoke_single_device', async () => {
    const store = createRoomStore({
      device_credential_version: 2,
      paired_devices: [
        { pairing_id: '1111222233334444', table_number: 3, status: 'active' },
        { pairing_id: '5555666677778888', table_number: 3, status: 'active' },
      ],
    });
    seedInteractiveRoom(store);

    const tokA = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 2, pairing_id: '1111222233334444' });
    const tokB = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 2, pairing_id: '5555666677778888' });
    const fullHbId = `paired-${ROOM_A}-table-3-v2-1111222233334444-${Date.now()}`;

    const delRes = await callApi(deviceToken, {
      method: 'DELETE',
      headers: { 'x-staff-session': staffHeader(MANAGER_A) },
      query: { device_id: fullHbId },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.data).toMatchObject({ revoked: true, scope: 'device', device_id: '1111222233334444', table_number: 3 });

    const tc = store.tables.commander_venue_settings[0].desk_customization.tc_config;
    expect(tc.device_credential_version).toBe(2);
    expect(tc.revoked_device_ids['1111222233334444']).toBeTruthy();
    expect(tc.paired_devices.map((d) => d.pairing_id)).toEqual(['5555666677778888']);

    // Tablet A rejected, Tablet B on the SAME table still accepted!
    const feedA = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tokA } });
    expect(feedA.statusCode).toBe(401);
    expect(feedA.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    const feedB = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tokB } });
    expect(feedB.statusCode).toBe(200);
    expect(feedB.body.data.access).toBe('device');

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'revoke_single_device' }),
      expect.objectContaining({ venueId: ROOM_A, metadata: expect.objectContaining({ device_id: '1111222233334444' }) })
    );
  });

  it('PATCH ping requires supervisor/floor role and records ping_requested_at in tc_config', async () => {
    const store = createRoomStore({ device_credential_version: 2 });
    seedInteractiveRoom(store);

    const dealerBlocked = await callApi(deviceToken, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(DEALER_A) },
      body: { action: 'ping', table_number: 5 },
    });
    expect(dealerBlocked.statusCode).toBe(403);

    const floorOk = await callApi(deviceToken, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { action: 'ping', table_number: 5 },
    });
    expect(floorOk.statusCode).toBe(200);
    expect(floorOk.body.data).toMatchObject({ action: 'ping', table_number: 5 });
    expect(floorOk.body.data.ping_requested_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const savedPing = store.tables.commander_venue_settings[0].desk_customization.tc_config.tablet_pings['5'];
    expect(savedPing.ping_requested_at).toBe(floorOk.body.data.ping_requested_at);
    expect(savedPing.requested_by).toBe('Floor Frankie');
  });

  it('PATCH reassign revokes old pairing and returns a single-use pairing code for destination table', async () => {
    const store = createRoomStore({ device_credential_version: 2 });
    seedInteractiveRoom(store);

    const oldTok = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, version: 2, pairing_id: 'aaaa9999bbbb8888' });

    const res = await callApi(deviceToken, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { action: 'reassign', device_id: 'aaaa9999bbbb8888', from_table: 3, to_table: 7 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      action: 'reassign',
      revoked_device_id: 'aaaa9999bbbb8888',
      from_table: 3,
      to_table: 7,
      reassigned_to_table: 7,
      table_number: 7,
      venue_id: ROOM_A,
    });
    expect(typeof res.body.data.pairing_code).toBe('string');
    expect(res.body.data.pairing_code.startsWith('pair1.')).toBe(true);
    expect(res.body.data.pairing_url).toContain('/commander/tablet/7');
    expect(res.body.data.token).toBeUndefined();

    // Old token for Table 3 is now revoked
    const oldCheck = await callApi(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': oldTok } });
    expect(oldCheck.statusCode).toBe(401);

    // Redeeming the single-use pairing code mints a fresh credential accepted for Table 7
    const redeemRes = await callApi(deviceToken, {
      method: 'POST',
      body: { action: 'redeem_pairing_code', pairing_code: res.body.data.pairing_code, table_number: 7 },
    });
    expect(redeemRes.statusCode).toBe(200);
    expect(typeof redeemRes.body.data.token).toBe('string');
    const newCheck = await callApi(tabletData, { query: { table: '7' }, headers: { 'x-device-credential': redeemRes.body.data.token } });
    expect(newCheck.statusCode).toBe(200);
    expect(newCheck.body.data.access).toBe('device');

    // Security regression: PATCH reassign respects venue floor_role_permissions revoke_tablets=false
    const restrictedStore = createRoomStore({
      device_credential_version: 2,
      floor_role_permissions: { floor: { revoke_tablets: false } },
    });
    seedInteractiveRoom(restrictedStore);
    const deniedReassign = await callApi(deviceToken, {
      method: 'PATCH',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      body: { action: 'reassign', device_id: 'aaaa9999bbbb8888', from_table: 3, to_table: 7 },
    });
    expect(deniedReassign.statusCode).toBe(403);

    // Security regression: isDeviceCredentialRevoked fails closed on missing/invalid version
    const parsedTok = dc.parseDeviceCredential(oldTok);
    expect(dc.isDeviceCredentialRevoked(parsedTok, { version: null })).toEqual({ revoked: true, reason: 'unavailable' });
    expect(dc.isDeviceCredentialRevoked(parsedTok, { version: -1 })).toEqual({ revoked: true, reason: 'unavailable' });
  });
});

describe('GET /api/floor/readiness-check', () => {
  it('requires staff session and denies cross-venue queries', async () => {
    const store = createRoomStore();
    seedInteractiveRoom(store);

    const unauth = await callApi(readinessCheck, { method: 'GET' });
    expect(unauth.statusCode).toBe(401);

    const crossVenue = await callApi(readinessCheck, {
      method: 'GET',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
      query: { venue_id: String(ROOM_B) },
    });
    expect(crossVenue.statusCode).toBe(403);
  });

  it('reports ready when VAPID, staff push, room_open, and all paired tablets are healthy', async () => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'test-vapid-pub';
    process.env.VAPID_PRIVATE_KEY = 'test-vapid-priv';

    const now = Date.now();
    const store = createRoomStore({
      device_credential_version: 1,
      push_subscriptions: [
        { scope: 'floor_staff', staff_id: FLOOR_A.id, endpoint: 'https://fcm.googleapis.com/fcm/send/staff-1' },
      ],
    }, { roomOpen: true });
    const displays = [
      {
        device_id: `paired-${ROOM_A}-table-1-v1-aaaa1111bbbb2222-${now - 60_000}`,
        device_name: 'Table 1 Tablet',
        device_type: 'tablet',
        is_online: true,
        last_heartbeat: new Date(now - 30_000).toISOString(),
        config: { battery_pct: 84, battery_charging: false },
      },
      {
        // Low battery but PLUGGED IN (charging: true) must NOT trigger unplugged low_battery warning
        device_id: `paired-${ROOM_A}-table-2-v1-cccc3333dddd4444-${now - 60_000}`,
        device_name: 'Table 2 Tablet',
        device_type: 'tablet',
        is_online: true,
        last_heartbeat: new Date(now - 20_000).toISOString(),
        config: { battery_pct: 10, battery_charging: true },
      },
    ];
    seedInteractiveRoom(store, { displays });

    const res = await callApi(readinessCheck, {
      method: 'GET',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
    expect(res.body).toMatchObject({
      success: true,
      ok: true,
      room_open: true,
      webpush_configured: true,
      staff_has_push: true,
      overall: 'ready',
      tablets: {
        total_paired: 2,
        online: 2,
        offline: 0,
        low_battery: 0,
      },
    });
    expect(typeof res.body.db_latency_ms).toBe('number');
  });

  it('flags offline (>5m), unplugged low-battery (<15%), excludes revoked tablets, and fails closed on DB error', async () => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'test-vapid-pub';
    process.env.VAPID_PRIVATE_KEY = 'test-vapid-priv';

    const now = Date.now();
    const store = createRoomStore({
      device_credential_version: 1,
      revoked_device_ids: { '9999888877776666': new Date(now - 5000).toISOString() },
      push_subscriptions: [
        { scope: 'floor_staff', staff_id: FLOOR_A.id, endpoint: 'https://fcm.googleapis.com/fcm/send/staff-1' },
      ],
    }, { roomOpen: true });
    const displays = [
      {
        device_id: `paired-${ROOM_A}-table-1-v1-aaaa1111bbbb2222-${now - 60_000}`,
        device_name: 'Table 1 Tablet',
        device_type: 'tablet',
        is_online: true,
        last_heartbeat: new Date(now - 20_000).toISOString(),
        config: { battery_pct: 11, battery_charging: false }, // low battery unplugged!
      },
      {
        device_id: `paired-${ROOM_A}-table-2-v1-cccc3333dddd4444-${now - 60_000}`,
        device_name: 'Table 2 Tablet',
        device_type: 'tablet',
        is_online: true,
        last_heartbeat: new Date(now - 8 * 60_000).toISOString(), // offline > 5m!
        config: { battery_pct: 70, battery_charging: false },
      },
      {
        // Revoked single device must be excluded from paired fleet count
        device_id: `paired-${ROOM_A}-table-3-v1-9999888877776666-${now - 60_000}`,
        device_name: 'Table 3 Tablet',
        device_type: 'tablet',
        is_online: true,
        last_heartbeat: new Date(now - 10_000).toISOString(),
      },
    ];
    seedInteractiveRoom(store, { displays });

    const res = await callApi(readinessCheck, {
      method: 'GET',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.overall).toBe('warn');
    expect(res.body.tablets).toMatchObject({
      total_paired: 2,
      online: 1,
      offline: 1,
      low_battery: 1,
    });

    // All paired tablets offline -> overall 'error'
    expect(computeOverallStatus({
      dbLatencyMs: 40,
      webpushConfigured: true,
      staffHasPush: true,
      roomOpen: true,
      tablets: { total_paired: 2, online: 0, offline: 2, low_battery: 0 },
    })).toBe('error');

    // Fail closed on Supabase query error (never leak raw error message)
    db.on('commander_table_displays', () => ({ data: null, error: { message: 'secret postgres detail' } }));
    const failRes = await callApi(readinessCheck, {
      method: 'GET',
      headers: { 'x-staff-session': staffHeader(FLOOR_A) },
    });
    expect(failRes.statusCode).toBe(500);
    expect(failRes.body.ok).toBe(false);
    expect(JSON.stringify(failRes.body)).not.toContain('secret postgres detail');
  });

  it('evaluateTabletFleet merges battery telemetry from tc_config.paired_devices', () => {
    const now = Date.now();
    const res = evaluateTabletFleet({
      venueId: ROOM_A,
      settingsRow: {
        desk_customization: {
          tc_config: {
            device_credential_version: 0,
            paired_devices: [
              { pairing_id: 'abcd1234ef567890', table_number: 6, battery_pct: 9, battery_charging: false, last_heartbeat: new Date(now - 10_000).toISOString() },
            ],
          },
        },
      },
      displayRows: [],
      now,
    });
    expect(res.total_paired).toBe(1);
    expect(res.online).toBe(1);
    expect(res.low_battery).toBe(1);
    expect(res.details[0]).toMatchObject({ table_number: 6, battery_pct: 9, low_battery: true });
  });
});

describe('UI Probes, Decomposition & Fleet Controls', () => {
  it('probeRealtimeWebSocket resolves ready on SUBSCRIBED and cleans up channel; falls back on error/timeout', async () => {
    const removed = [];
    const okClient = {
      channel: (name) => ({
        name,
        subscribe: (cb) => { queueMicrotask(() => cb('SUBSCRIBED')); return {}; },
      }),
      removeChannel: (ch) => removed.push(ch.name),
    };
    const ok = await probeRealtimeWebSocket({ venueId: ROOM_A, client: okClient, timeoutMs: 200 });
    expect(ok.status).toBe('ready');
    expect(ok.connected).toBe(true);
    expect(removed).toHaveLength(1);

    const errClient = {
      channel: (name) => ({
        name,
        subscribe: (cb) => { queueMicrotask(() => cb('CHANNEL_ERROR')); return {}; },
      }),
      removeChannel: (ch) => removed.push(ch.name),
    };
    const fallback = await probeRealtimeWebSocket({ venueId: ROOM_A, client: errClient, timeoutMs: 200 });
    expect(fallback.status).toBe('warn');
    expect(fallback.connected).toBe(false);
    expect(fallback.detail).toContain('Fallback Polling Active');
  });

  it('TabletFleetPanels renders icon+text Low Battery (<15%), Revoke Tablet, Ping Tablet, Unpair All Devices, and preserves Preview In New Tab href', () => {
    const nowIso = new Date().toISOString();
    const html = renderToStaticMarkup(
      React.createElement(TabletFleetPanels, {
        tables: [{ id: 't7', table_number: 7 }],
        venueId: 990001,
        displayStatus: {
          7: [{
            device_id: 'paired-990001-table-7-v0-abcd1234ef567890-1765370000000',
            pairing_label: 'EF567890',
            is_online: true,
            last_heartbeat: nowIso,
            config: { battery_pct: 12, battery_charging: false },
          }],
        },
        registryError: false,
        focusTableId: null,
        copiedTable: null,
        canUnpair: true,
        canManageFleet: true,
        pingTimestamps: {},
        pingingTable: null,
      })
    );
    expect(html).toContain('Low Battery (12%)');
    expect(html).toContain('Revoke Tablet');
    expect(html).toContain('Ping Tablet');
    expect(html).toContain('Unpair All Devices');
    expect(html).toContain('QR Pairing Wizard');
    expect(html).toContain('href="/commander/tablet/7?venue=990001&amp;preview=1"');
    expect(html).toContain('cmd-satin-btn');
  });

  it('pages/commander/table-tablets.js dynamically loads TabletFleetPanels and FloorReadinessDiagnosticModal with zero bare Inter', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/table-tablets.js'), 'utf8');
    expect(src).toMatch(/TabletFleetPanels\s*=\s*dynamic\([\s\S]*?tablets\/TabletFleetPanels['"][\s\S]*?ssr:\s*false/);
    expect(src).toMatch(/FloorReadinessDiagnosticModal\s*=\s*dynamic\([\s\S]*?tablets\/FloorReadinessDiagnosticModal['"][\s\S]*?ssr:\s*false/);
    expect(src).toContain('Test Floor Readiness');
    expect(src).toContain('SatinButton');
    expect(src).not.toMatch(/fontFamily:\s*['"]Inter/);
  });
});
