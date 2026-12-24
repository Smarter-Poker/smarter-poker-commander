/**
 * The dealer down length is saved for the room (2026-12-22).
 * POST /api/commander/dealers/push-string { action: 'set_down_minutes' } and
 * the GET that every staff screen, wall TV and Needs Attention reads.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  staff: { id: 's1', venue_id: 42, role: 'floor', user_id: '11111111-1111-4111-8111-111111111111' },
  rows: {},
  fail: {},
  setDeskKey: vi.fn(async () => ({ ok: true, updated_at: '2026-12-22T00:00:00.000Z' })),
  sync: vi.fn(async () => undefined),
  tv: vi.fn(async () => undefined),
}));

function builder(table) {
  const b = {
    select: () => b, eq: () => b, is: () => b, not: () => b, order: () => b, limit: () => b, in: () => b,
    maybeSingle: async () => (h.fail[table] ? { data: null, error: { message: `forced ${table}` } } : { data: h.rows[table] ?? null, error: null }),
    then: (resolve) => resolve(h.fail[table] ? { data: null, error: { message: `forced ${table}` } } : { data: h.rows[table] ?? [], error: null }),
  };
  return b;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (t) => builder(t), rpc: vi.fn() }) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'unit-test-key' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => h.staff }));
vi.mock('../../src/lib/commander/deviceCredential', () => ({ guardStaffOrTvRead: async () => h.staff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/dealerPool', () => ({ dealersInPool: async (_sb, _venue, dealers) => dealers }));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({ setDeskKey: h.setDeskKey }));
vi.mock('../../src/lib/commander/dealerRotationSync', () => ({
  broadcastDealerRotationSync: h.sync,
  broadcastTvDealerRotation: h.tv,
}));

async function call(method, { query = {}, body = {} } = {}) {
  const { default: handler } = await import('../../pages/api/dealers/push-string.js');
  const res = {
    statusCode: 200, body: null, headersSent: false,
    setHeader() {}, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
  await handler({ method, query, body, headers: {} }, res);
  return res;
}

const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

beforeEach(() => {
  h.staff = { id: 's1', venue_id: 42, role: 'floor', user_id: '11111111-1111-4111-8111-111111111111' };
  h.fail = {};
  h.rows = {
    commander_tables: [
      { id: 't1', table_number: 1, game_type: 'NLH', stakes: '1/3', status: 'in_use' },
      { id: 't2', table_number: 2, game_type: 'NLH', stakes: '1/3', status: 'in_use' },
    ],
    commander_dealer_rotations: [
      { id: 'r1', dealer_id: 'd1', dealer_name: 'Ana', table_id: 't1', table_number: 1, started_at: minsAgo(33) },
    ],
    commander_dealers: [{ id: 'd1', name: 'Ana', current_status: 'dealing', is_active: true, certified_games: [] }],
    commander_venue_settings: { dealer_rotation: { down_minutes: 20 } },
  };
  h.setDeskKey.mockClear();
  h.setDeskKey.mockImplementation(async () => ({ ok: true, updated_at: '2026-12-22T00:00:00.000Z' }));
  h.sync.mockClear();
  h.tv.mockClear();
});

describe('GET push-string answers with the room down length', () => {
  it('uses the saved length, ignores what a screen asks for, and names the late dealers', async () => {
    const res = await call('GET', { query: { venue_id: 42, push_interval_minutes: '40' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ down_minutes: 20, push_interval_minutes: 20, late_push_grace_minutes: 10, down_options: [20, 30, 40] });
    // 33 minutes on a 20 minute down: 13 over, a late push.
    expect(res.body.data.alerts).toEqual([expect.objectContaining({ kind: 'late_push', table_number: 1, dealer_name: 'Ana', over: 13 })]);
  });

  it('falls back to 30 when the room never saved one, saved junk, or the setting cannot be read', async () => {
    h.rows.commander_venue_settings = null;
    expect((await call('GET', { query: { venue_id: 42 } })).body.data.down_minutes).toBe(30);
    h.rows.commander_venue_settings = { dealer_rotation: { down_minutes: 7 } };
    expect((await call('GET', { query: { venue_id: 42 } })).body.data.down_minutes).toBe(30);
    h.fail.commander_venue_settings = true;
    const res = await call('GET', { query: { venue_id: 42 } });
    // A failed settings read never fails the string.
    expect(res.statusCode).toBe(200);
    expect(res.body.data.down_minutes).toBe(30);
    expect(res.body.data.string_slots).toHaveLength(2);
    // 33 minutes on the default 30: due, not yet late.
    expect(res.body.data.alerts).toEqual([]);
  });
});

describe('POST set_down_minutes', () => {
  it('saves one key for the room and tells every tablet and TV', async () => {
    const res = await call('POST', { body: { action: 'set_down_minutes', venue_id: 42, down_minutes: 40 } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { down_minutes: 40, push_interval_minutes: 40 } });
    expect(h.setDeskKey).toHaveBeenCalledOnce();
    expect(h.setDeskKey.mock.calls[0][1]).toMatchObject({ venueId: 42, path: ['dealer_rotation', 'down_minutes'], value: 40 });
    expect(h.sync).toHaveBeenCalledOnce();
    expect(h.sync).toHaveBeenCalledWith(expect.objectContaining({ venueId: 42, tableNumber: null, reason: 'dealer_down_minutes', downMinutes: 40 }));
  });

  it('refuses a length that is not an option and writes nothing', async () => {
    for (const bad of [0, 15, 45, '30m', null, undefined]) {
      const res = await call('POST', { body: { action: 'set_down_minutes', venue_id: 42, down_minutes: bad } });
      expect(res.statusCode, String(bad)).toBe(400);
    }
    expect(h.setDeskKey).not.toHaveBeenCalled();
    expect(h.sync).not.toHaveBeenCalled();
  });

  it('is for supervisors: a dealer cannot change the room down length', async () => {
    h.staff = { ...h.staff, role: 'dealer' };
    const res = await call('POST', { body: { action: 'set_down_minutes', venue_id: 42, down_minutes: 20 } });
    expect(res.statusCode).toBe(403);
    expect(h.setDeskKey).not.toHaveBeenCalled();
  });

  it('refuses another room', async () => {
    const res = await call('POST', { body: { action: 'set_down_minutes', venue_id: 99, down_minutes: 20 } });
    expect(res.statusCode).toBe(403);
    expect(h.setDeskKey).not.toHaveBeenCalled();
  });

  it('reports a failed save and sends no sync for it', async () => {
    h.setDeskKey.mockImplementation(async () => ({ error: { message: 'db down' } }));
    const res = await call('POST', { body: { action: 'set_down_minutes', venue_id: 42, down_minutes: 20 } });
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(h.sync).not.toHaveBeenCalled();
  });

  it('still refuses an unknown action', async () => {
    expect((await call('POST', { body: { action: 'reset', venue_id: 42 } })).statusCode).toBe(400);
  });
});
