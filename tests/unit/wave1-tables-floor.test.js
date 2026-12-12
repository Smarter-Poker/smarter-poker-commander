/**
 * Wave 1B Regression Tests: Tables, Single Table & Spatial Floor Map
 * Pins every P0 bug fix and P1 Table Captain 1:1+ upgrade across:
 *   - pages/api/tables/[id].js
 *   - pages/api/tables/index.js
 *   - pages/api/tables/provision-tables.js
 *   - pages/api/tables/venue/[venueId].js
 *   - pages/commander/tables.js
 *   - pages/commander/table/[id].js
 *   - pages/commander/floor.js
 *   - src/components/commander/tables/SeatActionDrawer.jsx
 *   - src/components/commander/tables/FloorTableActionSheet.jsx
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─── Mock helpers for API handler tests ───
let mockAuthStaff = { id: 'staff-1', venue_id: 101, role: 'manager' };
let mockTableRow = { id: 'tbl-1', venue_id: 202, table_number: 4, status: 'available', current_game_id: null };
let mockUpdateCalls = [];
let mockMissingLayoutX = null;
let mockInsertCalls = [];

function makeChain(resolvedValue) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn((col, val) => {
      chain._eqs.push([col, val]);
      return chain;
    }),
    is: vi.fn((col, val) => { chain._eqs.push([col, val]); return chain; }),
    in: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => resolvedValue),
    update: vi.fn((payload) => {
      mockUpdateCalls.push({ payload, eqs: chain._eqs });
      return chain;
    }),
    insert: vi.fn((payload) => {
      mockInsertCalls.push(payload);
      return chain;
    }),
    delete: vi.fn(() => chain),
    then: (resolve, reject) => Promise.resolve(resolvedValue).then(resolve, reject),
    _eqs: [],
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => {
      if (tableName === 'commander_tables') {
        const c = makeChain({ data: mockTableRow, error: null });
        c.select = vi.fn(() => c);
        c.insert = vi.fn((payload) => {
          mockInsertCalls.push(payload);
          const inserted = Array.isArray(payload) ? payload.map((r, i) => ({ id: `new-${i}`, ...r })) : { id: 'new-1', ...payload };
          return makeChain({ data: inserted, error: null });
        });
        c.update = vi.fn((payload) => {
          const uChain = makeChain({ data: payload.position_x === mockMissingLayoutX ? null : { ...mockTableRow, ...payload }, error: null });
          mockUpdateCalls.push({ payload, eqs: uChain._eqs });
          return uChain;
        });
        return c;
      }
      if (tableName === 'commander_table_seats') {
        return makeChain({ data: [], error: null });
      }
      if (tableName === 'commander_table_sessions') {
        return makeChain({ data: [{ table_number: 4 }, { table_number: 4 }], error: null });
      }
      return makeChain({ data: null, error: null });
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  verifyStaffSession: vi.fn(async () => ({ staff: mockAuthStaff })),
  guardStaff: vi.fn(async () => mockAuthStaff),
  guardWriteStaff: vi.fn(async () => mockAuthStaff),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  AuditActions: {
    TABLE_CREATE: 'table_create',
    TABLE_UPDATE: 'table_update',
    TABLE_DELETE: 'table_delete',
  },
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('next/router', () => ({
  useRouter: () => ({ push: vi.fn(), query: {}, isReady: true }),
}));

vi.mock('lucide-react', () => new Proxy({}, {
  get: (_target, prop) => (prop === 'then' || prop === '__esModule' ? undefined : () => null),
}));

vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: vi.fn(),
  commanderFetchJSON: vi.fn(),
}));

vi.mock('../../src/lib/commander/useCommanderSync', () => ({
  useCommanderSync: vi.fn(),
  broadcastChange: vi.fn(),
}));

function makeRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

describe('Wave 1B API Multi-Tenant Isolation & Batch Contracts', () => {
  beforeEach(() => {
    mockAuthStaff = { id: 'staff-1', venue_id: 101, role: 'manager' };
    mockTableRow = { id: 'tbl-1', venue_id: 202, table_number: 4, status: 'available', current_game_id: null };
    mockUpdateCalls = [];
    mockInsertCalls = [];
  });

  it('pages/api/tables/[id].js rejects cross-venue GET, PATCH, and DELETE with 403 and sets private Cache-Control', async () => {
    const { default: handler } = await import('../../pages/api/tables/[id].js');

    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const req = {
        method,
        query: { id: 'tbl-1' },
        body: method === 'PATCH' ? { table_name: 'Hacked' } : {},
      };
      const res = makeRes();
      await handler(req, res);
      expect(res.statusCode).toBe(403);
      expect(res.body?.success).toBe(false);
      expect(res.body?.error?.code).toBe('FORBIDDEN');
      expect(res.headers['cache-control']).toBe('private, no-store');
    }
  });

  it('pages/api/tables/[id].js allows same-venue GET and returns wrapped { table } with seats array', async () => {
    mockTableRow = { id: 'tbl-1', venue_id: 101, table_number: 4, status: 'in_use', current_game_id: 'g-1' };
    const { default: handler } = await import('../../pages/api/tables/[id].js');

    const req = { method: 'GET', query: { id: 'tbl-1' }, body: {} };
    const res = makeRes();
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.table?.table_number).toBe(4);
    expect(Array.isArray(res.body?.data?.table?.seats)).toBe(true);
  });

  it('pages/api/tables/index.js PATCH batch layout enforces venue scoping and updates dirty tables in one request', async () => {
    const { default: handler } = await import('../../pages/api/tables/index.js');

    // Cross-venue blocked with 403
    const badRes = makeRes();
    await handler({
      method: 'PATCH',
      query: {},
      body: { venue_id: 999, updates: [{ id: 'tbl-1', position_x: 100, position_y: 200, rotation: 90 }] },
    }, badRes);
    expect(badRes.statusCode).toBe(403);
    expect(badRes.headers['cache-control']).toBe('private, no-store');

    // Same-venue succeeds and scopes each update to venue_id
    const okRes = makeRes();
    await handler({
      method: 'PATCH',
      query: {},
      body: {
        venue_id: 101,
        updates: [
          { id: 'tbl-1', position_x: 120.4, position_y: 240.6, rotation: 90 },
          { id: 'tbl-2', position_x: 320, position_y: 240, rotation: 0 },
        ],
      },
    }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body?.success).toBe(true);
    expect(okRes.body?.data?.updated).toBe(2);
    expect(mockUpdateCalls.length).toBe(2);
    expect(mockUpdateCalls[0].payload).toEqual({ position_x: 120, position_y: 241, rotation: 90 });
    expect(mockUpdateCalls[0].eqs).toContainEqual(['venue_id', 101]);
  });

  it.each([
    { id: 'tbl-2', position_x: null },
    { id: 'tbl-2', position_y: '' },
    { id: 'tbl-2', rotation: false },
    { id: 'tbl-2', position_x: 2147483648 },
    { id: 'tbl-2' },
    { id: 'tbl-1', position_x: 75 },
    { position_x: 12 },
  ])('rejects malformed or repeated layout entries before writing any table (%j)', async invalid => {
    const { default: handler } = await import('../../pages/api/tables/index.js');
    const res = makeRes();
    await handler({ method: 'PATCH', query: {}, body: { venue_id: 101, updates: [
      { id: 'tbl-1', position_x: 30, position_y: 50 }, invalid,
    ] } }, res);
    expect(res.statusCode).toBe(400);
    expect(mockUpdateCalls).toHaveLength(0);
  });

  it('conditions the layout write on its original nullable snapshot and returns a conflict if it changed', async () => {
    const { default: handler } = await import('../../pages/api/tables/index.js');
    const res = makeRes();
    mockMissingLayoutX = 400;
    try {
      await handler({ method: 'PATCH', query: {}, body: { venue_id: 101, updates: [
        { id: 'tbl-1', position_x: 400, expected: { position_x: null, position_y: 240, rotation: 0 } },
      ] } }, res);
    } finally {
      mockMissingLayoutX = null;
    }
    expect(mockUpdateCalls[0].eqs).toEqual([
      ['id', 'tbl-1'], ['venue_id', 101], ['position_x', null], ['position_y', 240], ['rotation', 0],
    ]);
    expect(res.statusCode).toBe(409);
    expect(res.body.data).toEqual({ updated: 0, failed: 1, failedIds: ['tbl-1'], conflictIds: ['tbl-1'] });
  });

  it('reports the exact unsaved floor table when an update matches no room row', async () => {
    const { default: handler } = await import('../../pages/api/tables/index.js');
    const res = makeRes();
    mockMissingLayoutX = 400;
    try {
      await handler({ method: 'PATCH', query: {}, body: { venue_id: 101, updates: [
        { id: 'tbl-1', position_x: 120 }, { id: 'removed', position_x: 400 },
      ] } }, res);
      expect(res.body.data).toEqual({ updated: 1, failed: 1, failedIds: ['removed'] });
    } finally {
      mockMissingLayoutX = null;
    }
  });

  it('pages/api/tables/provision-tables.js blocks cross-venue provisioning with 403', async () => {
    const { default: handler } = await import('../../pages/api/tables/provision-tables.js');
    const res = makeRes();
    await handler({ method: 'POST', query: {}, body: { venue_id: 202, count: 5 } }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body?.success).toBe(false);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('pages/api/tables/venue/[venueId].js sets private no-store cache header and enforces venue scoping', async () => {
    const { default: handler } = await import('../../pages/api/tables/venue/[venueId].js');
    const res = makeRes();
    await handler({ method: 'GET', query: { venueId: '202' }, body: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});

describe('Wave 1B Helper Functions (SeatActionDrawer)', () => {
  it('extractApiError safely handles string, nested object, message, and null responses', async () => {
    const { extractApiError, normalizeStakes } = await import('../../src/components/commander/tables/SeatActionDrawer.jsx');
    expect(extractApiError({ error: 'Seat Taken' })).toBe('Seat Taken');
    expect(extractApiError({ error: { code: 'SEAT_TAKEN', message: 'Seat 4 Is Already Occupied' } })).toBe('Seat 4 Is Already Occupied');
    expect(extractApiError({ message: 'Fallback Message' })).toBe('Fallback Message');
    expect(extractApiError({}, 'Default Error')).toBe('Default Error');
    expect(extractApiError(null, 'Default Error')).toBe('Default Error');

    expect(normalizeStakes('$1/$3')).toBe('1/3');
    expect(normalizeStakes(' 1 / 3 ')).toBe('1/3');
    expect(normalizeStakes('$2/$5')).toBe('2/5');
  });
});

describe('Wave 1B Page P0 Fixes & Table Captain 1:1+ Upgrades', () => {
  it('pages/commander/table/[id].js unwraps data.table, guards AbortSignal, uses session_id, and wires direct seating', () => {
    const src = read('pages/commander/table/[id].js');
    // P0-32: Unwrap tableRes.data.table
    expect(src).toMatch(/tableRes\?\.data\?\.table/);
    // P0-33: No accidental 1-tap removePlayer(session.id) — uses lazy SeatActionDrawer + ConfirmDialog
    expect(src).not.toMatch(/removePlayer\(session\.id\)/);
    expect(src).toMatch(/dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/tables\/SeatActionDrawer'\)/);
    // P0-34: AbortSignal guard + wrapped Refresh + wrapped useCommanderSync + router.isReady dep
    expect(src).toMatch(/signal instanceof AbortSignal/);
    expect(src).toMatch(/useCommanderSync\(venueId,\s*\(\) => fetchData\(\)/);
    expect(src).toMatch(/onClick=\{\(\) => fetchData\(\)\}/);
    expect(src).toMatch(/\[router\.isReady,\s*id,\s*venueId,\s*fetchData\]/);
    // P0-35: No dead handoff ?seat=...&player=... to dealer page
    expect(src).not.toMatch(/dealer\/\$\{tableNum\}\?seat=/);
    // Club Arena table skin + CommanderLayout
    expect(src).toMatch(/<CommanderLayout/);
    expect(src).toMatch(/<ClubArenaTableFelt\s*\/>/);
  });

  it('pages/commander/tables.js uses sessions-batch, coalesces floor updates, fixes timers, and lazy-loads SeatActionDrawer', () => {
    const src = read('pages/commander/tables.js');
    // P0-10: One scoped refresh queue for polling and realtime.
    expect(src).toMatch(/createFloorRefresh\(readTables\)/);
    expect(src).toMatch(/useCommanderSync\(venueId,\s*fetchTables/);
    // P0-11: No nonexistent venue_type === 'texas' or elapsed_seconds
    expect(src).not.toContain("venue_type === 'texas'");
    expect(src).not.toContain('elapsed_seconds');
    expect(src).toContain('time_remaining');
    // P0-12: Active table panel no longer renders invalid Set Available button
    expect(src).not.toMatch(/\['available',\s*'reserved'\]\.filter\(s => s !== table\.status\)/);
    // P0-13: Bulk add submits batch array in one request and computes next table number from max
    // (the write itself moved to src/lib/commander/tableActions.js on 2026-12-11, loaded on tap)
    expect(read('src/lib/commander/tableActions.js')).toMatch(/tables:\s*payload/);
    expect(src).toMatch(/Math\.max\(0,\s*\.\.\.tables\.map/);
    // P0-14: Single sessions-batch call instead of N+1 dealer/sessions loop
    expect(src).toContain('/api/commander/dealer/sessions-batch?tables=');
    expect(src).not.toContain('/api/commander/dealer/sessions?table=');
    // P1-5 & First-Load JS Budget: dynamic import of SeatActionDrawer
    expect(src).toMatch(/dynamic\(\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/tables\/SeatActionDrawer'\)/);
    // P1-6: Dynamic game types
    expect(src).toContain("pathname: '/commander/open-game'");
    expect(read('pages/commander/open-game.js')).toContain('/api/commander/game-types');
    // P1-7: Active floor calls badge
    expect(src).toContain('/api/commander/floor-calls');
  });

  it('pages/commander/floor.js merges seated_count, batch-saves layout, and renders P1 floor overlays', () => {
    const src = read('pages/commander/floor.js');
    // P0-20: Merges seated_count
    expect(src).toMatch(/t\.seated_count/);
    expect(src).toMatch(/Math\.max\(game\.current_players \|\| 0,\s*baseSeated\)/);
    // P0-21: Save only changed tables with their original layout snapshot.
    expect(src).toMatch(/Array\.from\(dirtyTables\.current\)/);
    expect(src).toMatch(/commanderFetch\('\/api\/commander\/tables',\s*\{\s*method:\s*'PATCH'/);
    expect(src).toMatch(/createFloorRefresh\(readMap\)/);
    expect(src).toMatch(/useCommanderSync\(venueId,\s*fetchAll/);
    // P0-22 & P1-10..12: Action sheet, seat dots, dealer badge, pulsing floor calls, snap-to-grid
    expect(src).toMatch(/FloorTableActionSheet/);
    expect(src).toContain('Snap-To-Grid');
    expect(src).toContain('floor-call-pulse');
    expect(src).toContain('/api/commander/dealer/sessions-batch');
    expect(src).toContain('/api/commander/floor-calls');
    expect(src).toContain('/api/commander/dealers/rotations');
    // #SMARTERDESIGN: No legacy charcoal #0D0E10 or #2A2B2D
    expect(src).not.toContain('#0D0E10');
    expect(src).not.toContain('#2A2B2D');
  });

  it('SeatActionDrawer wires session_id || id to end-session API and supports all Table Captain actions', () => {
    const src = read('src/components/commander/tables/SeatActionDrawer.jsx');
    expect(src).toContain('session?.session_id || session?.id');
    expect(src).toContain('/api/commander/dealer/sessions/${sessionId}/end');
    expect(src).toContain('/api/commander/waitlist/seat');
    expect(src).toContain('/api/commander/dealer/session-action');
    expect(src).toContain('meal_break');
    expect(src).toContain('missed_blinds');
    expect(src).toContain('held_seats');
  });
});
