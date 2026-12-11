/**
 * Wave 4D Regression Tests: Announcements, Notifications, Streaming & Marketplace
 * Proves all P0 security, auth, sorting, and contract fixes in source.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

// ─── Shared Mocks ───────────────────────────────────────────────────────────
const mockAuth = {
  guardStaff: vi.fn(),
  guardWriteStaff: vi.fn(),
  verifyStaffSession: vi.fn(),
  getUser: vi.fn()
};

const mockSupabaseState = {
  tables: {},
  inserts: [],
  updates: [],
  deletes: [],
  queries: []
};

function makeQueryBuilder(table) {
  const ctx = { table, filters: [], op: 'select', payload: null };
  mockSupabaseState.queries.push(ctx);

  const builder = {
    select: () => builder,
    insert: (payload) => {
      ctx.op = 'insert';
      ctx.payload = payload;
      mockSupabaseState.inserts.push({ table, payload });
      return builder;
    },
    update: (payload) => {
      ctx.op = 'update';
      ctx.payload = payload;
      mockSupabaseState.updates.push({ table, payload });
      return builder;
    },
    delete: () => {
      ctx.op = 'delete';
      mockSupabaseState.deletes.push({ table });
      return builder;
    },
    eq: (col, val) => { ctx.filters.push({ op: 'eq', col, val }); return builder; },
    in: (col, vals) => { ctx.filters.push({ op: 'in', col, vals }); return builder; },
    is: (col, val) => { ctx.filters.push({ op: 'is', col, val }); return builder; },
    gte: (col, val) => { ctx.filters.push({ op: 'gte', col, val }); return builder; },
    lte: (col, val) => { ctx.filters.push({ op: 'lte', col, val }); return builder; },
    contains: (col, val) => { ctx.filters.push({ op: 'contains', col, val }); return builder; },
    order: () => builder,
    limit: () => builder,
    range: () => builder,
    maybeSingle: async () => {
      const resolver = mockSupabaseState.tables[table];
      if (typeof resolver === 'function') return resolver(ctx, 'maybeSingle');
      return resolver ?? { data: null, error: null };
    },
    then: (resolve, reject) => {
      const resolver = mockSupabaseState.tables[table];
      const out = typeof resolver === 'function' ? resolver(ctx, 'many') : (resolver ?? { data: [], error: null, count: 0 });
      return Promise.resolve(out).then(resolve, reject);
    }
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => makeQueryBuilder(table),
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null })
    }
  })
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: (...args) => mockAuth.guardStaff(...args),
  guardWriteStaff: (...args) => mockAuth.guardWriteStaff(...args),
  verifyStaffSession: (...args) => mockAuth.verifyStaffSession(...args),
  getUser: (...args) => mockAuth.getUser(...args)
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} }
}));

vi.mock('../../src/lib/commander/rateLimit', () => ({
  checkMemoryRateLimit: () => ({ allowed: true, retryAfter: 0 })
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn()
}));

vi.mock('../../src/lib/commander/twilio', () => ({
  sendSMS: vi.fn().mockResolvedValue({ success: true, messageId: 'SM_TEST' }),
  isTwilioConfigured: () => true
}));

vi.mock('../../src/lib/commander/notifications', () => ({
  normalizePhoneNumber: (p) => p,
  isSmsConfigured: () => true
}));

vi.mock('../../src/lib/commander/pushNotifications', () => ({
  isOneSignalConfigured: () => false
}));

function makeRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headersSent: false,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; this.headersSent = true; return this; }
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSupabaseState.tables = {};
  mockSupabaseState.inserts = [];
  mockSupabaseState.updates = [];
  mockSupabaseState.deletes = [];
  mockSupabaseState.queries = [];
});

// ─── ST-P0-1, ST-P0-4, ST-P0-5: Streaming Security & Contracts ───────────────
describe('Streaming APIs — ST-P0-1 cross-venue isolation, ST-P0-4, ST-P0-5', () => {
  it('GET /api/streaming denies cross-venue query param with 403 WRONG_VENUE', async () => {
    const { default: handler } = await import('../../pages/api/streaming/index.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });

    const req = { method: 'GET', query: { venue_id: '20' }, headers: {} };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('WRONG_VENUE');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('GET /api/streaming handles venue with 0 tables without querying commander_games.in([]) (ST-P0-5)', async () => {
    const { default: handler } = await import('../../pages/api/streaming/index.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_tables = { data: [], error: null };

    const req = { method: 'GET', query: { venue_id: '10' }, headers: {} };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.streams).toEqual([]);
    const gamesQueries = mockSupabaseState.queries.filter(q => q.table === 'commander_games');
    expect(gamesQueries).toHaveLength(0);
  });

  it('PATCH /api/streaming/[tableId]/config denies cross-venue table with 403 WRONG_VENUE', async () => {
    const { default: handler } = await import('../../pages/api/streaming/[tableId]/config.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_tables = { data: { id: 'tbl-99', venue_id: 20 }, error: null };

    const req = {
      method: 'PATCH',
      query: { tableId: 'tbl-99' },
      body: { venue_id: 10, platforms: ['youtube'], delay_minutes: 15, overlay_config: {} },
      headers: {}
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('WRONG_VENUE');
  });

  it('PATCH /api/streaming/[tableId]/config preserves explicit delay_minutes: 0 and enforces RFID lock', async () => {
    const { default: handler } = await import('../../pages/api/streaming/[tableId]/config.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_tables = { data: { id: 'tbl-1', venue_id: 10 }, error: null };
    mockSupabaseState.tables.commander_streams = (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return { data: { id: 's-1', ...ctx.payload }, error: null };
    };

    // Case 1: 0-minute delay allowed when RFID/Hole Cards is off
    const req1 = {
      method: 'PATCH',
      query: { tableId: 'tbl-1' },
      body: { venue_id: 10, platforms: ['youtube'], delay_minutes: 0, overlay_config: { showHoleCards: false } },
      headers: {}
    };
    const res1 = makeRes();
    await handler(req1, res1);
    expect(res1.statusCode).toBe(200);
    expect(res1.body?.data?.stream?.delay_minutes).toBe(0);

    // Case 2: Hole-Card Security Lock blocks < 15m delay
    const req2 = {
      method: 'PATCH',
      query: { tableId: 'tbl-1' },
      body: {
        venue_id: 10,
        platforms: ['youtube'],
        delay_minutes: 5,
        overlay_config: { showHoleCards: true, holeCardSecurityLock: true }
      },
      headers: {}
    };
    const res2 = makeRes();
    await handler(req2, res2);
    expect(res2.statusCode).toBe(400);
    expect(res2.body?.error?.code).toBe('SECURITY_DELAY_REQUIRED');
  });

  it('POST /api/streaming/[tableId]/start denies cross-venue table with 403 WRONG_VENUE', async () => {
    const { default: handler } = await import('../../pages/api/streaming/[tableId]/start.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_tables = { data: { id: 'tbl-99', venue_id: 20 }, error: null };

    const req = { method: 'POST', query: { tableId: 'tbl-99' }, body: { venue_id: 10 }, headers: {} };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('WRONG_VENUE');
  });

  it('POST /api/streaming/[tableId]/stop denies cross-venue table (403) and returns 404 when no active stream (ST-P0-4)', async () => {
    const { default: handler } = await import('../../pages/api/streaming/[tableId]/stop.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });

    // Cross-venue table
    mockSupabaseState.tables.commander_tables = { data: { id: 'tbl-99', venue_id: 20 }, error: null };
    const req1 = { method: 'POST', query: { tableId: 'tbl-99' }, body: {}, headers: {} };
    const res1 = makeRes();
    await handler(req1, res1);
    expect(res1.statusCode).toBe(403);
    expect(res1.body?.error?.code).toBe('WRONG_VENUE');

    // Same-venue table, no live stream (.maybeSingle returns { data: null, error: null })
    mockSupabaseState.tables.commander_tables = { data: { id: 'tbl-1', venue_id: 10 }, error: null };
    mockSupabaseState.tables.commander_streams = { data: null, error: null };
    const req2 = { method: 'POST', query: { tableId: 'tbl-1' }, body: {}, headers: {} };
    const res2 = makeRes();
    await handler(req2, res2);
    expect(res2.statusCode).toBe(404);
    expect(res2.body?.error?.code).toBe('NOT_FOUND');
  });
});

// ─── NT-P0-1: Notifications Staff-First Auth Precedence ─────────────────────
describe('Notifications APIs — NT-P0-1 staff session resolved before Bearer getUser', () => {
  it('GET /api/notifications/my scopes to venue_id for signed-in owner sending both headers', async () => {
    const { default: handler } = await import('../../pages/api/notifications/my.js');
    mockAuth.verifyStaffSession.mockResolvedValue({ staff: { id: 'owner-1', venue_id: 42, role: 'owner' } });
    mockAuth.getUser.mockResolvedValue({ id: 'user-owner-1' });
    mockSupabaseState.tables.commander_notifications = {
      data: [{ id: 'n1', venue_id: 42, notification_type: 'called_for_seat', message: 'Seat 3 Ready' }],
      error: null,
      count: 1
    };

    const req = {
      method: 'GET',
      query: {},
      headers: { 'x-staff-session': '{"user_id":"user-owner-1"}', authorization: 'Bearer jwt-token' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.scope).toBe('venue');
    expect(mockAuth.verifyStaffSession).toHaveBeenCalledTimes(1);
    expect(mockAuth.getUser).not.toHaveBeenCalled();
    const notifQuery = mockSupabaseState.queries.find(q => q.table === 'commander_notifications');
    expect(notifQuery.filters.some(f => f.col === 'venue_id' && f.val === 42)).toBe(true);
  });

  it('PATCH /api/notifications/[id] allows signed-in venue owner to mark venue notification read (no 403)', async () => {
    const { default: handler } = await import('../../pages/api/notifications/[id].js');
    mockAuth.verifyStaffSession.mockResolvedValue({ staff: { id: 'owner-1', venue_id: 42, role: 'owner' } });
    mockAuth.getUser.mockResolvedValue({ id: 'user-owner-1' });
    mockSupabaseState.tables.commander_notifications = (ctx) => {
      // 2026-12-09 (w5c): a VENUE notification is a room-addressed row
      // (player_id null). A row addressed to another player is that player's
      // to mark read; tests/unit/w5c-notification-unread-scope.test.js pins it.
      if (ctx.op === 'select') return { data: { id: 'n1', player_id: null, venue_id: 42 }, error: null };
      return { data: { id: 'n1', venue_id: 42, read_at: '2026-12-01T00:00:00Z' }, error: null };
    };

    const req = {
      method: 'PATCH',
      query: { id: 'n1' },
      body: { read_at: '2026-12-01T00:00:00Z' },
      headers: { 'x-staff-session': '{"user_id":"user-owner-1"}', authorization: 'Bearer jwt-token' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
  });

  it('POST /api/notifications/mark-all-read marks venue notifications when x-staff-session is valid', async () => {
    const { default: handler } = await import('../../pages/api/notifications/mark-all-read.js');
    mockAuth.verifyStaffSession.mockResolvedValue({ staff: { id: 'mgr-1', venue_id: 42, role: 'manager' } });
    mockAuth.getUser.mockResolvedValue({ id: 'user-mgr-1' });
    mockSupabaseState.tables.commander_notifications = { data: [{ id: 'n1' }, { id: 'n2' }], error: null };

    const req = {
      method: 'POST',
      query: {},
      body: {},
      headers: { 'x-staff-session': '{"id":"mgr-1"}', authorization: 'Bearer jwt-token' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.scope).toBe('venue');
    expect(res.body?.data?.updated_count).toBe(2);
    const updateQuery = mockSupabaseState.queries.find(q => q.table === 'commander_notifications');
    expect(updateQuery.filters.some(f => f.col === 'venue_id' && f.val === 42)).toBe(true);
  });
});

// ─── NT-P0-3: Announcements Priority Rank Sorting ───────────────────────────
describe('Announcements API — NT-P0-3 priority rank sorting', () => {
  it('sorts urgent -> high -> normal -> low instead of alphabetical ascending', async () => {
    const { sortAnnouncementsByPriority } = await import('../../pages/api/announcements.js');
    const unsorted = [
      { id: '1', priority: 'low', created_at: '2026-12-01T10:00:00Z' },
      { id: '2', priority: 'normal', created_at: '2026-12-01T11:00:00Z' },
      { id: '3', priority: 'urgent', created_at: '2026-12-01T09:00:00Z' },
      { id: '4', priority: 'high', created_at: '2026-12-01T12:00:00Z' },
      { id: '5', priority: 'urgent', created_at: '2026-12-01T13:00:00Z' }
    ];

    const sorted = sortAnnouncementsByPriority(unsorted);
    expect(sorted.map(a => a.id)).toEqual(['5', '3', '4', '2', '1']);
  });
});

// ─── AN-P0-2: Notifications Send Honors Channels & Preview ──────────────────
describe('Notifications Send API — AN-P0-2 channel filtering & preview count', () => {
  it('honors channels: ["in_app"] without firing SMS on announcement broadcast', async () => {
    const { default: handler } = await import('../../pages/api/notifications/send.js');
    mockAuth.guardWriteStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_waitlist = {
      data: [{ player_id: 'p1', player_phone: '5551234567', game_type: 'nlhe' }],
      error: null
    };
    mockSupabaseState.tables.commander_player_sessions = { data: [], error: null };
    mockSupabaseState.tables.commander_table_sessions = { data: [], error: null };
    mockSupabaseState.tables.commander_games = { data: [], error: null };
    mockSupabaseState.tables.commander_notifications = (ctx) => ({
      data: Array.isArray(ctx.payload) ? ctx.payload.map((r, i) => ({ id: `n-${i}`, ...r })) : [{ id: 'n-0', ...ctx.payload }],
      error: null
    });

    const req = {
      method: 'POST',
      headers: { 'x-forwarded-for': '127.0.0.10' },
      body: {
        venue_id: 10,
        type: 'announcement',
        target: 'waitlist',
        channels: ['in_app'],
        message: 'New 2/5 NLH Table Opening'
      }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.sent_count).toBe(1);
    const insertedChannels = mockSupabaseState.inserts
      .filter(i => i.table === 'commander_notifications')
      .flatMap(i => Array.isArray(i.payload) ? i.payload : [i.payload])
      .map(row => row.channel);
    expect(insertedChannels).toEqual(['in_app']);
  });

  it('GET ?preview=1 returns live audience reach count', async () => {
    const { default: handler } = await import('../../pages/api/notifications/send.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_waitlist = {
      data: [
        { player_id: 'p1', player_phone: '5551112222', game_type: 'nlhe' },
        { player_id: 'p2', player_phone: null, game_type: 'plo' }
      ],
      error: null
    };
    mockSupabaseState.tables.commander_player_sessions = { data: [], error: null };
    mockSupabaseState.tables.commander_table_sessions = { data: [], error: null };
    mockSupabaseState.tables.commander_games = { data: [], error: null };

    const req = { method: 'GET', query: { preview: '1', target: 'waitlist', venue_id: '10' }, headers: {} };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.recipient_count).toBe(2);
  });
});

// ─── MK-P0-2, MK-P0-3, MK-P0-7: Marketplace Fixes ───────────────────────────
describe('Marketplace APIs — MK-P0-2 date validation, MK-P0-3 start_time, MK-P0-7 PIN auth', () => {
  it('POST /api/marketplace/equipment/[id]/rent rejects end_date < start_date (400 INVALID_DATES)', async () => {
    const { default: handler } = await import('../../pages/api/marketplace/equipment/[id]/rent.js');
    mockAuth.guardWriteStaff.mockResolvedValue({ id: 'pin-staff-1', venue_id: 10, role: 'manager' });

    const req = {
      method: 'POST',
      query: { id: 'eq-1' },
      headers: {},
      body: { venue_id: 10, start_date: '2026-12-10', end_date: '2026-12-08' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body?.error?.code).toBe('INVALID_DATES');
  });

  it('POST /api/marketplace/equipment works for PIN staff without Bearer JWT (MK-P0-7)', async () => {
    const { default: handler } = await import('../../pages/api/marketplace/equipment.js');
    mockAuth.guardStaff.mockResolvedValue({ id: 'pin-staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_equipment_rentals = (ctx) => ({
      data: { id: 'eq-new', ...ctx.payload },
      error: null
    });

    const req = {
      method: 'POST',
      headers: {}, // No Authorization Bearer header!
      body: { name: 'Deckmate Shuffler', category: 'Shufflers', daily_rate: 150, weekly_rate: 750 }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body?.data?.equipment?.vendor_id).toBe('pin-staff-1');
  });

  it('POST /api/marketplace/dealers/[id]/book persists start_time in booking notes (MK-P0-3)', async () => {
    const { default: handler } = await import('../../pages/api/marketplace/dealers/[id]/book.js');
    mockAuth.guardWriteStaff.mockResolvedValue({ id: 'pin-staff-1', venue_id: 10, role: 'manager' });
    mockSupabaseState.tables.commander_dealer_marketplace = {
      data: { id: 'd-1', name: 'Alex River', hourly_rate: 30, status: 'active' },
      error: null
    };
    mockSupabaseState.tables.commander_dealer_bookings = (ctx) => ({
      data: { id: 'bk-1', ...ctx.payload },
      error: null
    });

    const req = {
      method: 'POST',
      query: { id: 'd-1' },
      headers: {},
      body: { venue_id: 10, date: '2026-12-15', start_time: '19:30', hours: 6, notes: 'High Stakes PLO' }
    };
    const res = makeRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.start_time).toBe('19:30');
    const bookingInsert = mockSupabaseState.inserts.find(i => i.table === 'commander_dealer_bookings');
    expect(bookingInsert?.payload?.notes).toContain('Start Time: 19:30');
    expect(bookingInsert?.payload?.notes).toContain('High Stakes PLO');
  });
});

// ─── Static Guardrails Across All 4 Wave 4D Pages ───────────────────────────
describe('Wave 4D Pages — UI resilience, NT-P0-2 type lookup, and no native confirm/alert', () => {
  const pages = [
    'pages/commander/announcements.js',
    'pages/commander/notifications.js',
    'pages/commander/streaming.js',
    'pages/commander/marketplace.js'
  ];

  it('none of the 4 pages use native confirm() or alert() and all use ConfirmModal + PageBar + apiShape', () => {
    for (const p of pages) {
      const src = readFileSync(join(ROOT, p), 'utf8');
      expect(src, `${p} must not use native confirm()`).not.toMatch(/\bconfirm\s*\(/);
      expect(src, `${p} must not use native alert()`).not.toMatch(/\balert\s*\(/);
      expect(src, `${p} must import apiShape`).toMatch(/from ['"][./]+src\/lib\/commander\/apiShape['"]/);
      expect(src, `${p} must use PageBar`).toMatch(/<PageBar\b/);
      expect(src, `${p} must render SEOHead`).toMatch(/<SEOHead\b/);
      expect(src, `${p} must mount ConfirmDialog`).toMatch(/<ConfirmDialog\b/);
    }
  });

  it('notifications.js reads n.notification_type || n.type (NT-P0-2)', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/notifications.js'), 'utf8');
    // 2026-12-11: the lookup moved to notificationDisplayType (requested type first).
    const lib = readFileSync(join(ROOT, 'src/lib/commander/notificationSendResult.js'), 'utf8');
    expect(lib).toMatch(/n\?\.notification_type\s*\|\|\s*n\?\.type/);
    expect(src).toContain('notificationDisplayType(n)');
    expect(src).toContain('dealer_booking_request');
    expect(src).toContain('equipment_rental_request');
  });
});
