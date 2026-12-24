/**
 * Wave 4B Regression Tests:
 * Player Kiosk, Table Tablets, Dealer/Player/Tablet Views, Lobby, Check-In & Waitlist Status.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ── Shared Mock Helpers ──────────────────────────────────────

function makeRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader: vi.fn((k, v) => { headers[k.toLowerCase()] = v; }),
    getHeader: (k) => headers[k.toLowerCase()],
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; },
  };
  return res;
}

function makeQueryBuilder(resolved = { data: null, error: null }) {
  const calls = [];
  const builder = {
    _calls: calls,
    select: vi.fn((...a) => { calls.push(['select', ...a]); return builder; }),
    insert: vi.fn((...a) => { calls.push(['insert', ...a]); return builder; }),
    update: vi.fn((...a) => { calls.push(['update', ...a]); return builder; }),
    upsert: vi.fn((...a) => { calls.push(['upsert', ...a]); return builder; }),
    delete: vi.fn((...a) => { calls.push(['delete', ...a]); return builder; }),
    eq: vi.fn((...a) => { calls.push(['eq', ...a]); return builder; }),
    neq: vi.fn((...a) => { calls.push(['neq', ...a]); return builder; }),
    in: vi.fn((...a) => { calls.push(['in', ...a]); return builder; }),
    is: vi.fn((...a) => { calls.push(['is', ...a]); return builder; }),
    not: vi.fn((...a) => { calls.push(['not', ...a]); return builder; }),
    lt: vi.fn((...a) => { calls.push(['lt', ...a]); return builder; }),
    gte: vi.fn((...a) => { calls.push(['gte', ...a]); return builder; }),
    ilike: vi.fn((...a) => { calls.push(['ilike', ...a]); return builder; }),
    or: vi.fn((...a) => { calls.push(['or', ...a]); return builder; }),
    order: vi.fn((...a) => { calls.push(['order', ...a]); return builder; }),
    limit: vi.fn((...a) => { calls.push(['limit', ...a]); return builder; }),
    maybeSingle: vi.fn(() => Promise.resolve(resolved)),
    then: (resolve, reject) => Promise.resolve(resolved).then(resolve, reject),
  };
  return builder;
}

let mockFromHandler = () => makeQueryBuilder();
let mockRpcHandler = () => Promise.resolve({ data: null, error: null });
let mockGuardStaffResult = { id: 'staff-1', venue_id: 'venue-42', role: 'dealer' };
let mockVerifyStaffResult = { staff: null, error: 'no session' };
let mockGetUserResult = null;

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => mockFromHandler(table),
    rpc: (fn, params) => mockRpcHandler(fn, params),
    auth: { getUser: async () => ({ data: { user: mockGetUserResult }, error: null }) },
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true, rateLimit: () => ({ ok: true }), provenCallerKey: () => null,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true }),
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!mockGuardStaffResult) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return mockGuardStaffResult;
  },
  guardWriteStaff: async (_req, res) => {
    if (!mockGuardStaffResult) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return mockGuardStaffResult;
  },
  verifyStaffSession: async () => mockVerifyStaffResult,
  getUser: async () => mockGetUserResult,
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  AuditActions: { WAITLIST_LEAVE: 'waitlist_leave' },
}));

beforeEach(() => {
  mockGuardStaffResult = { id: 'staff-1', venue_id: 'venue-42', role: 'dealer' };
  mockVerifyStaffResult = { staff: null, error: 'no session' };
  mockGetUserResult = null;
  mockFromHandler = () => makeQueryBuilder();
  mockRpcHandler = () => Promise.resolve({ data: null, error: null });
});

// ── 1. PIN-Only Dealer Tablet Auth on tables/by-number ───────

describe('P0: GET /api/tables/by-number supports PIN-only terminals via guardStaff', () => {
  it('succeeds without Authorization Bearer JWT when guardStaff resolves a PIN session', async () => {
    const tableRow = { id: 'tbl-1', venue_id: 'venue-42', table_number: 3, mode: 'cash', max_seats: 9 };
    mockFromHandler = (table) => {
      if (table === 'commander_tables') return makeQueryBuilder({ data: tableRow, error: null });
      if (table === 'commander_table_seats') return makeQueryBuilder({ data: [], error: null });
      if (table === 'commander_games') return makeQueryBuilder({ data: null, error: null });
      return makeQueryBuilder({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/tables/by-number.js');
    const req = { method: 'GET', headers: { 'x-staff-session': 'signed-pin-token' }, query: { tableNumber: '3' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.table_number).toBe(3);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
  });
});

// ── 2. Strict venue_id Scoping on dealer/current ─────────────

describe('P0: GET /api/dealer/current enforces strict venue_id scoping', () => {
  it('returns HTTP 400 when venue_id is omitted (prevents cross-venue dealer leak)', async () => {
    const { default: handler } = await import('../../pages/api/dealer/current.js');
    const req = { method: 'GET', headers: {}, query: { table: '1' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body?.success).toBe(false);
  });

  it('scopes rotation and dealer lookup to the supplied venue_id', async () => {
    const callsByTable = {};
    mockFromHandler = (table) => {
      const b = table === 'commander_dealer_rotations'
        ? makeQueryBuilder({ data: [{ id: 'rot-1', dealer_id: 'd-1', dealer_name: 'Alex', table_number: 1, started_at: '2026-12-01T18:00:00Z' }], error: null })
        : makeQueryBuilder({ data: { id: 'd-1', name: 'Alex', employee_id: 'E1', skill_level: 'senior' }, error: null });
      callsByTable[table] = b._calls;
      return b;
    };

    // 2026-12-08: this route is no longer public (security wave F1.2); the
    // dealer tablet that calls it holds a staff session of the room.
    mockVerifyStaffResult = { staff: { id: 'staff-1', venue_id: 'venue-42', role: 'dealer' } };
    const { default: handler } = await import('../../pages/api/dealer/current.js');
    const req = { method: 'GET', headers: { 'x-staff-session': 'signed-pin-token' }, query: { table: '1', venue_id: 'venue-42' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.dealer?.name).toBe('Alex');
    expect(callsByTable.commander_dealer_rotations).toContainEqual(['eq', 'venue_id', 'venue-42']);
    expect(callsByTable.commander_dealers).toContainEqual(['eq', 'venue_id', 'venue-42']);
  });
});

// ── 3. Paused & Meal-Break Session Lifecycle + Fair Pause Billing Math ──

describe('P0: Paused & Meal-Break sessions never vanish and are never overcharged', () => {
  const startedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // 60 min ago
  const pausedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();  // currently paused for 10 min
  const pausedSession = {
    id: 'sess-paused-1',
    venue_id: 'venue-42',
    member_id: 'mem-1',
    player_name: 'Jordan Lee',
    table_number: 2,
    seat_number: 4,
    status: 'meal_break',
    missed_blinds: 1,
    time_allocated_minutes: 120,
    time_added_minutes: 0,
    started_at: startedAt,
    total_paused_minutes: 20, // 20m prior pause + 10m open pause = 30m paused => 30m billed => 90m remaining!
    paused_at: pausedAt,
  };

  it('GET /api/dealer/sessions subtracts total_paused_minutes + open paused_at from elapsed time', async () => {
    mockFromHandler = (table) => {
      if (table === 'commander_table_sessions') return makeQueryBuilder({ data: [pausedSession], error: null });
      if (table === 'commander_members') return makeQueryBuilder({ data: [{ id: 'mem-1', time_balance_minutes: 60, membership_tier: 'vip', membership_status: 'active' }], error: null });
      if (table === 'commander_tables') return makeQueryBuilder({ data: [{ table_number: 2, mode: 'cash' }], error: null });
      return makeQueryBuilder({ data: [], error: null });
    };

    const { default: handler } = await import('../../pages/api/dealer/sessions/index.js');
    const req = { method: 'GET', headers: {}, query: { table: '2', venue_id: 'venue-42' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const p = res.body?.data?.[0];
    expect(p.session_status).toBe('meal_break');
    // 120m allocated - (60m wall - 30m paused) = 90m = 5400s (+/- 5s test runtime margin)
    expect(p.time_remaining).toBeGreaterThanOrEqual(5390);
    expect(p.time_remaining).toBeLessThanOrEqual(5405);
  });

  it('POST /api/dealer/sessions/[id]/add-time accepts paused/meal_break sessions and returns pause-adjusted time_remaining', async () => {
    const sessionCalls = [];
    mockFromHandler = (table) => {
      if (table === 'commander_table_sessions') {
        const b = makeQueryBuilder({ data: pausedSession, error: null });
        sessionCalls.push(b._calls);
        return b;
      }
      if (table === 'commander_tables') return makeQueryBuilder({ data: { mode: 'cash' }, error: null });
      if (table === 'poker_venues') return makeQueryBuilder({ data: { id: 'venue-42', venue_type: 'poker_club' }, error: null });
      if (table === 'commander_members') return makeQueryBuilder({ data: {
        id: 'mem-1', venue_id: 'venue-42', membership_status: 'active', membership_active: true,
        membership_tier: 'standard', time_balance_minutes: 60,
      }, error: null });
      return makeQueryBuilder({ data: null, error: null });
    };
    mockRpcHandler = (fn) => {
      if (fn === 'commander_adjust_session_added_minutes') return Promise.resolve({ data: 60, error: null });
      return Promise.resolve({ data: null, error: null });
    };

    mockGuardStaffResult = { id: 'staff-1', venue_id: 'venue-42', role: 'floor' };
    mockVerifyStaffResult = { staff: { ...mockGuardStaffResult } };
    const { default: handler } = await import('../../pages/api/dealer/sessions/[id]/add-time.js');
    const req = { method: 'POST', headers: {}, query: { id: 'sess-paused-1' }, body: { minutes: 60 } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(sessionCalls[0]).toContainEqual(['in', 'status', ['active', 'paused', 'meal_break']]);
    // 180m allocated - 30m effective elapsed = 150m = 9000s
    expect(res.body?.data?.time_remaining_seconds).toBeGreaterThanOrEqual(8990);
    expect(res.body?.data?.time_remaining_seconds).toBeLessThanOrEqual(9005);
  });

  it('POST /api/dealer/sessions/[id]/end accepts meal_break sessions and refunds pause-adjusted unused minutes', async () => {
    let refundedDelta = 0;
    mockFromHandler = (table) => {
      if (table === 'commander_table_sessions') return makeQueryBuilder({ data: pausedSession, error: null });
      if (table === 'commander_venue_settings') return makeQueryBuilder({ data: { auto_comp_rate: 0 }, error: null });
      return makeQueryBuilder({ data: null, error: null });
    };
    mockRpcHandler = (fn, params) => {
      if (fn === 'commander_end_table_session') return Promise.resolve({ data: { id: 'sess-paused-1' }, error: null });
      if (fn === 'commander_adjust_member_balances') {
        refundedDelta = params.p_time_delta;
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/dealer/sessions/[id]/end.js');
    const req = { method: 'POST', headers: {}, query: { id: 'sess-paused-1' }, body: {} };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    // Without pause subtraction it would only refund 60m; with 30m paused subtracted it refunds ~90m!
    expect(res.body?.data?.unused_minutes_returned).toBeGreaterThanOrEqual(89);
    expect(res.body?.data?.unused_minutes_returned).toBeLessThanOrEqual(90);
    expect(refundedDelta).toBe(res.body?.data?.unused_minutes_returned);
  });

  it('GET /api/dealer/tablet-data includes paused/meal_break players and drops invalid status=active filter on announcements', async () => {
    const callsByTable = {};
    mockFromHandler = (table) => {
      let resolved = { data: null, error: null };
      if (table === 'commander_tables') resolved = { data: { id: 't2', venue_id: 'venue-42', table_number: 2, max_seats: 9, mode: 'cash', status: 'in_use', game_type: 'NLH', stakes: '$1/$3' }, error: null };
      else if (table === 'commander_table_sessions') resolved = { data: [pausedSession], error: null };
      else if (table === 'commander_club_announcements') resolved = { data: [{ id: 'a1', title: 'High Hand Hourly', priority: 'urgent', starts_at: null, expires_at: null }], error: null };
      else if (table === 'commander_dealer_rotations') resolved = { data: [], error: null };
      else if (table === 'commander_promotions') resolved = { data: [], error: null };
      else if (table === 'commander_high_hands') resolved = { data: [{ id: 'hh1', player_name: 'Sam', notes: 'Quad Aces', hand_rank: '900', prize_amount: 500 }], error: null };
      else if (table === 'commander_waitlist') resolved = { data: [{ id: 'w1', game_type: 'nlh', stakes: '1/3' }], error: null };
      const b = makeQueryBuilder(resolved);
      callsByTable[table] = b._calls;
      return b;
    };

    const { default: handler } = await import('../../pages/api/dealer/tablet-data.js');
    const req = { method: 'GET', headers: {}, query: { table: '2', venue_id: 'venue-42' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(callsByTable.commander_table_sessions).toContainEqual(['in', 'status', ['active', 'paused', 'meal_break']]);
    // Must NOT filter announcements by nonexistent status='active'
    expect(callsByTable.commander_club_announcements).not.toContainEqual(['eq', 'status', 'active']);
    expect(res.body?.data?.announcements).toHaveLength(1);
    expect(res.body?.data?.players?.[0]?.status).toBe('meal_break');
    expect(res.body?.data?.players?.[0]?.missed_blinds).toBe(1);
    expect(res.body?.data?.high_hand?.notes).toBe('Quad Aces');
    expect(res.body?.data?.waitlist_count).toBe(1);
  });

  it('POST /api/checkin/self returns session_id, includes paused sessions, and adjusts time_remaining for pauses', async () => {
    mockFromHandler = (table) => {
      if (table === 'commander_members') {
        return makeQueryBuilder({
          data: [{
            id: 'mem-1', venue_id: 'venue-42', first_name: 'Jordan', last_name: 'Lee',
            membership_tier: 'vip', membership_status: 'active', total_visits: 5,
            last_visit: new Date().toISOString(), time_balance_minutes: 30, comp_balance: 25
          }],
          error: null
        });
      }
      if (table === 'commander_table_sessions') return makeQueryBuilder({ data: [pausedSession], error: null });
      if (table === 'poker_venues') return makeQueryBuilder({ data: { id: 'venue-42', name: 'River Club' }, error: null });
      if (table === 'commander_games') return makeQueryBuilder({ data: [{ id: 'g1', game_type: 'NLH', stakes: '$1/$3', status: 'running', current_players: 7, max_players: 9 }], error: null });
      if (table === 'commander_waitlist') return makeQueryBuilder({ data: [], error: null });
      return makeQueryBuilder({ data: null, error: null });
    };

    // 2026-12-08: balances are answered only to a floor caller of the room or
    // the member's own account (security wave F3.5), so this presents the
    // room's staff session, as a kiosk does.
    mockVerifyStaffResult = { staff: { id: 'staff-1', venue_id: 'venue-42', role: 'brush' } };
    const { default: handler } = await import('../../pages/api/checkin/self.js');
    const req = { method: 'POST', headers: { 'x-staff-session': 'signed-pin-token' }, socket: { remoteAddress: '127.0.0.1' }, body: { code: 'CMD-1234-ABCD' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.already_seated?.session_id).toBe('sess-paused-1');
    expect(res.body?.data?.already_seated?.status).toBe('meal_break');
    expect(res.body?.data?.already_seated?.time_remaining).toBeGreaterThanOrEqual(5390);
    expect(res.body?.data?.venue?.id).toBe('venue-42');
    expect(res.body?.data?.comp_balance).toBe(25);
  });
});

// ── 4. Waitlist Queue Position Scoped By Both Game Type AND Normalized Stakes ──

describe('P0: GET /api/waitlist/[id] scopes queue_position by game_type AND normalized stakes', () => {
  it('places $2/$5 NLH player at #1 even when $1/$3 NLH players are ahead by timestamp', async () => {
    const targetEntry = {
      id: 'wl-25-1',
      venue_id: 'venue-42',
      player_name: 'Taylor',
      game_type: 'nlh',
      stakes: '$2/$5',
      status: 'waiting',
      created_at: '2026-12-01T19:00:00Z',
    };
    const mixedQueue = [
      { id: 'wl-13-1', stakes: '$1/$3', position: 1, created_at: '2026-12-01T18:00:00Z' },
      { id: 'wl-13-2', stakes: '1/3', position: 2, created_at: '2026-12-01T18:10:00Z' },
      { id: 'wl-25-1', stakes: '2/5', position: 3, created_at: '2026-12-01T19:00:00Z' },
    ];
    let wlQueryCount = 0;
    mockFromHandler = (table) => {
      if (table === 'commander_waitlist') {
        wlQueryCount++;
        return wlQueryCount === 1
          ? makeQueryBuilder({ data: targetEntry, error: null })
          : makeQueryBuilder({ data: mixedQueue, error: null });
      }
      if (table === 'commander_venue_settings') {
        return makeQueryBuilder({ data: { call_timeout_minutes: 10 }, error: null });
      }
      return makeQueryBuilder({ data: null, error: null });
    };

    const { default: handler } = await import('../../pages/api/waitlist/[id].js');
    const req = { method: 'GET', headers: {}, query: { id: 'wl-25-1' } };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.queue_position).toBe(1);
    expect(res.body?.data?.call_timeout).toBe(10);
  });
});

// ── 5. Service Request Supports Table Tablet Players ───────────

describe('P1: POST /api/services/request accepts verified table_tablet requests without 401', () => {
  it('creates a service request when source=table_tablet matches a real table at venue_id', async () => {
    mockFromHandler = (table) => {
      if (table === 'commander_tables') return makeQueryBuilder({ data: { id: 'tbl-5' }, error: null });
      if (table === 'commander_service_requests') return makeQueryBuilder({ data: { id: 'srv-1', request_type: 'chips', status: 'pending' }, error: null });
      return makeQueryBuilder({ data: null, error: null });
    };
    // 2026-12-10 (CMD-F): an unpaired tablet is counted against a budget in
    // Postgres, and an unreadable budget refuses the request.
    mockRpcHandler = async (fn) => (fn === 'fn_rate_limit_hit'
      ? { data: { allowed: true, reason: null, retry_after: 0 }, error: null }
      : { data: null, error: null });

    const { default: handler } = await import('../../pages/api/services/request.js');
    const req = {
      method: 'POST',
      headers: {},
      socket: { remoteAddress: '10.0.0.5' },
      body: { venue_id: 'venue-42', table_number: 5, seat_number: 3, request_type: 'chips', source: 'table_tablet' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.request?.id).toBe('srv-1');
  });
});

// ── 6. UI Page Source-Level Contract Guards ──────────────────

describe('Wave 4B UI pages preserve all P0/P1 wiring and safety invariants', () => {
  it('dealer/[tableNumber].js passes &venue_id= to sessions & current dealer and wires rotations + session-action', () => {
    const src = read('pages/commander/dealer/[tableNumber].js');
    expect(src).toContain('/api/commander/dealer/sessions?table=${tableNumber}&venue_id=');
    expect(src).toContain('/api/commander/dealer/current?table=${tableNumber}&venue_id=');
    expect(src).toContain('/api/commander/dealers/rotations');
    expect(src).toContain('/api/commander/dealer/session-action');
  });

  it('table-tablets.js has zero missing tablet-buttons PNGs, zero native confirm()/prompt(), and includes manual QR fallback', () => {
    const src = read('pages/commander/table-tablets.js');
    expect(src).not.toContain('/assets/tablet-buttons/');
    expect(src).not.toMatch(/\bwindow\.prompt\s*\(/);
    expect(src).not.toMatch(/[^a-zA-Z0-9_.]confirm\s*\(/);
    expect(src).toContain('manualSeatCode');
    expect(src).toContain('manualDealerCode');
    expect(src).toContain('/api/commander/dealers/rotations');
  });

  it('kiosk.js breaks empty-waitlist deadlock, wires real members/checkin and account balances, and has 60s PII idle reset', () => {
    const src = read('pages/commander/kiosk.js');
    expect(src).toContain('/api/commander/game-types');
    expect(src).toContain('/api/commander/tables?venue_id=');
    expect(src).toContain('/api/commander/members/checkin');
    expect(src).toContain('KioskAccountPanel');
    // Time is sold at the cage, where the cash lands in a drawer. The kiosk
    // route took cash with no ledger row, so it was removed (2026-12-24).
    expect(src).not.toContain('/api/commander/kiosk/buy-time');
    expect(existsSync(join(process.cwd(), 'pages/api/kiosk/buy-time.js'))).toBe(false);
    expect(src).toContain('IDLE_RESET_MS = 60 * 1000');
  });

  it('player/[tableNumber].js, tablet/[tableNumber].js, and waitlist/status/[id].js never use staff commanderFetch', () => {
    for (const file of [
      'pages/commander/player/[tableNumber].js',
      'pages/commander/tablet/[tableNumber].js',
      'pages/commander/waitlist/status/[id].js',
    ]) {
      const src = read(file);
      expect(src, file).not.toMatch(/import[^;]*commanderFetch/);
      expect(src, file).not.toMatch(/\bcommanderFetch\s*\(/);
    }
    const playerSrc = read('pages/commander/player/[tableNumber].js');
    expect(playerSrc).not.toMatch(/\bplayers\.sort\s*\(/);
    expect(playerSrc).toContain('/api/commander/services/request');

    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).not.toContain('/api/commander/displays/heartbeat');
    expect(tabletSrc.indexOf('@import url')).toBeLessThan(tabletSrc.indexOf('* { box-sizing'));
  });

  it('check-in/[code].js passes resolvedVenueId into useCommanderSync and waitlist/status/[id].js wires arrive & leave', () => {
    const checkinSrc = read('pages/commander/check-in/[code].js');
    expect(checkinSrc).toContain('useCommanderSync(resolvedVenueId');
    expect(checkinSrc).toContain('activeSession?.session_id');

    const wlSrc = read('pages/commander/waitlist/status/[id].js');
    expect(wlSrc).toContain('/api/commander/waitlist/checkin');
    expect(wlSrc).not.toContain('/api/commander/waitlist/arrive');
    expect(wlSrc).toMatch(/self_leave: true }, 'DELETE'/);
    expect(wlSrc).toContain('if (!supabase || !router.isReady || !id) return;');
  });
});
