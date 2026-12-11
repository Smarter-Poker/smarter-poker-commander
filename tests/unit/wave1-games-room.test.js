/**
 * Wave 1C Regression Tests:
 * Table Assignments, Open Cash Game, Game Types & Poker Room Functions
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─────────────────────────────────────────────────────────────────────────────
// Shared mock helpers for API handler tests
// ─────────────────────────────────────────────────────────────────────────────
const mockState = {
  staff: { id: 'staff-1', venue_id: 'venue-1', role: 'manager', display_name: 'Alex Manager' },
  guardStaffResult: null,
  guardManagerResult: null,
  guardWriteStaffResult: null,
  verifyStaffSessionResult: null,
  tables: {},
  queries: [],
  failOn: {},
};

function createChain(tableName) {
  const ops = { table: tableName, action: 'select', filters: [], payload: null };
  const chain = {
    select: (...args) => { ops.select = args; return chain; },
    insert: (payload) => { ops.action = 'insert'; ops.payload = payload; return chain; },
    update: (payload) => { ops.action = 'update'; ops.payload = payload; return chain; },
    delete: () => { ops.action = 'delete'; return chain; },
    is: (col, val) => { ops.filters.push(['is', col, val]); return chain; },
    eq: (col, val) => { ops.filters.push(['eq', col, val]); return chain; },
    neq: (col, val) => { ops.filters.push(['neq', col, val]); return chain; },
    ilike: (col, val) => { ops.filters.push(['ilike', col, val]); return chain; },
    in: (col, val) => { ops.filters.push(['in', col, val]); return chain; },
    or: (val) => { ops.filters.push(['or', val]); return chain; },
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => {
      mockState.queries.push(ops);
      const failKey = `${tableName}:${ops.action}`;
      if (mockState.failOn[failKey]) {
        return { data: null, error: { message: mockState.failOn[failKey] } };
      }
      const resolver = mockState.tables[failKey] || mockState.tables[tableName];
      const data = typeof resolver === 'function' ? resolver(ops) : (resolver ?? null);
      return { data, error: null };
    },
    then: (resolve, reject) => {
      mockState.queries.push(ops);
      const failKey = `${tableName}:${ops.action}`;
      if (mockState.failOn[failKey]) {
        return Promise.resolve({ data: null, error: { message: mockState.failOn[failKey] } }).then(resolve, reject);
      }
      const resolver = mockState.tables[failKey] || mockState.tables[tableName];
      const data = typeof resolver === 'function' ? resolver(ops) : (resolver ?? []);
      return Promise.resolve({ data, error: null }).then(resolve, reject);
    },
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => createChain(tableName),
    rpc: async (name, args) => {
      mockState.queries.push({ rpc: name, args });
      if (name === 'commander_floor_allocate') return { data: { updated: [mockState.tables['commander_tables:update']] } };
      if (mockState.failOn.rpc) return { error: mockState.failOn.rpc };
      if (name === 'commander_clear_owned_cash_table') return { data: mockState.tables.cashCleanup ?? true };
      return { data: { game: mockState.tables['commander_games:insert'] } };
    },
    auth: { getUser: async () => ({ data: { user: null } }) },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (req, res) => {
    const val = mockState.guardStaffResult !== undefined ? mockState.guardStaffResult : mockState.staff;
    if (!val) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return val;
  },
  guardManager: async (req, res) => {
    const val = mockState.guardManagerResult !== undefined ? mockState.guardManagerResult : mockState.staff;
    if (!val) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Manager Authentication Required' } });
      return null;
    }
    return val;
  },
  guardWriteStaff: async (req, res) => {
    const val = mockState.guardWriteStaffResult !== undefined ? mockState.guardWriteStaffResult : mockState.staff;
    if (!val) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return val;
  },
  verifyStaffSession: async () => {
    if (mockState.verifyStaffSessionResult) return mockState.verifyStaffSessionResult;
    return { staff: mockState.staff };
  },
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: () => {},
}));

function makeReq(overrides = {}) {
  return {
    method: 'GET',
    headers: {},
    query: {},
    body: {},
    ...overrides,
  };
}

function makeRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

beforeEach(() => {
  mockState.staff = { id: 'staff-1', venue_id: 'venue-1', role: 'manager', display_name: 'Alex Manager' };
  mockState.guardStaffResult = undefined;
  mockState.guardManagerResult = undefined;
  mockState.guardWriteStaffResult = undefined;
  mockState.verifyStaffSessionResult = null;
  mockState.tables = {};
  mockState.queries = [];
  mockState.failOn = {};
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. /api/game-types (P0-39, P0-40, P0-41, P1-23)
// ─────────────────────────────────────────────────────────────────────────────
describe('pages/api/game-types.js — P0-39 CDN leak & P0-40 PIN lockout', () => {
  it('sets Cache-Control: private, no-store and accepts PIN staff with NO Bearer JWT on GET', async () => {
    const { default: handler } = await import('../../pages/api/game-types.js');
    mockState.tables.commander_game_types = [
      { id: 'gt-1', venue_id: 'venue-1', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$1/$3', is_active: true },
    ];
    const req = makeReq({ method: 'GET', headers: {} }); // No Authorization header (PIN terminal)
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
  });

  it('allows PIN-authenticated manager POST without Authorization Bearer JWT and rejects invalid buy-ins', async () => {
    const { default: handler } = await import('../../pages/api/game-types.js');
    mockState.tables['commander_game_types:insert'] = {
      id: 'gt-2', venue_id: 'venue-1', name: 'Omaha Hi-Lo', short_code: 'PLO8', stakes: '$2/$4',
    };

    // Invalid: max_buyin < min_buyin
    const badReq = makeReq({
      method: 'POST',
      headers: {},
      body: { name: 'Omaha Hi-Lo', short_code: 'PLO8', stakes: '$2/$4', min_buyin: 500, max_buyin: 200 },
    });
    const badRes = makeRes();
    await handler(badReq, badRes);
    expect(badRes.statusCode).toBe(400);

    // Valid PIN manager POST without Bearer token
    const goodReq = makeReq({
      method: 'POST',
      headers: {},
      body: { name: 'Omaha Hi-Lo', short_code: 'plo8', stakes: '$2/$4', min_buyin: 200, max_buyin: 1000, max_players: 9 },
    });
    const goodRes = makeRes();
    await handler(goodReq, goodRes);
    expect(goodRes.statusCode).toBe(201);
    expect(goodRes.getHeader('cache-control')).toBe('private, no-store');
    expect(goodRes.body.data.short_code).toBe('PLO8');
  });

  it('supports batch reorder via PUT and hard vs soft delete via DELETE', async () => {
    const { default: handler } = await import('../../pages/api/game-types.js');
    mockState.tables['commander_game_types:update'] = { id: 'gt-1', is_active: false };
    mockState.tables['commander_game_types:delete'] = { id: 'gt-1' };

    const reorderReq = makeReq({
      method: 'PUT',
      body: { action: 'reorder', order: [{ id: 'gt-2', sort_order: 0 }, { id: 'gt-1', sort_order: 1 }] },
    });
    const reorderRes = makeRes();
    await handler(reorderReq, reorderRes);
    expect(reorderRes.statusCode).toBe(200);
    expect(reorderRes.body.data.reordered).toBe(2);

    const softDelRes = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'gt-1' } }), softDelRes);
    expect(softDelRes.statusCode).toBe(200);
    expect(softDelRes.body.archived).toBe(true);

    const hardDelRes = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'gt-1', hard: 'true' } }), hardDelRes);
    expect(hardDelRes.statusCode).toBe(200);
    expect(hardDelRes.body.deleted).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. /api/games/index.js (P0-23, P0-42 — Omaha Hi-Lo & Rollback)
// ─────────────────────────────────────────────────────────────────────────────
describe('pages/api/games/index.js — P0-23 Omaha Hi-Lo & Rollback safety', () => {
  it('accepts Omaha Hi-Lo variants (plo8, omaha8, o8, omaha_hi_lo, omaha) and standard variants', async () => {
    const { default: handler, VALID_GAME_TYPES } = await import('../../pages/api/games/index.js');
    for (const variant of ['plo8', 'omaha8', 'o8', 'omaha_hi_lo', 'omaha', 'nlh', 'plo', 'plo5', 'lhe', 'bigo', 'stud', 'mixed', 'sd']) {
      expect(VALID_GAME_TYPES).toContain(variant);
    }

    mockState.tables.poker_venues = { id: 'venue-1', commander_enabled: true };
    mockState.tables.commander_tables = { id: 'tbl-1', venue_id: 'venue-1', status: 'available', mode: 'inactive' };
    mockState.tables['commander_games:insert'] = { id: 'game-99', venue_id: 'venue-1', game_type: 'plo8', stakes: '$2/$4' };
    mockState.tables['commander_tables:update'] = { id: 'tbl-1', status: 'in_use', current_game_id: 'game-99' };
    mockState.tables['commander_seats:insert'] = [];

    const req = makeReq({
      method: 'POST',
      body: { venue_id: 'venue-1', table_id: 'tbl-1', game_type: 'PLO8', stakes: '$2/$4', max_players: 9 },
    });
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.game.game_type).toBe('plo8');
  });

  it('rolls back table status to available if seat initialization fails (zero orphaned tables)', async () => {
    const { default: handler } = await import('../../pages/api/games/index.js');
    mockState.tables.poker_venues = { id: 'venue-1', commander_enabled: true };
    mockState.tables.commander_tables = { id: 'tbl-2', venue_id: 'venue-1', status: 'available', mode: 'inactive', table_purpose: null };
    mockState.tables['commander_games:insert'] = { id: 'game-bad', venue_id: 'venue-1', game_type: 'nlh', stakes: '$1/$3' };
    mockState.tables['commander_tables:update'] = { id: 'tbl-2', status: 'in_use' };
    mockState.failOn.rpc = { code: '23514', message: 'seats insert failed' };

    const req = makeReq({
      method: 'POST',
      body: { venue_id: 'venue-1', table_id: 'tbl-2', game_type: 'nlh', stakes: '$1/$3', max_players: 9 },
    });
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(mockState.queries.filter(q => q.rpc === 'commander_floor_open')).toHaveLength(1);
    expect(mockState.queries.filter(q => q.action === 'update' || q.action === 'insert')).toHaveLength(0);
  });

  it('rejects cross-venue POST with 403 and tournament-assigned table with 409', async () => {
    const { default: handler } = await import('../../pages/api/games/index.js');

    const crossRes = makeRes();
    await handler(makeReq({
      method: 'POST',
      body: { venue_id: 'venue-OTHER', game_type: 'nlh', stakes: '$1/$3' },
    }), crossRes);
    expect(crossRes.statusCode).toBe(403);

    mockState.tables.poker_venues = { id: 'venue-1', commander_enabled: true };
    mockState.tables.commander_tables = { id: 'tbl-t', venue_id: 'venue-1', status: 'available', mode: 'tournament', tournament_id: 'tourn-1' };
    mockState.failOn.rpc = { code: 'P0409', message: 'This table is assigned to a tournament.', details: 'TABLE_TOURNAMENT_CONFLICT' };
    const tournRes = makeRes();
    await handler(makeReq({
      method: 'POST',
      body: { venue_id: 'venue-1', table_id: 'tbl-t', game_type: 'nlh', stakes: '$1/$3' },
    }), tournRes);
    expect(tournRes.statusCode).toBe(409);
    expect(tournRes.body.error.code).toBe('TABLE_TOURNAMENT_CONFLICT');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. /api/table-assignments.js (P0-16, P0-17, P0-18)
// ─────────────────────────────────────────────────────────────────────────────
describe('pages/api/table-assignments.js — P0-16 Cash validation, P0-17 409, P0-18 current_game_id', () => {
  it('rejects PUT cash mode with missing game_type or stakes (never inserts null rows)', async () => {
    const { default: handler } = await import('../../pages/api/table-assignments.js');
    const req = makeReq({ method: 'PUT', body: { table_id: 'tbl-1', mode: 'cash' } });
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(mockState.queries.filter(q => q.table === 'commander_games' && q.action === 'insert')).toHaveLength(0);
  });

  it('opens cash assignments through the same database transaction as the wizard', async () => {
    const { default: handler } = await import('../../pages/api/table-assignments.js');
    mockState.tables.commander_tables = { id: 't-2', venue_id: 'venue-1', mode: 'inactive', max_seats: 8 };
    mockState.tables.commander_games = [];
    mockState.tables['commander_games:insert'] = { id: 'from-rpc' };
    const res = makeRes();
    await handler(makeReq({ method: 'PUT', body: { table_id: 't-2', mode: 'cash', game_type: 'NLH', stakes: '1/2' } }), res);
    expect(res.body.data.current_game_id).toBe('from-rpc');
    expect(mockState.queries).toContainEqual(expect.objectContaining({ rpc: 'commander_floor_open', args: expect.objectContaining({
      p_venue: 'venue-1', p_game: { table_id: 't-2', game_type: 'nlh', stakes: '1/2', max_players: 8 },
    }) }));
    expect(mockState.queries.filter(q => q.action === 'insert' || q.action === 'update')).toHaveLength(0);
  });

  it('preserves an already-running matching cash game instead of closing it', async () => {
    const { default: handler } = await import('../../pages/api/table-assignments.js');
    mockState.tables.commander_tables = { id: 'tbl-1', venue_id: 'venue-1', table_number: 1, max_seats: 9, mode: 'cash' };
    mockState.tables.commander_games = [{ id: 'game-live', game_type: 'nlh', stakes: '$1/$3', status: 'running' }];
    mockState.tables['commander_tables:update'] = { id: 'tbl-1', mode: 'cash', current_game_id: 'game-live' };

    const req = makeReq({
      method: 'PUT',
      body: { table_id: 'tbl-1', mode: 'cash', game_type: 'NLH', stakes: '1/3' },
    });
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mockState.queries.filter(q => q.table === 'commander_games' && q.action === 'update')).toHaveLength(0);
    expect(mockState.queries.filter(q => q.table === 'commander_games' && q.action === 'insert')).toHaveLength(0);
    const tblUpd = mockState.queries.find(q => q.table === 'commander_tables' && q.action === 'update');
    expect(tblUpd.payload.current_game_id).toBe('game-live');
  });

  it('clears current_game_id to null when switching to inactive and returns 409 TABLE_OCCUPIED for occupied tournament tables', async () => {
    const { default: handler } = await import('../../pages/api/table-assignments.js');

    // Switch cash table to inactive -> current_game_id must be explicitly nulled
    mockState.tables.commander_tables = { id: 'tbl-3', venue_id: 'venue-1', table_number: 3, max_seats: 9, mode: 'cash', current_game_id: 'game-3' };
    mockState.tables['commander_tables:update'] = { id: 'tbl-3', mode: 'inactive', current_game_id: null };
    const resInactive = makeRes();
    await handler(makeReq({ method: 'PUT', body: { table_id: 'tbl-3', mode: 'inactive' } }), resInactive);
    expect(resInactive.statusCode).toBe(200);
    expect(resInactive.body.data.current_game_id).toBeNull();
    expect(mockState.queries.find(q => q.rpc === 'commander_floor_allocate').args.p_allocation.mode).toBe('inactive');

    // Tournament table with seated players -> 409 TABLE_OCCUPIED with tournament_id
    mockState.queries = [];
    mockState.tables.commander_tables = { id: 'tbl-4', venue_id: 'venue-1', table_number: 4, tournament_id: 'tourn-99', mode: 'tournament' };
    mockState.tables.commander_tournament_entries = [{ player_name: 'Jane Doe', seat_number: 2 }];
    const resConflict = makeRes();
    await handler(makeReq({ method: 'PUT', body: { table_id: 'tbl-4', mode: 'inactive' } }), resConflict);
    expect(resConflict.statusCode).toBe(409);
    expect(resConflict.body.error.code).toBe('TABLE_OCCUPIED');
    expect(resConflict.body.data.tournament_id).toBe('tourn-99');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. /api/games/[id].js & /api/games/[id]/balance.js (Multi-Tenant + PIN Auth)
// ─────────────────────────────────────────────────────────────────────────────
describe('pages/api/games/[id].js & balance.js — Auth & multi-tenant enforcement', () => {
  it('blocks unauthenticated GET and cross-venue GET/PATCH/DELETE on /api/games/[id]', async () => {
    const { default: handler } = await import('../../pages/api/games/[id].js');

    mockState.guardStaffResult = null;
    const unauthRes = makeRes();
    await handler(makeReq({ method: 'GET', query: { id: 'game-1' } }), unauthRes);
    expect(unauthRes.statusCode).toBe(401);

    mockState.guardStaffResult = { id: 's-1', venue_id: 'venue-1', role: 'floor' };
    mockState.tables.commander_games = { id: 'game-other', venue_id: 'venue-2', status: 'running', table_id: 'tbl-x' };

    const crossGet = makeRes();
    await handler(makeReq({ method: 'GET', query: { id: 'game-other' } }), crossGet);
    expect(crossGet.statusCode).toBe(403);

    const crossPatch = makeRes();
    await handler(makeReq({ method: 'PATCH', query: { id: 'game-other' }, body: { current_players: 5 } }), crossPatch);
    expect(crossPatch.statusCode).toBe(403);

    const crossDelete = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'game-other' } }), crossDelete);
    expect(crossDelete.statusCode).toBe(403);
  });

  it.each(['PATCH', 'DELETE'])('uses only the ownership-checked physical table cleanup on %s close', async (method) => {
    const { default: handler } = await import('../../pages/api/games/[id].js');
    mockState.tables.commander_games = { id: 'game-1', venue_id: 'venue-1', status: 'running', table_id: 'table-1' };
    mockState.tables['commander_games:update'] = ({ payload }) => ({ ...mockState.tables.commander_games, ...payload });
    mockState.tables.cashCleanup = false; // The physical table was already released or assigned to a newer owner.

    const res = makeRes();
    await handler(makeReq({ method, query: { id: 'game-1' }, body: { status: 'closed' } }), res);

    expect(res.statusCode).toBe(200);
    expect(mockState.queries.filter(query => query.rpc)).toEqual([{
      rpc: 'commander_clear_owned_cash_table',
      args: { p_venue_id: 'venue-1', p_table_id: 'table-1', p_game_id: 'game-1', p_closed_at: expect.any(String) },
    }]);
    expect(mockState.queries).toContainEqual(expect.objectContaining({
      table: 'commander_seats', action: 'update', filters: [['eq', 'game_id', 'game-1']],
    }));
    expect(mockState.queries.some(query => [
      'commander_table_sessions', 'commander_table_seats', 'commander_tables',
    ].includes(query.table))).toBe(false);
  });

  it('reports a failed physical table cleanup on close', async () => {
    const { default: handler } = await import('../../pages/api/games/[id].js');
    mockState.tables.commander_games = { id: 'game-1', venue_id: 'venue-1', status: 'running', table_id: 'table-1' };
    mockState.tables['commander_games:update'] = ({ payload }) => ({ ...mockState.tables.commander_games, ...payload });
    mockState.failOn.rpc = { message: 'cleanup unavailable' };

    const res = makeRes();
    await handler(makeReq({ method: 'DELETE', query: { id: 'game-1' } }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('retries failed game-seat cleanup without changing the original close time', async () => {
    const { default: handler } = await import('../../pages/api/games/[id].js');
    const time = '2026-12-10T04:10:00.000Z';
    mockState.tables.commander_games = { id: 'game-1', venue_id: 'venue-1', status: 'closed', table_id: 'table-1', closed_at: time };
    mockState.failOn['commander_seats:update'] = 'write failed';
    const request = makeReq({ method: 'DELETE', query: { id: 'game-1' } });

    const blocked = makeRes();
    await handler(request, blocked);
    expect(blocked.statusCode).toBe(500);
    expect(mockState.queries.filter(query => query.rpc)).toEqual([]);

    delete mockState.failOn['commander_seats:update'];
    const retried = makeRes();
    await handler(request, retried);
    expect(retried.statusCode).toBe(200);
    expect(mockState.queries.filter(query => query.rpc)).toEqual([expect.objectContaining({
      args: expect.objectContaining({ p_closed_at: time }),
    })]);
    expect(mockState.queries.some(query => query.table === 'commander_games' && query.action === 'update')).toBe(false);
  });

  it('allows PIN staff on /api/games/[id]/balance, enforces venue ownership, and normalizes stakes', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/balance.js');

    mockState.tables['commander_games:select'] = (ops) => {
      if (ops.filters.some(f => f[0] === 'eq' && f[1] === 'id')) {
        return { id: 'g-1', venue_id: 'venue-1', game_type: 'nlh', stakes: '$1/$3', player_count: 9, max_players: 9, table_id: 't-1' };
      }
      return [
        { id: 'g-1', table_id: 't-1', game_type: 'nlh', stakes: '$1/$3', player_count: 9, max_players: 9, status: 'running' },
        { id: 'g-2', table_id: 't-2', game_type: 'NLH', stakes: '1/3', player_count: 5, max_players: 9, status: 'running' },
      ];
    };

    const res = makeRes();
    await handler(makeReq({ method: 'POST', query: { id: 'g-1' }, headers: {} }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.balanced).toBe(false);
    expect(res.body.data.suggestions).toHaveLength(1);
    expect(res.body.data.suggestions[0].move_count).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Static Regression Guards on Owned UI & API Files
// ─────────────────────────────────────────────────────────────────────────────
describe('Wave 1C owned pages static regression invariants', () => {
  it('pages/api/game-types.js never sets public Cache-Control or redundant Bearer auth', () => {
    const src = read('pages/api/game-types.js');
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).not.toMatch(/public,\s*s-maxage/);
    expect(src).not.toMatch(/if \(!authHeader\) return res\.status\(401\)/);
  });

  it('pages/commander/poker-room.js never auto-opens closed room and safely unwraps commander_games array', () => {
    const src = read('pages/commander/poker-room.js');
    expect(src).not.toMatch(/if \(hasActiveGames && !vJson/);
    expect(src).toContain('Array.isArray(table.commander_games)');
    expect(src).not.toMatch(/\btables\.sort\(/);
    expect(src).toContain('useCommanderSync(venueId, () => fetchData()');
  });

  it('pages/commander/open-game.js aborts on game create failure, loads /api/commander/game-types, supports Must-Move & Call Top Players', () => {
    const src = read('pages/commander/open-game.js');
    expect(src).toContain('/api/commander/game-types');
    expect(src).toContain('Must-Move Auto-Link');
    expect(src).toContain('/call');
    expect(src).not.toMatch(/Fallback: still update table even if game creation fails/);
    expect(src).not.toMatch(/\btables\.sort\(/);
  });

  it('assignment and game types pages use accessible confirmation and scope their refreshes', () => {
    for (const file of ['pages/commander/table-assignments.js', 'pages/commander/game-types.js']) {
      const src = read(file);
      expect(src, file).not.toMatch(/\bconfirm\(/);
      expect(src, file).not.toMatch(/\balert\(/);
    }
    expect(read('pages/commander/table-assignments.js')).toContain('createFloorRefresh(readAssignments)');
    expect(read('pages/commander/game-types.js')).toContain('signal instanceof AbortSignal');
    const taApi = read('pages/api/table-assignments.js');
    expect(taApi).toContain('.limit(5000)');
    expect(taApi).toContain('LIVE_SEAT_STATUSES');
  });
});
