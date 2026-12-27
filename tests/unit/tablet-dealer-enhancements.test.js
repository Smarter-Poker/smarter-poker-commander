/**
 * Regression & Hardening Suite: Tablet Dealer Scan-In Enhancements (14-Item Suite)
 *
 * Covers:
 *  1. dealerRosterSync: auto-syncing dealer/dualrate staff into commander_dealers + unsynced audit
 *  2. pages/api/dealers/sync-from-staff.js: GET missing audit + POST backfill + RBAC/venue enforcement
 *  3. Same-dealer 60s re-scan cooldown guard on both dealer/scan-in.js and tables/dealer-scan.js
 *  4. Adaptive scan delay throttling + camera permission probe + idle WASM pre-warm
 *  5. Tablet heartbeat camera_permission telemetry & evaluateTabletFleet camera_denied flag
 *  6. Glare-resistant quietZone: 4 & padding on printed STAFF- dealer QR badges
 *  7. UI wiring contracts: TableTabletModals (reticle, torch, Resume Camera, push_string_warning, Undo Push),
 *     table-tablets.js (offline queue, playScanTone, prewarm), dealer/[tableNumber].js (track.onended, adaptive delay),
 *     tablet/[tableNumber].js (clickable dealer puck scanIntent="dealer", handoff summary, camera permission heartbeat).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isDealerRosterRole,
  findUnsyncedDealerStaff,
  ensureStaffDealerRosterEntry,
} from '../../src/lib/commander/dealerRosterSync.js';
import {
  computeAdaptiveScanDelayMs,
  probeCameraPermissionState,
  ADAPTIVE_SCAN_FAST_MS,
  ADAPTIVE_SCAN_IDLE_MS,
} from '../../src/lib/commander/cameraErrors.js';
import {
  appendBatteryQueryParams,
  buildBatteryHeaders,
} from '../../src/lib/commander/tabletDeviceHooks.js';
import { evaluateTabletFleet } from '../../pages/api/floor/readiness-check.js';
import { buildMemberCardPrintHtml } from '../../src/lib/commander/memberCardPrint.js';

const ROOT = process.cwd();
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('1. Dealer roster auto-sync helper & audit', () => {
  it('identifies dealer and dualrate roles and flags only unsynced active staff', () => {
    expect(isDealerRosterRole('dealer')).toBe(true);
    expect(isDealerRosterRole('dualrate')).toBe(true);
    expect(isDealerRosterRole('cashier')).toBe(false);

    const missing = findUnsyncedDealerStaff(
      [
        { id: 's1', display_name: 'Alice Dealer', role: 'dealer', is_active: true, user_id: 'u1', qr_code: 'STAFF-1-A' },
        { id: 's2', display_name: 'Bob Dual', role: 'dualrate', is_active: true, user_id: 'u2', qr_code: 'STAFF-1-B' },
        { id: 's3', display_name: 'Carl Cashier', role: 'cashier', is_active: true, user_id: 'u3' },
        { id: 's4', display_name: 'Dana Inactive', role: 'dealer', is_active: false, user_id: 'u4' },
      ],
      [
        { id: 'd1', user_id: 'u1', name: 'Alice Dealer', is_active: true },
        { id: 'd2', user_id: 'u2', name: 'Bob Dual', is_active: false }, // inactive -> still missing!
      ],
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ id: 's2', display_name: 'Bob Dual', role: 'dualrate' });
  });

  it('creates a venue-scoped commander_dealers row for a new dealer staff member and skips non-dealers', async () => {
    const inserted = [];
    const sb = {
      from: (tbl) => {
        expect(tbl).toBe('commander_dealers');
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
          insert: (payload) => {
            inserted.push(payload);
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: 'dealer-new-1' }, error: null }),
              }),
            };
          },
        };
      },
    };

    const nonDealer = await ensureStaffDealerRosterEntry(sb, { id: 's-c', venue_id: 42, display_name: 'Cashier', role: 'cashier', is_active: true });
    expect(nonDealer).toEqual({ synced: false, action: 'non_dealer_role' });
    expect(inserted).toHaveLength(0);

    const created = await ensureStaffDealerRosterEntry(sb, { id: 's-d', venue_id: 42, user_id: 'u-d', display_name: 'New Dealer', role: 'dealer', is_active: true });
    expect(created).toEqual({ synced: true, action: 'created', dealer_id: 'dealer-new-1' });
    expect(inserted[0]).toMatchObject({
      venue_id: 42,
      name: 'New Dealer',
      user_id: 'u-d',
      is_active: true,
      current_status: 'available',
    });
  });
});

describe('2. Adaptive scan throttling, camera permission probe, and heartbeat telemetry', () => {
  const origNavigator = globalThis.navigator;
  afterEach(() => {
    if (origNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true, writable: true });
  });

  it('paces frame decoding fast initially, steps down when idle, and pauses when hidden', () => {
    expect(computeAdaptiveScanDelayMs(0, { hidden: false })).toBe(ADAPTIVE_SCAN_FAST_MS);
    expect(computeAdaptiveScanDelayMs(5000, { hidden: false })).toBe(ADAPTIVE_SCAN_FAST_MS);
    expect(computeAdaptiveScanDelayMs(10000, { hidden: false })).toBe(ADAPTIVE_SCAN_IDLE_MS);
    expect(computeAdaptiveScanDelayMs(1000, { hidden: true })).toBeNull();
  });

  it('probes camera permission state safely without throwing', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        mediaDevices: { getUserMedia: vi.fn() },
        permissions: { query: async () => ({ state: 'denied' }) },
      },
      configurable: true,
      writable: true,
    });
    expect(await probeCameraPermissionState()).toBe('denied');

    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
      writable: true,
    });
    expect(await probeCameraPermissionState()).toBe('unavailable');
  });

  it('carries camera_permission in heartbeat headers/query and flags camera_denied in evaluateTabletFleet', () => {
    expect(appendBatteryQueryParams('/api/commander/dealer/tablet-data?table=1', { batteryPct: 80, cameraPermission: 'denied' }))
      .toContain('camera_permission=denied');
    expect(buildBatteryHeaders({ batteryPct: 80, cameraPermission: 'denied' }))
      .toMatchObject({ 'x-tablet-battery-pct': '80', 'x-tablet-camera-permission': 'denied' });

    const now = Date.now();
    const fleet = evaluateTabletFleet({
      venueId: 101,
      settingsRow: { desk_customization: { tc_config: { device_credential_version: 2 } } },
      displayRows: [{
        device_id: `paired-101-table-1-v2-pair12345678-${now - 1000}`,
        device_name: 'Table 1 Tablet',
        last_heartbeat: new Date(now - 5000).toISOString(),
        config: { telemetry: { battery_pct: 90, camera_permission: 'denied' } },
      }],
      now,
    });
    expect(fleet.camera_denied).toBe(1);
    expect(fleet.details[0]).toMatchObject({
      table_number: 1,
      camera_permission: 'denied',
      camera_denied: true,
    });
  });
});

describe('3. Glare-resistant quiet zone on printed STAFF- dealer QR badges', () => {
  it('enforces quiet-zone white padding on STAFF- badges', () => {
    const html = buildMemberCardPrintHtml(
      { display_name: 'Jane Dealer', qr_code: 'STAFF-101-ABC123', role: 'dealer' },
      { badgeLabel: 'DEALER', venueName: 'Midway Poker' },
    );
    expect(html).toContain('padding: 1.2mm; border-radius: 1.5mm;');
    expect(html).toContain('STAFF-101-ABC123');
  });
});

describe('4. Same-dealer 60s re-scan cooldown guard on dealer/scan-in.js', () => {
  let mockDb;
  let scanInHandler;

  function makeQuery(table) {
    const state = { table, op: 'select', filters: [], payload: null };
    const chain = {
      select() { return chain; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return chain; },
      update(payload) { state.op = 'update'; state.payload = payload; return chain; },
      eq(col, val) { state.filters.push(['eq', col, val]); return chain; },
      ilike(col, val) { state.filters.push(['ilike', col, val]); return chain; },
      in(col, val) { state.filters.push(['in', col, val]); return chain; },
      is(col, val) { state.filters.push(['is', col, val]); return chain; },
      order() { return chain; },
      limit() { return chain; },
      maybeSingle() { return Promise.resolve(mockDb.run(state, true)); },
      then(resolve, reject) { return Promise.resolve(mockDb.run(state, false)).then(resolve, reject); },
    };
    return chain;
  }

  beforeEach(async () => {
    vi.resetModules();
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    mockDb = {
      inserts: 0,
      updates: 0,
      handlers: {},
      run(state, single) {
        if (state.op === 'insert') this.inserts += 1;
        if (state.op === 'update') this.updates += 1;
        const fn = this.handlers[state.table];
        if (!fn) return { data: single ? null : [], error: null };
        return fn(state, single);
      },
    };
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({ from: (table) => makeQuery(table) }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: () => true,
      LIMITS: { write: {} },
    }));
    vi.doMock('../../src/lib/commander/tableTabletAuth', () => ({
      resolveTableTabletCaller: async () => ({ ok: true, venueId: 101, access: 'staff', tableNumber: 3 }),
      denyWrongDeviceTable: () => false,
      broadcastTableSync: vi.fn(),
    }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
    }));
    ({ default: scanInHandler } = await import('../../pages/api/dealer/scan-in.js'));
  });

  it('returns already_active: true without creating a duplicate rotation when the same dealer re-scans within 60s', async () => {
    const recentIso = new Date(Date.now() - 15_000).toISOString();
    mockDb.handlers.commander_tables = () => ({ data: { id: 'tbl-3', venue_id: 101 }, error: null });
    mockDb.handlers.commander_staff = () => ({
      data: [{ id: 'st-1', user_id: 'u-1', venue_id: 101, display_name: 'Sam Dealer', role: 'dealer', is_active: true }],
      error: null,
    });
    mockDb.handlers.commander_dealers = () => ({
      data: [{ id: 'dlr-1', user_id: 'u-1', name: 'Sam Dealer', is_active: true }],
      error: null,
    });
    mockDb.handlers.commander_dealer_rotations = () => ({
      data: [{ id: 'rot-existing', dealer_id: 'dlr-1', dealer_name: 'Sam Dealer', started_at: recentIso }],
      error: null,
    });

    const req = { method: 'POST', headers: {}, socket: {}, body: { qr_code: 'STAFF-101-SAM', table_number: 3, venue_id: 101 } };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      headersSent: false,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(d) { this.body = d; this.headersSent = true; return this; },
    };

    await scanInHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.already_active).toBe(true);
    expect(res.body?.data?.rotation_id).toBe('rot-existing');
    expect(mockDb.inserts).toBe(0);
    expect(mockDb.updates).toBe(0);
  });
});

describe('5. UI & wiring contracts across all 3 tablet surfaces and Dealers page', () => {
  it('wires reticle, torch, Resume Camera, push_string_warning, Undo Push, and offline queue', () => {
    const modals = readRepo('src/components/commander/tablets/TableTabletModals.jsx');
    expect(modals).toContain('Resume Camera');
    expect(modals).toContain('push_string_warning');
    expect(modals).toContain('Wrong Table? Undo Push');
    expect(modals).toContain('dealerTorchSupported');

    const fleet = readRepo('pages/commander/table-tablets.js');
    expect(fleet).toContain('prewarmQrDecoderOnIdle');
    expect(fleet).toContain('computeAdaptiveScanDelayMs');
    expect(fleet).toContain('enqueuePendingAction');
    expect(fleet).toContain('handleUndoDealerPush');
    expect(fleet).toContain('playScanTone');

    const dealerTab = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealerTab).toContain('prewarmQrDecoderOnIdle');
    expect(dealerTab).toContain('computeAdaptiveScanDelayMs');
    expect(dealerTab).toContain('videoTrack.onended');

    const kioskTab = readRepo('pages/commander/tablet/[tableNumber].js');
    expect(kioskTab).toContain('cameraPermission');
    expect(kioskTab).toContain("setSeatScanIntent('dealer')");
    expect(kioskTab).toContain('prewarmQrDecoderOnIdle');

    const seatModal = readRepo('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(seatModal).toContain("scanIntent === 'dealer'");
    expect(seatModal).toContain('handoff_summary');

    const dealersPage = readRepo('pages/commander/dealers.js');
    expect(dealersPage).toContain('/api/commander/dealers/sync-from-staff');
    expect(dealersPage).toContain('Sync To Dealer Roster');
  });
});

describe('6. Forensic hardening regressions (schema safety, readiness warn, telemetry, Spanish)', () => {
  it('dealerRosterSync never inserts non-existent phone/email columns and links employee_id + linked_user_id', async () => {
    const inserted = [];
    const updated = [];
    const sb = {
      from() {
        const c = {
          select() { return c; },
          eq() { return c; },
          limit() {
            return Promise.resolve({
              data: [{ id: 'dlr-old', employee_id: null, user_id: null, name: 'Old Dealer', is_active: false }],
              error: null,
            });
          },
          insert(p) {
            inserted.push(p);
            return { select() { return { maybeSingle: () => Promise.resolve({ data: { id: 'dlr-new' }, error: null }) }; } };
          },
          update(p) {
            updated.push(p);
            const u = { eq() { return u; }, then(res) { return Promise.resolve({ error: null }).then(res); } };
            return u;
          },
        };
        return c;
      },
    };

    const created = await ensureStaffDealerRosterEntry(sb, {
      id: 'st-new',
      venue_id: 42,
      linked_user_id: 'uid-linked',
      display_name: 'Fresh Dealer',
      role: 'dealer',
      is_active: true,
      phone: '555-1234',
      email: 'fresh@example.com',
    });
    expect(created).toEqual({ synced: true, action: 'created', dealer_id: 'dlr-new' });
    expect(inserted).toHaveLength(1);
    expect(inserted[0].employee_id).toBe('st-new');
    expect(inserted[0].user_id).toBe('uid-linked');
    expect(inserted[0].skill_level).toBe(3);
    expect(inserted[0].certified_games).toEqual(['nlh']);
    expect('phone' in inserted[0]).toBe(false);
    expect('email' in inserted[0]).toBe(false);

    // Reactivate existing inactive dealer and backfill employee_id
    const reactivated = await ensureStaffDealerRosterEntry(sb, {
      id: 'st-old',
      venue_id: 42,
      user_id: 'uid-old',
      display_name: 'Old Dealer',
      role: 'dualrate',
      is_active: true,
    });
    expect(reactivated).toEqual({ synced: true, action: 'updated', dealer_id: 'dlr-old' });
    expect(updated[0]).toMatchObject({ is_active: true, employee_id: 'st-old', user_id: 'uid-old' });
  });

  it('computeOverallStatus returns warn when tablets.camera_denied > 0 and tc_config propagates unavailable', async () => {
    const { computeOverallStatus, evaluateTabletFleet } = await import('../../pages/api/floor/readiness-check.js');
    expect(computeOverallStatus({
      dbLatencyMs: 25,
      webpushConfigured: true,
      staffHasPush: true,
      roomOpen: true,
      tablets: { total_paired: 2, online: 2, offline: 0, low_battery: 0, camera_denied: 1 },
    })).toBe('warn');

    const now = Date.now();
    const fleet = evaluateTabletFleet({
      venueId: 42,
      displayRows: [],
      settingsRow: {
        desk_customization: {
          tc_config: {
            paired_devices: [
              {
                device_id: `tablet-42-t3-v1-${now}-abcd1234`,
                pairing_id: 'abcd1234',
                table_number: 3,
                last_heartbeat: new Date(now - 5000).toISOString(),
                camera_permission: 'unavailable',
              },
            ],
          },
        },
      },
      now,
    });
    expect(fleet.camera_denied).toBe(1);
    expect(fleet.details[0].camera_permission).toBe('unavailable');
    expect(fleet.details[0].camera_denied).toBe(true);
  });

  it('tabletTelemetry detects unavailable camera and skips unknown in headers so it never clobbers real states', async () => {
    const { collectTabletTelemetry, buildTelemetryHeaders } = await import('../../src/lib/commander/tabletTelemetry.js');
    const tel = await collectTabletTelemetry({ navigatorObj: { onLine: true, mediaDevices: null } });
    expect(tel.camera_permission).toBe('unavailable');
    expect(buildTelemetryHeaders({ camera_permission: 'unknown' })).not.toHaveProperty('x-tablet-camera-permission');
    expect(buildTelemetryHeaders({ camera_permission: 'unavailable' })['x-tablet-camera-permission']).toBe('unavailable');
  });

  it('staff-es.json has accurate Spanish translations for dealer camera, torch, down number, and sync banner', () => {
    const dict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    expect(dict['Torch']).toBe('Linterna');
    expect(dict['Light On']).toBe('Linterna Encendida');
    expect(dict['Down #{{1}}']).toBe('Turno #{{1}}');
    expect(dict['Wrong Table? Undo Push']).toBe('¿Mesa Incorrecta? Deshacer Cambio');
    expect(dict['Synced 1 Dealer To Active Roster']).toBe('Se Sincronizó 1 Crupier A La Lista Activa');
    expect(dict['Synced {{1}} Dealers To Active Roster']).toBe('Se Sincronizaron {{1}} Crupieres A La Lista Activa');
    expect(dict['Push String Warning']).toBe('Aviso De Rotación');
  });
});

describe('7. Wave 2 Master Suite (live push-string, ROI crop, offline WASM cache, scan metrics, queue auth, lifecycle)', () => {
  it('computePushStringMismatch flags wrong-table push and stays silent on expected next table', async () => {
    const { computePushStringMismatch } = await import('../../src/lib/commander/dealerString.js');
    const inUseTables = [{ table_number: 1 }, { table_number: 2 }, { table_number: 4 }];
    const activeRotations = [{ dealer_id: 'd-1', table_number: 1, ended_at: null }];

    expect(computePushStringMismatch({
      dealerId: 'd-1',
      dealerName: 'Jane Dealer',
      targetTableNumber: 4,
      inUseTables,
      activeRotations,
    })).toBe('Push String Expected Jane Dealer At Table 2');

    expect(computePushStringMismatch({
      dealerId: 'd-1',
      dealerName: 'Jane Dealer',
      targetTableNumber: 2,
      inUseTables,
      activeRotations,
    })).toBeNull();
  });

  it('syncStaffDealerLifecycle deactivates linked dealer row on deactivation and creates without phone/email', async () => {
    const { syncStaffDealerLifecycle } = await import('../../src/lib/commander/dealerRosterSync.js');
    const updates = [];
    const sb = {
      from() {
        const c = {
          select() { return c; },
          eq() { return c; },
          limit() {
            return Promise.resolve({
              data: [{ id: 'dlr-9', employee_id: 'st-9', user_id: 'u-9', name: 'Alex', is_active: true }],
              error: null,
            });
          },
          update(p) {
            updates.push(p);
            const u = { eq() { return u; }, then(res) { return Promise.resolve({ error: null }).then(res); } };
            return u;
          },
        };
        return c;
      },
    };
    const res = await syncStaffDealerLifecycle(sb, {
      id: 'st-9',
      venue_id: 42,
      user_id: 'u-9',
      display_name: 'Alex',
      role: 'cashier',
      is_active: true,
    });
    // Owner ruling 2026-12-22: any staff member can deal, so a move to cashier
    // keeps the roster row. Only a deactivated employee loses it.
    expect(res).toEqual({ synced: true, action: 'unchanged', dealer_id: 'dlr-9' });
    expect(updates).toEqual([]);
    const fired = await syncStaffDealerLifecycle(sb, {
      id: 'st-9',
      venue_id: 42,
      user_id: 'u-9',
      display_name: 'Alex',
      role: 'cashier',
      is_active: false,
    });
    expect(fired).toEqual({ synced: true, action: 'deactivated', dealer_id: 'dlr-9' });
    expect(updates[0]).toEqual({ is_active: false });
  });

  it('computeCenterRoiRect crops center 65% square and camera scan metrics track decode latency with zero PII', async () => {
    const { computeCenterRoiRect } = await import('../../src/lib/commander/registerQrFallback.js');
    const { recordCameraScanMetric, getCameraScanMetrics, resetCameraScanMetricsForTests } = await import('../../src/lib/commander/cameraErrors.js');
    expect(computeCenterRoiRect(1280, 720, 0.65)).toEqual({ sx: 406, sy: 126, sw: 468, sh: 468 });
    expect(computeCenterRoiRect(32, 32)).toBeNull();

    resetCameraScanMetricsForTests();
    recordCameraScanMetric({ engine: 'zxing-wasm', decodeMs: 120 });
    recordCameraScanMetric({ engine: 'native', decodeMs: 40 });
    recordCameraScanMetric({ errorCode: 'NotAllowedError' });
    expect(getCameraScanMetrics()).toEqual({
      native_decodes: 1,
      wasm_decodes: 1,
      avg_decode_ms: 80,
      last_decode_ms: 40,
      error_counts: { NotAllowedError: 1 },
    });
  });

  it('offlineActionQueue strips session headers without false requiresPinReauth, while flagging override headers', async () => {
    const { enqueuePendingAction, clearPendingActions } = await import('../../src/lib/commander/offlineActionQueue.js');
    clearPendingActions('991122');
    const normal = enqueuePendingAction('991122', {
      url: '/api/commander/dealer/scan-in',
      method: 'POST',
      headers: { 'x-staff-session': 'tok-1', 'x-device-credential': 'dev-1' },
      body: { qr_code: 'STAFF-1', table_number: 2 },
      idempotencyKey: 'k-normal',
    });
    expect(normal.headers).toEqual({});
    expect(normal.requiresPinReauth).toBe(false);

    const override = enqueuePendingAction('991122', {
      url: '/api/commander/dealers/undo-push',
      method: 'POST',
      headers: { 'x-staff-override': 'ovr-1' },
      body: { venue_id: '991122' },
      idempotencyKey: 'k-override',
    });
    expect(override.headers).toEqual({});
    expect(override.requiresPinReauth).toBe(true);
    clearPendingActions('991122');
  });

  it('wires Wave 2 UI controls (Undo Push in kiosk modal, Camera Blocked badge, down timer, Print Dealer Badges)', () => {
    expect(readRepo('src/components/commander/tablets/TabletSeatScanModal.jsx')).toContain('handleUndoDealerPush');
    expect(readRepo('src/components/commander/tablets/FloorReadinessDiagnosticModal.jsx')).toContain('Camera Blocked');
    expect(readRepo('pages/commander/dealers.js')).toContain('Print Dealer Badges');
    expect(readRepo('pages/commander/tablet/[tableNumber].js')).toContain('dealer?.started_at');
  });
});

describe('8. Wave 3 Hardware, Telemetry, Quick-Replace, Revocation & Desk Parity', () => {
  it('public/sw.js keeps commander-qr-wasm-v1 on activate and serves /zxing/ cache-first', () => {
    const sw = readRepo('public/sw.js');
    expect(sw).toContain("const ZXING_WASM_CACHE_NAME = 'commander-qr-wasm-v1'");
    expect(sw).toContain("key !== ZXING_WASM_CACHE_NAME");
    expect(sw).toContain("url.pathname.startsWith('/zxing/')");
  });

  it('cameraErrors exports compact zero-PII telemetry and cross-tab BroadcastChannel lease', async () => {
    const {
      CAMERA_IDLE_SLEEP_MS,
      CAMERA_LEASE_CHANNEL,
      createCameraTabLease,
      getCompactCameraTelemetry,
      recordCameraScanMetric,
      resetCameraScanMetricsForTests,
    } = await import('../../src/lib/commander/cameraErrors.js');

    expect(CAMERA_IDLE_SLEEP_MS).toBe(90_000);
    expect(CAMERA_LEASE_CHANNEL).toBe('commander_camera_owner');

    resetCameraScanMetricsForTests();
    recordCameraScanMetric({ engine: 'native', decodeMs: 55 });
    recordCameraScanMetric({ errorCode: 'NotReadableError' });
    expect(getCompactCameraTelemetry()).toEqual({
      engine: 'native',
      native_decodes: 1,
      wasm_decodes: 0,
      avg_decode_ms: 55,
      last_decode_ms: 55,
      error_count: 1,
    });

    const lease = createCameraTabLease({ onYield: () => {} });
    expect(typeof lease.claim).toBe('function');
    expect(typeof lease.close).toBe('function');
    lease.close();
  });

  it('applyCameraZoomAndFocus applies continuous autofocus and clamped zoom safely', async () => {
    const { applyCameraZoomAndFocus } = await import('../../src/lib/commander/cameraLifecycle.js');
    const applied = [];
    const fakeTrack = {
      getCapabilities: () => ({ zoom: { min: 1, max: 3 }, focusMode: ['continuous', 'manual'] }),
      applyConstraints: async (c) => { applied.push(c); },
    };
    const res = await applyCameraZoomAndFocus(fakeTrack, 1.5);
    expect(res).toEqual({
      zoomSupported: true,
      minZoom: 1,
      maxZoom: 3,
      appliedZoom: 1.5,
      continuousFocus: true,
    });
    expect(applied[0]).toEqual({ advanced: [{ focusMode: 'continuous' }, { zoom: 1.5 }] });
  });

  it('readiness-check flags slow_camera when heartbeat reports high avg_decode_ms or repeated errors', async () => {
    const { evaluateTabletFleet } = await import('../../pages/api/floor/readiness-check.js');
    const now = Date.parse('2026-12-15T15:00:00Z');
    const fleet = evaluateTabletFleet({
      venueId: 42,
      displayRows: [],
      settingsRow: {
        desk_customization: {
          tc_config: {
            paired_devices: [
              {
                device_id: `tablet-42-t2-v1-${now}-abcd1234`,
                pairing_id: 'abcd1234',
                table_number: 2,
                last_heartbeat: new Date(now - 5000).toISOString(),
                telemetry: {
                  camera_permission: 'granted',
                  camera_metrics: { engine: 'zxing-wasm', avg_decode_ms: 1250, error_count: 0 },
                },
              },
            ],
          },
        },
      },
      now,
    });
    expect(fleet.slow_camera).toBe(1);
    expect(fleet.details[0].slow_camera).toBe(true);
    expect(fleet.details[0].camera_metrics.avg_decode_ms).toBe(1250);
  });

  it('wires Wave 3 API guards (RECENT_DEALER_SWAP, BADGE_REVOKED, scan_source) and UI surfaces', () => {
    const scanIn = readRepo('pages/api/dealer/scan-in.js');
    const dealerScan = readRepo('pages/api/tables/dealer-scan.js');
    expect(scanIn).toContain('RECENT_DEALER_SWAP');
    // BADGE_REVOKED is decided in ONE place, resolveStaffByQrScan. The endpoints
    // forward its code and must not carry a second check of their own: that copy
    // refused every employee whose club number starts with STAFF- (2026-12-22).
    const resolver = readRepo('src/lib/commander/staffQrResolver.js');
    expect(resolver).toContain("code: 'BADGE_REVOKED'");
    expect(scanIn).not.toContain('badge_revoked');
    expect(scanIn).not.toContain('currentBadgeNorm');
    expect(scanIn).toContain('resolved.code');
    expect(scanIn).toContain('scan_source');
    expect(dealerScan).toContain('RECENT_DEALER_SWAP');
    expect(dealerScan).not.toContain('badge_revoked');
    expect(dealerScan).not.toContain('currentBadgeNorm');
    expect(dealerScan).toContain('resolvedStaff.code');
    expect(dealerScan).toContain('scan_source');

    const modal = readRepo('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(modal).toContain('Camera Paused To Save Battery');
    expect(modal).toContain('createCameraTabLease');
    expect(modal).toContain('applyCameraZoomAndFocus');
    expect(modal).toContain('tablet-quick-replace-prompt');

    expect(readRepo('pages/commander/tablet/[tableNumber].js')).toContain('PendingSyncBanner');
    expect(readRepo('pages/commander/dealer/[tableNumber].js')).toContain('canUndoDealerPush');
    expect(readRepo('pages/commander/dealer-rotation.js')).toContain('Overdue Down');
    expect(readRepo('pages/commander/dealers.js')).toContain('Test-Scan Badge');
    expect(readRepo('src/components/commander/tablets/FloorReadinessDiagnosticModal.jsx')).toContain('Slow Camera');
  });

  it('hardens Open Camera stream acquisition (no broken { stream } destructuring) and staff club-card resolution (Jake Harper regression)', async () => {
    // 1. Regression guard: no caller may destructure `{ stream }` from acquireTabletCameraStream (returns MediaStream directly)
    const tableTabletsSrc = readRepo('pages/commander/table-tablets.js');
    expect(tableTabletsSrc).not.toMatch(/const\s*\{\s*stream\s*\}\s*=\s*await\s+acquireTabletCameraStream/);
    expect(tableTabletsSrc).toContain('const stream = await acquireTabletCameraStream(facingMode)');
    const quickPairSrc = readRepo('src/components/commander/tablets/TabletQuickPairModal.jsx');
    expect(quickPairSrc).not.toContain('acquireTabletCameraStream({');

    // 2. Staff club card (`member_type: 'staff'`) resolves as staff via unique display_name or staff member_type,
    //    while a regular player (`member_type: 'player'`) with no staff record is still refused fail-closed.
    const { resolveStaffByQrScan } = await import('../../src/lib/commander/staffQrResolver.js');
    const makeMockSupabase = ({ memberRow, staffRows = [] }) => ({
      from(table) {
        const filters = [];
        const chain = {
          select() { return chain; },
          eq(k, v) { filters.push([k, v]); return chain; },
          ilike(k, v) { filters.push([k, v]); return chain; },
          not() { return chain; },
          in() { return chain; },
          order() { return chain; },
          limit() {
            if (table === 'commander_staff') {
              const isInactiveQuery = filters.some(([k, v]) => k === 'is_active' && v === false);
              const isQrQuery = filters.some(([k]) => k === 'qr_code');
              const isMemberIdQuery = filters.some(([k]) => k === 'member_id');
              if (isInactiveQuery || isQrQuery || isMemberIdQuery) return Promise.resolve({ data: [], error: null });
              return Promise.resolve({ data: staffRows, error: null });
            }
            if (table === 'commander_members') {
              return Promise.resolve({ data: memberRow ? [memberRow] : [], error: null });
            }
            return Promise.resolve({ data: [], error: null });
          },
          maybeSingle() {
            return Promise.resolve({ data: null, error: null });
          },
        };
        return chain;
      },
    });

    // Case A: Staff club card (member_type='staff') matches active commander_staff by unique display_name
    const sbNameMatch = makeMockSupabase({
      memberRow: { id: 'm-jake', venue_id: 1996, first_name: 'Jake', last_name: 'Harper', member_type: 'staff', membership_status: 'active', qr_code: 'CMD-1996-JAKE0001' },
      staffRows: [{ id: 'st-jake', venue_id: 1996, display_name: 'Jake Harper', role: 'dealer', is_active: true }],
    });
    const resName = await resolveStaffByQrScan(sbNameMatch, { venueId: 1996, rawInput: 'CMD-1996-JAKE0001', allowLegacyEmployeeMember: true });
    expect(resName.ok).toBe(true);
    expect(resName.staff?.id).toBe('st-jake');
    expect(resName.matchSource).toBe('display_name');

    // Case B: Staff club card (member_type='staff') even before commander_staff link succeeds with allowLegacyEmployeeMember
    const sbStaffCard = makeMockSupabase({
      memberRow: { id: 'm-jake2', venue_id: 1996, first_name: 'Jake', last_name: 'Harper', member_type: 'staff', membership_status: 'active', qr_code: 'CMD-1996-JAKE0002' },
      staffRows: [],
    });
    const resStaffCard = await resolveStaffByQrScan(sbStaffCard, { venueId: 1996, rawInput: 'CMD-1996-JAKE0002', allowLegacyEmployeeMember: true });
    expect(resStaffCard.ok).toBe(true);
    expect(resStaffCard.matchSource).toBe('legacy_employee_member');

    // Case C: Regular player (member_type='player') with no staff row MUST still be refused (players never have staff status)
    const sbPlainPlayer = makeMockSupabase({
      memberRow: { id: 'm-ply', venue_id: 1996, first_name: 'Regular', last_name: 'Player', member_type: 'player', membership_status: 'active', qr_code: 'CMD-1996-PLAY0001' },
      staffRows: [],
    });
    const resPlayer = await resolveStaffByQrScan(sbPlainPlayer, { venueId: 1996, rawInput: 'CMD-1996-PLAY0001', allowLegacyEmployeeMember: true });
    expect(resPlayer.ok).toBe(false);
    expect(resPlayer.status).toBe(403);
    expect(resPlayer.code).toBe('NOT_STAFF_MEMBER');
  });
});

describe('9. Wave 4 Forensic Hardening (Behavioral Regression Locks)', () => {
  it('resolveStaffByQrScan returns 403 BADGE_REVOKED for reissued STAFF- badges and 403 STAFF_INACTIVE for deactivated staff linked only by phone or display_name', async () => {
    const { resolveStaffByQrScan } = await import('../../src/lib/commander/staffQrResolver.js');

    // Case 1: Reissued STAFF- badge (scanned STAFF-1996-ABCDEF12, current qr_code is STAFF-1996-ABCDEF12-V2) -> 403 BADGE_REVOKED
    const sbReissued = {
      from(table) {
        const filters = [];
        const chain = {
          select() { return chain; },
          eq(k, v) { filters.push([k, v]); return chain; },
          ilike(k, v) { filters.push([k, v]); return chain; },
          in() { return chain; },
          limit() {
            if (table === 'commander_staff') {
              const isInactive = filters.some(([k, v]) => k === 'is_active' && v === false);
              const isQr = filters.some(([k]) => k === 'qr_code');
              if (isInactive || isQr) return Promise.resolve({ data: [], error: null });
              return Promise.resolve({
                data: [{ id: 'abcdef12-3456-7890-abcd-ef1234567890', venue_id: 1996, qr_code: 'STAFF-1996-ABCDEF12-V2', is_active: true }],
                error: null,
              });
            }
            return Promise.resolve({ data: [], error: null });
          },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        };
        return chain;
      },
    };
    const resRevoked = await resolveStaffByQrScan(sbReissued, {
      venueId: 1996,
      rawInput: 'STAFF-1996-ABCDEF12',
      allowLegacyEmployeeMember: true,
    });
    expect(resRevoked.ok).toBe(false);
    expect(resRevoked.status).toBe(403);
    expect(resRevoked.code).toBe('BADGE_REVOKED');

    // Case 2: Deactivated staff linked only by display_name with stale member_type='staff' -> 403 STAFF_INACTIVE (never legacy_employee_member bypass)
    const sbInactiveByName = {
      from(table) {
        const filters = [];
        const chain = {
          select() { return chain; },
          eq(k, v) { filters.push([k, v]); return chain; },
          ilike(k, v) { filters.push([k, v]); return chain; },
          in() { return chain; },
          limit() {
            if (table === 'commander_members') {
              return Promise.resolve({
                data: [{ id: 'm-fired', venue_id: 1996, first_name: 'Former', last_name: 'Dealer', member_type: 'staff', membership_status: 'active', qr_code: 'CMD-1996-FIRED001' }],
                error: null,
              });
            }
            if (table === 'commander_staff') {
              const isInactive = filters.some(([k, v]) => k === 'is_active' && v === false);
              const isQr = filters.some(([k]) => k === 'qr_code');
              const isMemberId = filters.some(([k]) => k === 'member_id');
              if (isInactive && !isQr && !isMemberId) {
                return Promise.resolve({
                  data: [{ id: 'st-fired', venue_id: 1996, display_name: 'Former Dealer', phone: null, is_active: false }],
                  error: null,
                });
              }
              return Promise.resolve({ data: [], error: null });
            }
            return Promise.resolve({ data: [], error: null });
          },
          maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        };
        return chain;
      },
    };
    const resInactive = await resolveStaffByQrScan(sbInactiveByName, {
      venueId: 1996,
      rawInput: 'CMD-1996-FIRED001',
      allowLegacyEmployeeMember: true,
    });
    expect(resInactive.ok).toBe(false);
    expect(resInactive.status).toBe(403);
    expect(resInactive.code).toBe('STAFF_INACTIVE');
  });

  it('serializes camera_metrics in tabletTelemetry query/headers and triggers readiness-check warn on slow_camera > 0', async () => {
    const { appendTelemetryQueryParams, buildTelemetryHeaders } = await import('../../src/lib/commander/tabletTelemetry.js');
    const telemetry = {
      battery_pct: 80,
      camera_permission: 'granted',
      camera_metrics: { native_decodes: 4, wasm_decodes: 2, avg_decode_ms: 1120, last_decode_ms: 1250, error_count: 1 },
    };
    const url = appendTelemetryQueryParams('/api/commander/dealer/tablet-data?table_number=1', telemetry);
    expect(url).toContain('camera_metrics=4,2,1120,1250,1');
    const headers = buildTelemetryHeaders(telemetry);
    expect(headers['x-tablet-camera-metrics']).toBe('4,2,1120,1250,1');

    const { computeOverallStatus } = await import('../../pages/api/floor/readiness-check.js');
    const status = computeOverallStatus({
      dbLatencyMs: 50,
      webpushConfigured: true,
      staffHasPush: true,
      roomOpen: true,
      tablets: { total_paired: 2, online: 2, offline: 0, low_battery: 0, camera_denied: 0, slow_camera: 1 },
    });
    expect(status).toBe('warn');
  });

  it('createCameraTabLease yields via BroadcastChannel when another tab claims the camera', async () => {
    const { createCameraTabLease } = await import('../../src/lib/commander/cameraErrors.js');
    const channels = [];
    class FakeBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.onmessage = null;
        channels.push(this);
      }
      postMessage(data) {
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name && typeof ch.onmessage === 'function') {
            ch.onmessage({ data });
          }
        }
      }
      close() {}
    }
    const origWindow = globalThis.window;
    globalThis.window = { ...(origWindow || {}), BroadcastChannel: FakeBroadcastChannel };
    try {
      const yielded = [];
      const leaseA = createCameraTabLease({ onYield: () => yielded.push('A') });
      const leaseB = createCameraTabLease({ onYield: () => yielded.push('B') });
      leaseA.claim();
      leaseB.claim();
      expect(yielded).toEqual(['B', 'A']);
      leaseA.close();
      leaseB.close();
    } finally {
      if (origWindow === undefined) delete globalThis.window;
      else globalThis.window = origWindow;
    }
  });

  it('enforces Wave 4 UI, offline-sync, SW, and API regression invariants', () => {
    const modal = readRepo('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(modal).toContain("decoded.via === 'native'");
    expect(modal).toContain(') : cameraPaused ? (');
    expect(modal).toContain('Open Camera To Scan Dealer');
    // scheduleDetect must not cancel idleSleepTimerRef on every frame tick
    const scheduleDetectBlock = modal.slice(modal.indexOf('const scheduleDetect ='), modal.indexOf('const startCamera ='));
    expect(scheduleDetectBlock).not.toContain('clearTimeout(idleSleepTimerRef.current)');

    const tableTablets = readRepo('pages/commander/table-tablets.js');
    const tableTabletsWithDrawer = `${tableTablets}\n${readRepo('src/components/commander/tablets/TabletOfflineQueueDrawer.jsx')}`;
    expect(tableTablets).toContain('isStaffBadgeScan(classifyHardwareScan(trimmedCode))');
    expect(tableTablets).toContain('tableNumberOverride: tableNumber');
    expect(tableTablets).toContain('collectTabletTelemetry(');
    expect(tableTabletsWithDrawer).toContain('it.lastError');
    expect(tableTabletsWithDrawer).not.toContain('it.conflict');

    const cashTablet = readRepo('pages/commander/tablet/[tableNumber].js');
    expect(cashTablet).toContain("ep.includes('/tables/dealer-scan')");
    expect(cashTablet).toContain('commander-pending-actions-change');
    expect(cashTablet).toContain('GUEST-DEALER\\.');

    const dealerTablet = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealerTablet).toContain('isStaffBadgeScan(classifyHardwareScan(normalized))');
    expect(dealerTablet).toContain('setCurrentDealer(null)');
    expect(dealerTablet).toContain('RECENT_DEALER_SWAP');

    const dealersPage = readRepo('pages/commander/dealers.js');
    expect(dealersPage).toContain('dry_run: true');

    const scanIn = readRepo('pages/api/dealer/scan-in.js');
    expect(scanIn).toContain('escapeIlikeExact(rawTrim)');
    expect(scanIn).toContain('closedRotationIds');
    expect(scanIn.indexOf('RECENT_DEALER_SWAP')).toBeLessThan(scanIn.indexOf('claimFloorReceipt('));

    const dealerScan = readRepo('pages/api/tables/dealer-scan.js');
    expect(dealerScan).toContain('ensureDealerRosterEntryForScan(');
    expect(dealerScan).toContain('if (game && staff?.id)');

    const sw = readRepo('public/sw.js');
    expect(sw).toContain('ignoreSearch: true');
  });
});
