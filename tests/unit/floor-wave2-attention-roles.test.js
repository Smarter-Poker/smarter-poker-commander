// @vitest-environment jsdom
/**
 * Club Commander Tables & Floor Wave 2 — Lane 3 Unit & Render Tests
 *
 * Covers:
 *  1. Granular Floor Permissions (`src/lib/commander/floorPermissions.js`)
 *  2. Shared Staff Console Write-Recovery Hook & Banner (`src/lib/commander/floorReconnectRecovery.js`)
 *  3. Needs Attention: Low-Battery Tablets, Table Maintenance Issues & Inline Action Metadata
 *     (`src/lib/commander/floorAttention.js`, `src/lib/commander/floorAttentionServer.js`)
 *  4. Needs Attention One-Tap Inline Actions, Permission Gating & Reconnect Recovery
 *     (`src/components/commander/floor/FloorAttention.jsx`)
 *  5. Open Room Wizard Dealer Readiness & Optional Auto-Assign
 *     (`src/components/commander/ops/OpenRoomWizardModal.jsx`)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { harness, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';

const routerPushMock = vi.hoisted(() => vi.fn());

vi.mock('next/router', () => ({
  default: { router: {}, push: routerPushMock },
  useRouter: () => ({ push: routerPushMock, query: {}, pathname: '/commander/dashboard' }),
}));

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  useCommanderSync: () => {},
  broadcastChange: vi.fn(),
  default: () => {},
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => harness.client(),
}));

const {
  FLOOR_PERMISSION_KEYS,
  FLOOR_PERMISSION_LABELS,
  DEFAULT_FLOOR_PERMISSIONS,
  resolveFloorPermissions,
  canPerformFloorAction,
  sanitizeFloorRoleOverrides,
} = await import('../../src/lib/commander/floorPermissions');

const {
  WRITE_RECOVERY_STATUS,
  isNetworkInterruptionError,
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
} = await import('../../src/lib/commander/floorReconnectRecovery');

const {
  TABLET_LOW_BATTERY_THRESHOLD,
  floorAttentionRows,
  floorFeeds,
  lowBatteryTabletRows,
  tableMaintenanceRows,
} = await import('../../src/lib/commander/floorAttention');

const { buildFloorAttention } = await import('../../src/lib/commander/floorAttentionServer');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings');
const { default: FloorAttention } = await import('../../src/components/commander/floor/FloorAttention.jsx');
const {
  default: OpenRoomWizardModal,
  evaluateDealerReadiness,
  matchDealersToOpenedTables,
} = await import('../../src/components/commander/ops/OpenRoomWizardModal.jsx');

const ROOT = join(__dirname, '..', '..');
const jsonResponse = (body, status = 200) => Promise.resolve(
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

// ---------------------------------------------------------------------------
// 1. Granular Floor Permissions
// ---------------------------------------------------------------------------
describe('Granular Floor Permissions (floorPermissions.js)', () => {
  it('is a pure zero-import helper usable on both client and server', () => {
    const src = readFileSync(join(ROOT, 'src/lib/commander/floorPermissions.js'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s+/m);
    expect(src).not.toMatch(/\brequire\s*\(/);
  });

  it('defines all 14 explicit action keys with Title Case labels', () => {
    expect(FLOOR_PERMISSION_KEYS).toEqual([
      'claim_service_calls',
      'claim_urgent_calls',
      'seat_waitlist',
      'open_games',
      'advance_rotation',
      'swap_dealers',
      'undo_push',
      'manage_must_move',
      'manage_table_changes',
      'manage_maintenance',
      'force_close_table',
      'revoke_tablets',
      'edit_floor_layout',
      'edit_rewards_rules',
    ]);
    for (const key of FLOOR_PERMISSION_KEYS) {
      expect(typeof FLOOR_PERMISSION_LABELS[key]).toBe('string');
      expect(FLOOR_PERMISSION_LABELS[key].length).toBeGreaterThan(3);
    }
  });

  it('grants owner, manager, and admin all permissions and never lets overrides lock them out', () => {
    const hostileOverrides = {
      owner: { force_close_table: false, edit_rewards_rules: false },
      manager: { revoke_tablets: false, claim_urgent_calls: false },
      admin: { advance_rotation: false },
    };
    const hostileStaffPerms = { force_close_table: false, edit_rewards_rules: false };

    for (const role of ['owner', 'manager', 'admin']) {
      const resolved = resolveFloorPermissions(role, hostileOverrides, hostileStaffPerms);
      for (const key of FLOOR_PERMISSION_KEYS) {
        expect(resolved[key], `${role}.${key}`).toBe(true);
        expect(canPerformFloorAction({ role, permissions: hostileStaffPerms }, key, hostileOverrides)).toBe(true);
      }
    }
  });

  it('separates brush as runner/waitlist-only and fails closed for dealer, cashier, security, and unknown roles', () => {
    const brush = resolveFloorPermissions('brush');
    expect(brush.claim_service_calls).toBe(true);
    expect(brush.seat_waitlist).toBe(true);
    expect(brush.manage_table_changes).toBe(true);
    for (const denied of [
      'claim_urgent_calls',
      'open_games',
      'advance_rotation',
      'swap_dealers',
      'undo_push',
      'manage_must_move',
      'manage_maintenance',
      'force_close_table',
      'revoke_tablets',
      'edit_floor_layout',
      'edit_rewards_rules',
    ]) {
      expect(brush[denied], `brush.${denied}`).toBe(false);
    }

    for (const role of ['dealer', 'cashier', 'security', 'guest', '']) {
      const perms = resolveFloorPermissions(role);
      for (const key of FLOOR_PERMISSION_KEYS) {
        expect(perms[key], `${role || 'empty'}.${key}`).toBe(false);
      }
    }
    expect(canPerformFloorAction(null, 'claim_service_calls')).toBe(false);
    expect(canPerformFloorAction({ role: 'owner' }, 'unknown_action')).toBe(false);
  });

  it('preserves backwards-compatible floor defaults and lets venues tighten floor via desk_customization.floor_role_permissions', () => {
    expect(DEFAULT_FLOOR_PERMISSIONS.floor.claim_urgent_calls).toBe(true);
    expect(DEFAULT_FLOOR_PERMISSIONS.floor.advance_rotation).toBe(true);
    expect(DEFAULT_FLOOR_PERMISSIONS.floor.force_close_table).toBe(true);
    expect(DEFAULT_FLOOR_PERMISSIONS.floor.edit_rewards_rules).toBe(false);

    const deskCustomization = {
      tc_config: {
        floor_role_permissions: {
          floor: { force_close_table: false, revoke_tablets: false, edit_floor_layout: false },
          brush: { claim_urgent_calls: true },
        },
      },
    };
    const floorStaff = { id: 'f1', role: 'floor', permissions: {} };
    expect(canPerformFloorAction(floorStaff, 'force_close_table', deskCustomization)).toBe(false);
    expect(canPerformFloorAction(floorStaff, 'revoke_tablets', deskCustomization)).toBe(false);
    expect(canPerformFloorAction(floorStaff, 'edit_floor_layout', deskCustomization)).toBe(false);
    expect(canPerformFloorAction(floorStaff, 'advance_rotation', deskCustomization)).toBe(true);

    // Per-staff explicit override can still grant a specific action
    const seniorFloor = { id: 'f2', role: 'floor', permissions: { force_close_table: true } };
    expect(canPerformFloorAction(seniorFloor, 'force_close_table', deskCustomization)).toBe(true);

    // Venue override can expand brush if desired
    expect(canPerformFloorAction({ id: 'b1', role: 'brush' }, 'claim_urgent_calls', deskCustomization)).toBe(true);
  });

  it('sanitizes untrusted venue role overrides cleanly', () => {
    const clean = sanitizeFloorRoleOverrides({
      owner: { force_close_table: false },
      manager: { revoke_tablets: false },
      floor: { force_close_table: false, bogus_key: true, open_games: 'yes', revoke_tablets: true },
      brush: { seat_waitlist: false },
      hacker_role: { open_games: true },
      dealer: { unknown: true },
    });
    expect(clean).toEqual({
      floor: { force_close_table: false, revoke_tablets: true },
      brush: { seat_waitlist: false },
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Shared Staff Console Write-Recovery Hook & Banner
// ---------------------------------------------------------------------------
describe('Staff Console Write-Recovery (floorReconnectRecovery.js)', () => {
  it('distinguishes network/timeout drops from 4xx server rejections', () => {
    expect(isNetworkInterruptionError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkInterruptionError(Object.assign(new Error('Request timed out'), { name: 'TimeoutError' }))).toBe(true);
    expect(isNetworkInterruptionError({ code: 'ECONNRESET', message: 'socket hang up' })).toBe(true);
    expect(isNetworkInterruptionError({ status: 503, message: 'Service Unavailable' })).toBe(true);
    expect(isNetworkInterruptionError({ status: 504, message: 'Gateway Timeout' })).toBe(true);

    // 4xx server rejections MUST return false
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      expect(isNetworkInterruptionError({ status, message: 'Rejected' }), `status ${status}`).toBe(false);
    }
    expect(isNetworkInterruptionError(null)).toBe(false);
    expect(isNetworkInterruptionError(new Error('Seat Already Occupied'))).toBe(false);
  });

  it('reconciles on window online event and transitions to confirmed when action landed', async () => {
    let resolveReconcile;
    const onReconcile = vi.fn(() => new Promise((resolve) => { resolveReconcile = resolve; }));
    let api;

    function Harness() {
      const rec = useFloorWriteRecovery({ onReconcile });
      api = rec;
      return h(FloorWriteRecoveryBanner, {
        state: rec.state,
        onRetry: vi.fn(),
        onDismiss: rec.dismiss,
      });
    }

    render(h(Harness));
    expect(screen.queryByRole('status')).toBeNull();

    act(() => {
      api.recordInterrupted({
        actionLabel: 'Claim Call · Table 4',
        operationKey: '11111111-1111-4111-8111-111111111111',
      });
    });

    expect(screen.getByText(/Connection Interrupted · Claim Call · Table 4/)).toBeTruthy();

    act(() => {
      window.dispatchEvent(new Event('online'));
    });

    expect(onReconcile).toHaveBeenCalledTimes(1);
    expect(onReconcile).toHaveBeenCalledWith(expect.objectContaining({
      operationKey: '11111111-1111-4111-8111-111111111111',
      status: WRITE_RECOVERY_STATUS.INTERRUPTED,
    }));
    expect(screen.getByText('Connection Interrupted - Confirming Whether Action Landed...')).toBeTruthy();

    await act(async () => {
      resolveReconcile({ confirmed: true });
    });

    expect(screen.getByText('Action Confirmed After Reconnect')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Action Confirmed After Reconnect')).toBeNull();
  });

  it('surfaces Retry Action preserving the original operationKey when reconciliation does not confirm', async () => {
    const onReconcile = vi.fn(async () => ({ confirmed: false }));
    const onRetry = vi.fn();
    let api;

    function Harness() {
      const rec = useFloorWriteRecovery({ onReconcile });
      api = rec;
      return h(FloorWriteRecoveryBanner, {
        state: rec.state,
        onRetry,
        onDismiss: rec.dismiss,
      });
    }

    render(h(Harness));
    const originalKey = '22222222-2222-4222-8222-222222222222';
    act(() => {
      api.recordInterrupted({
        actionLabel: 'Advance Push · Table 2',
        operationKey: originalKey,
      });
    });

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    const retryBtn = await screen.findByRole('button', { name: 'Retry Action' });
    expect(retryBtn.className).toContain('cmd-satin-btn');
    expect(retryBtn.className).toContain('min-h-[44px]');
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({
      operationKey: originalKey,
      status: WRITE_RECOVERY_STATUS.NEEDS_RETRY,
    }));
  });
});

// ---------------------------------------------------------------------------
// 3. Needs Attention Alerts & Inline Action Metadata (Client + Server)
// ---------------------------------------------------------------------------
describe('Needs Attention low-battery tablets, maintenance issues, and inline actions', () => {
  const now = Date.parse('2026-12-12T04:00:00Z');
  const [calls, dealers, moves, tablets] = floorFeeds;

  it('flags unplugged tablets at or below 15% from tc_config or device config and ignores charging/healthy tablets', () => {
    expect(TABLET_LOW_BATTERY_THRESHOLD).toBe(15);
    const rows = lowBatteryTabletRows(
      [
        { device_id: 'paired-12-table-2-v3-aaaa-1765370000000', config: { battery_level: 8, is_charging: false } },
        { device_id: 'paired-12-table-3-v3-bbbb-1765370000000', config: { battery_level: 9, is_charging: true } },
        { device_id: 'paired-12-table-5-v3-cccc-1765370000000', config: { battery_level: 15, is_charging: false } },
        { device_id: 'paired-12-table-7-v3-dddd-1765370000000', config: { battery_level: 16, is_charging: false } },
      ],
      {
        tablet_telemetry: {
          4: { battery_level: 12, is_charging: false },
          6: { battery_level: 5, is_charging: false, active: false },
        },
      }
    );

    expect(rows).toEqual([
      expect.objectContaining({
        label: 'Table 2 Tablet Low Battery (8%)',
        href: '/commander/table-tablets?table=2',
      }),
      expect.objectContaining({
        label: 'Table 4 Tablet Low Battery (12%)',
        href: '/commander/table-tablets?table=4',
      }),
      expect.objectContaining({
        label: 'Table 5 Tablet Low Battery (15%)',
        href: '/commander/table-tablets?table=5',
      }),
    ]);
  });

  it('flags tables in maintenance status with unresolved features.maintenance_issue', () => {
    const rows = tableMaintenanceRows([
      {
        id: 'tbl-7',
        table_number: 7,
        status: 'maintenance',
        features: { maintenance_issue: 'shuffler_jam', maintenance_reported_at: '2026-12-12T03:45:00Z' },
      },
      {
        id: 'tbl-8',
        table_number: 8,
        status: 'maintenance',
        features: { maintenance_issue: { summary: 'Broken Cup Holder', resolved: true } },
      },
      {
        id: 'tbl-9',
        table_number: 9,
        status: 'available',
        features: { maintenance_issue: 'Old Note' },
      },
      {
        id: 'tbl-10',
        table_number: 10,
        status: 'maintenance',
        features: {},
      },
    ], now);

    expect(rows).toEqual([
      expect.objectContaining({
        label: 'Table 7 Maintenance: Shuffler Jam',
        href: '/commander/tables?tableId=tbl-7',
        detail: 'Reported 15 Min Ago',
      }),
    ]);
  });

  it('attaches structured inlineAction metadata onto unclaimed calls, push-due dealers, and must-move rows', () => {
    const callRows = floorAttentionRows(calls, [
      { id: 'c-1', priority: 'urgent', status: 'pending', reason: 'chip_fill', table_number: 4, created_at: '2026-12-12T03:55:00Z' },
      { id: 'c-2', priority: 'normal', status: 'acknowledged', reason: 'service', table_number: 6, responded_by_name: 'Alex', created_at: '2026-12-12T03:56:00Z' },
    ], true, now);
    expect(callRows[0].inlineAction).toEqual({
      type: 'claim_call',
      label: 'Claim Call',
      callId: 'c-1',
      tableNumber: 4,
      priority: 'urgent',
    });
    expect(callRows[1].inlineAction).toBeUndefined();

    const dealerRows = floorAttentionRows(dealers, {
      string_slots: [
        { table_id: 't-1', table_number: 1, dealer_id: null, game_label: '1/3 NLH' },
        { table_id: 't-2', table_number: 2, dealer_id: 'd-2', dealer_name: 'Ana', started_at: '2026-12-12T03:20:00Z' },
      ],
    }, false, now);
    expect(dealerRows[0].inlineAction).toBeUndefined();
    expect(dealerRows[1].inlineAction).toEqual({
      type: 'advance_push',
      label: 'Advance Push',
      tableNumber: 2,
      tableId: 't-2',
    });

    const moveRows = floorAttentionRows(moves, {
      move_alerts: [{ must_move_game_id: 'g-feed', from_table: 3, to_table: 1, player_name: 'Ben' }],
    }, false, now);
    expect(moveRows[0].inlineAction).toEqual({
      type: 'open_transfer',
      label: 'Open Transfer',
      href: '/commander/must-move?gameId=g-feed&focus=move-g-feed',
    });

    // Tablet rows include low-battery alerts when tc_config carries them
    const tabletFeedRows = floorAttentionRows(tablets, {
      devices: [],
      tables: [{ id: 't-4', table_number: 4, status: 'in_use' }],
      tc_config: { tablet_telemetry: { 4: { battery_level: 12, is_charging: false } } },
    }, false, now);
    expect(tabletFeedRows).toEqual([
      expect.objectContaining({
        label: 'Table 4 Tablet Low Battery (12%)',
        href: '/commander/table-tablets?table=4',
      }),
    ]);
  });

  it('buildFloorAttention delivers low-battery tablet alerts, maintenance_alerts, and floor_role_permissions to floor/manager only', async () => {
    const floor = staffRow('f-1', 12, 'floor');
    const dealer = staffRow('d-1', 12, 'dealer');
    const issued = now - 3600000;
    const db = harness.reset({
      commander_staff: [floor, dealer],
      poker_venues: [{ id: 12, name: 'Room 12', commander_tier: 'club' }],
      commander_subscriptions: [{ venue_id: 12, tier: 'club', status: 'active', created_at: new Date(now - 86400000).toISOString() }],
      commander_venue_settings: [{
        venue_id: 12,
        desk_customization: {
          tc_config: {
            device_credential_version: 2,
            tablet_telemetry: { 4: { battery_level: 12, is_charging: false } },
            floor_role_permissions: { floor: { force_close_table: false } },
          },
        },
      }],
      commander_venue_reward_rules: [{ venue_id: 12, max_session_hours: 24 }],
      commander_floor_calls: [],
      commander_tables: [
        { id: 't4', venue_id: 12, table_number: 4, status: 'in_use', features: {} },
        { id: 't7', venue_id: 12, table_number: 7, status: 'maintenance', features: { maintenance_issue: 'Shuffler Jam' } },
      ],
      commander_table_displays: [
        { venue_id: 12, device_id: `paired-12-table-4-v2-abcd-${issued}`, device_type: 'tablet', last_heartbeat: new Date(now - 30000).toISOString() },
      ],
      commander_table_sessions: [],
    });
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const b = baseFrom(name);
      const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
      b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
      b.not = (col, op, val) => (op === 'is' && val === null ? b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined')) : b);
      return b;
    };
    clearVenueSettingsCache();

    const okRead = async (_req, res) => res.status(200).json({ success: true, data: { string_slots: [], move_alerts: [] } });
    const floorResult = await buildFloorAttention({
      sb: db.client,
      staff: floor,
      now,
      reads: { pushString: okRead, mustMove: okRead },
    });

    expect(floorResult.feeds.tablets.rows).toEqual([
      expect.objectContaining({
        label: 'Table 4 Tablet Low Battery (12%)',
        href: '/commander/table-tablets?table=4',
      }),
    ]);
    expect(floorResult.maintenance_alerts.rows).toEqual([
      expect.objectContaining({
        label: 'Table 7 Maintenance: Shuffler Jam',
        href: '/commander/tables?tableId=t7',
      }),
    ]);
    expect(floorResult.floor_role_permissions).toEqual({
      floor: { force_close_table: false },
    });

    // Dealer gets neither tablets feed nor maintenance_alerts
    const dealerResult = await buildFloorAttention({
      sb: db.client,
      staff: dealer,
      now,
      reads: { pushString: okRead, mustMove: okRead },
    });
    expect(dealerResult.feeds).toEqual({});
    expect(dealerResult.maintenance_alerts).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 4. FloorAttention Component — Inline Actions, Role Gating & Recovery
// ---------------------------------------------------------------------------
describe('FloorAttention one-tap inline actions and write recovery', () => {
  const floorStaff = { id: 'staff-floor', venue_id: 'v1', role: 'floor' };

  beforeEach(() => {
    localStorage.setItem('commander_staff', JSON.stringify(floorStaff));
  });

  it('executes Claim Call (PUT) and Advance Push (POST with UUID idempotency) and refreshes Needs Attention', async () => {
    const calls = [];
    let claimed = false;
    let pushed = false;

    const fetchMock = vi.fn((url, opts = {}) => {
      const str = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      calls.push({ url: str, method, body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers || {} });

      if (str.includes('/api/commander/floor/attention')) {
        return jsonResponse({
          success: true,
          feeds: {
            calls: {
              rows: claimed ? [] : [{
                href: '/commander/floor-calls?callId=call-10',
                label: 'Table 4 · Urgent Chip Fill',
                detail: 'Unclaimed · 4 Min',
                rank: 0,
                inlineAction: { type: 'claim_call', label: 'Claim Call', callId: 'call-10', tableNumber: 4, priority: 'urgent' },
              }],
            },
            dealers: {
              rows: pushed ? [] : [{
                href: '/commander/dealer-rotation?tableId=t2&focus=push',
                label: 'Table 2 Dealer Push Due',
                detail: 'Ana · 35 Min On Table',
                rank: 1,
                inlineAction: { type: 'advance_push', label: 'Advance Push', tableNumber: 2, tableId: 't2' },
              }],
            },
            moves: {
              rows: [{
                href: '/commander/must-move?gameId=g1&focus=move-g1',
                label: 'Table 3 To Table 1',
                detail: 'Seat Available For Ben',
                rank: 3,
                inlineAction: { type: 'open_transfer', label: 'Open Transfer', href: '/commander/must-move?gameId=g1&focus=move-g1' },
              }],
            },
            tablets: {
              rows: [{
                id: 'tablet-battery:4',
                href: '/commander/table-tablets?table=4',
                label: 'Table 4 Tablet Low Battery (12%)',
                detail: 'Unplugged · Plug In Charger',
                severity: 'high',
                rank: 1,
              }],
            },
            clocks: { rows: [] },
          },
          maintenance_alerts: {
            rows: [{
              id: 'maintenance:t7',
              href: '/commander/tables?tableId=t7',
              label: 'Table 7 Maintenance: Shuffler Jam',
              detail: 'Table Out Of Service',
              severity: 'high',
              rank: 2,
            }],
          },
          generated_at: new Date().toISOString(),
        });
      }
      if (str.includes('/api/commander/floor-calls') && method === 'PUT') {
        claimed = true;
        return jsonResponse({ success: true, data: { id: 'call-10', status: 'acknowledged' } });
      }
      if (str.includes('/api/commander/dealers/push-string') && method === 'POST') {
        pushed = true;
        return jsonResponse({ success: true, data: { rotated_count: 2 } });
      }
      return jsonResponse({ success: false, error: 'Not Found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(h(FloorAttention, { staff: floorStaff, tier: 'club' }));

    const claimBtn = await screen.findByRole('button', { name: 'Claim Call' });
    expect(claimBtn.className).toContain('cmd-satin-btn');
    expect(claimBtn.className).toContain('min-h-[44px]');
    // Row link remains visible beside the button
    expect(screen.getByText('Table 4 · Urgent Chip Fill').closest('a')?.getAttribute('href')).toBe('/commander/floor-calls?callId=call-10');

    fireEvent.click(claimBtn);
    await waitFor(() => expect(screen.getByText('Table 4 Call Claimed')).toBeTruthy());

    const putCall = calls.find((c) => c.method === 'PUT' && c.url.includes('/api/commander/floor-calls'));
    expect(putCall).toBeTruthy();
    expect(putCall.body.id).toBe('call-10');
    expect(putCall.body.status).toBe('acknowledged');
    expect(putCall.body.request_id).toMatch(/^[0-9a-f-]{36}$/i);

    const pushBtn = await screen.findByRole('button', { name: 'Advance Push' });
    fireEvent.click(pushBtn);
    await waitFor(() => expect(screen.getByText('Dealer Push Advanced For Table 2')).toBeTruthy());

    const postPush = calls.find((c) => c.method === 'POST' && c.url.includes('/api/commander/dealers/push-string'));
    expect(postPush).toBeTruthy();
    expect(postPush.body.action).toBe('advance');
    expect(postPush.body.venue_id).toBe('v1');
    expect(postPush.body.request_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(postPush.body.operation_key).toBe(postPush.body.request_id);

    // Clicking Open Transfer triggers navigation via Router.push without hiding the link
    routerPushMock.mockClear();
    const transferBtn = await screen.findByRole('button', { name: 'Open Transfer' });
    fireEvent.click(transferBtn);
    expect(routerPushMock).toHaveBeenCalledWith('/commander/must-move?gameId=g1&focus=move-g1');

    // Maintenance and low-battery alerts are rendered too
    expect(screen.getByText('Table 4 Tablet Low Battery (12%)')).toBeTruthy();
    expect(screen.getByText('Table 7 Maintenance: Shuffler Jam')).toBeTruthy();
  });

  it('distinguishes claim_service_calls from claim_urgent_calls on rendered rows and hides inline claim from security', async () => {
    const mockTwoCalls = () => jsonResponse({
      success: true,
      feeds: {
        calls: {
          rows: [
            {
              href: '/commander/floor-calls?callId=c-urg',
              label: 'Table 1 · Urgent Dispute',
              detail: 'Unclaimed · 2 Min',
              rank: 0,
              inlineAction: { type: 'claim_call', label: 'Claim Call', callId: 'c-urg', tableNumber: 1, priority: 'urgent' },
            },
            {
              href: '/commander/floor-calls?callId=c-svc',
              label: 'Table 2 · Normal Service',
              detail: 'Unclaimed · 3 Min',
              rank: 2,
              inlineAction: { type: 'claim_call', label: 'Claim Call', callId: 'c-svc', tableNumber: 2, priority: 'normal' },
            },
          ],
        },
        dealers: { rows: [] },
        moves: { rows: [] },
        tablets: { rows: [] },
        clocks: { rows: [] },
      },
      floor_role_permissions: {
        floor: { claim_urgent_calls: false, claim_service_calls: true },
      },
      generated_at: new Date().toISOString(),
    });

    // Floor with urgent claim disabled sees Claim Call ONLY on the normal service call
    vi.stubGlobal('fetch', vi.fn(mockTwoCalls));
    render(h(FloorAttention, { staff: floorStaff, tier: 'club', handoff: true }));
    await screen.findByText('Table 1 · Urgent Dispute');
    expect(screen.getByText('Table 2 · Normal Service')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Claim Call' })).toHaveLength(1);
    cleanup();

    // Security sees calls feed links, zero inline buttons
    const secStaff = { id: 'staff-sec', venue_id: 'v1', role: 'security' };
    localStorage.setItem('commander_staff', JSON.stringify(secStaff));
    vi.stubGlobal('fetch', vi.fn(mockTwoCalls));
    render(h(FloorAttention, { staff: secStaff, tier: 'club', handoff: true }));
    await screen.findByText('Table 1 · Urgent Dispute');
    expect(screen.getByText('Table 2 · Normal Service')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Claim Call' })).toBeNull();
  });

  it('hides inline buttons when role or venue override denies permission', async () => {
    vi.stubGlobal('fetch', vi.fn(() => jsonResponse({
      success: true,
      feeds: {
        calls: {
          rows: [{
            href: '/commander/floor-calls?callId=c-urg',
            label: 'Table 1 · Urgent Dispute',
            detail: 'Unclaimed · 2 Min',
            rank: 0,
            inlineAction: { type: 'claim_call', label: 'Claim Call', callId: 'c-urg', tableNumber: 1, priority: 'urgent' },
          }],
        },
        dealers: {
          rows: [{
            href: '/commander/dealer-rotation?tableId=t2&focus=push',
            label: 'Table 2 Dealer Push Due',
            detail: 'Ana · 35 Min On Table',
            rank: 1,
            inlineAction: { type: 'advance_push', label: 'Advance Push', tableNumber: 2, tableId: 't2' },
          }],
        },
        moves: { rows: [] },
        tablets: { rows: [] },
        clocks: { rows: [] },
      },
      floor_role_permissions: {
        floor: { advance_rotation: false, claim_urgent_calls: false },
      },
      generated_at: new Date().toISOString(),
    })));

    render(h(FloorAttention, { staff: floorStaff, tier: 'club' }));
    await screen.findByText('Table 1 · Urgent Dispute');
    expect(screen.queryByRole('button', { name: 'Claim Call' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Advance Push' })).toBeNull();
  });

  it('activates write-recovery banner on network drop mid-claim and confirms after reconnect', async () => {
    let callStatusOnServer = 'acknowledged';
    vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
      const str = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      if (str.includes('/api/commander/floor/attention')) {
        return jsonResponse({
          success: true,
          feeds: {
            calls: {
              rows: [{
                href: '/commander/floor-calls?callId=c-net',
                label: 'Table 9 · Urgent Chip Fill',
                detail: 'Unclaimed · 1 Min',
                rank: 0,
                inlineAction: { type: 'claim_call', label: 'Claim Call', callId: 'c-net', tableNumber: 9, priority: 'urgent' },
              }],
            },
            dealers: { rows: [] },
            moves: { rows: [] },
            tablets: { rows: [] },
            clocks: { rows: [] },
          },
          generated_at: new Date().toISOString(),
        });
      }
      if (str.includes('/api/commander/floor-calls') && method === 'PUT') {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      if (str.includes('/api/commander/floor-calls') && method === 'GET') {
        return jsonResponse({ success: true, data: [{ id: 'c-net', status: callStatusOnServer }] });
      }
      return jsonResponse({ success: false, error: 'Not Found' }, 404);
    }));

    render(h(FloorAttention, { staff: floorStaff, tier: 'club' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Claim Call' }));
    expect(await screen.findByText(/Connection Interrupted · Claim Call · Table 9/)).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    expect(await screen.findByText('Action Confirmed After Reconnect')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 5. OpenRoomWizardModal Dealer Readiness & Auto-Assign
// ---------------------------------------------------------------------------
describe('OpenRoomWizardModal Dealer Readiness & Auto-Assign', () => {
  it('evaluateDealerReadiness reports ready vs shortfall vs certification gap cleanly', () => {
    const preset4 = {
      id: 'p1',
      name: 'Morning Cash',
      table_count: 4,
      tables: [
        { game_type: 'nlh', count: 3 },
        { game_type: 'plo', count: 1 },
      ],
    };

    const fiveDealers = [
      { id: 'd1', name: 'Ana', is_active: true, current_status: 'available', certified_games: ['nlh', 'plo'] },
      { id: 'd2', name: 'Bo', is_active: true, current_status: 'available', certified_games: ['nlh'] },
      { id: 'd3', name: 'Cy', is_active: true, current_status: 'available', certified_games: ['nlh'] },
      { id: 'd4', name: 'Di', is_active: true, current_status: 'available', certified_games: ['nlh', 'plo'] },
      { id: 'd5', name: 'Ed', is_active: true, current_status: 'on_break', certified_games: ['nlh'] },
      { id: 'd6', name: 'Off Duty', is_active: true, current_status: 'off_duty', certified_games: ['nlh'] },
    ];
    const ready = evaluateDealerReadiness({ dealers: fiveDealers, selectedPreset: preset4 });
    expect(ready.status).toBe('ready');
    expect(ready.availableCount).toBe(5);
    expect(ready.selectedTablesCount).toBe(4);
    expect(ready.summaryMessage).toBe('5 Available Dealers For 4 Selected Tables');

    const preset5 = { id: 'p2', name: 'Evening', table_count: 5, tables: [{ game_type: 'nlh', count: 5 }] };
    const twoDealers = fiveDealers.slice(0, 2);
    const short = evaluateDealerReadiness({ dealers: twoDealers, selectedPreset: preset5 });
    expect(short.status).toBe('short');
    expect(short.isShort).toBe(true);
    expect(short.summaryMessage).toBe('Only 2 Available Dealers For 5 Selected Tables - Add Relief Before Opening');

    const noPloDealers = [
      { id: 'd1', name: 'Ana', is_active: true, current_status: 'available', certified_games: ['nlh'] },
      { id: 'd2', name: 'Bo', is_active: true, current_status: 'available', certified_games: ['nlh'] },
      { id: 'd3', name: 'Cy', is_active: true, current_status: 'available', certified_games: ['nlh'] },
      { id: 'd4', name: 'Di', is_active: true, current_status: 'available', certified_games: ['nlh'] },
    ];
    const gap = evaluateDealerReadiness({ dealers: noPloDealers, selectedPreset: preset4 });
    expect(gap.status).toBe('cert_gap');
    expect(gap.certGaps).toHaveLength(1);
    expect(gap.certGaps[0].label).toBe('PLO');
  });

  it('matchDealersToOpenedTables assigns certified dealers and reports unassigned tables cleanly', () => {
    const result = matchDealersToOpenedTables({
      tables: [
        { id: 't1', table_number: 1, status: 'in_use', game_type: 'nlh' },
        { id: 't2', table_number: 2, status: 'in_use', game_type: 'plo' },
        { id: 't3', table_number: 3, status: 'in_use', game_type: 'plo' },
        { id: 't4', table_number: 4, status: 'available', game_type: 'nlh' },
      ],
      dealers: [
        { id: 'd1', name: 'Ana', current_status: 'available', certified_games: ['nlh'] },
        { id: 'd2', name: 'Bo', current_status: 'available', certified_games: ['plo', 'nlh'] },
      ],
    });
    expect(result.assignments).toEqual([
      expect.objectContaining({ table_number: 1, dealer_id: 'd1', dealer_name: 'Ana' }),
      expect.objectContaining({ table_number: 2, dealer_id: 'd2', dealer_name: 'Bo' }),
    ]);
    expect(result.unassigned).toEqual([
      expect.objectContaining({ table_number: 3, game_label: 'PLO', reason: 'No Certified PLO Dealer Available' }),
    ]);
  });

  it('fetches dealer readiness on open and auto-assigns available certified dealers after room opens', async () => {
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'mgr-1', venue_id: 12, role: 'manager' }));
    const rotationPosts = [];

    vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
      const str = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      if (str.includes('/api/commander/open-day') && method === 'GET') {
        return jsonResponse({
          success: true,
          data: {
            venue_id: 12,
            business_date: '2026-12-12',
            opening_bank_status: { recorded: false, suggested_amount: 25000 },
            active_presets: [{
              id: 'preset-1',
              name: 'Daily Morning',
              table_count: 2,
              tables: [
                { game_type: 'nlh', count: 1 },
                { game_type: 'plo', count: 1 },
              ],
              promotion_count: 0,
              tournament_count: 0,
            }],
            devices: [],
            devices_online: 0,
            devices_total: 0,
            active_promotions: [],
            active_promotions_count: 0,
            clocked_in_staff: [{ id: 'c1', staff_id: 'd1', staff_name: 'Ana', staff_role: 'dealer', clock_in: '2026-12-12T08:00:00Z' }],
            clocked_in_staff_count: 1,
          },
        });
      }
      if (str.includes('/api/commander/dealers?active=true')) {
        return jsonResponse({
          success: true,
          data: {
            dealers: [
              { id: 'd1', name: 'Ana', is_active: true, current_status: 'available', certified_games: ['nlh'] },
            ],
          },
        });
      }
      if (str.includes('/api/commander/dealers/rotation') && method === 'GET') {
        return jsonResponse({
          success: true,
          data: { current_string: { slots: [] } },
        });
      }
      if (str.includes('/api/commander/open-day') && method === 'POST') {
        return jsonResponse({
          success: true,
          data: {
            opened_at: '2026-12-12T09:00:00.000Z',
            business_date: '2026-12-12',
            opening_bank: 25000,
            preset_applied: { id: 'preset-1', name: 'Daily Morning', games_opened: 2 },
            summary: { room_open: true, games_opened: 2, warnings: [] },
          },
        });
      }
      if (str.includes('/api/commander/tables')) {
        return jsonResponse({
          success: true,
          data: {
            tables: [
              { id: 't1', table_number: 1, status: 'in_use', game_type: 'nlh' },
              { id: 't2', table_number: 2, status: 'in_use', game_type: 'plo' },
            ],
          },
        });
      }
      if (str.includes('/api/commander/dealers/rotation') && method === 'POST') {
        const body = JSON.parse(opts.body);
        rotationPosts.push(body);
        return jsonResponse({ success: true, data: { rotation: { id: 'rot-1', ...body } } }, 201);
      }
      return jsonResponse({ success: false, error: 'Not Found' }, 404);
    }));

    render(h(OpenRoomWizardModal, { venueId: 12, initialPresetId: 'preset-1', onClose: vi.fn(), onOpened: vi.fn() }));

    // Wait for checklist + dealers to load, then step through checks
    await screen.findByText('1. Opening Cage Bank');
    fireEvent.click(screen.getByRole('tab', { name: /3\. Fleet Health/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirm Floor Displays/ }));
    fireEvent.click(screen.getByRole('tab', { name: /4\. Promos/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirm Promotions/ }));
    fireEvent.click(screen.getByRole('tab', { name: /5\. Staff Check/ }));

    // Verify Dealer Readiness panel displays shortfall warning & certified games
    expect(await screen.findByText('Only 1 Available Dealer For 2 Selected Tables - Add Relief Before Opening')).toBeTruthy();
    expect(screen.getByText('Certified Dealers By Game Type')).toBeTruthy();

    // Check Auto-Assign checkbox + confirm staff
    fireEvent.click(screen.getByRole('switch', { name: /Auto-Assign Available Dealers After Opening/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirm Opening Shift Staff Clocked In/ }));

    // Go to Step 6 and Flip Room Open
    fireEvent.click(screen.getByRole('tab', { name: /6\. Open Room/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Flip Room Open' }));

    // Verify launch summary shows assigned Table 1 -> Ana and unassigned Table 2 (PLO)
    expect(await screen.findByText('Poker Room Is Open')).toBeTruthy();
    expect(await screen.findByText('Dealer Auto-Assignment Summary')).toBeTruthy();
    expect(screen.getByText('Ana')).toBeTruthy();
    expect(screen.getByText(/Table 2 \(PLO\): No Certified PLO Dealer Available/)).toBeTruthy();

    expect(rotationPosts).toEqual([
      expect.objectContaining({
        venue_id: 12,
        dealer_id: 'd1',
        dealer_name: 'Ana',
        table_number: 1,
      }),
    ]);
  });
});
