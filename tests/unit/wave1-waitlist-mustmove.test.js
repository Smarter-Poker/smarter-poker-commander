/**
 * Wave 1A Regression Tests: Waitlist Desk & Must-Move Manager
 * Proves all P0 fixes across waitlist/seat, waitlist/pass, waitlist/call,
 * games/must-move-status, games/[id]/must-move, desk.js, and must-move.js.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

// ── Shared mock infrastructure for API handler behavioral tests ──
const mockState = {
  staff: { id: 'staff-1', venue_id: 100, role: 'manager', display_name: 'Floor Boss' },
  ops: [],
  tables: {},
};

function makeQueryBuilder(tableName) {
  const ctx = {
    table: tableName,
    op: 'select',
    filters: [],
    payload: null,
    options: null,
    selectOpts: null,
  };

  const resolve = async () => {
    mockState.ops.push({ ...ctx, filters: [...ctx.filters] });
    const fn = mockState.tables[tableName];
    if (typeof fn === 'function') return fn(ctx);
    return { data: null, error: null, count: 0 };
  };

  const builder = {
    select(_cols, opts) {
      if (ctx.op === 'select') ctx.selectOpts = opts || null;
      return builder;
    },
    insert(payload) {
      ctx.op = 'insert';
      ctx.payload = payload;
      return builder;
    },
    upsert(payload, options) {
      ctx.op = 'upsert';
      ctx.payload = payload;
      ctx.options = options;
      return builder;
    },
    update(payload) {
      ctx.op = 'update';
      ctx.payload = payload;
      return builder;
    },
    delete() {
      ctx.op = 'delete';
      return builder;
    },
    eq(col, val) { ctx.filters.push(['eq', col, val]); return builder; },
    ilike(col, val) { ctx.filters.push(['ilike', col, val]); return builder; },
    in(col, val) { ctx.filters.push(['in', col, val]); return builder; },
    is(col, val) { ctx.filters.push(['is', col, val]); return builder; },
    or(val) { ctx.filters.push(['or', val]); return builder; },
    gte(col, val) { ctx.filters.push(['gte', col, val]); return builder; },
    order() { return builder; },
    limit() { return builder; },
    maybeSingle() { return resolve(); },
    single() { return resolve(); },
    then(onFulfilled, onRejected) { return resolve().then(onFulfilled, onRejected); },
  };
  return builder;
}

const mockSupabaseClient = {
  from: (tableName) => makeQueryBuilder(tableName),
  rpc: vi.fn(async () => ({ data: 1, error: null })),
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockSupabaseClient,
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => mockState.staff),
  guardWriteStaff: vi.fn(async () => mockState.staff),
  verifyStaffSession: vi.fn(async () => ({ staff: mockState.staff })),
  getUser: vi.fn(async () => null),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  AuditActions: {
    WAITLIST_SEAT: 'waitlist_seat',
    WAITLIST_CALL: 'waitlist_call',
    WAITLIST_JOIN: 'waitlist_join',
    WAITLIST_LEAVE: 'waitlist_leave',
  },
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => false,
  sendSeatNotification: vi.fn(async () => ({ success: false, reason: 'no_config' })),
}));

vi.mock('../../src/lib/commander/pushNotifications', () => ({
  notifySeatReady: vi.fn(async () => ({ success: false, reason: 'no_config' })),
}));

function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

function filterVal(ctx, col) {
  const found = ctx.filters.find(([, c]) => c === col);
  return found ? found[2] : undefined;
}

beforeEach(() => {
  mockState.staff = { id: 'staff-1', venue_id: 100, role: 'manager', display_name: 'Floor Boss' };
  mockState.ops = [];
  mockState.tables = {};
});

describe('P0-1: POST /api/waitlist/seat honors table_number & eliminates split-brain occupancy', () => {
  it('seats onto the exact selected table_number (Table 4, not older Table 1) and syncs commander_seats, commander_table_seats, and commander_games', async () => {
    const { default: seatHandler } = await import('../../pages/api/waitlist/seat.js');

    mockState.tables.commander_waitlist = (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: {
            id: 'wl-1',
            venue_id: 100,
            game_type: 'nlh',
            stakes: '1/3',
            player_name: 'Alice Poker',
            player_id: null,
            signup_method: 'walk_in',
            created_at: new Date(Date.now() - 600000).toISOString(),
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    mockState.tables.commander_tables = (ctx) => {
      const tn = filterVal(ctx, 'table_number');
      if (tn === 4) {
        return { data: { id: 'tbl-4', table_number: 4, max_seats: 9, current_game_id: 'game-t4', status: 'in_use' }, error: null };
      }
      return { data: null, error: null };
    };

    mockState.tables.commander_games = (ctx) => {
      if (ctx.op === 'select') {
        const tid = filterVal(ctx, 'table_id');
        if (tid === 'tbl-4') {
          return {
            data: [{ id: 'game-t4', status: 'waiting', current_players: 2, max_players: 9, table_id: 'tbl-4', game_type: 'nlh', stakes: '$1/$3' }],
            error: null,
          };
        }
        return { data: [], error: null };
      }
      return { data: null, error: null };
    };

    mockState.tables.commander_seats = (ctx) => {
      if (ctx.op === 'select' && ctx.selectOpts?.head) {
        return { data: null, count: 3, error: null };
      }
      if (ctx.op === 'select') return { data: null, error: null };
      return { data: ctx.payload, error: null };
    };

    mockState.tables.commander_table_seats = (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return { data: ctx.payload, error: null };
    };

    const req = { method: 'POST', body: { waitlist_id: 'wl-1', table_number: 4, seat_number: 5 }, headers: {} };
    const res = mockRes();
    await seatHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.game_id).toBe('game-t4');
    expect(res.body.data.table_number).toBe(4);
    expect(res.body.data.seat_number).toBe(5);
    expect(res.headers['cache-control']).toBe('private, no-store');

    const seatUpsert = mockState.ops.find(o => o.table === 'commander_seats' && o.op === 'upsert');
    expect(seatUpsert).toBeTruthy();
    expect(seatUpsert.payload.game_id).toBe('game-t4');
    expect(seatUpsert.payload.seat_number).toBe(5);
    expect(seatUpsert.options).toEqual({ onConflict: 'game_id,seat_number' });

    const tableSeatUpsert = mockState.ops.find(o => o.table === 'commander_table_seats' && o.op === 'upsert');
    expect(tableSeatUpsert).toBeTruthy();
    expect(tableSeatUpsert.payload.table_number).toBe(4);
    expect(tableSeatUpsert.payload.seat_number).toBe(5);
    expect(tableSeatUpsert.payload.status).toBe('occupied');
    expect(tableSeatUpsert.options).toEqual({ onConflict: 'venue_id,table_number,seat_number' });

    const gameUpdate = mockState.ops.find(o => o.table === 'commander_games' && o.op === 'update');
    expect(gameUpdate).toBeTruthy();
    expect(gameUpdate.payload.current_players).toBe(3);
    expect(gameUpdate.payload.status).toBe('running');
  });

  it('returns 409 SEAT_TAKEN if seat is already occupied in commander_table_seats and does NOT delete waitlist entry', async () => {
    const { default: seatHandler } = await import('../../pages/api/waitlist/seat.js');

    mockState.tables.commander_waitlist = () => ({
      data: { id: 'wl-2', venue_id: 100, game_type: 'nlh', stakes: '$1/$3', player_name: 'Bob' },
      error: null,
    });
    mockState.tables.commander_tables = () => ({
      data: { id: 'tbl-2', table_number: 2, max_seats: 9, current_game_id: 'game-t2' },
      error: null,
    });
    mockState.tables.commander_games = () => ({
      data: [{ id: 'game-t2', status: 'running', current_players: 4, max_players: 9, table_id: 'tbl-2' }],
      error: null,
    });
    mockState.tables.commander_seats = () => ({ data: null, error: null });
    mockState.tables.commander_table_seats = () => ({
      data: { id: 'ts-1', status: 'occupied', player_name: 'Existing Player' },
      error: null,
    });

    const req = { method: 'POST', body: { waitlist_id: 'wl-2', table_number: 2, seat_number: 3 }, headers: {} };
    const res = mockRes();
    await seatHandler(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('SEAT_TAKEN');
    expect(mockState.ops.some(o => o.table === 'commander_waitlist' && o.op === 'delete')).toBe(false);
  });
});

describe('P0-26 & P0-27: Must-Move Status API (upsert instead of insert + GET never re-links)', () => {
  it('GET /api/games/must-move-status is strictly read-only and keeps unlinked tables unlinked', async () => {
    const { default: mmHandler } = await import('../../pages/api/games/must-move-status.js');

    mockState.tables.commander_games = () => ({
      data: [
        { id: 'g-main', game_type: 'nlh', stakes: '$1/$3', status: 'running', table_id: 't1', is_must_move: false, parent_game_id: null, current_players: 8, max_players: 9, created_at: '2026-12-01T10:00:00Z' },
        { id: 'g-unlinked', game_type: 'nlh', stakes: '1/3', status: 'running', table_id: 't2', is_must_move: false, parent_game_id: null, current_players: 5, max_players: 9, created_at: '2026-12-01T11:00:00Z' },
      ],
      error: null,
    });
    mockState.tables.commander_tables = () => ({
      data: [
        { id: 't1', table_number: 1, table_name: 'Table 1', max_seats: 9 },
        { id: 't2', table_number: 2, table_name: 'Table 2', max_seats: 9 },
      ],
      error: null,
    });
    mockState.tables.commander_seats = () => ({ data: [], error: null });
    mockState.tables.commander_table_seats = () => ({ data: [], error: null });
    mockState.tables.commander_waitlist = () => ({ data: [], error: null });

    const req = { method: 'GET', query: { venue_id: '100' }, headers: {} };
    const res = mockRes();
    await mmHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.headers['cache-control']).toBe('private, no-store');

    // CRITICAL P0-27 check: GET must NEVER issue any update/insert/delete on commander_games!
    const writes = mockState.ops.filter(o => o.op !== 'select');
    expect(writes).toEqual([]);

    // Both games grouped together despite "$1/$3" vs "1/3" stakes format (P0-2)
    expect(res.body.data.must_move_groups).toHaveLength(1);
    const group = res.body.data.must_move_groups[0];
    expect(group.chain).toHaveLength(1);
    expect(group.chain[0].id).toBe('g-main');
    expect(group.unlinked).toHaveLength(1);
    expect(group.unlinked[0].id).toBe('g-unlinked');
    expect(group.unlinked[0].is_must_move).toBe(false);
    expect(group.main.open_seats).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('POST /api/games/must-move-status uses upsert on commander_seats, vacates old seat to empty, syncs table_seats & sessions', async () => {
    const { default: mmHandler } = await import('../../pages/api/games/must-move-status.js');

    mockState.tables.commander_games = (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: [
            { id: 'g-feeder', venue_id: 100, table_id: 't4', status: 'running', current_players: 4, max_players: 9 },
            { id: 'g-main', venue_id: 100, table_id: 't1', status: 'running', current_players: 8, max_players: 9 },
          ],
          error: null,
        };
      }
      return { data: null, error: null };
    };
    mockState.tables.commander_tables = (ctx) => {
      const id = filterVal(ctx, 'id');
      if (id === 't1') return { data: { id: 't1', table_number: 1, max_seats: 9 }, error: null };
      if (id === 't4') return { data: { id: 't4', table_number: 4, max_seats: 9 }, error: null };
      return { data: null, error: null };
    };
    mockState.tables.commander_seats = (ctx) => {
      if (ctx.op === 'select' && ctx.selectOpts?.head) {
        const gid = filterVal(ctx, 'game_id');
        return { data: null, count: gid === 'g-feeder' ? 3 : 9, error: null };
      }
      if (ctx.op === 'select') {
        const gid = filterVal(ctx, 'game_id');
        if (gid === 'g-feeder') {
          return {
            data: [{ id: 'seat-old', game_id: 'g-feeder', seat_number: 2, player_id: 'p-1', player_name: 'Sam Spade', seated_at: '2026-12-01T10:05:00Z' }],
            error: null,
          };
        }
        return { data: [{ seat_number: 1 }, { seat_number: 2 }, { seat_number: 3 }], error: null };
      }
      return { data: ctx.payload, error: null };
    };
    mockState.tables.commander_table_seats = (ctx) => {
      if (ctx.op === 'select') return { data: [], error: null };
      return { data: ctx.payload, error: null };
    };
    mockState.tables.commander_table_sessions = () => ({ data: [], error: null });

    const req = {
      method: 'POST',
      body: { must_move_game_id: 'g-feeder', target_game_id: 'g-main', target_seat_number: 6 },
      headers: {},
    };
    const res = mockRes();
    await mmHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.to_table).toBe(1);
    expect(res.body.data.to_seat).toBe(6);

    // P0-26: Must use .upsert() on commander_seats, NEVER .insert()!
    expect(mockState.ops.some(o => o.table === 'commander_seats' && o.op === 'insert')).toBe(false);
    const seatUpsert = mockState.ops.find(o => o.table === 'commander_seats' && o.op === 'upsert');
    expect(seatUpsert).toBeTruthy();
    expect(seatUpsert.payload.seat_number).toBe(6);
    expect(seatUpsert.options).toEqual({ onConflict: 'game_id,seat_number' });

    // Source seat vacated to status: 'empty' (not deleted)
    const seatVacate = mockState.ops.find(o => o.table === 'commander_seats' && o.op === 'update');
    expect(seatVacate?.payload.status).toBe('empty');

    // commander_table_seats vacated at T4 S2 and occupied at T1 S6
    const tsVacate = mockState.ops.find(o => o.table === 'commander_table_seats' && o.op === 'update');
    expect(tsVacate?.payload.status).toBe('empty');
    const tsUpsert = mockState.ops.find(o => o.table === 'commander_table_seats' && o.op === 'upsert');
    expect(tsUpsert?.payload.table_number).toBe(1);
    expect(tsUpsert?.payload.seat_number).toBe(6);

    // Active commander_table_sessions migrated from T4 S2 -> T1 S6
    const sessMigrate = mockState.ops.find(o => o.table === 'commander_table_sessions' && o.op === 'update');
    expect(sessMigrate?.payload.table_number).toBe(1);
    expect(sessMigrate?.payload.seat_number).toBe(6);
  });
});

describe('P0-7, P0-8 & P0-28: Venue Scoping, Off-By-One Pass Count, and Re-Call', () => {
  it('POST /api/waitlist/[id]/pass blocks cross-venue writes (403) and returns accurate post-increment passes_remaining', async () => {
    const { default: passHandler } = await import('../../pages/api/waitlist/[id]/pass.js');

    // Cross-venue test
    mockState.tables.commander_waitlist = () => ({
      data: { id: 'wl-x', venue_id: 999, game_type: 'nlh', stakes: '$1/$3', pass_count: 0, position: 1 },
      error: null,
    });
    const res403 = mockRes();
    await passHandler({ method: 'POST', query: { id: 'wl-x' }, headers: {} }, res403);
    expect(res403.statusCode).toBe(403);

    // Same-venue pass count accuracy (pass 0 -> 1 leaves 2 remaining out of 3, NOT 3!)
    mockState.tables.commander_waitlist = (ctx) => {
      if (ctx.op === 'select' && filterVal(ctx, 'id') === 'wl-ok') {
        return {
          data: { id: 'wl-ok', venue_id: 100, game_type: 'nlh', stakes: '$1/$3', pass_count: 0, position: 1, player_name: 'Pat' },
          error: null,
        };
      }
      if (ctx.op === 'select') {
        return { data: [{ position: 4, stakes: '1/3' }], error: null };
      }
      return { data: { id: 'wl-ok', pass_count: 1, position: 5, status: 'waiting' }, error: null };
    };
    const res200 = mockRes();
    await passHandler({ method: 'POST', query: { id: 'wl-ok' }, headers: {} }, res200);
    expect(res200.statusCode).toBe(200);
    expect(res200.body.data.pass_count).toBe(1);
    expect(res200.body.data.passes_remaining).toBe(2);
  });

  it('POST /api/waitlist/[id]/call allows re-calling an already called player', async () => {
    const { default: callHandler } = await import('../../pages/api/waitlist/[id]/call.js');

    mockState.tables.commander_waitlist = (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: {
            id: 'wl-called',
            venue_id: 100,
            status: 'called',
            call_count: 1,
            game_type: 'nlh',
            stakes: '$2/$5',
            player_name: 'Jordan',
            player_phone: null,
            player_id: null,
            poker_venues: { id: 100, name: 'Club Test', auto_text_enabled: true },
          },
          error: null,
        };
      }
      return { data: { id: 'wl-called', status: 'called', call_count: 2 }, error: null };
    };
    mockState.tables.commander_venue_settings = () => ({ data: { call_timeout_minutes: 8 }, error: null });

    const res = mockRes();
    await callHandler({ method: 'POST', query: { id: 'wl-called' }, body: {}, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.is_recall).toBe(true);
    expect(res.body.data.call_count).toBe(2);
  });

  it('DELETE /api/games/[id]/must-move enforces venue ownership (403 on cross-venue)', async () => {
    const { default: mmLinkHandler } = await import('../../pages/api/games/[id]/must-move.js');

    mockState.tables.commander_games = () => ({
      data: { id: 'g-other', venue_id: 202, is_must_move: true, parent_game_id: 'g-main-other' },
      error: null,
    });

    const res = mockRes();
    await mmLinkHandler({ method: 'DELETE', query: { id: 'g-other' }, headers: {} }, res);
    expect(res.statusCode).toBe(403);
  });
});

describe('UI P0 & P1 Contracts on Waitlist Desk and Must-Move Pages', () => {
  const deskSrc = readFileSync(join(ROOT, 'pages/commander/waitlist/desk.js'), 'utf8');
  const mmSrc = readFileSync(join(ROOT, 'pages/commander/must-move.js'), 'utf8');
  const addModalSrc = readFileSync(join(ROOT, 'src/components/commander/waitlist/AddPlayerModal.jsx'), 'utf8');
  const tcDrawerSrc = readFileSync(join(ROOT, 'src/components/commander/waitlist/TableChangeDrawer.jsx'), 'utf8');

  it('desk.js removes bare /api/social/upload, native alert/confirm, and mounts ConfirmDialog + lazy modals', () => {
    expect(deskSrc).not.toContain('/api/social/upload');
    expect(deskSrc).toContain('/api/commander/settings/logo');
    expect(deskSrc).not.toMatch(/\balert\(/);
    expect(deskSrc).not.toMatch(/\bconfirm\(/);
    expect(deskSrc).toContain('<ConfirmDialog />');
    expect(deskSrc).toMatch(/dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/waitlist\/AddPlayerModal'\)/);
    expect(deskSrc).toMatch(/dynamic\(\(\) => import\('\.\.\/\.\.\/\.\.\/src\/components\/commander\/waitlist\/TableChangeDrawer'\)/);
    expect(deskSrc).toMatch(/useCommanderSync\(venueId, \(\) => fetchData\(\)/);
    expect(deskSrc).toContain('initialCustomRef');
  });

  it('must-move.js wraps useCommanderSync, redirects when unauthenticated, and supports persistent Link & Seat Picker', () => {
    expect(mmSrc).toMatch(/useCommanderSync\(venueId, \(\) => fetchData\(/);
    expect(mmSrc).toContain('getStaffSession()');
    expect(mmSrc).toContain("router.replace('/commander/login')");
    expect(mmSrc).toContain('Link To Chain');
    expect(mmSrc).toContain('Next Up To Move');
    expect(mmSrc).toContain('target_seat_number');
  });

  it('lazy waitlist components support multi-game signup, source badges, and table change queue', () => {
    expect(addModalSrc).toContain('selectedGames');
    expect(addModalSrc).toContain('table_change');
    expect(addModalSrc).toContain('call_in');
    expect(tcDrawerSrc).toContain('Table Change Queue');
  });
});
