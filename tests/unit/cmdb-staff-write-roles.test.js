/**
 * Route audit 2026-12-10 (CMD-B), staff writes with no role rule. Each of
 * these answered any staff session; each now answers the roles (or the staff
 * page permission) of the screens that send it:
 *   POST /api/tables            Manage Games or Manage Waitlist
 *   PATCH /api/tables (layout)  Manage Games
 *   DELETE /api/tables/[id]     Manage Games
 *   POST /api/sessions/[id]/buyin                  cage and floor roles
 *   POST /api/time-billing/sessions/[id]/payment   roles that take cage money
 *   DELETE /api/members/[id]    roles of the Members pages
 *   GET /api/analytics/room-economics   owner, manager, dual rate, floor, or View Analytics
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDB_TABLES, CMDB_TABLE, CMDB_BUYIN, CMDB_TBPAY, CMDB_MEMBER,
 * CMDB_ECON = path to the origin/main copy of each route.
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

import { resetWithExtras } from './helpers/cmdbHarness';
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));

const { default: tables } = await import(process.env.CMDB_TABLES || '../../pages/api/tables/index.js');
const { default: table } = await import(process.env.CMDB_TABLE || '../../pages/api/tables/[id].js');
const { default: buyin } = await import(process.env.CMDB_BUYIN || '../../pages/api/sessions/[id]/buyin.js');
const { default: tbPayment } = await import(process.env.CMDB_TBPAY || '../../pages/api/time-billing/sessions/[id]/payment.js');
const { default: member } = await import(process.env.CMDB_MEMBER || '../../pages/api/members/[id].js');
const { default: economics } = await import(process.env.CMDB_ECON || '../../pages/api/analytics/room-economics.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const CASHIER_GRANTED = staffRow('cashier-g', 12, 'cashier', { permissions: { manage_games: true } });
const FLOOR_REVOKED = staffRow('floor-r', 12, 'floor', { permissions: { manage_games: false } });
const DEALER_ANALYTICS = staffRow('dealer-v', 12, 'dealer', { permissions: { view_analytics: true } });

let rpc;
beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, CASHIER, FLOOR, MANAGER, CASHIER_GRANTED, FLOOR_REVOKED, DEALER_ANALYTICS],
    commander_tables: [{ id: 'tb-1', venue_id: 12, table_number: 1, status: 'available', current_game_id: null, position_x: 0, position_y: 0 }],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }],
    commander_player_sessions: [{ id: 'ps-1', venue_id: 12, total_buyin: 0 }],
    commander_table_sessions: [{ id: 'ts-1', venue_id: 12, member_id: 'm-1', player_name: 'Pat Player', status: 'active', table_number: 1, seat_number: 3, rate_per_hour: 12 }],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', membership_status: 'active', comp_balance: 500, time_balance_minutes: 600 }],
    commander_cash_transactions: [],
    commander_games: [],
    commander_dealers: [],
    commander_table_seats: [],
    poker_venues: [{ id: 12, name: 'Test Room', timezone: 'America/Chicago' }],
  });
  rpc = [];
  for (const fn of ['commander_txn_session_buyin', 'commander_adjust_table_session_payment', 'commander_txn_award_comp', 'commander_adjust_member_balances']) {
    harness.db.rpcHandlers[fn] = (a) => { rpc.push({ fn, a }); return { data: { ok: true }, error: null }; };
  }
});

const rows = (name) => harness.db.tables[name];
const as = async (row) => staffHeader(row);

describe('POST /api/tables', () => {
  const create = async (row) => call(tables, { method: 'POST', headers: await as(row), body: { venue_id: 12, table_number: 7 } });

  for (const [label, row] of [['dealer', DEALER], ['cashier', CASHIER], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot create a table`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_tables')).toHaveLength(1);
    });
  }

  for (const [label, row] of [['floor', FLOOR], ['brush (the waitlist desk opens a table)', BRUSH], ['cashier granted Manage Games', CASHIER_GRANTED]]) {
    it(`allowed: a ${label} session creates a table`, async () => {
      const res = await create(row);
      expect(res.statusCode).toBe(201);
      expect(rows('commander_tables')).toHaveLength(2);
    });
  }
});

describe('PATCH /api/tables (floor layout)', () => {
  const move = async (row) => call(tables, { method: 'PATCH', headers: await as(row), body: { venue_id: 12, updates: [{ id: 'tb-1', position_x: 40, position_y: 60 }] } });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['floor with Manage Games switched off', FLOOR_REVOKED]]) {
    it(`restricted: a ${label} session cannot move tables on the floor plan`, async () => {
      const res = await move(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_tables')[0].position_x).toBe(0);
    });
  }

  it('allowed: a floor session saves the layout', async () => {
    const res = await move(FLOOR);
    expect(res.statusCode).toBe(200);
    expect(rows('commander_tables')[0].position_x).toBe(40);
  });
});

describe('DELETE /api/tables/[id]', () => {
  const remove = async (row) => call(table, { method: 'DELETE', query: { id: 'tb-1' }, headers: await as(row) });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['cashier', CASHIER]]) {
    it(`restricted: a ${label} session cannot delete a table`, async () => {
      const res = await remove(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_tables')).toHaveLength(1);
    });
  }

  it('allowed: a manager session deletes an idle table', async () => {
    const res = await remove(MANAGER);
    expect(res.statusCode).toBe(200);
    expect(rows('commander_tables')).toHaveLength(0);
  });
});

describe('POST /api/sessions/[id]/buyin', () => {
  const add = async (row) => call(buyin, { method: 'POST', query: { id: 'ps-1' }, headers: await as(row), body: { amount: 1000000, idempotency_key: 'b-1' } });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot record a buy-in`, async () => {
      const res = await add(row);
      expect(res.statusCode).toBe(403);
      expect(rpc).toHaveLength(0);
    });
  }

  for (const [label, row] of [['cashier', CASHIER], ['floor', FLOOR]]) {
    it(`allowed: a ${label} session records a buy-in`, async () => {
      const res = await add(row);
      expect(res.statusCode).toBe(200);
      expect(rpc.map((r) => r.fn)).toEqual(['commander_txn_session_buyin']);
    });
  }
});

describe('POST /api/time-billing/sessions/[id]/payment', () => {
  const payWith = async (row, method) => call(tbPayment, { method: 'POST', query: { id: 'ts-1' }, headers: await as(row), body: { amount: 400, payment_method: method, idempotency_key: 'tb-1' } });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot pay a session out of the member's comps`, async () => {
      const res = await payWith(row, 'comp');
      expect(res.statusCode).toBe(403);
      expect(rpc).toHaveLength(0);
      expect(rows('commander_cash_transactions')).toHaveLength(0);
    });
  }

  it("restricted: a dealer session cannot spend the member's prepaid minutes either", async () => {
    const res = await payWith(DEALER, 'time_balance');
    expect(res.statusCode).toBe(403);
    expect(rpc).toHaveLength(0);
  });

  it('allowed: a cashier session takes the payment', async () => {
    const res = await payWith(CASHIER, 'cash');
    expect(res.statusCode).toBe(200);
    expect(rows('commander_cash_transactions')).toHaveLength(1);
    expect(rows('commander_cash_transactions')[0].amount).toBe(400);
  });
});

describe('DELETE /api/members/[id]', () => {
  const suspend = async (row) => call(member, { method: 'DELETE', query: { id: 'm-1' }, headers: await as(row) });

  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot suspend a member`, async () => {
      const res = await suspend(row);
      expect(res.statusCode).toBe(403);
      expect(rows('commander_members')[0].membership_status).toBe('active');
    });
  }

  it('allowed: a cashier session suspends a member', async () => {
    const res = await suspend(CASHIER);
    expect(res.statusCode).toBe(200);
    expect(rows('commander_members')[0].membership_status).toBe('suspended');
  });
});

describe('GET /api/analytics/room-economics', () => {
  const read = async (row) => call(economics, { method: 'GET', query: { venue_id: '12' }, headers: await as(row) });

  for (const [label, row] of [['dealer', DEALER], ['cashier', CASHIER], ['brush', BRUSH], ['security', SECURITY]]) {
    it(`restricted: a ${label} session cannot read the room's revenue and margin`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(403);
      expect(res.body.data).toBeUndefined();
    });
  }

  for (const [label, row] of [['floor (Promotions page)', FLOOR], ['manager', MANAGER], ['dealer granted View Analytics', DEALER_ANALYTICS]]) {
    it(`allowed: a ${label} session reads it`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.economics).toBeTruthy();
    });
  }
});
