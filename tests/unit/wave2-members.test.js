/**
 * Wave 2B Regression Tests: Members, Detail, Import & Plans
 * Pins every P0 bug fix and P1 Table Captain 1:1+ upgrade across:
 *   - pages/api/members/search.js
 *   - pages/api/members/index.js
 *   - pages/api/members/[id].js
 *   - pages/api/members/scan.js
 *   - pages/api/members/checkin.js
 *   - pages/api/members/import.js
 *   - pages/api/membership-plans.js
 *   - pages/commander/members.js
 *   - pages/commander/members/[id].js
 *   - pages/commander/member-import.js
 *   - pages/commander/membership-plans.js
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─── Shared mutable mock state ───
let mockStaffAuth = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Floor Boss' };
let mockManagerAuth = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Floor Boss' };
let mockTables = {};
let mockInserts = [];
let mockUpdates = [];
const mockCardRpc = vi.fn();
const { mockAuditLog } = vi.hoisted(() => ({ mockAuditLog: vi.fn() }));

function createChain(tableName) {
  const state = {
    table: tableName,
    op: 'select',
    payload: null,
    eqs: [],
    predicates: [],
    ilikes: [],
    ins: [],
  };

  const resolve = () => {
    const handler = mockTables[tableName];
    if (typeof handler === 'function') return handler(state);
    if (handler !== undefined) return handler;
    return { data: [], error: null, count: 0 };
  };

  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn((col, val) => { state.eqs.push([col, val]); return chain; }),
    neq: vi.fn(() => chain),
    ilike: vi.fn((col, val) => { state.ilikes.push([col, val]); return chain; }),
    in: vi.fn((col, vals) => { state.ins.push([col, vals]); return chain; }),
    is: vi.fn((...args) => { state.predicates.push(['is', ...args]); return chain; }),
    not: vi.fn((...args) => { state.predicates.push(['not', ...args]); return chain; }),
    or: vi.fn(expression => { (state.orFilters ||= []).push(expression); return chain; }),
    gt: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    lt: vi.fn(() => chain),
    lte: vi.fn(() => chain),
    order: vi.fn((...args) => { (state.orders ||= []).push(args); return chain; }),
    range: vi.fn((from, to) => { state.range = [from, to]; return chain; }),
    limit: vi.fn(() => chain),
    insert: vi.fn((payload) => {
      state.op = 'insert';
      state.payload = payload;
      mockInserts.push({ table: tableName, payload });
      return chain;
    }),
    update: vi.fn((payload) => {
      state.op = 'update';
      state.payload = payload;
      mockUpdates.push({ table: tableName, payload, eqs: [...state.eqs] });
      return chain;
    }),
    maybeSingle: vi.fn(async () => {
      const r = resolve();
      if (Array.isArray(r.data)) return { data: r.data[0] ?? null, error: r.error ?? null };
      return { data: r.data ?? null, error: r.error ?? null };
    }),
    then: (onFulfilled, onRejected) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (tableName) => createChain(tableName), rpc: (...args) => mockCardRpc(...args),
  }),
}));

// Audit uses its own shared-package client; these route tests retain the real
// staff-action adapter but replace its external audit write with a spy.
vi.mock('../../src/lib/commander/audit', () => ({ logAudit: mockAuditLog }));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockStaffAuth) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return mockStaffAuth;
  }),
  guardManager: vi.fn(async (_req, res, venueId = null) => {
    if (!mockManagerAuth) {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
      return null;
    }
    if (venueId && String(mockManagerAuth.venue_id) !== String(venueId)) {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' } });
      return null;
    }
    return mockManagerAuth;
  }),
  guardWriteStaff: vi.fn(async (req, res) => {
    if (req.method === 'GET') return true;
    if (!mockStaffAuth) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return mockStaffAuth;
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

function makeReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const resHeaders = {};
  const res = {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader: vi.fn((k, v) => { resHeaders[k.toLowerCase()] = v; }),
    getHeader: (k) => resHeaders[k.toLowerCase()],
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  const req = { method, query, body, headers };
  return { req, res, resHeaders };
}

beforeEach(() => {
  mockStaffAuth = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Floor Boss' };
  mockManagerAuth = { id: 'staff-1', venue_id: 101, role: 'manager', display_name: 'Floor Boss' };
  mockTables = {};
  mockInserts = [];
  mockUpdates = [];
  mockAuditLog.mockReset().mockResolvedValue(null);
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. pages/api/members/search.js
// ═══════════════════════════════════════════════════════════════════════════
describe('pages/api/members/search.js (Security & RG P0)', () => {
  it('blocks unauthenticated requests with 401 (no public PII dump)', async () => {
    const { default: handler } = await import('../../pages/api/members/search.js');
    mockStaffAuth = null;
    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '101', q: 'john' } });
    await handler(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects cross-venue search requests with 403', async () => {
    const { default: handler } = await import('../../pages/api/members/search.js');
    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '999', q: 'john' } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('returns both same-name cards and never attaches one to an unlinked staff namesake', async () => {
    const { default: handler } = await import('../../pages/api/members/search.js');
    mockTables.commander_staff = { data: [{ id: 'staff-a', display_name: 'Alex Doe', role: 'floor' }] };
    const cards = ['101','102'].map(member_number => ({ id: 'card-' + member_number, first_name: 'Alex', last_name: 'Doe', member_number }));
    mockTables.commander_members = { data: cards };
    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '101', q: 'Alex Doe' } });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.find(m => m.id === 'staff-a').member_number).toBeNull();
    expect(res.body.data.filter(m => !m._is_staff).map(m => m.member_number)).toEqual(['101','102']);
  });
  it('returns user_id, qr_code, and ban/exclusion flags and NEVER inserts on GET', async () => {
    const { default: handler } = await import('../../pages/api/members/search.js');
    mockTables.commander_staff = {
      data: [{ id: 'st-1', display_name: 'Alice Owner', role: 'owner', user_id: 'u-alice', is_active: true }],
      error: null,
    };
    mockTables.commander_members = (state) => {
      if (state.op === 'insert') return { data: null, error: new Error('INSERT forbidden on GET') };
      if (state.ilikes.length > 0 && state.ilikes.some(([c]) => c === 'first_name')) {
        return { data: null, error: null };
      }
      return {
        data: [
          {
            id: 'mem-1',
            user_id: 'auth-u-1',
            first_name: 'Bob',
            last_name: 'Excluded',
            phone: '5551234567',
            email: 'bob@example.com',
            membership_tier: 'monthly',
            membership_status: 'banned',
            qr_code: 'CMD-101-abc12345',
            member_number: 'CLUB-00001',
            comp_balance: 15,
            time_balance_minutes: 60,
          },
        ],
        error: null,
      };
    };
    const futureExclusionExpiry = `${new Date().getUTCFullYear() + 2}-01-01T00:00:00.000Z`;
    mockTables.commander_self_exclusions = {
      data: [
        {
          id: 'ex-1',
          player_id: 'auth-u-1',
          venue_id: 101,
          reason: 'Self Requested',
          expires_at: futureExclusionExpiry,
          lifted_at: null,
        },
      ],
      error: null,
    };

    const { req, res, resHeaders } = makeReqRes({ method: 'GET', query: { venue_id: '101', q: 'Bob' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(resHeaders['cache-control']).toBe('private, no-store');
    expect(mockInserts).toEqual([]); // ZERO DB inserts on GET!
    const bob = res.body.data.find((r) => r.id === 'mem-1');
    expect(bob).toBeTruthy();
    expect(bob.user_id).toBe('auth-u-1');
    expect(bob.qr_code).toBe('CMD-101-abc12345');
    expect(bob.is_banned).toBe(true);
    expect(bob.is_excluded).toBe(true);
    expect(bob.exclusion_expires_at).toBe(futureExclusionExpiry);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. pages/api/members/index.js & pages/api/members/[id].js
// ═══════════════════════════════════════════════════════════════════════════
describe('pages/api/members/index.js & [id].js (PII Preservation & DATE Coercion P0)', () => {
  it.each([
    ['all', []], ['hide', [['is', 'test_batch', null]]], ['only', [['not', 'test_batch', 'is', null]]],
  ])('applies the %s test-data predicate before paginating members', async (filter, expected) => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    let observed;
    mockTables.commander_members = state => { observed = state; return { data: [], error: null, count: 51 }; };
    const { req, res } = makeReqRes({ query: { venue_id: 101, test_data: filter, page: 2, limit: 50 } });
    await handler(req, res);
    expect(observed.predicates).toEqual(expected);
    expect(observed.range).toEqual([50, 99]);
  });

  it('filters active plans before pagination and preserves account-only lookups', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    let observed;
    mockTables.commander_members = state => { observed = state; return { data: [], count: 0 }; };
    for (const query of [{ status: 'active', current_plan: 'true' }, { expiring_soon: 'true' }, { status: 'active' }]) {
      const { req, res } = makeReqRes({ query: { venue_id: 101, ...query } });
      await handler(req, res);
      expect(res.statusCode).toBe(200);
      expect(observed.eqs).toContainEqual(['membership_status', 'active']);
      if (query.current_plan || query.expiring_soon) {
        expect(observed.ins).toContainEqual(['membership_tier', ['daily', 'weekly', 'monthly', 'yearly', 'vip']]);
      } else {
        expect(observed.ins).toEqual([]);
      }
      if (query.current_plan) expect(observed.orFilters[0]).toMatch(/^membership_expires.gt.*membership_tier.eq.vip/);
    }
  });

  it('keeps punctuation in directory searches and searches across both name columns', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    let observed;
    mockTables.commander_members = state => { observed = state; return { data: [], count: 0 }; };
    for (const search of ['alex.doe+desk@example.com', 'Ann (Jo), Jr.', 'A_10%*']) {
      const { req, res } = makeReqRes({ query: { venue_id: 101, search } });
      await handler(req, res);
      expect(res.statusCode).toBe(200);
      expect(observed.orFilters[0]).toContain(`email.imatch."***=${search}"`);
    }
    const { req, res } = makeReqRes({ query: { venue_id: 101, search: 'Mary Jane Doe' } });
    await handler(req, res);
    expect(observed.orFilters[0]).toContain(
      'and(or(first_name.imatch."***=Mary",last_name.imatch."***=Mary"),or(first_name.imatch."***=Jane",last_name.imatch."***=Jane"),or(first_name.imatch."***=Doe",last_name.imatch."***=Doe"))'
    );
  });

  it('uses a real sort column and stable ID tie-breaker for an unknown sort option', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    let observed;
    mockTables.commander_members = state => { observed = state; return { data: [], count: 0 }; };
    const { req, res } = makeReqRes({ query: { venue_id: 101, sort: 'toString', dir: 'asc' } });
    await handler(req, res);
    expect(observed.orders).toEqual([
      ['created_at', { ascending: true, nullsFirst: false }], ['id', { ascending: true }],
    ]);
  });

  it('sends the normal API error if the directory data source rejects', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    mockTables.commander_members = () => { throw new Error('Directory unavailable'); };
    const { req, res } = makeReqRes({ query: { venue_id: 101 } });
    await handler(req, res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Internal Server Error' });
  });

  it('GET /api/members preserves date_of_birth, id_number, id_type, id_state, id_expiry', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    mockTables.commander_members = {
      data: [
        {
          id: 'mem-1',
          venue_id: 101,
          first_name: 'Jane',
          last_name: 'Doe',
          date_of_birth: '1990-04-12',
          id_type: 'drivers_license',
          id_number: 'DL-998877',
          id_state: 'TX',
          id_expiry: '2029-04-12',
          membership_status: 'active',
        },
      ],
      count: 1,
      error: null,
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '101' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const m = res.body.data.members[0];
    expect(m.date_of_birth).toBe('1990-04-12');
    expect(m.id_number).toBe('DL-998877');
    expect(m.id_type).toBe('drivers_license');
    expect(m.id_state).toBe('TX');
    expect(m.id_expiry).toBe('2029-04-12');
  });

  it('POST /api/members coerces empty DATE strings to null and preserves supplied member_number', async () => {
    const { default: handler } = await import('../../pages/api/members/index.js');
    mockTables.commander_members = (state) => {
      if (state.op === 'insert') return { data: { id: 'mem-new', ...state.payload }, error: null };
      return { data: [], error: null, count: 0 };
    };

    const { req, res } = makeReqRes({
      method: 'POST',
      body: {
        venue_id: 101,
        first_name: 'Chris',
        last_name: 'Moneymaker',
        member_number: 'VIP-007',
        date_of_birth: '',
        id_expiry: '   ',
        waiver_accepted: true,
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(mockInserts[0].payload.member_number).toBe('VIP-007');
    expect(mockInserts[0].payload.date_of_birth).toBeNull();
    expect(mockInserts[0].payload.id_expiry).toBeNull();
  });

  it('PUT /api/members/[id] coerces empty strings for DATE columns to null (never HTTP 500)', async () => {
    const { default: handler } = await import('../../pages/api/members/[id].js');
    mockTables.commander_members = (state) => {
      if (state.op === 'update') return { data: { id: 'mem-1', ...state.payload }, error: null };
      return { data: { id: 'mem-1', venue_id: 101, time_balance_minutes: 60 }, error: null };
    };

    const { req, res } = makeReqRes({
      method: 'PUT',
      query: { id: 'mem-1' },
      body: {
        phone: '555-000-1111',
        date_of_birth: '',
        id_expiry: '',
        membership_expires: '',
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mockUpdates[0].payload.date_of_birth).toBeNull();
    expect(mockUpdates[0].payload.id_expiry).toBeNull();
    expect(mockUpdates[0].payload.membership_expires).toBeNull();
  });

  it('PUT /api/members/[id] rejects malformed dates with 400 and supports time_balance_delta', async () => {
    const { default: handler } = await import('../../pages/api/members/[id].js');
    mockTables.commander_members = (state) => {
      if (state.op === 'update') return { data: { id: 'mem-1', ...state.payload }, error: null };
      return { data: { id: 'mem-1', venue_id: 101, time_balance_minutes: 90 }, error: null };
    };

    const bad = makeReqRes({ method: 'PUT', query: { id: 'mem-1' }, body: { date_of_birth: 'not-a-date' } });
    await handler(bad.req, bad.res);
    expect(bad.res.statusCode).toBe(400);

    mockCardRpc.mockResolvedValueOnce({ data: { member: { id: 'mem-1', time_balance_minutes: 150 }, receipt: {} } });
    const delta = makeReqRes({ method: 'PUT', query: { id: 'mem-1' }, body: { time_balance_delta: 60 } });
    await handler(delta.req, delta.res);
    expect(delta.res.statusCode).toBe(200);
    expect(mockCardRpc).toHaveBeenCalledWith('commander_adjust_card_minutes', expect.objectContaining({ p_delta: 60, p_member: 'mem-1', p_venue: 101 }));
    expect(delta.res.body.data.member.time_balance_minutes).toBe(150);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. pages/api/members/scan.js
// ═══════════════════════════════════════════════════════════════════════════
describe('pages/api/members/scan.js (Banned/Suspended Refusal & URL QR Payload P0)', () => {
  it('rejects another club’s printed card before recording any visit', async () => {
    const { default: handler } = await import('../../pages/api/members/scan.js');
    const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, qr_code: '/check-in/CMD-999-valid' } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CARD_OTHER_VENUE');
    expect(mockUpdates).toEqual([]);
  });
  it('extracts code from /check-in/<code> URLs and raw codes cleanly', async () => {
    const { parseScanPayload } = await import('../../pages/api/members/scan.js');
    expect(parseScanPayload('https://commander.smarter.poker/check-in/CMD-101-abcd1234')).toBe('CMD-101-abcd1234');
    expect(parseScanPayload('/check-in/CLUB-00042?src=card')).toBe('CLUB-00042');
    expect(parseScanPayload('CMD-101-xyz98765')).toBe('CMD-101-xyz98765');
  });

  it('refuses banned and suspended members with 403 WITHOUT incrementing total_visits', async () => {
    const { default: handler } = await import('../../pages/api/members/scan.js');
    mockTables.commander_members = {
      data: [{ id: 'mem-ban', venue_id: 101, qr_code: 'CMD-101-ban', membership_status: 'banned', total_visits: 5 }],
      error: null,
    };

    const bannedCall = makeReqRes({
      method: 'POST',
      body: { qr_code: '/check-in/CMD-101-ban', venue_id: 101 },
    });
    await handler(bannedCall.req, bannedCall.res);
    expect(bannedCall.res.statusCode).toBe(403);
    expect(bannedCall.res.body.code).toBe('MEMBER_BANNED');
    expect(mockUpdates).toEqual([]); // Must NOT record a visit

    mockTables.commander_members = {
      data: [{ id: 'mem-sus', venue_id: 101, qr_code: 'CMD-101-sus', membership_status: 'suspended', total_visits: 3 }],
      error: null,
    };
    const susCall = makeReqRes({
      method: 'POST',
      body: { qr_code: 'CMD-101-sus', venue_id: 101 },
    });
    await handler(susCall.req, susCall.res);
    expect(susCall.res.statusCode).toBe(403);
    expect(susCall.res.body.code).toBe('MEMBER_SUSPENDED');
    expect(mockUpdates).toEqual([]);
  });

  it('enforces venue_id ownership on scan (403 cross-venue)', async () => {
    const { default: handler } = await import('../../pages/api/members/scan.js');
    const { req, res } = makeReqRes({ method: 'POST', body: { qr_code: 'CMD-999-abc', venue_id: 999 } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. pages/api/members/import.js (Batch Import P0/P1)
// ═══════════════════════════════════════════════════════════════════════════
describe('pages/api/members/import.js (Server-Side Batch Import P0/P1)', () => {
  it('blocks non-managers via guardManager', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockManagerAuth = null;
    const { req, res } = makeReqRes({
      method: 'POST',
      body: { venue_id: 101, rows: [{ first_name: 'A', last_name: 'B' }] },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('imports >30 rows in one batch, preserves member_number, and skips duplicates cleanly', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockManagerAuth = { id: 'staff-1', venue_id: 101, role: 'owner', display_name: 'Floor Boss' };
    mockTables.poker_venues = { data: { name: 'Austin Card Club' }, error: null };
    mockTables.commander_members = (state) => {
      if (state.op === 'insert') {
        return { data: state.payload.map((r, i) => ({ id: `new-${i}`, ...r })), error: null };
      }
      return {
        data: [{ id: 'ex-1', first_name: 'Existing', last_name: 'Player', email: 'ex@test.com', member_number: 'CLUB-00001' }],
        error: null,
      };
    };

    const rows = [
      { first_name: 'Existing', last_name: 'Player', email: 'ex@test.com', member_number: 'CLUB-00001' },
      ...Array.from({ length: 45 }, (_, i) => ({
        first_name: `Player${i}`,
        last_name: `Test${i}`,
        member_number: `CUSTOM-${100 + i}`,
        date_of_birth: '05/14/1990',
        membership_status: 'active',
        time_balance_minutes: '60',
        comp_balance: '12.50',
      })),
    ];

    const { req, res } = makeReqRes({
      method: 'POST',
      body: { venue_id: 101, rows, on_duplicate: 'skip', dry_run: false },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.imported).toBe(45);
    expect(res.body.data.skipped).toBe(1);
    expect(res.body.data.updated).toBe(0);
    expect(mockInserts[0].payload).toHaveLength(45);
    expect(mockInserts[0].payload[0].member_number).toBe('CUSTOM-100');
    expect(mockInserts[0].payload[0].date_of_birth).toBe('1990-05-14');
    expect(mockInserts[0].payload[0].time_balance_minutes).toBe(60);
    expect(mockInserts[0].payload[0].comp_balance).toBe(12.5);
  });

  it('rejects malformed imported balances before either a preview or update can alter the member', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockTables.commander_members = { data: [{ id: 'ex', first_name: 'Existing', last_name: 'Player' }], error: null };
    const rows = [
      { time_balance_minutes: 'not a number' }, { time_balance_minutes: '12h 30m' },
      { comp_balance: '$' }, { comp_balance: '2,5' },
    ].map(balance => ({ first_name: 'Existing', last_name: 'Player', ...balance }));
    for (const dry_run of [true, false]) {
      const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows, on_duplicate: 'update', dry_run } });
      await handler(req, res);
      expect(res.body.data.errors.map(error => error.row)).toEqual([1, 2, 3, 4]);
      expect(mockUpdates).toHaveLength(0);
      expect(mockInserts).toHaveLength(0);
    }
  });

  it('requires consistent member identities before updating a duplicate and preserves valid formatted values', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockManagerAuth = { id: 'staff-1', venue_id: 101, role: 'owner', display_name: 'Floor Boss' };
    const existing = [
      { id: 'a', first_name: 'Sam', last_name: 'River', member_number: '10', email: 'a@example.com' },
      { id: 'b', first_name: 'Sam', last_name: 'River', member_number: '20', email: 'b@example.com' },
    ];
    mockTables.commander_members = state => state.op === 'update'
      ? { data: [{ id: 'a' }], error: null } : { data: existing, error: null };
    const rows = [
      { first_name: 'Sam', last_name: 'River' },
      { first_name: 'Sam', last_name: 'River', member_number: '10', email: 'b@example.com' },
      { first_name: 'Sam', last_name: 'River', member_number: '10', time_balance_minutes: '1,200', comp_balance: '$1,234.50' },
    ];
    for (const dry_run of [true, false]) {
      const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows, on_duplicate: 'update', dry_run } });
      await handler(req, res);
      expect(res.body.data.errors.map(error => error.row)).toEqual([1, 2]);
      expect(dry_run ? res.body.data.would_update : res.body.data.updated).toBe(1);
    }
    expect(mockUpdates).toHaveLength(1);
    expect(mockUpdates[0].payload).toMatchObject({ time_balance_minutes: 1200, comp_balance: 1234.5 });
  });

  it('refuses uncorroborated CSV identifiers on a namesake and allows confirmed-number email corrections', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    const name = { first_name: 'Sam', last_name: 'River' };
    const member = { ...name, id: 'a', member_number: '10', email: 'old@example.com' };
    mockTables.commander_members = () => ({ data: [member], error: null });
    const rows = [
      { ...name, member_number: '90', comp_balance: 100 },
      { ...name, member_number: '90', email: member.email },
      { ...name, email: 'other@example.com', id_number: 'different' },
      { ...name, member_number: '10', email: 'corrected@example.com' },
    ];
    for (const dry_run of [true, false]) {
      const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows, on_duplicate: 'update', dry_run } });
      await handler(req, res);
      expect(res.body.data.errors.map(error => error.row)).toEqual([1, 2, 3]);
      expect(dry_run ? res.body.data.would_update : res.body.data.updated).toBe(1);
    }
    expect(mockUpdates).toHaveLength(1);
    expect(mockUpdates[0].payload.email).toBe('corrected@example.com');
  });

  it('preserves the exported membership expiry instant and refuses to downgrade a paid duplicate without an expiry', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockTables.commander_members = state => state.op === 'update'
      ? { data: [{ id: 'ex' }], error: null }
      : { data: [{ id: 'ex', first_name: 'Existing', last_name: 'Player' }], error: null };
    const row = { first_name: 'Existing', last_name: 'Player', membership_tier: 'yearly' };
    const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows: [
      row, { ...row, membership_expires: '2027-01-12T00:00:00.000Z' },
    ], on_duplicate: 'update' } });
    await handler(req, res);
    expect(res.body.data.errors.map(error => error.row)).toEqual([1]);
    expect(mockUpdates).toHaveLength(1);
    expect(mockUpdates[0].payload).toMatchObject({ membership_tier: 'yearly', membership_expires: '2027-01-12T00:00:00.000Z' });
  });

  it('does not replay an insert after a database transport failure', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockTables.commander_members = state => state.op === 'insert'
      ? { data: null, error: { message: 'Connection lost' } }
      : { data: [], error: null };
    const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows: [{ first_name: 'New', last_name: 'Player' }] } });
    await handler(req, res);
    expect(res.statusCode).toBe(500);
    expect(mockInserts).toHaveLength(1);
  });

  it('reports when an existing member disappears before the update', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    const row = { first_name: 'Gone', last_name: 'Member' };
    mockTables.commander_members = state => ({ data: state.op === 'update' ? [] : [{ id: 'gone', ...row }], error: null });
    const { req, res } = makeReqRes({ method: 'POST', body: { venue_id: 101, rows: [row], on_duplicate: 'update' } });
    await handler(req, res);
    expect(res.body.data.updated).toBe(0);
    expect(res.body.data.errors).toMatchObject([{ row: 1, name: 'Gone Member' }]);
  });

  it('supports on_duplicate: update and dry_run: true without writing', async () => {
    const { default: handler } = await import('../../pages/api/members/import.js');
    mockTables.poker_venues = { data: { name: 'Austin Card Club' }, error: null };
    mockTables.commander_members = (state) => {
      if (state.op === 'update') return { data: { id: 'ex-1' }, error: null };
      return {
        data: [{ id: 'ex-1', first_name: 'Existing', last_name: 'Player', email: 'ex@test.com', member_number: 'CLUB-00001' }],
        error: null,
      };
    };

    const dry = makeReqRes({
      method: 'POST',
      body: {
        venue_id: 101,
        rows: [{ first_name: 'Existing', last_name: 'Player', phone: '555-999-0000' }],
        on_duplicate: 'update',
        dry_run: true,
      },
    });
    await handler(dry.req, dry.res);
    expect(dry.res.statusCode).toBe(200);
    expect(dry.res.body.data.dry_run).toBe(true);
    expect(dry.res.body.data.would_update).toBe(1);
    expect(mockUpdates).toEqual([]);
    expect(mockInserts).toEqual([]);

    const commit = makeReqRes({
      method: 'POST',
      body: {
        venue_id: 101,
        rows: [{ first_name: 'Existing', last_name: 'Player', phone: '555-999-0000' }],
        on_duplicate: 'update',
        dry_run: false,
      },
    });
    await handler(commit.req, commit.res);
    expect(commit.res.statusCode).toBe(200);
    expect(commit.res.body.data.updated).toBe(1);
    expect(mockUpdates).toHaveLength(1);
    expect(mockUpdates[0].payload.phone).toBe('555-999-0000');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. pages/api/membership-plans.js
// ═══════════════════════════════════════════════════════════════════════════
describe('pages/api/membership-plans.js (Manager Auth, Allowlist & Subscriber Counts P0/P1)', () => {
  it('blocks non-managers on PUT/POST/DELETE via guardManager', async () => {
    const { default: handler } = await import('../../pages/api/membership-plans.js');
    mockManagerAuth = null;
    const { req, res } = makeReqRes({
      method: 'PUT',
      query: { venue_id: '101', id: 'plan-1' },
      body: { price_monthly: 50 },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('strips non-allowlisted fields on PUT (prevents mass-assignment)', async () => {
    const { default: handler } = await import('../../pages/api/membership-plans.js');
    mockTables.commander_membership_plans = (state) => {
      if (state.op === 'update') return { data: { id: 'plan-1', ...state.payload }, error: null };
      return { data: [], error: null };
    };

    const { req, res } = makeReqRes({
      method: 'PUT',
      query: { venue_id: '101', id: 'plan-1' },
      body: {
        name: 'Gold Monthly',
        price_monthly: 39.99,
        comp_multiplier: 1.5,
        venue_id: 999,
        tier: 'hacked',
        secret_flag: true,
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    const upd = mockUpdates[0].payload;
    expect(upd.name).toBe('Gold Monthly');
    expect(upd.price_monthly).toBe(39.99);
    expect(upd.comp_multiplier).toBe(1.5);
    expect(upd.venue_id).toBeUndefined();
    expect(upd.tier).toBeUndefined();
    expect(upd.secret_flag).toBeUndefined();
    expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 101,
      action: 'membership_plan_update',
      actionCategory: 'settings',
      targetType: 'membership_plan',
      targetId: 'plan-1',
      changes: {
        updated_fields: expect.arrayContaining(['name', 'price_monthly', 'comp_multiplier']),
      },
    }));
  });

  it('counts paid plans and excludes legacy rewards stock on GET', async () => {
    const { default: handler } = await import('../../pages/api/membership-plans.js');
    mockTables.commander_membership_plans = {
      data: [
        { id: 'p-1', venue_id: 101, tier: 'monthly', name: 'Monthly', price_monthly: 25, is_active: true },
        { id: 'p-2', venue_id: 101, tier: 'vip', name: 'VIP', price_yearly: 499, is_active: true },
      ],
      error: null,
    };
    mockTables.commander_members = {
      data: [
        { membership_tier: 'monthly' },
        { membership_tier: 'monthly' },
        { membership_tier: 'vip' },
      ],
      error: null,
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '101' } });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.plans.find((p) => p.tier === 'monthly').active_member_count).toBe(2);
    expect(res.body.data.plans.find((p) => p.tier === 'vip')).toBeUndefined();
    expect(res.body.data.member_counts.vip).toBe(1);
  });

  it('auto-seeds default Monthly Membership plan at $30 per month for a new venue', async () => {
    const { default: handler } = await import('../../pages/api/membership-plans.js');
    let insertedRows = null;
    mockTables.commander_membership_plans = (state) => {
      if (state.op === 'insert') {
        insertedRows = state.payload;
        return { data: state.payload.map((p, idx) => ({ id: `seed-${idx}`, ...p })), error: null };
      }
      return { data: [], count: 0, error: null };
    };
    mockTables.commander_members = { data: [], error: null };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '101', include_inactive: 'true' } });
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(insertedRows)).toBe(true);
    const monthly = insertedRows.find((p) => p.tier === 'monthly');
    expect(monthly).toBeDefined();
    expect(monthly.price_monthly).toBe(30);
    expect(res.body.data.plans.find((p) => p.tier === 'monthly').price_monthly).toBe(30);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. Client Pages & Parser Contracts
// ═══════════════════════════════════════════════════════════════════════════
describe('Wave 2B Page Contracts & CSV Parser', () => {
  it('member-import parseCSV handles UTF-8 BOM, escaped quotes, embedded commas & newlines; guessMapping separates Status vs Tier', () => {
    const src = read('pages/commander/member-import.js');
    const parseMatch = src.match(/export (function parseCSV[\s\S]*?\n\})/);
    const guessMatch = src.match(/export (function guessMapping[\s\S]*?\n\})/);
    expect(parseMatch).toBeTruthy();
    expect(guessMatch).toBeTruthy();
    const { parseCSV, guessMapping } = new Function(`${parseMatch[1]}\n${guessMatch[1]}\nreturn { parseCSV, guessMapping };`)();

    const csv = '\uFEFFFirst Name,Last Name,Status,Tier,Notes\r\n"Alex ""Ace""",Smith,active,monthly,"Line 1\nLine 2, VIP"\r\n';
    const parsed = parseCSV(csv);
    expect(parsed.headers).toEqual(['First Name', 'Last Name', 'Status', 'Tier', 'Notes']);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0][0]).toBe('Alex "Ace"');
    expect(parsed.rows[0][4]).toBe('Line 1\nLine 2, VIP');

    expect(guessMapping('Status')).toBe('membership_status');
    expect(guessMapping('Membership Status')).toBe('membership_status');
    expect(guessMapping('Membership Tier')).toBe('membership_tier');
    expect(guessMapping('Member Number')).toBe('member_number');
    expect(guessMapping('DOB')).toBe('date_of_birth');
  });

  it('members.js uses commanderFetch, wires ScanMemberModal callbacks, CSV import/export, Full Profile & quick filter chips', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain("from '../../src/lib/commander/commanderFetch'");
    expect(src).not.toMatch(/\bfetch\(/);
    expect(src).toContain('onCheckIn={handleScanCheckIn}');
    expect(src).toContain('onAddToWaitlist={handleScanWaitlist}');
    expect(src).toContain('onViewProfile={handleScanViewProfile}');
    expect(src).toContain('onOpenCashier={handleScanCashier}');
    expect(src).toContain('Import CSV');
    expect(src).toContain('Export CSV');
    expect(src).toContain('Full Profile');
    expect(src).toContain('Expiring Soon');
    expect(src).toContain('Suspended / Banned');
    expect(src).toContain("useCommanderSync(venueId, () => fetchMembers()");
  });

  it('members/[id].js passes member_id to sessions, includes Transactions/Comps tabs, Staff Notes, Ban/Exclusion badge & Print Card', () => {
    const src = read('pages/commander/members/[id].js');
    expect(src).toContain('/api/commander/time-billing/sessions?venue_id=${venueId}&member_id=${id}');
    expect(src).toContain('backHref="/commander/members"');
    expect(src).toContain("id: 'transactions'");
    expect(src).toContain("id: 'comps'");
    expect(src).toContain('Save Notes');
    expect(src).toContain('Print Member Card');
    expect(src).toContain('Self-Excluded');
    expect(src).toContain('/api/commander/responsible-gaming/check/');
    expect(src).toContain('duration_minutes ?? s.time_allocated_minutes');
    expect(src).toContain('<LoadError');
  });

  it('member-import.js calls batch /api/commander/members/import with Drag-and-Drop, Sample CSV & Error Report CSV', () => {
    const src = read('pages/commander/member-import.js');
    expect(src).toContain('/api/commander/members/import');
    expect(src).toContain('onDragOver={handleDragOver}');
    expect(src).toContain('onDrop={handleDrop}');
    expect(src).toContain('Download Sample CSV');
    expect(src).toContain('Download Error Report CSV');
    expect(src).toContain('Skip Duplicates');
    expect(src).toContain('Update Existing');
    expect(src).not.toContain('First_name');
  });

  it('membership-plans.js renders custom plans, subscriber counts, SdSwatchPicker, decimal prices & LoadError', () => {
    const src = read('pages/commander/membership-plans.js');
    expect(src).toContain('SdSwatchPicker');
    expect(src).toContain('active_member_count');
    expect(src).toContain('Add Custom Plan');
    expect(src).toContain('step="0.01"');
    expect(src).toContain('<LoadError');
    expect(src).toContain('<PageBar');
  });

  it('checkin.js never calls .catch() directly on a Supabase query builder', () => {
    const src = read('pages/api/members/checkin.js');
    expect(src).not.toMatch(/\.insert\([\s\S]*?\)\.catch\(/);
  });
});

describe('Member and membership plan form save operations', () => {
  const headers = { 'idempotency-key': '6144a60a-c03c-4c7b-82f8-9fd35c20c2f9' };
  it.each(['member', 'plan'])('concurrent %s creates and a lost-response retry return the single stored record', async type => {
    const member = type === 'member';
    const { default: handler } = member ? await import('../../pages/api/members/index.js') : await import('../../pages/api/membership-plans.js');
    const table = member ? 'commander_members' : 'commander_membership_plans';
    const body = member ? { venue_id: 101, first_name: 'Member', last_name: 'Example', member_number: 'QA-123', waiver_accepted: true }
      : { name: 'QA Monthly', tier: 'qa', price_monthly: 12 };
    const rows = [];
    mockTables[table] = state => {
      if (state.op === 'insert') {
        const row = { ...state.payload };
        if (rows.some(existing => existing.id === row.id)) return { error: { code: '23505' }, data: null };
        rows.push(row);
        return { error: null, data: row };
      }
      const hits = rows.filter(row => state.eqs.every(([key, val]) => String(row[key]) === String(val)) &&
        state.ilikes.every(([key, val]) => row[key] === val));
      return { error: null, data: hits, count: hits.length };
    };
    async function send(payload = body) {
      const { req, res } = makeReqRes({ method: 'POST', headers, query: { venue_id: '101' }, body: payload });
      await handler(req, res);
      return res;
    }
    const pair = await Promise.all([send(), send()]);
    expect(pair.map(r => r.statusCode).sort()).toEqual([200, 201]);
    const replay = await send();
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data[type].id).toBe(rows[0].id);
    expect(await send(member ? { ...body, first_name: 'Different' } : { ...body, price_monthly: 13 })).toHaveProperty('statusCode', 409);
    expect(rows).toHaveLength(1);
  });

  it('a retried edit succeeds without a second update and a stale, different edit gets a conflict', async () => {
    const { default: handler } = await import('../../pages/api/membership-plans.js');
    const revision = '2026-12-01T00:00:00.000Z';
    const row = { id: 'plan-1', venue_id: 101, name: 'Old', updated_at: revision };
    let writes = 0;
    mockTables.commander_membership_plans = state => {
      if (!state.eqs.every(([key, val]) => String(row[key]) === String(val))) return { data: null };
      if (state.op === 'update') {
        writes += 1;
        Object.assign(row, state.payload);
      }
      return { data: row };
    };
    async function send(name) {
      const { req, res } = makeReqRes({ method: 'PUT', query: { venue_id: 101, id: row.id }, body: { name, expected_updated_at: revision } });
      await handler(req, res);
      return res.statusCode;
    }
    expect(await Promise.all([send('Updated'), send('Updated')])).toEqual([200, 200]);
    expect(await send('Different')).toBe(409);
    expect(writes).toBe(1);
    expect(row.name).toBe('Updated');
    expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 101,
      action: 'membership_plan_update',
      targetType: 'membership_plan',
      targetId: 'plan-1',
      changes: { updated_fields: ['name'] },
    }));
  });
});
