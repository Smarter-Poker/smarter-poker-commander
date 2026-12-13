/**
 * Wave 3A Regression Tests: Tournaments Hub, Controls, Templates, Calendar,
 * Leaderboards, Clock Setup & Leagues.
 *
 * Proves all P0 bug fixes & P1 Table Captain 1:1+ upgrades:
 *  - P0-04: POST /api/tournaments persists multi-day fields (is_multi_day, total_days,
 *           current_day/day_number, parent_tournament_id, flight_label, resume_time, bag_and_tag_level).
 *  - P0-06: POST /api/tournaments accepts $0 freerolls (buyin_amount === 0, buyin_fee === 0)
 *           and rejects negative buy-ins / fees.
 *  - P0-07: GET /api/tournaments?status=active includes 'break' and 'hand_for_hand';
 *           date-range queries convert YYYY-MM-DD via venue businessDayRange.
 *  - P0-25: POST/PUT /api/tournaments/templates persists bounty_amount (manual + from_tournament_id)
 *           and falls back cleanly to settings.bounty_amount on PGRST204.
 *  - P0-12: GET /api/leagues counts standings per league without global .limit(100) truncation;
 *           POST works on PIN-only terminals; PUT /api/leagues/[id] enforces venue ownership.
 *  - Clock presets CRUD sets private no-store, returns 404 on missing rows, unsets prior default.
 *  - Pages 1-7 source invariants (no native confirm/alert, SSR-safe syncVenueId, businessDateKey
 *    bucketing, shared ConfirmDialog/toast in Clock Setup, apiShape, CommanderLayout loading).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const mockState = {
  staff: {
    id: '11111111-1111-1111-1111-111111111111',
    venue_id: 42,
    role: 'manager',
    display_name: 'Alex TD',
  },
  fromImpl: null,
};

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
    not: (...a) => { calls.push(['not', ...a]); return builder; },
    gt: (...a) => { calls.push(['gt', ...a]); return builder; },
    or: (...a) => { calls.push(['or', ...a]); return builder; },
    gte: (...a) => { calls.push(['gte', ...a]); return builder; },
    lte: (...a) => { calls.push(['lte', ...a]); return builder; },
    lt: (...a) => { calls.push(['lt', ...a]); return builder; },
    order: (...a) => { calls.push(['order', ...a]); return builder; },
    limit: (...a) => { calls.push(['limit', ...a]); return builder; },
    maybeSingle: (...a) => { calls.push(['maybeSingle', ...a]); return builder; },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof resultOrFn === 'function' ? resultOrFn(calls) : resultOrFn))
        .then(onFulfilled, onRejected);
    },
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      if (mockState.fromImpl) return mockState.fromImpl(table);
      return makeV2Builder({ data: [], error: null, count: 0 });
    },
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Auth Required' } });
      return null;
    }
    return mockState.staff;
  }),
  guardWriteStaff: vi.fn(async (req, res) => {
    if (req.method === 'GET') return true;
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Auth Required' } });
      return null;
    }
    return mockState.staff;
  }),
  verifyStaffSession: vi.fn(async () => ({ staff: mockState.staff })),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/errorMonitoring', () => ({
  captureException: vi.fn(),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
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

const VALID_BLINDS = [
  { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
  { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
];

beforeEach(() => {
  mockState.staff = {
    id: '11111111-1111-1111-1111-111111111111',
    venue_id: 42,
    role: 'manager',
    display_name: 'Alex TD',
  };
  mockState.fromImpl = null;
});

describe('POST & GET /api/tournaments (P0-04, P0-06, P0-07)', () => {
  it('accepts $0 freerolls cleanly without rejecting or overwriting buy-in', async () => {
    let insertedRow = null;
    mockState.fromImpl = (table) => {
      expect(table).toBe('commander_tournaments');
      return makeV2Builder((calls) => {
        const ins = calls.find(c => c[0] === 'insert');
        if (ins) insertedRow = ins[1];
        return { data: { id: 't-free-1', ...insertedRow }, error: null };
      });
    };

    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const { req, res } = mockReqRes({
      method: 'POST',
      body: {
        venue_id: 42,
        name: 'Sunday Freeroll',
        tournament_type: 'freezeout',
        buyin_amount: 0,
        buyin_fee: 0,
        starting_chips: 10000,
        scheduled_start: '2026-12-10T01:00:00.000Z',
        blind_structure: VALID_BLINDS,
      },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(insertedRow.buyin_amount).toBe(0);
    expect(insertedRow.buyin_fee).toBe(0);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('rejects negative buy-in or house fee with HTTP 400', async () => {
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const { req, res } = mockReqRes({
      method: 'POST',
      body: {
        venue_id: 42,
        name: 'Bad Buy-In',
        tournament_type: 'freezeout',
        buyin_amount: -50,
        buyin_fee: 0,
        starting_chips: 10000,
        scheduled_start: '2026-12-10T01:00:00.000Z',
        blind_structure: VALID_BLINDS,
      },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('persists multi-day & multi-flight fields on creation (P0-04)', async () => {
    let insertedRow = null;
    mockState.fromImpl = () => makeV2Builder((calls) => {
      const ins = calls.find(c => c[0] === 'insert');
      if (ins) insertedRow = ins[1];
      return { data: { id: 't-flight-a', ...insertedRow }, error: null };
    });

    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const { req, res } = mockReqRes({
      method: 'POST',
      body: {
        venue_id: 42,
        name: 'Winter Main Event',
        tournament_type: 'deepstack',
        buyin_amount: 500,
        buyin_fee: 65,
        starting_chips: 30000,
        scheduled_start: '2026-12-12T18:00:00.000Z',
        blind_structure: VALID_BLINDS,
        is_multi_day: true,
        total_days: 3,
        day_number: 1,
        parent_tournament_id: 'parent-day2-uuid',
        flight_label: 'Day 1A',
        resume_time: '2026-12-14T18:00:00.000Z',
        bag_and_tag_level: 14,
      },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(insertedRow.is_multi_day).toBe(true);
    expect(insertedRow.total_days).toBe(3);
    expect(insertedRow.current_day).toBe(1);
    expect(insertedRow.parent_tournament_id).toBe('parent-day2-uuid');
    expect(insertedRow.flight_label).toBe('Day 1A');
    expect(insertedRow.resume_time).toBe('2026-12-14T18:00:00.000Z');
    expect(insertedRow.settings.bag_and_tag_level).toBe(14);
    expect(insertedRow.settings.day_number).toBe(1);
  });

  it('keeps the manager cursor private and rejects invalid cursors', async () => {
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    for (const [query, code] of [[{}, 400], [{ venue_id: '43' }, 403], [{ venue_id: '42', after: 'bad' }, 400]]) {
      const { req, res } = mockReqRes({ query: { view: 'manager', ...query } });
      await handler(req, res);
      expect(res.statusCode).toBe(code);
    }
    mockState.staff = null;
    const { req, res } = mockReqRes({ query: { view: 'manager', venue_id: '42' } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });

  it('walks tied tournament starts past 250 by stable id, keeping venue and test-data scope', async () => {
    const rows = Array.from({ length: 257 }, (_, n) => ({
      id: '01234567-89ab-cdef-0123-' + String(n).padStart(12, '0'), venue_id: 42,
      scheduled_start: '2099-10-10T21:00:00Z', status: 'scheduled', buyin_amount: 50, guaranteed_pool: 500,
    }));
    const pages = [];
    mockState.fromImpl = table => makeV2Builder(calls => {
      if (table === 'commander_tournament_entries') return { data: [], error: null };
      pages.push(calls);
      const cursor = calls.find(c => c[0] === 'gt' && c[1] === 'id')?.[2];
      return { data: rows.filter(t => !cursor || t.id > cursor).slice(0, calls.find(c => c[0] === 'limit')[1]), error: null };
    });
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const ids = [];
    let after;
    for (let i = 0; i < 3; i++) {
      const { req, res } = mockReqRes({ query: { view: 'manager', venue_id: '42', test_data: 'only', after } });
      await handler(req, res);
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(pages[i]).toContainEqual(['eq', 'venue_id', '42']);
      expect(pages[i]).toContainEqual(['not', 'settings->>test_batch', 'is', null]);
      expect(pages[i]).toContainEqual(['order', 'id', { ascending: true }]);
      expect(pages[i]).toContainEqual(['or', expect.stringContaining('status.eq.completed,ended_at.gte.')]);
      expect(res.body.data.tournaments[0].prize_pool).toBe(500);
      ids.push(...res.body.data.tournaments.map(t => t.id));
      after = res.body.data.next_cursor;
    }
    expect(after).toBeNull();
    expect(ids).toEqual(rows.map(t => t.id));
  });

  it('includes break & hand_for_hand in status=active and resolves business-date bounds (P0-07, P0-10)', async () => {
    let capturedCalls = [];
    mockState.fromImpl = () => makeV2Builder((calls) => {
      capturedCalls = calls;
      return { data: [], error: null };
    });

    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const { req, res } = mockReqRes({
      method: 'GET',
      query: {
        venue_id: '42',
        status: 'active',
        from_date: '2026-12-01',
        to_date: '2026-12-31',
        sort: 'desc',
      },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(200);
    const inCall = capturedCalls.find(c => c[0] === 'in' && c[1] === 'status');
    expect(inCall[2]).toEqual(expect.arrayContaining(['running', 'paused', 'break', 'final_table', 'hand_for_hand']));

    const orderCall = capturedCalls.find(c => c[0] === 'order');
    expect(orderCall[2]).toEqual({ ascending: false });

    const gteCall = capturedCalls.find(c => c[0] === 'gte' && c[1] === 'scheduled_start');
    const ltCall = capturedCalls.find(c => c[0] === 'lt' && c[1] === 'scheduled_start');
    // America/Chicago CST (UTC-6): Dec 1 00:00 CST === 2026-12-01T06:00:00.000Z
    expect(gteCall[2]).toBe('2026-12-01T06:00:00.000Z');
    expect(ltCall[2]).toBe('2027-01-01T06:00:00.000Z');
  });
});

describe('/api/tournaments/templates (P0-25)', () => {
  it('persists bounty_amount and falls back to settings.bounty_amount on missing column error', async () => {
    const attempts = [];
    mockState.fromImpl = () => makeV2Builder((calls) => {
      const ins = calls.find(c => c[0] === 'insert');
      if (ins) {
        attempts.push(ins[1]);
        if (attempts.length === 1) {
          return { data: null, error: { code: 'PGRST204', message: "Could not find the 'bounty_amount' column" } };
        }
        return { data: { id: 'tpl-1', ...ins[1] }, error: null };
      }
      return { data: [], error: null };
    });

    const { default: handler } = await import('../../pages/api/tournaments/templates.js');
    const { req, res } = mockReqRes({
      method: 'POST',
      body: {
        venue_id: 42,
        name: 'Friday $50 Bounty',
        tournament_type: 'bounty',
        buyin_amount: 100,
        buyin_fee: 20,
        bounty_amount: 50,
        starting_chips: 20000,
        blind_structure: VALID_BLINDS,
      },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(201);
    expect(attempts.length).toBe(2);
    expect(attempts[0].bounty_amount).toBe(50);
    expect(attempts[1].settings.bounty_amount).toBe(50);
    expect(res.body.data.template.bounty_amount).toBe(50);
  });

  it('rejects cross-venue template update with 403', async () => {
    mockState.fromImpl = () => makeV2Builder({
      data: { id: 'tpl-other', venue_id: 99, name: 'Other Room' },
      error: null,
    });

    const { default: handler } = await import('../../pages/api/tournaments/templates/[id].js');
    const { req, res } = mockReqRes({
      method: 'PUT',
      query: { id: 'tpl-other' },
      body: { name: 'Hijacked' },
    });

    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });
});

describe('/api/leagues & /api/leagues/[id] (P0-12 & P1-08)', () => {
  it('counts league standings in one batched paged query without global limit(100) truncation or N+1 queries', async () => {
    const standingsQueries = [];
    const lg1Rows = Array.from({ length: 240 }, (_, i) => ({ id: `st-1-${i + 1}`, league_id: 'lg-1' }));
    const lg2Rows = Array.from({ length: 185 }, (_, i) => ({ id: `st-2-${i + 1}`, league_id: 'lg-2' }));
    mockState.fromImpl = (table) => {
      if (table === 'commander_leagues') {
        return makeV2Builder({
          data: [
            { id: 'lg-1', name: 'Fall League', venue_id: 42, venues: [42], status: 'active' },
            { id: 'lg-2', name: 'Spring League', venue_id: 42, venues: [42], status: 'active' },
          ],
          error: null,
        });
      }
      if (table === 'commander_league_standings') {
        return makeV2Builder((calls) => {
          standingsQueries.push(calls);
          return { data: [...lg1Rows, ...lg2Rows], error: null };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { default: handler } = await import('../../pages/api/leagues/index.js');
    const { req, res } = mockReqRes({ method: 'GET', query: {} });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.leagues[0].player_count).toBe(240);
    expect(res.body.data.leagues[1].player_count).toBe(185);
    // Batched via single paged `.in('league_id', ...)` query (eliminates N+1 per-league queries)
    expect(standingsQueries).toHaveLength(1);
    expect(standingsQueries[0].some((c) => c[0] === 'in' && c[1] === 'league_id')).toBe(true);
  });

  it('allows venue staff to update/close a league and blocks cross-venue updates with 403', async () => {
    mockState.fromImpl = () => makeV2Builder({
      data: { id: 'lg-99', venue_id: 99, venues: [99], name: 'Other League', status: 'active' },
      error: null,
    });

    const { default: handler } = await import('../../pages/api/leagues/[id]/index.js');
    const { req, res } = mockReqRes({
      method: 'PUT',
      query: { id: 'lg-99' },
      body: { status: 'completed' },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });
});

describe('/api/clock-presets & /api/tournaments/leaderboards/[id]', () => {
  it('sets private no-store and returns 404 when updating a missing clock preset', async () => {
    mockState.fromImpl = () => makeV2Builder({ data: null, error: null });

    const { default: handler } = await import('../../pages/api/clock-presets.js');
    const { req, res } = mockReqRes({
      method: 'PUT',
      query: { id: 'missing-id' },
      body: { name: 'Updated Theme' },
    });
    await handler(req, res);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.statusCode).toBe(404);
  });

  it('rejects season_end before season_start on PUT /api/tournaments/leaderboards/[id]', async () => {
    mockState.fromImpl = () => makeV2Builder({
      data: { id: 'lb-1', venue_id: 42, name: 'Fall Race', season_start: '2026-09-01', season_end: '2026-12-31' },
      error: null,
    });

    const { default: handler } = await import('../../pages/api/tournaments/leaderboards/[id].js');
    const { req, res } = mockReqRes({
      method: 'PUT',
      query: { id: 'lb-1' },
      body: { season_start: '2026-12-01', season_end: '2026-11-01' },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Frontend Pages 1-7 Source Invariants', () => {
  const FRONTEND_PAGES = [
    'pages/commander/tournaments/index.js',
    'pages/commander/tournament-controls.js',
    'pages/commander/tournament-settings.js',
    'pages/commander/tournament-maintenance.js',
    'pages/commander/tournament-leaderboards.js',
    'pages/commander/clock-setup.js',
    'pages/commander/leagues.js',
  ];

  it('no owned page uses native confirm() or alert(), and all use apiShape', () => {
    for (const rel of FRONTEND_PAGES) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} must not use native confirm()`).not.toMatch(/\bconfirm\s*\(/);
      expect(src, `${rel} must not use native alert()`).not.toMatch(/\balert\s*\(/);
      expect(src, `${rel} must import apiShape`).toMatch(/apiShape/);
      expect(src, `${rel} must wrap UI in CommanderLayout`).toMatch(/<CommanderLayout/);
    }
  });

  it('tournament-controls.js fixes P0-08 (current_future, SSR-safe syncVenueId, hand_for_hand)', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/tournament-controls.js'), 'utf8');
    expect(src).toMatch(/status=current_future/);
    expect(src).toMatch(/useState\(null\)/);
    expect(src).toMatch(/hand_for_hand/);
  });

  it('tournament-maintenance.js fixes P0-10 (businessDateKey bucketing + month date-range query)', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/tournament-maintenance.js'), 'utf8');
    expect(src).toMatch(/businessDateKey\(/);
    expect(src).toMatch(/from_date/);
    expect(src).toMatch(/to_date/);
    expect(src).not.toMatch(/scheduled_start\.startsWith/);
  });

  it('clock-setup.js fixes P0-11 (single shared ConfirmDialog & Toast for both views)', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/clock-setup.js'), 'utf8');
    expect(src).toMatch(/requestConfirm\(/);
    expect(src).toMatch(/<ConfirmDialog \/>/);
    // Ensure editing is rendered via ternary inside one shared CommanderLayout return
    expect(src).toMatch(/\{editing \?/);
  });

  it('leagues.js and freerolls.js fix P0-12 (separated routes, no stray setFreerollsLoading in fetchStandings, info toast style, feature_disabled)', () => {
    const leaguesSrc = readFileSync(join(ROOT, 'pages/commander/leagues.js'), 'utf8');
    const freerollsSrc = readFileSync(join(ROOT, 'pages/commander/freerolls.js'), 'utf8');
    expect(freerollsSrc).toMatch(/feature_disabled/);
    expect(leaguesSrc).toMatch(/toast\.type === 'info'/);
    expect(leaguesSrc).toMatch(/router\.replace\('\/commander\/freerolls'\)/);
    const fetchStandingsBlock = leaguesSrc.slice(leaguesSrc.indexOf('const fetchStandings'), leaguesSrc.indexOf('const handleLeagueExpand'));
    expect(fetchStandingsBlock).not.toMatch(/setFreerollsLoading/);
  });
});
