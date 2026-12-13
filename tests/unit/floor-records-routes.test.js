/**
 * Floor records routes (2026-12-11): the Close Day checklist, one timeline
 * per table and the end-of-shift floor report. Real handlers and real auth.js
 * over the in-memory database: role and venue guards, read-only, and the
 * figures the screens show.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: checklist } = await import('../../pages/api/floor/closeout-checklist.js');
const { default: timeline } = await import('../../pages/api/tables/timeline.js');
const { default: floorShift, clampPushInterval } = await import('../../pages/api/reports/floor-shift.js');

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const TX = '99999999-9999-4999-8999-999999999999';
const FLOOR_ID = '33333333-3333-4333-8333-333333333333';
const S = {
  manager: staffRow('mgr-a', 12, 'manager'),
  floor: staffRow(FLOOR_ID, 12, 'floor', { display_name: 'Floor Fay' }),
  cashier: staffRow('cash-a', 12, 'cashier'),
  dealer: staffRow('dealer-a', 12, 'dealer'),
  otherManager: staffRow('mgr-b', 99, 'manager'),
};
// Business day 2026-12-10 in Chicago runs 06:00Z to 06:00Z the next day.
const at = (hhmm) => `2026-12-10T${hhmm}:00.000Z`;
const recent = (min) => new Date(Date.now() - min * 60000).toISOString();

function seed() {
  harness.reset({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, timezone: 'America/Chicago' }, { id: 99, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tables: [
      { id: T1, venue_id: 12, table_number: 4, status: 'in_use', mode: 'cash', game_type: 'NLH', stakes: '1/2', features: { held_seats: { 3: { player_name: 'Bo' } } } },
      { id: T2, venue_id: 12, table_number: 6, status: 'reserved', mode: 'inactive', features: {} },
      { id: TX, venue_id: 99, table_number: 4, status: 'in_use', mode: 'cash', features: {} },
    ],
    commander_games: [
      { id: 'g1', venue_id: 12, table_id: T1, game_type: 'NLH', stakes: '1/2', status: 'running', is_must_move: false, created_at: at('14:00'), started_at: at('14:00'), closed_at: null },
      { id: 'g2', venue_id: 12, table_id: T2, game_type: 'NLH', stakes: '1/2', status: 'waiting', is_must_move: true, created_at: at('15:00'), started_at: null, closed_at: at('16:30') },
      { id: 'gx', venue_id: 99, table_id: TX, game_type: 'PLO', status: 'running', is_must_move: true, created_at: at('14:00') },
    ],
    commander_table_sessions: [
      { id: 's1', venue_id: 12, table_number: 4, seat_number: 2, player_name: 'Ann', status: 'active', started_at: at('14:05'), ended_at: null, created_at: at('14:05') },
      { id: 's2', venue_id: 12, table_number: 4, seat_number: 5, player_name: 'Cy', status: 'completed', started_at: at('14:10'), ended_at: at('15:00'), created_at: at('14:10') },
      { id: 'sx', venue_id: 99, table_number: 4, seat_number: 1, player_name: 'Other', status: 'active', started_at: at('14:00'), created_at: at('14:00') },
    ],
    commander_waitlist: [{ id: 'w1', venue_id: 99, status: 'waiting' }],
    commander_floor_calls: [
      { id: 'c1', venue_id: 12, table_number: 4, reason: 'chip_fill', status: 'resolved', called_by: 'Dealer Ann', responded_by: FLOOR_ID, created_at: at('14:20'), responded_at: at('14:21') },
      { id: 'c2', venue_id: 12, table_number: 4, reason: 'dispute', status: 'pending', created_at: at('14:30'), responded_at: null },
      { id: 'c3', venue_id: 12, table_number: 9, reason: 'service', status: 'acknowledged', responded_by: FLOOR_ID, created_at: at('15:00'), responded_at: at('15:03') },
      { id: 'cx', venue_id: 99, table_number: 4, reason: 'dispute', status: 'pending', created_at: at('14:30') },
    ],
    commander_dealer_rotations: [
      { id: 'r1', venue_id: 12, dealer_name: 'Gil', table_id: T1, table_number: 4, started_at: at('14:00'), ended_at: at('14:30') },
      { id: 'r2', venue_id: 12, dealer_name: 'Hal', table_id: T1, table_number: 4, started_at: at('14:30'), ended_at: at('15:15') },
      { id: 'r3', venue_id: 12, dealer_name: 'Ivy', table_id: null, table_number: 4, started_at: at('15:15'), ended_at: null },
      { id: 'rx', venue_id: 99, dealer_name: 'Other', table_id: TX, table_number: 4, started_at: at('14:00') },
    ],
    commander_activity_log: [
      { id: 'a1', venue_id: 12, event_type: 'must_move_transfer', actor_name: 'Floor Fay', created_at: at('15:02'), metadata: { from_table: 6, to_table: 4, to_seat: 5, player_name: 'Di' } },
      { id: 'ax', venue_id: 99, event_type: 'must_move_transfer', created_at: at('15:02'), metadata: { from_table: 6, to_table: 4, player_name: 'Other' } },
    ],
    commander_audit_logs: [
      { id: 'au1', venue_id: 12, target_type: 'commander_tables', target_id: T1, actor_name: 'Mgr', created_at: at('14:40'), changes: { features: { held_seats: { 3: { player_name: 'Bo' } } } } },
    ],
    commander_table_displays: [
      { id: 'd1', venue_id: 12, device_type: 'tablet', device_id: 'v12-table-4-v2', last_heartbeat: recent(1) },
      { id: 'd2', venue_id: 12, device_type: 'tablet', device_id: 'v12-table-6-v2', last_heartbeat: recent(30) },
    ],
  });
}

beforeEach(seed);

const reads = () => harness.db.writes.filter((w) => w.op !== 'select');

describe('GET /api/floor/closeout-checklist', () => {
  const get = async (row, query = {}) => call(checklist, { method: 'GET', query: { venue_id: '12', ...query }, headers: await staffHeader(row) });

  it('lists everything still open for the venue; only the refused items block', async () => {
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    const by = Object.fromEntries(res.body.data.items.map((i) => [i.key, i]));
    // T2 is reserved but inactive: the close does not refuse it, so neither does the list.
    expect(by.open_tables).toMatchObject({ count: 1, blocking: true, open: true });
    expect(by.timed_sessions).toMatchObject({ count: 1, blocking: true });
    expect(by.waitlist).toMatchObject({ count: 0, open: false });
    expect(by.floor_calls).toMatchObject({ count: 2, blocking: false });
    expect(by.held_seats).toMatchObject({ count: 1, blocking: false });
    expect(by.must_move).toMatchObject({ count: 1, blocking: false });
    expect(by.tablets_online).toMatchObject({ count: 1, blocking: false });
    expect(res.body.data).toMatchObject({ blocking_count: 2, clear: false, unavailable: [] });
    expect(reads()).toEqual([]);
  });

  it('a source that cannot be read is named and, when it blocks the close, keeps blocking', async () => {
    harness.db.failTables.commander_waitlist = true;
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unavailable).toEqual(['waitlist']);
    expect(res.body.data.items.find((i) => i.key === 'waitlist')).toMatchObject({ open: true, unavailable: true, blocking: true });
    expect(res.body.data.blocking_count).toBe(3);
  });

  it('ignores paired tablets whose credential version was revoked by unpairing', async () => {
    harness.db.tables.commander_venue_settings = [{ venue_id: 12, desk_customization: { tc_config: { device_credential_version: 2 } } }];
    harness.db.tables.commander_table_displays = [
      { id: 'd-revoked', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-4-v1-${Date.now()}`, last_heartbeat: recent(1) },
      { id: 'd-live', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-6-v2-${Date.now()}`, last_heartbeat: recent(1) },
    ];
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    const tablets = res.body.data.items.find((i) => i.key === 'tablets_online');
    expect(tablets).toMatchObject({ count: 1, open: true });
    expect(tablets.entries[0].label).toContain('Table 6');
  });

  it('filters Wave 4 pairingId rows against pairing_pending, single-device revoke, per-table revoke, and 14-day TTL', async () => {
    const now = Date.now();
    const olderIssued = now - 60_000;
    const newerIssued = now - 5_000;
    const staleHbIso = new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString();
    harness.db.tables.commander_venue_settings = [{
      venue_id: 12,
      desk_customization: {
        tc_config: {
          device_credential_version: 3,
          revoked_device_ids: { revdev11223344: new Date(now - 10_000).toISOString() },
          revoked_table_versions: { '5': now - 30_000 },
        },
      },
    }];
    harness.db.tables.commander_table_displays = [
      { id: 'w4-pending', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-1-v3-pend11112222-${newerIssued}`, last_heartbeat: recent(1), config: { pairing_pending: true } },
      { id: 'w4-single-rev', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-2-v3-revdev11223344-${newerIssued}`, last_heartbeat: recent(1), config: { pairing_pending: false } },
      { id: 'w4-table-rev', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-5-v3-tblrev112233-${olderIssued}`, last_heartbeat: recent(1), config: { pairing_pending: false } },
      { id: 'w4-old-hb', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-7-v3-stalehb12345-${olderIssued}`, last_heartbeat: staleHbIso, config: { pairing_pending: false } },
      { id: 'w4-version-rev', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-8-v2-oldver123456-${newerIssued}`, last_heartbeat: recent(1), config: { pairing_pending: false } },
      { id: 'w4-live', venue_id: 12, device_type: 'tablet', device_id: `paired-12-table-9-v3-live99998888-${newerIssued}`, device_name: 'Table 9 Tablet', last_heartbeat: recent(1), config: { pairing_pending: false } },
    ];
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    const tablets = res.body.data.items.find((i) => i.key === 'tablets_online');
    expect(tablets).toMatchObject({ count: 1, open: true });
    expect(tablets.entries[0].label).toContain('Table 9');
  });

  it('answers the roles that read Close Day status, for their own venue only', async () => {
    expect((await get(S.cashier)).statusCode).toBe(200);
    expect((await get(S.dealer)).statusCode).toBe(403);
    expect((await get(S.manager, { venue_id: '99' })).statusCode).toBe(403);
    expect((await call(checklist, { method: 'POST', headers: await staffHeader(S.manager) })).statusCode).toBe(405);
    expect((await call(checklist, { method: 'GET', query: { venue_id: '12' } })).statusCode).toBe(401);
  });
});

describe('GET /api/tables/timeline', () => {
  const get = async (row, query) => call(timeline, { method: 'GET', query, headers: await staffHeader(row) });

  it('returns the table events in time order for the chosen business day', async () => {
    const res = await get(S.floor, { table_id: T1, from: '2026-12-10' });
    expect(res.statusCode).toBe(200);
    const { data } = res.body;
    expect(data).toMatchObject({ from: '2026-12-10', to: '2026-12-10', start: '2026-12-10T06:00:00.000Z', end: '2026-12-11T06:00:00.000Z', unavailable: [] });
    expect(data.events.map((e) => e.kind)).toEqual([
      'game_opened', 'dealer_in', 'session_started', 'session_started', 'call_created', 'call_claimed',
      'dealer_in', 'call_created', 'dealer_out', 'hold_changed', 'session_ended', 'transfer_in', 'dealer_in', 'dealer_out',
    ]);
    const claimed = data.events.find((e) => e.kind === 'call_claimed');
    expect(claimed.actor).toBe('Floor Fay');
    // Another venue's table 4 and another table's calls are not in it.
    expect(JSON.stringify(data.events)).not.toContain('Other');
    expect(JSON.stringify(data.events)).not.toContain('Service');
    expect(reads()).toEqual([]);
  });

  it('includes call_resolved when resolved_at is present and resolves actor_id on must-move transfers', async () => {
    harness.db.tables.commander_floor_calls[0].resolved_at = at('14:25');
    harness.db.tables.commander_activity_log[0] = {
      id: 'a1', venue_id: 12, event_type: 'must_move_transfer', actor_id: FLOOR_ID, actor_name: null,
      created_at: at('15:02'), metadata: { from_table: 6, to_table: 4, to_seat: 5, player_name: 'Di' },
    };
    const res = await get(S.floor, { table_id: T1, from: '2026-12-10' });
    expect(res.statusCode).toBe(200);
    const resolved = res.body.data.events.find((e) => e.kind === 'call_resolved');
    expect(resolved).toMatchObject({ at: at('14:25'), actor: 'Floor Fay' });
    const transfer = res.body.data.events.find((e) => e.kind === 'transfer_in');
    expect(transfer).toMatchObject({ actor: 'Floor Fay' });
  });

  it('an empty day is an empty list, not an error', async () => {
    const res = await get(S.floor, { table_id: T1, from: '2026-12-01' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.events).toEqual([]);
  });

  it('is limited to staff who open Tables, at their own venue, over at most 7 days', async () => {
    expect((await get(S.dealer, { table_id: T1 })).statusCode).toBe(403);
    expect((await get(S.cashier, { table_id: T1 })).statusCode).toBe(403);
    expect((await get(S.floor, { table_id: TX })).statusCode).toBe(403);
    expect((await get(S.floor, { table_id: 'not-a-uuid' })).statusCode).toBe(400);
    expect((await get(S.floor, { table_id: '44444444-4444-4444-8444-444444444444' })).statusCode).toBe(404);
    const long = await get(S.floor, { table_id: T1, from: '2026-12-01', to: '2026-12-10' });
    expect(long.statusCode).toBe(400);
    expect(long.body.error).toBe('Choose 7 Days Or Fewer');
  });
});

describe('GET /api/reports/floor-shift', () => {
  const get = async (row, query = {}) => call(floorShift, { method: 'GET', query: { venue_id: '12', date: '2026-12-10', ...query }, headers: await staffHeader(row) });

  it('reports the business day from stored records', async () => {
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d).toMatchObject({ business_date: '2026-12-10', start: '2026-12-10T06:00:00.000Z', end: '2026-12-11T06:00:00.000Z', unavailable: [] });
    expect(d.floor_calls).toMatchObject({ total: 3, open: 2, claim: { measured: 2, median_sec: 120, p90_sec: 168 }, resolve: { recorded: false } });
    // Table 4: 14:00 -> 14:30 (30 min, on time) -> 15:15 (45 min, late).
    expect(d.dealer_pushes).toMatchObject({ interval_minutes: 30, total: 2, on_time: 1, late: 1, on_time_pct: 50 });
    expect(d.dealer_pushes.late_pushes[0]).toMatchObject({ table_number: 4, dealer_name: 'Ivy', gap_minutes: 45 });
    // Cy left table 4 at 15:00; Di was moved in at 15:02.
    expect(d.must_move).toMatchObject({ transfers: 1, measured: 1, median_sec: 120 });
    expect(d.occupancy).toHaveLength(24);
    const h14 = d.occupancy.find((o) => o.hour_start === at('14:00'));
    expect(h14.label).toBe('08:00');
    expect(h14.tables_open).toBe(1);
    // Ann 55 minutes and Cy 50 minutes of the hour: 105 / 60 = 1.75, shown as 1.8.
    expect(h14.seated_avg).toBe(1.8);
    expect(reads()).toEqual([]);
  });

  it('reports resolved_at duration when calls have resolved_at populated', async () => {
    harness.db.tables.commander_floor_calls[0].resolved_at = at('14:25');
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.floor_calls.resolve).toMatchObject({ recorded: true, measured: 1, median_sec: 300, p90_sec: 300 });
  });

  it('a shift narrows every figure and the push interval is the one asked for, within 15 to 60', async () => {
    // 09:00 to 09:30 Chicago is 15:00Z to 15:30Z.
    // r2 started at 14:30Z (before the shift) and r3 took over at 15:15Z (45 min gap -> on time at 45 min interval).
    const res = await get(S.manager, { start_time: '09:00', end_time: '09:30', push_interval_minutes: '45' });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.shift).toEqual({ start_time: '09:00', end_time: '09:30' });
    expect(d.floor_calls.total).toBe(1);
    expect(d.dealer_pushes).toMatchObject({ interval_minutes: 45, total: 1, on_time: 1 });
    expect(d.occupancy).toHaveLength(1);
    expect(clampPushInterval('5')).toBe(15);
    expect(clampPushInterval('999')).toBe(60);
    expect(clampPushInterval('abc')).toBe(30);
  });

  it('is a manager report, for the manager\'s own venue only', async () => {
    expect((await get(S.floor)).statusCode).toBe(403);
    expect((await get(S.otherManager)).statusCode).toBe(403);
    expect((await call(floorShift, { method: 'POST', headers: await staffHeader(S.manager) })).statusCode).toBe(405);
  });

  it('follows the venue business-day rollover hour', async () => {
    harness.db.tables.commander_venue_settings = [{ venue_id: 12, desk_customization: { tc_config: { business_day_rollover_hour: 4 } } }];
    const { clearVenueRolloverCache } = await import('../../src/lib/commander/venueTimeZone');
    clearVenueRolloverCache(12);
    const res = await get(S.manager);
    expect(res.body.data).toMatchObject({ start: '2026-12-10T10:00:00.000Z', end: '2026-12-11T10:00:00.000Z' });
    clearVenueRolloverCache(12);
  });
});
