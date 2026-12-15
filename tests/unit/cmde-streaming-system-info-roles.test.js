/**
 * Route audit 2026-12-10 (CMD-E). Two screens that only some roles can open
 * had data routes that answered any staff session of the room:
 *  - Streaming (owner, manager, dual rate, floor): a dealer, brush, cashier or
 *    security session could start, stop and reconfigure a table stream,
 *    hole-card display included, and read the stream list.
 *  - System Info (owner, manager): any session was sent the room's system log.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: streamList } = await import(routePath('pages/api/streaming/index.js'));
const { default: streamConfig } = await import(routePath('pages/api/streaming/[tableId]/config.js'));
const { default: streamStart } = await import(routePath('pages/api/streaming/[tableId]/start.js'));
const { default: streamStop } = await import(routePath('pages/api/streaming/[tableId]/stop.js'));
const { default: systemInfo } = await import(routePath('pages/api/system-info.js'));

const ROLES = Object.fromEntries(['owner', 'manager', 'dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security']
  .map((r) => [r, staffRow(`${r}-a`, 12, r)]));
const OTHER_ROOM = staffRow('mgr-b', 99, 'manager');
let db;

beforeEach(() => {
  db = resetCmde({
    commander_staff: [...Object.values(ROLES), OTHER_ROOM],
    poker_venues: [{ id: 12, name: 'Test Room', timezone: 'America/Chicago', state: 'IL' }],
    commander_tables: [{ id: 'tbl-1', venue_id: 12, table_number: 1, status: 'in_use', max_seats: 9 }],
    commander_streams: [{ id: 'st-1', venue_id: 12, table_id: 'tbl-1', status: 'offline', platforms: [], delay_minutes: 15, overlay_config: {} }],
    commander_system_log: [{ id: 'log-1', venue_id: 12, action: 'weekly_owner_email', details: { revenue: 48213, week_start: '2026-11-30' }, performed_by_name: 'weekly owner email', created_at: '2026-12-07T10:00:00Z' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
  });
});

const as = async (row) => staffHeader(row);
const stream = () => db.tables.commander_streams[0];

describe('streaming routes answer the Streaming screen roles only', () => {
  for (const role of ['dealer', 'brush', 'cashier', 'security']) {
    it(`restricted: a ${role} session cannot turn on hole cards for a table stream`, async () => {
      const res = await call(streamConfig, { method: 'PATCH', query: { tableId: 'tbl-1' }, headers: await as(ROLES[role]),
        body: { venue_id: 12, platforms: ['youtube'], delay_minutes: 15, overlay_config: { showHoleCards: true } } });
      expect(res.statusCode).toBe(403);
      expect(stream().overlay_config).toEqual({});
    });

    it(`restricted: a ${role} session cannot start or stop a stream`, async () => {
      const started = await call(streamStart, { method: 'POST', query: { tableId: 'tbl-1' }, headers: await as(ROLES[role]), body: { venue_id: 12 } });
      expect(started.statusCode).toBe(403);
      expect(stream().status).toBe('offline');
      stream().status = 'live';
      const stopped = await call(streamStop, { method: 'POST', query: { tableId: 'tbl-1' }, headers: await as(ROLES[role]), body: { venue_id: 12 } });
      expect(stopped.statusCode).toBe(403);
      expect(stream().status).toBe('live');
    });

    it(`restricted: a ${role} session is not sent the stream list`, async () => {
      const res = await call(streamList, { method: 'GET', query: { venue_id: '12' }, headers: await as(ROLES[role]) });
      expect(res.statusCode).toBe(403);
    });
  }

  for (const role of ['owner', 'manager', 'dualrate', 'floor']) {
    it(`allowed: a ${role} session still configures, starts and stops a stream`, async () => {
      const headers = await as(ROLES[role]);
      const cfg = await call(streamConfig, { method: 'PATCH', query: { tableId: 'tbl-1' }, headers,
        body: { venue_id: 12, platforms: ['twitch'], delay_minutes: 20, overlay_config: { streamTitle: 'Friday' } } });
      expect(cfg.statusCode).toBe(200);
      expect(stream().platforms).toEqual(['twitch']);
      const started = await call(streamStart, { method: 'POST', query: { tableId: 'tbl-1' }, headers, body: { venue_id: 12 } });
      expect(started.statusCode).toBe(200);
      expect(stream().status).toBe('live');
      const stopped = await call(streamStop, { method: 'POST', query: { tableId: 'tbl-1' }, headers, body: { venue_id: 12 } });
      expect(stopped.statusCode).toBe(200);
      expect(stream().status).toBe('offline');
      const list = await call(streamList, { method: 'GET', query: { venue_id: '12' }, headers });
      expect(list.statusCode).toBe(200);
    });
  }

  it('unchanged: another room is refused', async () => {
    const res = await call(streamStart, { method: 'POST', query: { tableId: 'tbl-1' }, headers: await as(OTHER_ROOM), body: {} });
    expect(res.statusCode).toBe(403);
    expect(stream().status).toBe('offline');
  });
});

it('counts the entire fleet and older outstanding print jobs at the selected venue', async () => {
  db.tables.commander_floor_calls = [{ venue_id: 12, status: 'pending' }, { venue_id: 12, status: 'resolved' }];
  db.tables.commander_table_displays = Array.from({ length: 105 }, (_, id) => ({
    id, venue_id: 12, is_online: true, last_heartbeat: id < 100 ? new Date().toISOString() : null,
  }));
  db.tables.commander_print_jobs = [
    ...Array.from({ length: 60 }, (_, id) => ({ id, venue_id: 12, status: 'printed', created_at: '2026-12-12' })),
    { id: 61, venue_id: 12, status: 'queued', created_at: '2026-12-11' },
    { id: 62, venue_id: 99, status: 'queued', created_at: '2026-12-11' },
  ];
  const res = await call(systemInfo, { method: 'GET', headers: await as(ROLES.manager) });
  expect(res.body.data.displays).toMatchObject({ total: 105, online: 100, offline: 5 });
  expect(res.body.data.print_queue.pending).toBe(1);
  expect(res.body.data.displays.devices.filter(device => !device.online)).toHaveLength(5);
  expect(res.body.data.health.floor_calls.detail).toBe('1 Open Floor Calls');
});

describe('GET /api/system-info answers owner and manager only', () => {
  for (const role of ['dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security']) {
    it(`restricted: a ${role} session is refused and is sent no system log`, async () => {
      const res = await call(systemInfo, { method: 'GET', headers: await as(ROLES[role]) });
      expect(res.statusCode).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain('48213');
    });
  }
  for (const role of ['owner', 'manager']) {
    it(`allowed: a ${role} session still reads system info`, async () => {
      const res = await call(systemInfo, { method: 'GET', headers: await as(ROLES[role]) });
      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(res.body)).toContain('48213');
    });
  }
});
