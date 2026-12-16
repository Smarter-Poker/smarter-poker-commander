/**
 * Displays Hub v2 Fleet Operations, Lifecycle & Readiness Regression Suite
 *
 * Covers:
 *  - Bulk Remove Offline TVs (DELETE /api/displays: RBAC, venue scoping, credential revocation,
 *    sibling primary_audio_only cleanup, fleet snapshot pruning, audit logging)
 *  - 15-second Undo Restore via POST /api/displays restore_config
 *  - Inline Rename (tv_renamed audit), location_note sanitization, sort_order validation
 *  - Duplicate-free Quick-Pair replacement (POST /api/displays/pair replace_device_id)
 *  - One-tap Identify All TVs, Capture All Proofs, room_open in GET /api/displays/takeover,
 *    and clean skipped_removed handling during undo_last_fleet_action
 *  - Inline Recent TV Activity API (GET /api/displays/activity)
 *  - Saved Wall Template slot gap warning (GET /api/displays/templates)
 *  - Pre-Shift TV Wall Readiness & Room-Open Alert logic (computeTvReadinessSummary)
 *  - useDisplayHeartbeat 404 removal handling & device_id-scoped Realtime filtering
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const logActionSpy = vi.fn(async () => ({ ok: true }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: (...args) => logActionSpy(...args),
  logAudit: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: zonesHandler } = await import('../../pages/api/displays/zones.js');
const { fleetStatus, canSwapTv } = await import('../../src/lib/commander/tvFleetStatus.js');
const { default: displaysHandler } = await import('../../pages/api/displays/index.js');
const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: pairHandler } = await import('../../pages/api/displays/pair.js');
const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');
const { default: activityHandler } = await import('../../pages/api/displays/activity.js');
const { default: templatesHandler } = await import('../../pages/api/displays/templates.js');
const {
  computeTvReadinessSummary,
  pruneRemovedDevicesFromFleetSnapshot,
  sanitizeLocationNote,
  normalizeSortOrder,
  pickRestorableTvConfig,
} = await import('../../src/lib/commander/tvFleetCleanup.js');

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Displays v2 Fleet Operations APIs & Lifecycle Hardening', () => {
  const managerA = staffRow('mgr-v2-1', 77, 'manager');
  const floorA = staffRow('flr-v2-1', 77, 'floor');
  const dealerA = staffRow('dlr-v2-1', 77, 'dealer');
  const managerOther = staffRow('mgr-v2-other', 88, 'manager');

  beforeEach(() => {
    logActionSpy.mockClear();
    resetCmdg({
      commander_staff: [managerA, floorA, dealerA, managerOther],
      commander_audit_logs: [],
      commander_activity_log: [],
      poker_venues: [{ id: 77, name: 'Test Poker Club' }],
      commander_table_displays: [
        {
          id: 'row-tv-1',
          venue_id: 77,
          device_id: 'tv-main-1',
          device_name: 'Main Wall TV',
          device_type: 'tv',
          display_mode: 'rotation',
          rotation_screens: ['waitlist', 'high_hand'],
          rotation_interval: 30,
          is_online: true,
          last_heartbeat: new Date().toISOString(),
          config: {
            zone: 'main_wall',
            orientation: 'landscape',
            primary_audio_only: true,
            location_note: 'Above Table 1 · HDMI 1',
            sort_order: 1,
          },
        },
        {
          id: 'row-tv-2',
          venue_id: 77,
          device_id: 'tv-off-1',
          device_name: 'Bar TV Old',
          device_type: 'tv',
          display_mode: 'clock',
          rotation_screens: ['waitlist'],
          rotation_interval: 45,
          is_online: false,
          last_heartbeat: '2026-12-01T10:00:00.000Z',
          config: {
            zone: 'bar',
            primary_audio: true,
            audio_chimes: true,
            orientation: 'portrait',
            location_note: 'Behind Bar · Stick #2',
            sort_order: 2,
            pairing_id: 'tv-off-1',
          },
        },
        {
          id: 'row-tv-3',
          venue_id: 77,
          device_id: 'tv-off-2',
          device_name: 'Lobby TV Old',
          device_type: 'tv',
          display_mode: 'waitlist',
          rotation_screens: ['waitlist'],
          rotation_interval: 30,
          is_online: false,
          last_heartbeat: '2026-12-01T09:00:00.000Z',
          config: {
            zone: 'lobby',
            pairing_id: 'tv-off-2',
          },
        },
      ],
      commander_venue_settings: [
        {
          venue_id: 77,
          room_open: true,
          desk_customization: {
            tv_wall_templates: [
              {
                schema_version: 1,
                name: '4-TV Main Wall',
                saved_at: '2026-12-10T10:00:00.000Z',
                slots: [
                  { index: 0, device_name: 'TV 1', display_mode: 'waitlist' },
                  { index: 1, device_name: 'TV 2', display_mode: 'clock' },
                  { index: 2, device_name: 'TV 3', display_mode: 'promotions' },
                  { index: 3, device_name: 'TV 4', display_mode: 'leaderboard' },
                ],
              },
            ],
            tc_config: {
              device_credential_version: 1,
              tv_last_fleet_snapshot: {
                id: 'snap-1',
                action: 'reset_all_tvs',
                captured_at: '2026-12-15T12:00:00.000Z',
                devices: [
                  { device_id: 'tv-main-1', device_name: 'Main Wall TV', display_mode: 'waitlist', rotation_screens: ['waitlist'], rotation_interval: 30 },
                  { device_id: 'tv-off-1', device_name: 'Bar TV Old', display_mode: 'clock', rotation_screens: ['waitlist'], rotation_interval: 45 },
                ],
              },
            },
          },
        },
      ],
    });
  });

  it('separates assignment, recent events, outdated reports and failed status reads', () => {
    const now = Date.now();
    const row = { id: 'rail', assignment_version: 0, is_online: true, last_heartbeat: new Date(now).toISOString(), display_mode: 'clock',
      clock_tournament_id: 'A', reported_tournament_id: 'B', reported_screen: 'clock', reported_at: new Date(now).toISOString() };
    expect(fleetStatus(row, true, 'UTC', now).state).toBe('Status Unknown');
    expect(fleetStatus(row, false, 'UTC', now).warning).toBe('Different Event Reported');
    expect(fleetStatus(row, false, 'UTC', now + 120000).state).toBe('Offline');
    expect(fleetStatus({ ...row, config: { telemetry: { screen_ready: false } } }, false, 'UTC', now).current).toBe(false);
    expect(fleetStatus({ ...row, reported_at: new Date(now - 120000).toISOString() }, false, 'UTC', now).warning).toBe('Screen Report Is Stale');
    expect(fleetStatus({ ...row, display_mode: 'live_clock' }, false, 'UTC', now).warning).toBe('');
    expect(fleetStatus({ ...row, display_mode: 'waitlist' }, false, 'UTC', now).warning).toBe('Different Screen Reported');
    expect(canSwapTv(row)).toBe(true);
    expect(canSwapTv({ ...row, config: { tv_schedule: { enabled: true } } })).toBe(false);
  });

  it('requires venue managers and current revisions for screen swaps', async () => {
    const args = { action: 'swap_screens', venue_id: 77, first: '10000000-0000-0000-0000-000000000001',
      second: '20000000-0000-0000-0000-000000000002', first_version: 2, second_version: 4 };
    const run = async (who, body = args) => call(zonesHandler, { method: 'POST', headers: await staffHeader(who), body });
    const rpc = vi.fn(() => ({ data: false, error: null }));
    harness.db.rpcHandlers.commander_swap_tv_screens = rpc;
    expect((await run(floorA)).statusCode).toBe(403);
    expect((await run(managerOther)).statusCode).toBe(403);
    expect((await run(managerA, { ...args, second: args.first })).statusCode).toBe(400);
    expect((await run(managerA, { ...args, second_version: null })).statusCode).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    expect((await run(managerA)).statusCode).toBe(409);
    rpc.mockReturnValueOnce({ data: true, error: null });
    expect((await run(managerA)).statusCode).toBe(200);
    expect(rpc.mock.calls[1][0]).toEqual({ p_first: args.first, p_second: args.second, p_venue_id: 77, p_first_version: 2, p_second_version: 4 });
    expect(logActionSpy.mock.calls.at(-1)[0].action).toBe('tv_screens_swapped');
  });

  it('locks assignment across direct and zone changes while allowing brightness after a full photo', async () => {
    const edit = async (staff, body) => call(configHandler, { method: 'PATCH', query: { deviceId: 'tv-main-1' }, headers: await staffHeader(staff), body });
    const row = harness.db.tables.commander_table_displays[0];
    row.assignment_version = 3;
    row.config.wall_zone = 'Main Wall';
    expect((await edit(managerA, { assignment_locked: true, expected_assignment_version: 2 })).statusCode).toBe(409);
    row.config.last_proof = { thumbnail_data_url: 'data:image/jpeg;base64,' + 'A'.repeat(32000) };
    expect((await edit(floorA, { assignment_locked: true })).statusCode).toBe(403);
    expect((await edit(managerA, { assignment_locked: true })).statusCode).toBe(200);
    expect((await edit(floorA, { display_mode: 'waitlist' })).statusCode).toBe(409);
    expect((await call(zonesHandler, { method: 'POST', headers: await staffHeader(managerA),
      body: { action: 'apply_zone_preset', wall_zone: 'Main Wall', preset: 'cash_night' } })).statusCode).toBe(409);
    const tableId = '30000000-0000-0000-0000-000000000003';
    harness.db.tables.commander_tables = [{ id: tableId, venue_id: 88 }];
    expect((await edit(floorA, { floor_table_id: tableId })).statusCode).toBe(400);
    harness.db.tables.commander_tables[0].venue_id = 77;
    expect((await edit(floorA, { floor_table_id: tableId })).statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].config.floor_table_id).toBe(tableId);
    expect((await edit(managerA, { assignment_locked: false, display_mode: 'waitlist' })).statusCode).toBe(409);
    expect((await edit(floorA, { ambient_mode: 'invalid' })).statusCode).toBe(400);
    expect((await edit(floorA, { ambient_mode: 'night' })).statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays[0].config.ambient_mode).toBe('night');
    expect(harness.db.tables.commander_table_displays[0].config.last_proof.thumbnail_data_url.length).toBeGreaterThan(32000);
    expect((await edit(managerA, { assignment_locked: false })).statusCode).toBe(200);
    expect((await edit(floorA, { display_mode: 'waitlist' })).statusCode).toBe(200);
  });

  it('preserves a TV that came back online before offline removal', async () => {
    const res = await call(displaysHandler, {
      method: 'DELETE', headers: await staffHeader(managerA),
      body: { venue_id: 77, device_ids: ['tv-main-1'] },
    });
    expect(res.statusCode).toBe(409);
    expect(harness.db.tables.commander_table_displays).toHaveLength(3);
    expect(logActionSpy.mock.calls.some(([act]) => act.action === 'tv_bulk_deleted')).toBe(false);
  });

  it('DELETE /api/displays bulk-removes offline TVs for managers, cleans up sibling audio lock & fleet snapshot, and refuses floor/dealer/cross-venue', async () => {
    const floorDenied = await call(displaysHandler, {
      method: 'DELETE',
      headers: await staffHeader(floorA),
      body: { venue_id: 77, device_ids: ['tv-off-1'] },
    });
    expect(floorDenied.statusCode).toBe(403);

    const dealerDenied = await call(displaysHandler, {
      method: 'DELETE',
      headers: await staffHeader(dealerA),
      body: { venue_id: 77, device_ids: ['tv-off-1'] },
    });
    expect(dealerDenied.statusCode).toBe(403);

    const crossVenueDenied = await call(displaysHandler, {
      method: 'DELETE',
      headers: await staffHeader(managerOther),
      body: { venue_id: 77, device_ids: ['tv-off-1'] },
    });
    expect(crossVenueDenied.statusCode).toBe(403);

    const res = await call(displaysHandler, {
      method: 'DELETE',
      headers: await staffHeader(managerA),
      body: { venue_id: 77, device_ids: ['tv-off-1', 'tv-off-2'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.removed_count).toBe(2);
    expect(res.body.data.removed_ids.sort()).toEqual(['tv-off-1', 'tv-off-2']);

    // Only tv-main-1 remains and its sibling primary_audio_only lock was cleared
    expect(harness.db.tables.commander_table_displays.map((d) => d.device_id)).toEqual(['tv-main-1']);
    expect(harness.db.tables.commander_table_displays[0].config.primary_audio_only).toBeUndefined();

    // Fleet snapshot pruned the deleted tv-off-1 entry
    const tc = harness.db.tables.commander_venue_settings[0].desk_customization.tc_config;
    expect(tc.tv_last_fleet_snapshot.devices.map((d) => d.device_id)).toEqual(['tv-main-1']);

    // Audit log recorded tv_bulk_deleted
    const auditCall = logActionSpy.mock.calls.find(([act]) => act?.action === 'tv_bulk_deleted');
    expect(auditCall).toBeTruthy();
    expect(auditCall[1].metadata.count).toBe(2);
    expect(auditCall[1].metadata.removed_ids.sort()).toEqual(['tv-off-1', 'tv-off-2']);
  });

  it('POST /api/displays with restore_config restores a deleted TV and its whitelisted saved settings (15s Undo)', async () => {
    const delRes = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-off-1' },
      headers: await staffHeader(managerA),
    });
    expect(delRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays.some((d) => d.device_id === 'tv-off-1')).toBe(false);

    const restoreRes = await call(displaysHandler, {
      method: 'POST',
      headers: await staffHeader(managerA),
      body: {
        venue_id: 77,
        device_id: 'tv-off-1',
        device_name: 'Bar TV Old',
        device_type: 'tv',
        display_mode: 'clock',
        rotation_screens: ['waitlist'],
        rotation_interval: 45,
        restore_config: {
          zone: 'bar',
          orientation: 'portrait',
          audio_chimes: true,
          location_note: 'Behind Bar · Stick #2',
          sort_order: 2,
          secret_junk_should_not_persist: 'nope',
        },
      },
    });
    expect(restoreRes.statusCode).toBe(201);
    const restored = harness.db.tables.commander_table_displays.find((d) => d.device_id === 'tv-off-1');
    expect(restored).toBeTruthy();
    expect(restored.device_name).toBe('Bar TV Old');
    expect(restored.config.zone).toBe('bar');
    expect(restored.config.orientation).toBe('portrait');
    expect(restored.config.location_note).toBe('Behind Bar · Stick #2');
    expect(restored.config.sort_order).toBe(2);
    expect(restored.config.secret_junk_should_not_persist).toBeUndefined();
  });

  it('PATCH /api/displays/[deviceId]/config persists location_note, sort_order, and writes tv_renamed audit log', async () => {
    const badSort = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(floorA),
      body: { sort_order: 'not-a-number' },
    });
    expect(badSort.statusCode).toBe(400);

    const res = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(floorA),
      body: {
        device_name: 'Tournament Wall 1',
        location_note: 'North Pillar · HDMI 2 · Stick #7',
        sort_order: 3,
      },
    });
    expect(res.statusCode).toBe(200);
    const updated = harness.db.tables.commander_table_displays.find((d) => d.device_id === 'tv-main-1');
    expect(updated.device_name).toBe('Tournament Wall 1');
    expect(updated.config.location_note).toBe('North Pillar · HDMI 2 · Stick #7');
    expect(updated.config.sort_order).toBe(3);

    const renameAuditCall = logActionSpy.mock.calls.find(([act]) => act?.action === 'tv_renamed');
    expect(renameAuditCall).toBeTruthy();
    expect(renameAuditCall[1].metadata.previous_name).toBe('Main Wall TV');
    expect(renameAuditCall[1].metadata.new_name).toBe('Tournament Wall 1');

    // Clearing location_note removes the key cleanly
    const clearRes = await call(configHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(floorA),
      body: { location_note: '   ' },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_table_displays.find((d) => d.device_id === 'tv-main-1').config.location_note).toBeUndefined();
  });

  it.each(['online', 'locked', 'conflicting device'])('refuses an %s replacement before writing or retiring either TV', async kind => {
    const rows = harness.db.tables.commander_table_displays;
    const target = rows.find(d => d.device_id === 'tv-off-1');
    if (kind === 'online') target.last_heartbeat = new Date().toISOString();
    if (kind === 'locked') target.assignment_locked = true;
    const before = JSON.stringify(rows);
    const result = await call(pairHandler, {
      method: 'POST', headers: await staffHeader(managerA),
      body: { code: 'ZXCVBN', venue_id: 77, replace_device_id: target.device_id,
        ...(kind === 'conflicting device' ? { device_id: 'tv-main-1' } : {}) },
    });
    expect(result.statusCode).toBe(409);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('POST /api/displays/pair with replace_device_id inherits settings, revokes & removes old duplicate TV, and audits tv_replaced_on_pair', async () => {
    const pairRes = await call(pairHandler, {
      method: 'POST',
      headers: await staffHeader(managerA),
      body: {
        code: 'ZXCVBN',
        venue_id: 77,
        replace_device_id: 'tv-off-1',
      },
    });
    expect(pairRes.statusCode).toBe(201);
    expect(pairRes.body.success).toBe(true);
    expect(pairRes.body.data.replaced_device_id).toBe('tv-off-1');

    // Old duplicate offline TV row is gone
    expect(harness.db.tables.commander_table_displays.some((d) => d.device_id === 'tv-off-1')).toBe(false);

    // New paired TV inherited name, display_mode, orientation, zone, audio_chimes, location_note, sort_order
    const pairedId = pairRes.body.data.display.device_id;
    const pairedRow = harness.db.tables.commander_table_displays.find((d) => d.device_id === pairedId);
    expect(pairedRow).toBeTruthy();
    expect(pairedRow.id).toBe('row-tv-2');
    expect(pairedRow.last_heartbeat).toBeNull();
    expect(pairedRow.reported_screen).toBeNull();
    expect(pairedRow.device_name).toBe('Bar TV Old');
    expect(pairedRow.display_mode).toBe('clock');
    expect(pairedRow.config.zone).toBe('bar');
    expect(pairedRow.config.orientation).toBe('portrait');
    expect(pairedRow.config.audio_chimes).toBe(true);
    expect(pairedRow.config.location_note).toBe('Behind Bar · Stick #2');
    expect(pairedRow.config.sort_order).toBe(2);

    // Fleet snapshot pruned tv-off-1 and audit recorded tv_replaced_on_pair
    const tc = harness.db.tables.commander_venue_settings[0].desk_customization.tc_config;
    expect(tc.tv_last_fleet_snapshot.devices.some((d) => d.device_id === 'tv-off-1')).toBe(false);
    const swapAuditCall = logActionSpy.mock.calls.find(([act]) => act?.action === 'tv_replaced_on_pair');
    expect(swapAuditCall).toBeTruthy();
    expect(swapAuditCall[1].metadata.replaced_device_id).toBe('tv-off-1');
  });

  it('takeover API supports room_open in GET, identify_all, capture_all_proof, and clean skipped_removed in undo_last_fleet_action', async () => {
    const getRes = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '77' },
      headers: await staffHeader(floorA),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.room_open).toBe(true);

    const idRes = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(floorA),
      body: { venue_id: 77, action: 'identify_all' },
    });
    expect(idRes.statusCode).toBe(200);
    expect(idRes.body.data.targeted).toBe(3);

    const proofRes = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(floorA),
      body: { venue_id: 77, action: 'capture_all_proof' },
    });
    expect(proofRes.statusCode).toBe(200);
    expect(proofRes.body.data.targeted).toBe(1); // Only tv-main-1 is online
    expect(harness.db.tables.commander_table_displays.find((d) => d.device_id === 'tv-main-1').config.proof_requested_at).toBeTruthy();

    // Remove tv-off-1 directly in DB to simulate a stale snapshot entry, then run undo_last_fleet_action
    harness.db.tables.commander_table_displays = harness.db.tables.commander_table_displays.filter((d) => d.device_id !== 'tv-off-1');
    const undoRes = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(floorA),
      body: { venue_id: 77, action: 'undo_last_fleet_action' },
    });
    expect(undoRes.statusCode).toBe(200);
    expect(undoRes.body.data.restored_count).toBe(1);
    expect(undoRes.body.data.skipped_removed).toBe(1);
    expect(undoRes.body.data.failed).toBe(0);
    expect(undoRes.body.data.devices.find((d) => d.device_id === 'tv-off-1')).toMatchObject({ ok: true, skipped: true });
  });

  it('GET /api/displays/activity returns venue-scoped TV audit logs and enforces RBAC', async () => {
    harness.db.tables.commander_audit_logs.push(
      {
        id: 'aud-1',
        venue_id: 77,
        action: 'tv_deleted',
        actor_name: 'Manager One',
        target_type: 'commander_device',
        target_id: 'tv-old',
        target_name: 'Old TV',
        metadata: { removed_count: 1 },
        status: 'success',
        created_at: '2026-12-15T18:00:00.000Z',
      },
      {
        id: 'aud-other-venue',
        venue_id: 88,
        action: 'tv_deleted',
        actor_name: 'Other Mgr',
        target_type: 'commander_device',
        target_id: 'tv-88',
        target_name: 'Other TV',
        metadata: {},
        status: 'success',
        created_at: '2026-12-15T18:05:00.000Z',
      }
    );

    const dealerDenied = await call(activityHandler, {
      method: 'GET',
      query: { venue_id: '77' },
      headers: await staffHeader(dealerA),
    });
    expect(dealerDenied.statusCode).toBe(403);

    const okRes = await call(activityHandler, {
      method: 'GET',
      query: { venue_id: '77', limit: '10' },
      headers: await staffHeader(floorA),
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.activity).toHaveLength(1);
    expect(okRes.body.data.activity[0].action).toBe('tv_deleted');
    expect(okRes.body.data.activity[0].target_name).toBe('Old TV');
  });

  it('GET /api/displays/templates surfaces current_tv_count and slot_warning when room TV count drops below template slots', async () => {
    const res = await call(templatesHandler, {
      method: 'GET',
      query: { venue_id: '77' },
      headers: await staffHeader(managerA),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.current_tv_count).toBe(3);
    expect(res.body.data.saved_templates[0].slots).toHaveLength(4);
    expect(res.body.data.saved_templates[0].slot_warning).toContain('4 TV Slots');
    expect(res.body.data.saved_templates[0].slot_warning).toContain('3');
  });
});

describe('Pure Helpers & Hook Hardening Contracts', () => {
  it('computes Pre-Shift TV Wall Readiness & Room-Open Urgent Alerts accurately', () => {
    const summary = computeTvReadinessSummary(
      [
        {
          device_id: 'tv-1',
          device_name: 'TV 1',
          device_type: 'tv',
          is_online: false,
          config: { commissioned_at: '2026-12-01T00:00:00Z' },
        },
        {
          device_id: 'tv-2',
          device_name: 'TV 2',
          device_type: 'tv',
          is_online: true,
          config: {
            audio_chimes: true,
            telemetry: {
              hdmi_connected: false,
              audio_unlocked: false,
              build_sha: 'oldsha00',
              native_app_version: '1.1.0',
            },
          },
        },
        {
          device_id: 'tab-1',
          device_name: 'Table 1 Tablet',
          device_type: 'tablet',
          is_online: false,
          config: {},
        },
      ],
      { serverVersion: 'newsha99', roomOpen: true }
    );

    expect(summary.totalTvs).toBe(2);
    expect(summary.onlineTvs).toBe(1);
    expect(summary.offlineTvs).toHaveLength(1);
    expect(summary.commissionedOfflineWhileOpen).toHaveLength(1);
    expect(summary.hdmiDisconnectedTvs).toHaveLength(1);
    expect(summary.audioLockedTvs).toHaveLength(1);
    expect(summary.uncommissionedTvs).toHaveLength(1);
    expect(summary.webOutdatedTvs).toHaveLength(1);
    expect(summary.apkOutdatedTvs).toHaveLength(1);
    expect(summary.urgentOpenRoomAlert).toBe(true);
    expect(summary.allReady).toBe(false);

    const healthy = computeTvReadinessSummary(
      [
        {
          device_id: 'tv-ok',
          device_name: 'OK TV',
          device_type: 'tv',
          is_online: true,
          config: {
            commissioned_at: '2026-12-15T00:00:00Z',
            telemetry: { build_sha: 'newsha99', hdmi_connected: true, audio_unlocked: true },
          },
        },
      ],
      { serverVersion: 'newsha99', roomOpen: true }
    );
    expect(healthy.allReady).toBe(true);
    expect(healthy.urgentOpenRoomAlert).toBe(false);
  });

  it('sanitizes location_note, validates sort_order, picks restorable config, and prunes fleet snapshots', async () => {
    expect(sanitizeLocationNote('  Above   Table 4  ')).toBe('Above Table 4');
    expect(sanitizeLocationNote('')).toBe('');
    expect(normalizeSortOrder(5)).toBe(5);
    expect(normalizeSortOrder(-99999)).toBe(-9999);
    expect(normalizeSortOrder('bad')).toBeNull();

    const picked = pickRestorableTvConfig({ zone: 'bar', orientation: 'portrait', pairing_id: 'secret', telemetry: {} });
    expect(picked).toEqual({ zone: 'bar', orientation: 'portrait' });

    resetCmdg({
      commander_venue_settings: [
        {
          venue_id: 77,
          desk_customization: {
            tc_config: {
              tv_last_fleet_snapshot: {
                id: 'snap-pure',
                devices: [{ device_id: 'tv-1' }, { device_id: 'tv-2' }],
              },
            },
          },
        },
      ],
    });
    const pruned = await pruneRemovedDevicesFromFleetSnapshot(harness.client(), 77, ['tv-1']);
    expect(pruned.pruned).toBe(1);
    const remaining = harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.tv_last_fleet_snapshot.devices;
    expect(remaining).toEqual([{ device_id: 'tv-2' }]);
  });

  it('hardens useDisplayHeartbeat for 404 deviceRemoved state and device_id-scoped Realtime signals', () => {
    const hookSrc = read('src/hooks/useDisplayHeartbeat.js');
    expect(hookSrc).toContain('deviceRemoved');
    expect(hookSrc).toContain('commander-tv-removed');
    expect(hookSrc).toContain('response.status === 404');
    expect(hookSrc).toContain('String(targetDeviceId) === String(deviceId)');
  });

  it('registers tv-bulk-remove-modal in SATIN_DIALOG_IDS and upgrades Copy Device Link + Wall Grid buttons to SatinButton', () => {
    const reg = read('src/components/commander/shared/staffRouteRegistry.js');
    expect(reg).toContain("'tv-bulk-remove-modal'");

    const card = read('src/components/commander/displays/TvDeviceCard.jsx');
    expect(card).toContain('Copy Device Link');
    expect(card).not.toContain('<button type="button" className="px-3 py-2 rounded-lg border border-[#445E77]');

    const wallGrid = read('src/components/commander/displays/TvWallGridOverview.jsx');
    expect(wallGrid).not.toContain('<button\n                          type="button"\n                          disabled={busy}');
  });
});
