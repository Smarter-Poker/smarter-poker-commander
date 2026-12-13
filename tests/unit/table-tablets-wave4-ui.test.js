import { buildPrintReportHtml } from '../../src/lib/commander/reportExport';
/**
 * Wave 4 Lane 3 Unit & Contract Suite:
 *  - tabletOfflineQueue.js (enqueue, dedupe, max 50 cap, flush 2xx/4xx/5xx/network, clear)
 *  - tabletTelemetry.js (safe collection with & without navigator.getBattery / throwing Safari permissions)
 *  - tabletKioskGuard.js (idle auto-update reload guard, dim threshold, forced power mode, drift & kiosk root styles)
 *  - tabletBroadcastClient.js (onStatusChange, full payload delivery, immediate device_revoked / fleet_power_mode)
 *  - Component SSR & contract checks: TabletSeatScanModal, TabletBatchVerifyModal,
 *    DealerChipCountModal, TabletAuditDrawer, TabletStatusStrip, and /tablet, /dealer, /player pages.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

globalThis.React = React;

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const {
  MAX_TABLET_QUEUE_ITEMS,
  enqueueTabletAction,
  getPendingTabletActions,
  getPendingVerifyEntryIds,
  flushTabletOfflineQueue,
  clearTabletOfflineQueue,
  isAllowedCommanderQueueUrl,
  tabletOfflineQueueKey,
} = await import('../../src/lib/commander/tabletOfflineQueue.js');

const {
  collectTabletTelemetry,
  appendTelemetryQueryParams,
  buildTelemetryHeaders,
} = await import('../../src/lib/commander/tabletTelemetry.js');

const {
  KIOSK_ROOT_STYLE,
  isTableIdleForAutoUpdate,
  shouldReloadForHealthVersion,
  shouldDimForIdle,
  computeBurnInDriftOffset,
} = await import('../../src/lib/commander/tabletKioskGuard.js');

const {
  subscribeTableSync,
  extractLocalDeviceId,
  matchesDeviceRevokePayload,
  matchesFleetPowerPayload,
  TABLE_SYNC_EVENT,
} = await import('../../src/lib/commander/tabletBroadcastClient.js');

const { default: TabletSeatScanModal } = await import('../../src/components/commander/tablets/TabletSeatScanModal.jsx');
const {
  default: TabletBatchVerifyModal,
  isBatchVerifiableSeat,
} = await import('../../src/components/commander/tablets/TabletBatchVerifyModal.jsx');
const {
  default: DealerChipCountModal,
  applyChipKeypadAction,
  parseChipKeypadInput,
} = await import('../../src/components/commander/tablets/DealerChipCountModal.jsx');
const { default: TabletAuditDrawer } = await import('../../src/components/commander/tablets/TabletAuditDrawer.jsx');
const {
  default: TabletStatusStrip,
  getTabletCopy,
  formatSyncAge,
} = await import('../../src/components/commander/tablets/TabletStatusStrip.jsx');

function createMockLocalStorage() {
  const store = new Map();
  return {
    get length() { return store.size; },
    key(idx) { return Array.from(store.keys())[idx] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(String(k), String(v)); },
    removeItem(k) { store.delete(String(k)); },
    clear() { store.clear(); },
  };
}

describe('1. tabletOfflineQueue.js - Scoped offline verify queue', () => {
  let prevWindow;

  beforeEach(() => {
    prevWindow = globalThis.window;
    globalThis.window = {
      localStorage: createMockLocalStorage(),
      dispatchEvent: vi.fn(),
    };
  });

  afterEach(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  it('enqueues with stable UUID idempotency key, deduplicates without rotating key, and tracks pending entry IDs', () => {
    const first = enqueueTabletAction(1996, 5, {
      actionType: 'verify',
      url: '/api/commander/tournaments/t1/entries/e1/verify',
      body: { table_number: 5, seat_number: 2, method: 'dealer_tap' },
      entryId: 'e1',
      seatNumber: 2,
    });
    expect(first.deduplicated).toBe(false);
    expect(first.count).toBe(1);
    expect(first.item.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/i);

    const dup = enqueueTabletAction(1996, 5, {
      actionType: 'verify',
      url: '/api/commander/tournaments/t1/entries/e1/verify',
      body: { table_number: 5, seat_number: 2, method: 'dealer_tap' },
      entryId: 'e1',
      seatNumber: 2,
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.count).toBe(1);
    expect(dup.item.idempotencyKey).toBe(first.item.idempotencyKey);

    expect(getPendingTabletActions(1996, 5)).toHaveLength(1);
    expect(getPendingTabletActions(1996, 6)).toHaveLength(0);
    expect(getPendingVerifyEntryIds(1996, 5).has('e1')).toBe(true);
  });

  it('caps queue size at MAX_TABLET_QUEUE_ITEMS (50)', () => {
    expect(MAX_TABLET_QUEUE_ITEMS).toBe(50);
    for (let i = 1; i <= 58; i += 1) {
      enqueueTabletAction(1996, 3, {
        actionType: 'verify',
        url: `/api/commander/tournaments/t1/entries/e${i}/verify`,
        entryId: `e${i}`,
      });
    }
    const items = getPendingTabletActions(1996, 3);
    expect(items).toHaveLength(50);
    expect(items[0].entryId).toBe('e9');
    expect(items[49].entryId).toBe('e58');
  });

  it('flushes FIFO for an explicit scope: drops 2xx and 4xx, keeps 5xx and network throws, and supports clearTabletOfflineQueue', async () => {
    enqueueTabletAction(1996, 7, { actionType: 'verify', url: '/api/commander/tournaments/t1/entries/ok-200/verify', entryId: 'e1' });
    enqueueTabletAction(1996, 7, { actionType: 'verify', url: '/api/commander/tournaments/t1/entries/conflict-409/verify', entryId: 'e2' });
    enqueueTabletAction(1996, 7, { actionType: 'verify', url: '/api/commander/tournaments/t1/entries/err-503/verify', entryId: 'e3' });
    enqueueTabletAction(1996, 7, { actionType: 'verify-batch', url: '/api/commander/tournaments/t1/tables/7/verify-batch', entryIds: ['e4', 'e5'] });

    const fetcher = vi.fn(async (url, init) => {
      expect(init.headers['X-Idempotency-Key']).toMatch(/^[a-f0-9-]{36}$/i);
      if (url.includes('ok-200')) return { status: 200, ok: true };
      if (url.includes('conflict-409')) return { status: 409, ok: false };
      if (url.includes('err-503')) return { status: 503, ok: false };
      throw new TypeError('Failed To Fetch');
    });

    const summary = await flushTabletOfflineQueue(1996, 7, fetcher);
    expect(summary).toEqual({ flushed: 1, succeeded: 1, dropped: 1, kept: 2, remaining: 2 });

    const remaining = getPendingTabletActions(1996, 7);
    expect(remaining.map((r) => r.url)).toEqual([
      '/api/commander/tournaments/t1/entries/err-503/verify',
      '/api/commander/tournaments/t1/tables/7/verify-batch',
    ]);
    expect(remaining[0].attempts).toBe(1);
    expect(getPendingVerifyEntryIds(1996, 7).has('e4')).toBe(true);

    const cleared = clearTabletOfflineQueue(1996, 7);
    expect(cleared).toBe(2);
    expect(getPendingTabletActions(1996, 7)).toEqual([]);
    expect(globalThis.window.localStorage.getItem(tabletOfflineQueueKey(1996, 7))).toBeNull();
  });

  it('rejects non-/api/commander/ URLs on enqueue and flush, and refuses unscoped all-keys flush', async () => {
    expect(isAllowedCommanderQueueUrl('/api/commander/tournaments/t1/entries/e1/verify')).toBe(true);
    expect(isAllowedCommanderQueueUrl('https://evil.example/steal')).toBe(false);
    expect(isAllowedCommanderQueueUrl('/api/other/route')).toBe(false);
    expect(isAllowedCommanderQueueUrl('/api/commander/../admin')).toBe(false);

    // Enqueue refuses non-/api/commander/ URLs and missing scope
    expect(enqueueTabletAction(1996, 4, { url: 'https://evil.example/steal', entryId: 'bad1' }).item).toBeNull();
    expect(enqueueTabletAction('', 4, { url: '/api/commander/tournaments/t1/entries/e1/verify', entryId: 'bad2' }).item).toBeNull();
    expect(enqueueTabletAction(1996, '', { url: '/api/commander/tournaments/t1/entries/e1/verify', entryId: 'bad3' }).item).toBeNull();

    // Seed valid queue on Table 4 and another queue on Table 5
    enqueueTabletAction(1996, 4, { url: '/api/commander/tournaments/t1/entries/e1/verify', entryId: 'e1' });
    enqueueTabletAction(1996, 5, { url: '/api/commander/tournaments/t1/entries/e2/verify', entryId: 'e2' });

    // Inject a tampered external URL directly into Table 4's localStorage queue
    const key4 = tabletOfflineQueueKey(1996, 4);
    const tampered = [
      ...JSON.parse(globalThis.window.localStorage.getItem(key4)),
      { id: 'x', idempotencyKey: 'x', url: 'https://evil.example/exfil', method: 'POST', body: {} },
      { id: 'y', idempotencyKey: 'y', url: '/not-commander/hook', method: 'POST', body: {} },
    ];
    globalThis.window.localStorage.setItem(key4, JSON.stringify(tampered));

    const fetcher = vi.fn(async () => ({ status: 200, ok: true }));

    // Unscoped flush (no venueId/tableNumber) MUST do nothing and never call fetcher
    const unscopedRes = await flushTabletOfflineQueue(fetcher);
    expect(unscopedRes).toEqual({ flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    const partialScopeRes = await flushTabletOfflineQueue(fetcher, { venueId: 1996 });
    expect(partialScopeRes).toEqual({ flushed: 0, succeeded: 0, dropped: 0, kept: 0, remaining: 0 });
    expect(fetcher).not.toHaveBeenCalled();

    // Scoped flush on Table 4: executes only valid /api/commander/ URL, drops the 2 bad URLs, never touches Table 5
    const scopedRes = await flushTabletOfflineQueue(fetcher, { venueId: 1996, tableNumber: 4 });
    expect(scopedRes).toEqual({ flushed: 1, succeeded: 1, dropped: 2, kept: 0, remaining: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/commander/tournaments/t1/entries/e1/verify');
    expect(getPendingTabletActions(1996, 4)).toEqual([]);
    expect(getPendingTabletActions(1996, 5)).toHaveLength(1);
  });
});

describe('2. tabletTelemetry.js - Safe hardware & sync telemetry', () => {
  it('collects battery, wake lock, camera permission, sync mode and app version when supported', async () => {
    const fakeNav = {
      onLine: true,
      getBattery: vi.fn(async () => ({ level: 0.784, charging: true })),
      permissions: {
        query: vi.fn(async () => ({ state: 'granted' })),
      },
    };
    const snap = await collectTabletTelemetry({
      wakeLockActive: true,
      syncMode: 'live',
      appVersion: 'sha-123456',
      navigatorObj: fakeNav,
    });
    expect(snap).toEqual({
      battery_pct: 78,
      battery_charging: true,
      wake_lock: true,
      camera_permission: 'granted',
      sync_mode: 'live',
      app_version: 'sha-123456',
    });

    const url = appendTelemetryQueryParams('/api/commander/dealer/tablet-data?table=4', snap);
    expect(url).toContain('battery_pct=78');
    expect(url).toContain('is_charging=1');
    expect(url).toContain('wake_lock=1');
    expect(url).toContain('camera_permission=granted');
    expect(url).toContain('sync_mode=live');
    expect(url).toContain('app_version=sha-123456');

    const headers = buildTelemetryHeaders(snap);
    expect(headers['x-tablet-battery-pct']).toBe('78');
    expect(headers['x-tablet-sync-mode']).toBe('live');
    expect(headers['x-tablet-wake-lock']).toBe('1');
  });

  it('never throws on Safari / unsupported APIs (missing getBattery, throwing permissions.query)', async () => {
    const safariNav = {
      onLine: false,
      permissions: {
        query: vi.fn(() => { throw new TypeError('camera not supported'); }),
      },
    };
    const snap = await collectTabletTelemetry({
      wakeLockActive: false,
      syncMode: 'live',
      appVersion: null,
      navigatorObj: safariNav,
    });
    expect(snap).toEqual({
      battery_pct: null,
      battery_charging: null,
      wake_lock: false,
      camera_permission: 'unknown',
      sync_mode: 'offline',
      app_version: null,
    });
  });
});

describe('3. tabletKioskGuard.js - Idle auto-update & overnight burn-in dim guard', () => {
  it('only permits auto-update reload when table is available with 0 players, not preview, and version changed', () => {
    expect(isTableIdleForAutoUpdate({ tableStatus: 'available', playerCount: 0, preview: false })).toBe(true);
    expect(isTableIdleForAutoUpdate({ tableStatus: 'available', playerCount: 1, preview: false })).toBe(false);
    expect(isTableIdleForAutoUpdate({ tableStatus: 'in_use', playerCount: 0, preview: false })).toBe(false);
    expect(isTableIdleForAutoUpdate({ tableStatus: 'available', playerCount: 0, preview: true })).toBe(false);

    expect(shouldReloadForHealthVersion({
      bootVersion: 'abc111',
      latestVersion: 'def222',
      tableStatus: 'available',
      playerCount: 0,
      preview: false,
      hasReloaded: false,
    })).toBe(true);

    expect(shouldReloadForHealthVersion({
      bootVersion: 'abc111',
      latestVersion: 'abc111',
      tableStatus: 'available',
      playerCount: 0,
      preview: false,
      hasReloaded: false,
    })).toBe(false);

    expect(shouldReloadForHealthVersion({
      bootVersion: 'abc111',
      latestVersion: 'def222',
      tableStatus: 'available',
      playerCount: 2,
      preview: false,
      hasReloaded: false,
    })).toBe(false);

    expect(shouldReloadForHealthVersion({
      bootVersion: 'abc111',
      latestVersion: 'def222',
      tableStatus: 'available',
      playerCount: 0,
      preview: false,
      hasReloaded: true,
    })).toBe(false);
  });

  it('evaluates dim threshold, respects forced fleet_power_mode, never dims in preview, and exports kiosk root styles', () => {
    const start = 1_000_000;
    const fifteenMin = 15 * 60 * 1000;
    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start + fifteenMin - 1000,
      dimMinutes: 15,
      tableStatus: 'available',
      playerCount: 0,
      preview: false,
    })).toBe(false);

    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start + fifteenMin,
      dimMinutes: 15,
      tableStatus: 'closed',
      playerCount: 0,
      preview: false,
    })).toBe(true);

    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start + fifteenMin,
      dimMinutes: 15,
      tableStatus: 'available',
      playerCount: 1,
      preview: false,
    })).toBe(false);

    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start,
      tableStatus: 'in_use',
      playerCount: 5,
      preview: false,
      forcedPowerMode: 'dim',
    })).toBe(true);

    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start + fifteenMin * 2,
      tableStatus: 'available',
      playerCount: 0,
      preview: false,
      forcedPowerMode: 'wake',
    })).toBe(false);

    expect(shouldDimForIdle({
      idleSinceMs: start,
      nowMs: start + fifteenMin * 2,
      tableStatus: 'available',
      playerCount: 0,
      preview: true,
      forcedPowerMode: 'dim',
    })).toBe(false);

    expect(computeBurnInDriftOffset(1)).toEqual({ x: 28, y: -18 });
    expect(KIOSK_ROOT_STYLE).toMatchObject({
      overscrollBehavior: 'none',
      userSelect: 'none',
      touchAction: 'manipulation',
    });
  });
});

describe('4. tabletBroadcastClient.js - Status callback & urgent control event delivery', () => {
  it('emits live/polling status transitions and delivers device_revoked & fleet_power_mode immediately without debounce delay', () => {
    vi.useFakeTimers();
    try {
      let broadcastCb = null;
      let statusCb = null;
      const channel = {
        on: vi.fn((kind, filter, cb) => {
          if (kind === 'broadcast' && filter?.event === TABLE_SYNC_EVENT) broadcastCb = cb;
          return channel;
        }),
        subscribe: vi.fn((cb) => {
          statusCb = cb;
          return channel;
        }),
      };
      const sb = { channel: vi.fn(() => channel), removeChannel: vi.fn() };
      const events = [];
      const statuses = [];

      const unsub = subscribeTableSync(sb, 1996, 4, (p) => events.push(p), {
        onStatusChange: (s) => statuses.push(s),
      });

      statusCb('SUBSCRIBED');
      statusCb('CHANNEL_ERROR');
      expect(statuses).toEqual(['live', 'polling']);

      // Immediate delivery for device_revoked (zero debounce wait)
      broadcastCb({ payload: { event_type: 'device_revoked', table_number: 4, device_id: 'dev-1' } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ event_type: 'device_revoked', device_id: 'dev-1' });

      // Immediate venue-wide delivery for fleet_power_mode
      broadcastCb({ payload: { event_type: 'fleet_power_mode', table_number: null, mode: 'dim' } });
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({ event_type: 'fleet_power_mode', mode: 'dim' });

      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('extractLocalDeviceId decodes base64url credential payloads safely and matchesDeviceRevokePayload / matchesFleetPowerPayload enforce strict targeting', () => {
    const mkToken = (obj) => `${Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')}.fakeSig`;
    expect(extractLocalDeviceId(mkToken({ pairing_id: 'pair-111' }))).toBe('pair-111');
    expect(extractLocalDeviceId(mkToken({ did: 'did-222' }))).toBe('did-222');
    expect(extractLocalDeviceId(mkToken({ device_id: 'dev-333' }))).toBe('dev-333');
    expect(extractLocalDeviceId(mkToken({ d: 'short-444' }))).toBe('short-444');
    expect(extractLocalDeviceId('not-a-valid-token')).toBeNull();
    expect(extractLocalDeviceId('')).toBeNull();
    expect(extractLocalDeviceId(null)).toBeNull();

    // Specific device_id revoke MUST match ONLY that device_id (never wipe another healthy tablet on the same table!)
    expect(matchesDeviceRevokePayload({ device_id: 'dev-1', table_number: 4 }, { tableNumber: 4, localDeviceId: 'dev-1' })).toBe(true);
    expect(matchesDeviceRevokePayload({ device_id: 'dev-1', table_number: 4 }, { tableNumber: 4, localDeviceId: 'dev-2' })).toBe(false);
    expect(matchesDeviceRevokePayload({ device_id: 'dev-1', table_number: 4 }, { tableNumber: 4, localDeviceId: null })).toBe(false);
    expect(
      matchesDeviceRevokePayload(
        { device_id: 'paired-1996-table-4-v0-abc12345-1700000000', table_number: 4 },
        { tableNumber: 4, localDeviceId: 'abc12345' }
      )
    ).toBe(true);

    // Per-table revoke (device_id absent/null) matches ONLY that table_number
    expect(matchesDeviceRevokePayload({ device_id: null, table_number: 4 }, { tableNumber: 4, localDeviceId: 'dev-2' })).toBe(true);
    expect(matchesDeviceRevokePayload({ device_id: null, table_number: 4 }, { tableNumber: 5, localDeviceId: 'dev-2' })).toBe(false);

    // Missing BOTH device_id and table_number fails closed (returns false unless explicit venue scope)
    expect(matchesDeviceRevokePayload({ device_id: null, table_number: null }, { tableNumber: 4, localDeviceId: 'dev-1' })).toBe(false);
    expect(matchesDeviceRevokePayload({}, { tableNumber: 4, localDeviceId: 'dev-1' })).toBe(false);
    expect(matchesDeviceRevokePayload(null, { tableNumber: 4, localDeviceId: 'dev-1' })).toBe(false);
    expect(matchesDeviceRevokePayload({ scope: 'venue', device_id: null, table_number: null }, { tableNumber: 4, localDeviceId: 'dev-1' })).toBe(true);

    // Subset fleet_power_mode targeting
    expect(matchesFleetPowerPayload({ mode: 'dim', table_numbers: [4, 5], table_number: null }, 4)).toBe(true);
    expect(matchesFleetPowerPayload({ mode: 'dim', table_numbers: [4, 5], table_number: null }, 6)).toBe(false);
    expect(matchesFleetPowerPayload({ mode: 'wake', table_number: 3 }, 3)).toBe(true);
    expect(matchesFleetPowerPayload({ mode: 'wake', table_number: 3 }, 4)).toBe(false);
    expect(matchesFleetPowerPayload({ mode: 'dim', table_number: null }, 8)).toBe(true);
  });
});

describe('5. Wave 4 UI Components - SSR rendering, keypad math & contracts', () => {
  it('TabletSeatScanModal renders unified Rapid-Seat & SatinButton variant= cleanly', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletSeatScanModal, {
        open: true,
        tableNumber: 3,
        venueId: 1996,
        initialSeat: 2,
        openSeats: [2, 5, 8],
        onClose: () => {},
      })
    );
    expect(html).toContain('data-satin-dialog="tablet-seat-scan-modal"');
    expect(html).toContain('Rapid Seat: Auto-Next Seat');
    expect(html).toContain('Seat 2');

    const src = read('src/components/commander/tablets/TabletSeatScanModal.jsx');
    expect(src).toContain('startNfcScan');
    expect(src).toContain('isWebNfcSupported');
    expect(src).toContain('RAPID_SEAT_BANNER_MS = 900');
    expect(src).not.toMatch(/<SatinButton[^>]*\btone=/);
  });

  it('TabletBatchVerifyModal lists Pending Verify, Incoming Move, and Blinded Off seats with 44px controls', () => {
    expect(isBatchVerifiableSeat({ pending_verification: true })).toBe(true);
    expect(isBatchVerifiableSeat({ absent_marked: true })).toBe(true);
    expect(isBatchVerifiableSeat({ incoming_move: true })).toBe(true);
    expect(isBatchVerifiableSeat({ verified: true })).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(TabletBatchVerifyModal, {
        open: true,
        tournamentId: 't-1',
        tournamentName: 'Daily Deepstack',
        tableNumber: 4,
        venueId: 1996,
        players: [
          { entry_id: 'e1', seat_number: 1, player_name: 'Alex River', pending_verification: true, verified: false },
          { entry_id: 'e2', seat_number: 3, player_name: 'Maya Turn', incoming_move: true, verified: false },
          { entry_id: 'e3', seat_number: 6, player_name: 'Sam Flop', absent_marked: true, verified: false },
        ],
        onClose: () => {},
      })
    );
    expect(html).toContain('data-satin-dialog="tablet-batch-verify"');
    expect(html).toContain('Alex River');
    expect(html).toContain('Incoming Move');
    expect(html).toContain('Blinded Off');
    expect(html).toContain('Verify All Present');
    expect(html).toContain('Mark Absent');
  });

  it('DealerChipCountModal touch keypad calculates decimals, K (x1,000), 000, Clear & renders Table Total', () => {
    expect(applyChipKeypadAction('', '1')).toBe('1');
    expect(applyChipKeypadAction('12', '.')).toBe('12.');
    expect(applyChipKeypadAction('12.', '5')).toBe('12.5');
    expect(applyChipKeypadAction('12.5', 'K')).toBe('12500');
    expect(applyChipKeypadAction('25', '000')).toBe('25000');
    expect(applyChipKeypadAction('25000', 'clear')).toBe('');
    expect(parseChipKeypadInput('12500')).toBe(12500);
    expect(parseChipKeypadInput('')).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(DealerChipCountModal, {
        open: true,
        tournamentId: 't-1',
        tableNumber: 2,
        averageStack: 30000,
        players: [
          { entry_id: 'e1', seat_number: 1, player_name: 'Player One', current_chips: 25000 },
          { entry_id: 'e2', seat_number: 2, player_name: 'Player Two', current_chips: 35000 },
        ],
        onClose: () => {},
      })
    );
    expect(html).toContain('data-satin-dialog="dealer-chip-count"');
    expect(html).toContain('Table Total Chips');
    expect(html).toContain('Expected Table Avg');
    expect(html).toContain('K (x1,000)');
    expect(html).toContain('Save &amp; Next');
  });

  it('TabletAuditDrawer renders registered SatinDialog shell, uses explicit staffSession prop (never localStorage), and fetches audit-drawer API', () => {
    const html = renderToStaticMarkup(
      React.createElement(TabletAuditDrawer, {
        open: true,
        tableNumber: 8,
        venueId: 1996,
        staffSession: { id: 'mgr-1', role: 'manager', venue_id: 1996 },
        onClose: () => {},
      })
    );
    expect(html).toContain('data-satin-dialog="tablet-audit-drawer"');
    expect(html).toContain('Table 8 Audit Log');

    const src = read('src/components/commander/tablets/TabletAuditDrawer.jsx');
    expect(src).toContain('/audit-drawer?limit=25');
    expect(src).toContain('staffSession = null');
    expect(src).toContain("'x-staff-session': sessionHeader");
    expect(src).not.toContain('getStaffSession');
    expect(src).not.toContain('commander_staff');
  });

  it('TabletStatusStrip renders Live/Offline/Queued, stale Last Synced age, High Hand ticker, and EN/ES toggle', () => {
    expect(getTabletCopy('en').sitPlayer).toBe('Sit Player');
    expect(getTabletCopy('es').sitPlayer).toBe('Sentar Jugador');
    expect(getTabletCopy('es').verify).toBe('Verificar');
    expect(formatSyncAge(1000, 30_000)).toBe('');
    expect(formatSyncAge(1000, 125_000)).toBe('2m Ago');

    const html = renderToStaticMarkup(
      React.createElement(TabletStatusStrip, {
        syncStatus: 'polling',
        isOnline: false,
        queuedCount: 3,
        lastSyncedAtMs: 1000,
        nowMs: 185_000,
        highHandTicker: { hand_rank: 'Quad Aces', player_name: 'Jordan Ace' },
        isTournamentTable: false,
        lang: 'es',
        onChangeLang: () => {},
      })
    );
    expect(html).toContain('Sin Conexión - 3 En Cola');
    expect(html).toContain('Last Synced 3m Ago');
    expect(html).toContain('Mano Alta: Quad Aces - Jordan Ace');
    expect(html).toContain('>EN<');
    expect(html).toContain('>ES<');
  });

  it('/tablet, /dealer, and /player wire Wave 4 APIs, lazy modals, remote revoke wipe, and preview/dialog invariants', () => {
    const tablet = read('pages/commander/tablet/[tableNumber].js');
    const statusStrip = read('src/components/commander/tablets/TabletStatusStrip.jsx');
    expect(tablet).toContain('TabletBatchVerifyModal');
    expect(tablet).toContain('TabletAuditDrawer');
    expect(tablet).toContain('TabletStatusStrip');
    expect(tablet).toContain('/api/commander/floor/seat-hold-action');
    expect(tablet).toContain('/api/commander/tables/dealer-scan');
    expect(tablet).toContain('Tablet Unpaired - Scan Or Enter Manager PIN');
    expect(tablet).toContain("action: 'redeem_pairing_code'");
    expect(tablet).toContain('storeDeviceCredential');
    expect(tablet).toContain('auditStaffSession');
    expect(tablet).toContain('staffSession={auditStaffSession}');
    expect(tablet).toContain('setAuditStaffSession(null)');
    expect(tablet).toContain('matchesDeviceRevokePayload');
    expect(tablet).toContain('matchesFleetPowerPayload');
    expect(tablet).toContain('commander_seat_timers_');
    expect(tablet).toContain('const opened = openPrintReport({');
    expect(tablet).toContain('setToastMsg(opened ?');
    const slip = buildPrintReportHtml({
      venueName: '<script>venue()</script>',
      sections: [{ title: 'Seat', headers: ['Player'], rows: [['<img src=x onerror=alert(1)>']] }],
    });
    expect(slip).toContain('&lt;img');
    expect(slip).toContain('&lt;script&gt;venue');
    expect(slip).not.toContain('<img src=x');
    expect(slip).not.toContain('<script>venue');
    expect(tablet).not.toContain('label: `Verify ${player.player_name');
    expect(statusStrip).toContain('Print Move Slip');
    expect(statusStrip).toContain('Tablet Unpaired - Scan Or Enter Manager PIN');
    expect(tablet).not.toContain('TabletQrSeatModal');

    // Audit PIN MUST return before writing localStorage.commander_staff
    const pinStart = tablet.indexOf('const verifyPinAndSwitch');
    const pinEnd = tablet.indexOf('const startSeatTimer');
    const pinBlock = tablet.slice(pinStart, pinEnd);
    expect(pinBlock.indexOf("pinPurpose === 'audit'")).toBeGreaterThan(-1);
    expect(pinBlock.indexOf('setAuditStaffSession(verifiedSession)')).toBeLessThan(
      pinBlock.indexOf("window.localStorage.setItem('commander_staff'")
    );

    const dealer = read('pages/commander/dealer/[tableNumber].js');
    expect(dealer).toContain('TabletBatchVerifyModal');
    expect(dealer).toContain('DealerChipCountModal');
    expect(dealer).toContain('Request Rebuy Runner');
    expect(dealer).toContain('Request Add-On Runner');
    expect(dealer).toContain('Eliminated By Which Seat?');
    expect(dealer).toContain('eliminated_by_entry_id');
    expect(dealer).toContain('runner_type');
    expect(dealer).toContain('/api/commander/floor/seat-hold-action');
    expect(dealer).toContain('matchesDeviceRevokePayload');
    expect(dealer).toContain('matchesFleetPowerPayload');
    expect(dealer).toContain('commander_seat_timers_');
    expect(dealer).not.toContain('label: `Verify ${player.player_name');

    const player = read('pages/commander/player/[tableNumber].js');
    expect(player).toContain('TabletStatusStrip');
    expect(player).toContain('useTabletKioskGuard');
    expect(player).toContain('Tablet Unpaired - Scan Or Enter Manager PIN');
    expect(player).toContain('matchesDeviceRevokePayload');
    expect(player).toContain('matchesFleetPowerPayload');
    expect(player).toContain('commander_seat_timers_');
  });
});
