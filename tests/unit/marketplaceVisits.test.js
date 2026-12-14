/**
 * Marketplace visits (2026-12-11). Marketplace left the dashboard with no
 * bookings or rentals; whether it is retired is decided on real visits. Every
 * open of the page writes one commander_system_log row (action
 * `screen_visit`) through the existing screen-usage route, and the usage read
 * that System Info shows reports the count.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import { VISIT_ACTION, USAGE_ACTION, VISIT_TRACKED_SCREENS, isVisitTrackedScreen, summarizeScreenVisits } from '../../src/lib/commander/screenUsage';

const state = { inserts: [], selects: [], rows: { screen_view: [], screen_visit: [] }, insertError: null, staff: { id: 's1', venue_id: 7, role: 'manager' } };

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      const q = { table, filters: {} };
      const chain = {
        insert: async (row) => { state.inserts.push({ table, row }); return { error: state.insertError }; },
        select: (cols) => { q.cols = cols; return chain; },
        eq: (k, v) => { q.filters[k] = v; return chain; },
        in: (k, v) => { q.filters[k] = v; return chain; },
        gte: (k, v) => { q.filters[`${k}>=`] = v; return chain; },
        gt: (k, v) => { q.filters[`${k}>`] = v; return chain; },
        order: () => chain,
        limit: async (n) => {
          state.selects.push(q);
          const actions = Array.isArray(q.filters.action) ? q.filters.action : [q.filters.action];
          let rows = actions.flatMap((a) => state.rows[a] || []);
          if (q.filters['id>'] !== undefined) rows = rows.filter((r) => r.id > q.filters['id>']);
          const cap = Math.min(Number(n) || 1000, 1000);
          return { data: rows.slice(0, cap), error: null };
        },
      };
      return chain;
    },
  }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => state.staff),
  guardManager: vi.fn(async () => state.staff),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'service-role-test' }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

let handler;
beforeEach(async () => {
  vi.resetModules();
  state.inserts = [];
  state.selects = [];
  state.insertError = null;
  state.rows = { screen_view: [], screen_visit: [] };
  state.staff = { id: 's1', venue_id: 7, role: 'manager' };
  handler = (await import('../../pages/api/usage.js')).default;
});

describe('screen visit summary', () => {
  it('tracks Marketplace and nothing it was not asked to', () => {
    expect(VISIT_TRACKED_SCREENS).toEqual(['/commander/marketplace']);
    expect(isVisitTrackedScreen('/commander/marketplace')).toBe(true);
    expect(isVisitTrackedScreen('/commander/dashboard')).toBe(false);
    expect(VISIT_ACTION).not.toBe(USAGE_ACTION);
  });
  it('counts every visit and keeps the latest time, with zero for an unvisited screen', () => {
    expect(summarizeScreenVisits([])).toEqual([{ screen: '/commander/marketplace', visits: 0, last_visit_at: null }]);
    expect(summarizeScreenVisits([
      { details: { screen: '/commander/marketplace' }, created_at: '2026-12-10T10:00:00Z' },
      { details: { screen: '/commander/marketplace' }, created_at: '2026-12-11T09:00:00Z' },
      { details: { screen: '/commander/dashboard' }, created_at: '2026-12-11T11:00:00Z' },
      null, { details: {} },
    ])).toEqual([{ screen: '/commander/marketplace', visits: 2, last_visit_at: '2026-12-11T09:00:00Z' }]);
  });
});

describe('POST /api/commander/usage with visit', () => {
  it('records one screen_visit row per open, with the role and no identity', async () => {
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { screen: '/commander/marketplace', visit: true } }, res);
    expect(res.statusCode).toBe(201);
    expect(state.inserts).toEqual([{ table: 'commander_system_log', row: {
      venue_id: 7, action: 'screen_visit', details: { screen: '/commander/marketplace', role: 'manager' }, performed_by_name: 'screen',
    } }]);
  });
  it('refuses a visit for a screen that is not tracked, and writes nothing', async () => {
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { screen: '/commander/dashboard', visit: true } }, res);
    expect(res.statusCode).toBe(400);
    expect(state.inserts).toEqual([]);
  });
  it('keeps the ordinary daily screen open as it was', async () => {
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { screen: '/commander/marketplace' } }, res);
    expect(res.statusCode).toBe(201);
    expect(state.inserts[0].row.action).toBe('screen_view');
  });
  it('refuses a caller with no staff session', async () => {
    const auth = await import('../../src/lib/commander/auth');
    auth.guardStaff.mockImplementationOnce(async (_req, res) => { res.status(401).json({ success: false }); return null; });
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { screen: '/commander/marketplace', visit: true } }, res);
    expect(res.statusCode).toBe(401);
    expect(state.inserts).toEqual([]);
  });
  it('reports a failed write as a failure, never a 201', async () => {
    state.insertError = { message: 'down' };
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { screen: '/commander/marketplace', visit: true } }, res);
    expect(res.statusCode).toBe(500);
  });
});

describe('GET /api/commander/usage', () => {
  it('returns the visit count beside the ranked screens', async () => {
    state.rows.screen_view = [{ id: 1, details: { screen: '/commander/floor' } }];
    state.rows.screen_visit = [
      { id: 1, details: { screen: '/commander/marketplace' }, created_at: '2026-12-11T09:00:00Z' },
      { id: 2, details: { screen: '/commander/marketplace' }, created_at: '2026-12-11T10:00:00Z' },
    ];
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '7', days: '30' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.screens).toEqual([{ screen: '/commander/floor', opens: 1 }]);
    expect(res.body.data.visits).toEqual([{ screen: '/commander/marketplace', visits: 2, last_visit_at: '2026-12-11T10:00:00Z' }]);
    expect(state.selects.every((q) => q.filters.venue_id === 7)).toBe(true);
  });
  it('refuses another venue', async () => {
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '8' } }, res);
    expect(res.statusCode).toBe(403);
    expect(state.selects).toEqual([]);
  });
  it('pages past the 1,000-row PostgREST cap for both screen views and Marketplace visits', async () => {
    state.rows.screen_view = Array.from({ length: 1205 }, (_, i) => ({ id: i + 1, details: { screen: '/commander/floor' } }));
    state.rows.screen_visit = Array.from({ length: 1050 }, (_, i) => ({
      id: i + 1,
      details: { screen: '/commander/marketplace' },
      created_at: `2026-12-11T10:00:${String(i % 60).padStart(2, '0')}Z`,
    }));
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '7', days: '30' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.screens).toEqual([{ screen: '/commander/floor', opens: 1205 }]);
    expect(res.body.data.visits[0].visits).toBe(1050);
  });
});

describe('the Marketplace page records its visit', () => {
  const src = fs.readFileSync('pages/commander/marketplace.js', 'utf8');
  it('posts one visit per open through the usage route', () => {
    expect(src).toMatch(/JSON\.stringify\(\{ screen: '\/commander\/marketplace', visit: true \}\)/);
    expect(src).toMatch(/if \(visitRecorded\.current \|\| !getStaffSession\(\)\) return;/);
  });
});

describe('POST /api/commander/usage with a tournament tool (2026-12-14)', () => {
  it('records a display tool as shown, with the role and no identity', async () => {
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { tool: 'finish_eta' } }, res);
    expect(res.statusCode).toBe(201);
    expect(state.inserts).toEqual([{ table: 'commander_system_log', row: {
      venue_id: 7, action: 'tool_seen', details: { tool: 'finish_eta', role: 'manager' }, performed_by_name: 'tool',
    } }]);
  });
  it('refuses a tool the server counts itself, or an unknown one, and writes nothing', async () => {
    for (const tool of ['shot_clock_fleet', 'not_a_tool', 42]) {
      const res = mockRes();
      await handler({ method: 'POST', headers: {}, body: { tool } }, res);
      expect(res.statusCode).toBe(400);
    }
    expect(state.inserts).toEqual([]);
  });
  it('reports per-tool usage beside the screens', async () => {
    state.rows.tool_use = [{ id: 1, action: 'tool_use', details: { tool: 'restart_gate' }, created_at: '2026-12-12T00:00:00Z' }];
    state.rows.tool_seen = [{ id: 2, action: 'tool_seen', details: { tool: 'finish_eta' }, created_at: '2026-12-12T01:00:00Z' }];
    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tools.find((t) => t.tool === 'restart_gate')).toMatchObject({ kind: 'used', count: 1 });
    expect(res.body.data.tools.find((t) => t.tool === 'finish_eta')).toMatchObject({ kind: 'seen', count: 1 });
    delete state.rows.tool_use; delete state.rows.tool_seen;
  });
});
