/**
 * Wave 1D Regression Tests: Floor Calls, Dealer Rotation & Dealers
 *
 * Proves all P0 bug fixes & P1 Table Captain 1:1+ upgrades:
 *  - P0-29: POST /api/floor-calls survives Supabase v2 PostgrestFilterBuilder (no .catch method),
 *           enforces venue scoping, and deduplicates rapid retries.
 *  - P0-30: GET /api/floor-calls resolves responded_by UUID to responded_by_name and sets private no-store.
 *  - P0-43: GET /api/dealers/rotations returns table_id & commander_tables so active tables match accurately.
 *  - P0-44: POST /api/dealers/rotations action:'push' ends displaced dealer's active rotation (no double-booking)
 *           and formats message with table_number rather than raw UUID.
 *  - P1-24: POST /api/dealers/rotations action:'push_string' rotates every active dealer one table forward,
 *           cycles the last dealer to Break, and brings the longest-resting available dealer onto Table 1.
 *  - P0-48: /api/dealers/[id] enforces strict cross-venue ownership and explicit PATCH allowlist.
 *  - P0-46/P0-47: pages/commander/dealers.js fixes RotateModal table list (no nonexistent current_game)
 *                 and passes include_ended=1 for Rotation History.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const { auditLog, tableSync, tvSync } = vi.hoisted(() => ({
  tvSync: vi.fn(async () => null),
  auditLog: vi.fn(async () => null),
  tableSync: vi.fn(async () => null),
}));
// recordStaffAction also calls the vendored audit SDK, which bypasses the
// route's Supabase mock. Keep that dependency local and verify its payload.
vi.mock('../../src/lib/commander/audit', async (importOriginal) => ({
  ...await importOriginal(),
  logAudit: auditLog,
}));
// Successful rotations emit a Realtime notification outside the route's
// database client. Observe that boundary without allowing an HTTP request.
vi.mock('../../src/lib/commander/tableTabletAuth', async (importOriginal) => ({
  ...await importOriginal(),
  broadcastTableSync: tableSync,
}));
// The same write also signals the wall TVs on their own Realtime channel.
vi.mock('../../src/lib/commander/dealerRotationSync', async (importOriginal) => ({
  ...await importOriginal(),
  broadcastTvDealerRotation: tvSync,
  broadcastDealerRotationSync: tvSync,
}));

// ── Shared mock infrastructure ───────────────────────────────────────────────

const mockState = {
  staff: { id: '11111111-1111-1111-1111-111111111111', venue_id: 42, role: 'manager', display_name: 'Marcus Floor' },
  fromImpl: null,
};

/**
 * Builds a Supabase v2-accurate thenable PostgrestFilterBuilder that explicitly
 * has NO `.catch()` method (matching @supabase/supabase-js@2.x behavior that caused P0-29).
 */
function makeV2Builder(resultOrFn) {
  const calls = [];
  const builder = {
    _calls: calls,
    select: (...a) => { calls.push(['select', ...a]); return builder; },
    insert: (...a) => { calls.push(['insert', ...a]); return builder; },
    update: (...a) => { calls.push(['update', ...a]); return builder; },
    delete: (...a) => { calls.push(['delete', ...a]); return builder; },
    eq: (...a) => { calls.push(['eq', ...a]); return builder; },
    neq: (...a) => { calls.push(['neq', ...a]); return builder; },
    in: (...a) => { calls.push(['in', ...a]); return builder; },
    is: (...a) => { calls.push(['is', ...a]); return builder; },
    not: (...a) => { calls.push(['not', ...a]); return builder; },
    or: (...a) => { calls.push(['or', ...a]); return builder; },
    gte: (...a) => { calls.push(['gte', ...a]); return builder; },
    lt: (...a) => { calls.push(['lt', ...a]); return builder; },
    order: (...a) => { calls.push(['order', ...a]); return builder; },
    limit: (...a) => { calls.push(['limit', ...a]); return builder; },
    maybeSingle: (...a) => { calls.push(['maybeSingle', ...a]); return builder; },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof resultOrFn === 'function' ? resultOrFn(calls) : resultOrFn))
        .then(onFulfilled, onRejected);
    },
    // Deliberately NO .catch() method!
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    rpc: (...args) => mockState.rpc(...args),
    from: (table) => {
      if (mockState.fromImpl) return mockState.fromImpl(table);
      return makeV2Builder({ data: [], error: null });
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Auth Required' });
      return null;
    }
    return mockState.staff;
  }),
  guardWriteStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Auth Required' });
      return null;
    }
    return mockState.staff;
  }),
  requireStaff: vi.fn(async () => mockState.staff),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: "America/Chicago", rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

function mockReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
  const req = { method, query, body, headers };
  return { req, res };
}

afterEach(() => {
  const unexpectedFetch = globalThis.fetch;
  vi.unstubAllGlobals();
  expect(unexpectedFetch, 'floor/dealer handler tests must not send external HTTP').not.toHaveBeenCalled();
});

beforeEach(() => {
  auditLog.mockClear();
  tableSync.mockClear();
  tvSync.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected external HTTP in handler test'); }));
  mockState.staff = {
    id: '11111111-1111-1111-1111-111111111111',
    venue_id: 42,
    role: 'manager',
    display_name: 'Marcus Floor',
  };
  mockState.fromImpl = null;
});

// ── 1. Floor Calls API (P0-29, P0-30, venue scope, dedup) ───────────────────

describe('pages/api/floor-calls.js', () => {
  it('P0-29: POST succeeds HTTP 201 with Supabase v2 builder lacking .catch() even if activity log fails', async () => {
    const { default: handler } = await import('../../pages/api/floor-calls.js');
    let floorCallInserted = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_calls') {
        return makeV2Builder((calls) => {
          const isInsert = calls.some(c => c[0] === 'insert');
          if (isInsert) {
            floorCallInserted = calls.find(c => c[0] === 'insert')[1];
            return { data: { id: 'fc-1', ...floorCallInserted }, error: null };
          }
          // Duplicate check returns empty
          return { data: [], error: null };
        });
      }
      if (table === 'commander_activity_log') {
        // Throws inside promise resolution, and builder has NO .catch() method
        return makeV2Builder(() => { throw new Error('Activity Log Down'); });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({
      method: 'POST',
      body: { venue_id: 42, table_number: 5, reason: 'chip_fill', priority: 'urgent', description: 'Need 500s' },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe('fc-1');
    expect(floorCallInserted.venue_id).toBe(42);
    expect(floorCallInserted.table_number).toBe(5);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('POST deduplicates rapid retries within 30s without creating a second row', async () => {
    const { default: handler } = await import('../../pages/api/floor-calls.js');
    let insertCount = 0;

    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_calls') {
        return makeV2Builder((calls) => {
          if (calls.some(c => c[0] === 'insert')) {
            insertCount += 1;
            return { data: { id: 'fc-dup' }, error: null };
          }
          return {
            data: [{ id: 'fc-existing', venue_id: 42, table_number: 5, reason: 'dispute', status: 'pending', created_at: new Date().toISOString() }],
            error: null,
          };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({
      method: 'POST',
      body: { venue_id: 42, table_number: 5, reason: 'dispute', priority: 'high' },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.data.id).toBe('fc-existing');
    expect(insertCount).toBe(0);
  });

  it('POST rejects cross-venue requests with 403', async () => {
    const { default: handler } = await import('../../pages/api/floor-calls.js');
    const { req, res } = mockReqRes({
      method: 'POST',
      body: { venue_id: 99, table_number: 3, reason: 'dispute' },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('P0-30: GET resolves responded_by UUID to responded_by_name from commander_staff', async () => {
    const { default: handler } = await import('../../pages/api/floor-calls.js');
    const staffUuid = '22222222-2222-2222-2222-222222222222';

    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_calls') {
        return makeV2Builder({
          data: [{ id: 'fc-1', venue_id: 42, table_number: 4, reason: 'dispute', status: 'acknowledged', responded_by: staffUuid }],
          error: null,
        });
      }
      if (table === 'commander_staff') {
        return makeV2Builder({
          data: [{ id: staffUuid, display_name: 'Elena Floor' }],
          error: null,
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({ method: 'GET', query: { venue_id: '42' } });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data[0].responded_by_name).toBe('Elena Floor');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('PUT blocks cross-venue updates with 403 and supports release to pending', async () => {
    const { default: handler } = await import('../../pages/api/floor-calls.js');

    // Cross-venue check
    mockState.fromImpl = () => makeV2Builder({
      data: { id: 'fc-other', venue_id: 99, created_at: new Date().toISOString() },
      error: null,
    });
    const cross = mockReqRes({ method: 'PUT', body: { id: 'fc-other', status: 'acknowledged' } });
    await handler(cross.req, cross.res);
    expect(cross.res.statusCode).toBe(403);

    // Same-venue release to pending clears responded_by
    let capturedUpdate = null;
    mockState.fromImpl = () => makeV2Builder((calls) => {
      const upd = calls.find(c => c[0] === 'update');
      if (upd) {
        capturedUpdate = upd[1];
        return { data: { id: 'fc-42', venue_id: 42, status: 'pending', responded_by: null }, error: null };
      }
      return { data: { id: 'fc-42', venue_id: 42, status: 'acknowledged', responded_by: mockState.staff.id, created_at: new Date().toISOString(), responded_at: new Date().toISOString() }, error: null };
    });
    const release = mockReqRes({ method: 'PUT', body: { id: 'fc-42', status: 'pending' } });
    await handler(release.req, release.res);
    expect(release.res.statusCode).toBe(200);
    expect(capturedUpdate.responded_by).toBeNull();
    expect(capturedUpdate.responded_at).toBeNull();
  });
});

// ── 2. Dealer Rotations API (P0-43, P0-44, P1-24) ───────────────────────────

describe('pages/api/dealers/rotations.js', () => {
  it('P0-43: GET selects table_id and commander_tables and enriches missing table metadata', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    let selectClause = '';

    mockState.fromImpl = (table) => {
      if (table === 'commander_dealer_rotations') {
        return makeV2Builder((calls) => {
          selectClause = calls.find(c => c[0] === 'select')?.[1] || '';
          return {
            data: [{ id: 'rot-1', dealer_id: 'd-1', dealer_name: 'Alice', table_id: null, table_number: 3, started_at: new Date().toISOString(), ended_at: null }],
            error: null,
          };
        });
      }
      if (table === 'commander_tables') {
        return makeV2Builder({
          data: [{ id: 'tbl-3', table_number: 3, game_type: 'plo', stakes: '$2/$5', status: 'in_use' }],
          error: null,
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({ method: 'GET', query: { venue_id: '42' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(selectClause).toContain('table_id');
    expect(selectClause).toContain('commander_tables');
    expect(res.body.data.rotations[0].table_id).toBe('tbl-3');
    expect(res.body.data.rotations[0].commander_tables.table_number).toBe(3);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('GET attaches the dealer from its own read, because dealer_id has no foreign key to embed through', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    const rows = [
      { id: 'rot-1', dealer_id: 'd-1', dealer_name: 'Alice', table_id: 'tbl-3', table_number: 3, started_at: new Date().toISOString(), ended_at: null, commander_tables: { id: 'tbl-3', table_number: 3 } },
      { id: 'rot-2', dealer_id: 'd-gone', dealer_name: 'Former Dealer', table_id: 'tbl-4', table_number: 4, started_at: new Date().toISOString(), ended_at: null, commander_tables: { id: 'tbl-4', table_number: 4 } },
    ];
    let dealersFail = false;
    let rotationReads = 0;
    let dealerCalls = [];
    mockState.fromImpl = (table) => {
      if (table === 'commander_dealer_rotations') {
        return makeV2Builder((calls) => {
          rotationReads += 1;
          // What production answers when a query embeds the dealer.
          if (/commander_dealers|dealer_id\s*\(/.test(String(calls.find((c) => c[0] === 'select')?.[1]))) {
            return { data: null, error: { code: 'PGRST200', message: "Could not find a relationship between 'commander_dealer_rotations' and 'dealer_id'" } };
          }
          return { data: rows, error: null };
        });
      }
      if (table === 'commander_dealers') {
        return makeV2Builder((calls) => {
          if (calls.some((c) => c[0] === 'select' && String(c[1]).includes('certified_games'))) dealerCalls = calls;
          return dealersFail
            ? { data: null, error: { message: 'read failed' } }
            : { data: [{ id: 'd-1', name: 'Alice', employee_id: 'E-1', certified_games: ['nlh', 'plo'], current_status: 'dealing' }], error: null };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const first = mockReqRes({ method: 'GET', query: { venue_id: '42' } });
    await handler(first.req, first.res);
    expect(first.res.statusCode).toBe(200);
    expect(rotationReads).toBe(1);
    expect(dealerCalls).toContainEqual(['eq', 'venue_id', '42']);
    const [alice, former] = first.res.body.data.rotations;
    expect(alice.commander_dealers).toMatchObject({ id: 'd-1', certified_games: ['nlh', 'plo'], current_status: 'dealing' });
    expect(former.commander_dealers).toBeUndefined();
    expect(former.dealer_name).toBe('Former Dealer');

    dealersFail = true;
    const second = mockReqRes({ method: 'GET', query: { venue_id: '42' } });
    await handler(second.req, second.res);
    expect(second.res.statusCode).toBe(200);
    expect(second.res.body.data.rotations.map((r) => r.dealer_name)).toEqual(['Alice', 'Former Dealer']);
  });

  it('P0-44: sends a single atomic assignment that includes the destination and dealer', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    const assignment = { id: 'rot-new', table_number: 7 };
    mockState.rpc = vi.fn(async () => ({ data: { assignment, message: 'Alice Pushed To Table 7' }, error: null }));
    mockState.fromImpl = () => { throw new Error('A direct rotation write would bypass atomic rollback'); };
    const { req, res } = mockReqRes({ method: 'POST', body: {
      venue_id: 42, dealer_id: 'd-1', table_id: 'tbl-uuid-7', action: 'push', expected_rotation: 'old', expected_status: 'dealing',
    } });
    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.assignment).toEqual(assignment);
    expect(mockState.rpc).toHaveBeenCalledWith('commander_floor_dealer', expect.objectContaining({
      p_venue: 42, p_change: { action: 'push', dealer_id: 'd-1', table_id: 'tbl-uuid-7', expected_rotation: 'old', expected_status: 'dealing' },
    }));
    expect(tableSync).toHaveBeenCalledOnce();
    expect(tableSync).toHaveBeenCalledWith({
      venueId: 42, tableNumber: null, reason: 'dealer_rotation_push', event_type: 'dealer_rotation',
    });
    expect(tvSync).toHaveBeenCalledOnce();
    expect(tvSync).toHaveBeenCalledWith({ venueId: 42, reason: 'dealer_rotation_push' });
  });

  it('returns a conflict when a pushed-off dealer changed after preview', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    mockState.rpc = vi.fn(async () => ({ error: { code: 'P0409', message: 'The dealer assignment changed.' } }));
    const { req, res } = mockReqRes({ method: 'POST', body: { venue_id: 42, dealer_id: 'd-1', action: 'push' } });
    await handler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.success).toBe(false);
    expect(tableSync).not.toHaveBeenCalled();
    expect(tvSync).not.toHaveBeenCalled();
  });

  it('P1-24: POST action:"push_string" shifts active dealers forward, sends last dealer to Break, brings longest-resting dealer onto T1', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    let insertedRows = [];
    const breakUpdates = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_tables') {
        return makeV2Builder({
          data: [
            { id: 't1', table_number: 1, status: 'in_use' },
            { id: 't2', table_number: 2, status: 'in_use' },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealers') {
        return makeV2Builder((calls) => {
          const upd = calls.find(c => c[0] === 'update');
          if (upd) {
            if (upd[1]?.current_status === 'on_break') {
              const idEq = calls.find(c => c[0] === 'eq' && c[1] === 'id');
              breakUpdates.push(idEq?.[2]);
            }
            return { data: [], error: null };
          }
          return {
            data: [
              { id: 'd1', name: 'Alice', current_status: 'dealing', is_active: true },
              { id: 'd2', name: 'Bob', current_status: 'dealing', is_active: true },
              { id: 'd3', name: 'Charlie', current_status: 'available', is_active: true },
              { id: 'd4', name: 'Dana', current_status: 'available', is_active: true },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_dealer_rotations') {
        return makeV2Builder((calls) => {
          const ins = calls.find(c => c[0] === 'insert');
          if (ins) {
            insertedRows = ins[1];
            return { data: insertedRows, error: null };
          }
          if (calls.some(c => c[0] === 'update')) {
            return { data: [], error: null };
          }
          // Distinguish active rotations (.is('ended_at', null)) vs recent ended rotations (.not('ended_at', 'is', null))
          if (calls.some(c => c[0] === 'is' && c[1] === 'ended_at')) {
            return {
              data: [
                { id: 'r1', dealer_id: 'd1', dealer_name: 'Alice', table_id: 't1', table_number: 1, started_at: '2026-12-01T18:00:00Z' },
                { id: 'r2', dealer_id: 'd2', dealer_name: 'Bob', table_id: 't2', table_number: 2, started_at: '2026-12-01T18:00:00Z' },
              ],
              error: null,
            };
          }
          // Charlie ended earlier (16:00) than Dana (17:30) => Charlie is longest-resting!
          return {
            data: [
              { dealer_id: 'd4', ended_at: '2026-12-01T17:30:00Z' },
              { dealer_id: 'd3', ended_at: '2026-12-01T16:00:00Z' },
            ],
            error: null,
          };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    mockState.rpc = vi.fn(async () => ({ data: { moves: [], to_break: { id: 'd2', name: 'Bob' },
      incoming_dealer: { id: 'd3', name: 'Charlie' } } }));
    const { req, res } = mockReqRes({
      method: 'POST',
      body: { venue_id: 42, action: 'push_string', table_ids: ['t1', 't2'] },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    // Charlie (longest resting) -> T1, Alice (T1) -> T2, Bob (T2) -> Break
    expect(mockState.rpc).toHaveBeenCalledWith('commander_floor_push', expect.objectContaining({
      p_venue: 42, p_plan: expect.objectContaining({
        incoming_id: 'd3', slots: [
          { table_id: 't1', rotation_id: 'r1', dealer_id: 'd1' },
          { table_id: 't2', rotation_id: 'r2', dealer_id: 'd2' },
        ],
      }),
    }));
    expect(res.body.data.to_break).toEqual({ id: 'd2', name: 'Bob' });
    expect(res.body.data.incoming_dealer).toEqual({ id: 'd3', name: 'Charlie' });
    expect(tableSync).toHaveBeenCalledOnce();
    expect(tableSync).toHaveBeenCalledWith({
      venueId: 42, tableNumber: null, reason: 'dealer_push_string', event_type: 'dealer_push_string',
    });
    expect(tvSync).toHaveBeenCalledOnce();
    expect(tvSync).toHaveBeenCalledWith({ venueId: 42, reason: 'dealer_push_string' });
  });
});

// ── 3. Single Dealer API (P0-48: Cross-Venue IDOR & Mass Assignment) ────────

describe('pages/api/dealers/[id].js', () => {
  it('P0-48: blocks cross-venue GET, PATCH, and DELETE with 403 WRONG_VENUE', async () => {
    const { default: handler } = await import('../../pages/api/dealers/[id].js');

    mockState.fromImpl = () => makeV2Builder({
      data: { id: 'dealer-other', venue_id: 99, name: 'Other Venue Dealer' },
      error: null,
    });

    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const { req, res } = mockReqRes({
        method,
        query: { id: 'dealer-other' },
        body: method === 'PATCH' ? { name: 'Hacked' } : {},
      });
      await handler(req, res);
      expect(res.statusCode).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('WRONG_VENUE');
    }
  });

  it('P0-48: enforces explicit PATCH field allowlist (strips disallowed fields, rejects empty allowlist)', async () => {
    const { default: handler } = await import('../../pages/api/dealers/[id].js');
    let capturedPatch = null;

    mockState.fromImpl = () => makeV2Builder((calls) => {
      const upd = calls.find(c => c[0] === 'update');
      if (upd) {
        capturedPatch = upd[1];
        return { data: { id: 'dealer-42', venue_id: 42, ...capturedPatch }, error: null };
      }
      return { data: { id: 'dealer-42', venue_id: 42, name: 'Alice' }, error: null };
    });

    // Only disallowed fields => 400
    const bad = mockReqRes({
      method: 'PATCH',
      query: { id: 'dealer-42' },
      body: { venue_id: 99, role: 'owner', is_admin: true },
    });
    await handler(bad.req, bad.res);
    expect(bad.res.statusCode).toBe(400);
    expect(auditLog).not.toHaveBeenCalled();

    // Mixed allowed + disallowed fields => only allowlisted fields written
    const good = mockReqRes({
      method: 'PATCH',
      query: { id: 'dealer-42' },
      body: { name: 'Alice Updated', skill_level: 5, venue_id: 99, role: 'owner', created_at: '1999-01-01' },
    });
    await handler(good.req, good.res);
    expect(good.res.statusCode).toBe(200);
    expect(capturedPatch).toEqual({ name: 'Alice Updated', skill_level: 5 });
    expect(capturedPatch.venue_id).toBeUndefined();
    expect(capturedPatch.role).toBeUndefined();
    expect(capturedPatch.created_at).toBeUndefined();
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 42, staffId: mockState.staff.id, action: 'update', actionCategory: 'dealer',
      targetType: 'commander_dealers', targetId: 'dealer-42', targetName: 'Alice Updated',
      changes: { name: 'Alice Updated', skill_level: 5 },
    }));
  });
});

// ── 4. Floor Call & Schedule APIs (Venue Scope & Cache-Control) ─────────────

describe('pages/api/floor-call.js & pages/api/dealers/schedule.js', () => {
  it('floor-call.js blocks cross-venue cancel with 403', async () => {
    const { default: handler } = await import('../../pages/api/floor-call.js');
    mockState.fromImpl = () => makeV2Builder({ data: { id: 'fc-99', venue_id: 99 }, error: null });

    const { req, res } = mockReqRes({
      method: 'POST',
      body: { action: 'cancel', call_id: 'fc-99' },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('dealers/schedule.js sets private, no-store (never public CDN cache) and supports x-staff-session', async () => {
    const { default: handler } = await import('../../pages/api/dealers/schedule.js');
    mockState.fromImpl = () => makeV2Builder({ data: [], error: null });

    const { req, res } = mockReqRes({
      method: 'GET',
      query: { venue_id: '42' },
      headers: { 'x-staff-session': JSON.stringify({ venue_id: 42 }) },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});

// ── 5. Page Source Regression Contracts (P0-43, P0-46, P0-47, P0-31) ────────

describe('Wave 1D UI Page Regression Contracts', () => {
  it('pages/commander/dealers.js fixes RotateModal table filter (P0-46) and includes ended rotations (P0-47)', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/dealers.js'), 'utf8');
    expect(src).not.toContain('t.current_game');
    expect(src).toContain('include_ended=1');
    expect(src).toContain('Push Due');
    expect(src).toContain('Certification Warning');
    expect(src).toContain('/commander/dealer-rotation');
  });

  it('pages/commander/dealer-rotation.js matches table_id & table_number (P0-43) and implements Push String', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/dealer-rotation.js'), 'utf8');
    expect(src).toContain('assignedTableIds');
    expect(src).toContain('assignedTableNumbers');
    // Push String advances through PushStringPanel's own handler (server slot
    // order, one operation key); the page no longer posts its own push_string.
    expect(src).not.toContain("'push_string'");
    expect(src).toMatch(/advanceRef=\{pushAdvanceRef\}/);
    expect(src).toContain('Push String');
    expect(src).toContain('Push Due');
    expect(src).toContain('isDealerCertifiedForGame');
  });

  it('pages/commander/floor-calls.js wraps useCommanderSync safely and renders Clear Floor Call & Release', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/floor-calls.js'), 'utf8');
    expect(src).toContain('useCommanderSync(venueId, () => fetchCalls()');
    expect(src).toContain('signal instanceof AbortSignal');
    expect(src).toContain('Clear Floor Call');
    expect(src).not.toContain('Filter Calls');
    expect(src).toContain('Release');
    expect(src).toContain('Cancel');
  });
});
