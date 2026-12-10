/**
 * Route audit 2026-12-10 (CMD-D), league and leaderboard writes:
 *   POST /api/leaderboards, PUT/PATCH /api/leaderboards/[id]
 *   POST /api/leagues,      PUT/PATCH /api/leagues/[id]
 * Each answered any staff session, so a dealer, cashier, brush or security
 * session could create a board or league or rewrite its prizes, dates and
 * status. The only screens that send them (Leaderboard Builder, Leagues) are
 * open to owner, manager, dual rate and floor; the routes now answer those
 * roles. Reading is unchanged (the leaderboard TV reads on any session).
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDD_BOARDS, CMDD_BOARD, CMDD_LEAGUES, CMDD_LEAGUE = path to
 * the copy of each route before this change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: boards } = await import(process.env.CMDD_BOARDS || '../../pages/api/leaderboards/index.js');
const { default: board } = await import(process.env.CMDD_BOARD || '../../pages/api/leaderboards/[id].js');
const { default: leagues } = await import(process.env.CMDD_LEAGUES || '../../pages/api/leagues/index.js');
const { default: league } = await import(process.env.CMDD_LEAGUE || '../../pages/api/leagues/[id]/index.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const DUAL = staffRow('dual-a', 12, 'dualrate');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const RESTRICTED = [['dealer', DEALER], ['cashier', CASHIER], ['brush', BRUSH], ['security', SECURITY]];
const ALLOWED = [['floor', FLOOR], ['dual rate', DUAL], ['manager', MANAGER]];

beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, CASHIER, FLOOR, DUAL, MANAGER],
    commander_leaderboards: [{ id: 'lb-1', venue_id: 12, name: 'December Hours', leaderboard_type: 'hours', period_type: 'monthly', start_date: '2026-12-01', end_date: '2026-12-31', prizes: [{ place: 1, amount: 500 }], status: 'active' }],
    commander_leaderboard_entries: [],
    commander_leagues: [{ id: 'lg-1', venue_id: 12, venues: [12], name: 'Winter League', prize_pool: 1000, status: 'active', season_start: '2026-12-01', season_end: '2027-02-28' }],
    commander_league_standings: [],
    poker_venues: [{ id: 12, name: 'Test Room' }],
  });
});

const rows = (name) => harness.db.tables[name];
const newBoard = { venue_id: 12, name: 'Fake Board', leaderboard_type: 'hours', start_date: '2026-12-01', end_date: '2026-12-31', prizes: [{ place: 1, amount: 99999 }] };

describe('POST /api/leaderboards', () => {
  const create = async (row) => call(boards, { method: 'POST', headers: await staffHeader(row), body: newBoard });
  for (const [label, row] of RESTRICTED) {
    it(`restricted: a ${label} session cannot create a leaderboard`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_leaderboards')).toHaveLength(1);
    });
  }
  for (const [label, row] of ALLOWED) {
    it(`allowed: a ${label} session creates one as before`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(201);
      expect(rows('commander_leaderboards')).toHaveLength(2);
    });
  }
  it('unchanged: the list still answers every staff session (the leaderboard TV reads it)', async () => {
    const res = await call(boards, { method: 'GET', headers: await staffHeader(BRUSH), query: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.leaderboards).toHaveLength(1);
  });
});

describe('PUT /api/leaderboards/[id]', () => {
  const change = async (row, method = 'PUT') => call(board, { method, query: { id: 'lb-1' }, headers: await staffHeader(row), body: { prizes: [{ place: 1, amount: 99999 }], status: 'completed' } });
  for (const [label, row] of RESTRICTED) {
    it(`restricted: a ${label} session cannot change a leaderboard's prizes or status`, async () => {
      const res = await change(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_leaderboards')[0]).toMatchObject({ prizes: [{ place: 1, amount: 500 }], status: 'active' });
    });
  }
  it('restricted: PATCH is held to the same rule', async () => {
    const res = await change(DEALER, 'PATCH');
    expect(res.statusCode).toBe(403);
    expect(rows('commander_leaderboards')[0].status).toBe('active');
  });
  for (const [label, row] of ALLOWED) {
    it(`allowed: a ${label} session changes it as before`, async () => {
      const res = await change(row);
      expect(res.statusCode).toBe(200);
      expect(rows('commander_leaderboards')[0]).toMatchObject({ prizes: [{ place: 1, amount: 99999 }], status: 'completed' });
    });
  }
  it('unchanged: reading one board still answers every staff session of the room', async () => {
    const res = await call(board, { method: 'GET', query: { id: 'lb-1' }, headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(200);
  });
});

describe('POST /api/leagues', () => {
  const create = async (row) => call(leagues, { method: 'POST', headers: await staffHeader(row), body: { name: 'Fake League', prize_pool: 99999 } });
  for (const [label, row] of RESTRICTED) {
    it(`restricted: a ${label} session cannot create a league`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_leagues')).toHaveLength(1);
    });
  }
  for (const [label, row] of ALLOWED) {
    it(`allowed: a ${label} session creates one as before`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(201);
      expect(rows('commander_leagues')).toHaveLength(2);
    });
  }
});

describe('PUT /api/leagues/[id]', () => {
  const change = async (row, method = 'PUT') => call(league, { method, query: { id: 'lg-1' }, headers: await staffHeader(row), body: { prize_pool: 99999, status: 'cancelled' } });
  for (const [label, row] of RESTRICTED) {
    it(`restricted: a ${label} session cannot change a league's prize pool or status`, async () => {
      const res = await change(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_leagues')[0]).toMatchObject({ prize_pool: 1000, status: 'active' });
    });
  }
  it('restricted: PATCH is held to the same rule', async () => {
    const res = await change(DEALER, 'PATCH');
    expect(res.statusCode).toBe(403);
    expect(rows('commander_leagues')[0].prize_pool).toBe(1000);
  });
  for (const [label, row] of ALLOWED) {
    it(`allowed: a ${label} session changes it as before`, async () => {
      const res = await change(row);
      expect(res.statusCode).toBe(200);
      expect(rows('commander_leagues')[0]).toMatchObject({ prize_pool: 99999, status: 'cancelled' });
    });
  }
  it('unchanged: the public league page still reads with no session', async () => {
    const res = await call(league, { method: 'GET', query: { id: 'lg-1' }, headers: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.league.name).toBe('Winter League');
  });
});
