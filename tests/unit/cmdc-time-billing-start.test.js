/**
 * Route audit 2026-12-10 (CMD-C), /api/time-billing/sessions.
 * Starting, changing and stopping a billed session answered any staff
 * session; the start stored whatever rate_per_hour the request named (the
 * stop route bills at it); and `deduct_prepaid: false` let a member's
 * allocated minutes be granted without coming off their balance (Close Day's
 * force close then ended the session at no charge and credited the "unused"
 * minutes to the member).
 * Now: cage roles only (the Time Billing page); the rate must be one the room
 * has saved; a member's allocated minutes are always deducted, and added
 * minutes are deducted by the page's own rule, worked out from stored rows.
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Closed',
}));

const { default: sessions } = await import('../../pages/api/time-billing/sessions/index.js');
const { default: sessionById } = await import('../../pages/api/time-billing/sessions/[id]/index.js');
const { default: stop } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const DUAL = staffRow('dual-a', 12, 'dualrate');

let balanceCalls;

function seed({ settingsFail = false } = {}) {
  const db = resetWithExtras({
    commander_staff: [DEALER, BRUSH, CASHIER, DUAL],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12, auto_comp_rate: 0, desk_customization: {} }],
    commander_tables: [{ id: 'tbl-4', venue_id: 12, table_number: 4, game_type: null, stakes: null }],
    commander_members: [
      { id: 'mem-1', venue_id: 12, member_number: 'M1', membership_status: 'active', time_balance_minutes: 300 },
      { id: 'mem-0', venue_id: 12, member_number: 'M0', membership_status: 'active', time_balance_minutes: 0 },
    ],
    commander_self_exclusions: [],
    commander_table_sessions: [
      { id: 's-prepaid', venue_id: 12, member_id: 'mem-1', player_name: 'Pat Prepaid', table_number: 4, seat_number: 1, status: 'active', started_at: new Date(Date.now() - 600000).toISOString(), rate_per_hour: 12, time_allocated_minutes: 120, time_added_minutes: 0 },
      { id: 's-payg', venue_id: 12, member_id: 'mem-0', player_name: 'Gil Go', table_number: 4, seat_number: 2, status: 'active', started_at: new Date(Date.now() - 600000).toISOString(), rate_per_hour: 12, time_allocated_minutes: null, time_added_minutes: 0 },
    ],
  });
  balanceCalls = [];
  db.rpcHandlers.commander_adjust_member_balances = (args) => { balanceCalls.push(args); return { data: null, error: null }; };
  db.rpcHandlers.commander_adjust_session_added_minutes = (args) => ({ data: args.p_delta, error: null });
  if (settingsFail) db.failTables.commander_venue_settings = true;
  return db;
}

beforeEach(() => { seed(); });

const rows = () => harness.db.tables.commander_table_sessions;
const start = async (row, body) => call(sessions, {
  method: 'POST', headers: await staffHeader(row),
  body: { player_name: 'New Player', table_number: 4, seat_number: 5, ...body },
});
const addTime = async (row, id, body) => call(sessionById, {
  method: 'PATCH', query: { id }, headers: await staffHeader(row), body: { action: 'add_time', minutes: 60, ...body },
});

describe('time-billing sessions are cage work', () => {
  for (const [label, row] of [['dealer', DEALER], ['brush', BRUSH]]) {
    it(`restricted: a ${label} session cannot start a billed session`, async () => {
      const res = await start(row, { rate_per_hour: 12 });
      expect(res.statusCode).toBe(403);
      expect(rows()).toHaveLength(2);
    });
  }

  it('restricted: a dealer session cannot add time or stop a session', async () => {
    expect((await addTime(DEALER, 's-payg', {})).statusCode).toBe(403);
    const res = await call(stop, { method: 'POST', query: { id: 's-payg' }, headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(403);
    expect(rows().find((s) => s.id === 's-payg').status).toBe('active');
  });

  it('allowed: a cashier session stops a session at the stored rate', async () => {
    const res = await call(stop, { method: 'POST', query: { id: 's-payg' }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(200);
    expect(rows().find((s) => s.id === 's-payg').status).toBe('ended');
    expect(Number(res.body.data.total_charge)).toBe(6);
  });
});

describe('the rate is the room\'s, not the request\'s', () => {
  it('restricted: a start at one cent an hour is refused and no session is written', async () => {
    const res = await start(CASHIER, { rate_per_hour: 0.01 });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('PRICE_MISMATCH');
    expect(rows()).toHaveLength(2);
  });

  it('restricted: a rate that cannot be read refuses the start', async () => {
    seed({ settingsFail: true });
    const res = await start(CASHIER, { rate_per_hour: 12 });
    expect(res.statusCode).toBe(503);
    harness.db.failTables.commander_venue_settings = false;
    expect(rows()).toHaveLength(2);
  });

  it('allowed: the room rate, as the page sends it, starts the session at that rate', async () => {
    const res = await start(DUAL, { rate_per_hour: 12 });
    expect(res.statusCode).toBe(201);
    expect(Number(rows()[2].rate_per_hour)).toBe(12);
  });

  it('allowed: with no rate in the request the room rate applies', async () => {
    const res = await start(CASHIER, {});
    expect(res.statusCode).toBe(201);
    expect(Number(rows()[2].rate_per_hour)).toBe(12);
  });
});

describe('prepaid minutes always come off the member\'s balance', () => {
  it('restricted: deduct_prepaid false no longer grants a member allocated minutes for nothing', async () => {
    const res = await start(CASHIER, { member_id: 'mem-1', rate_per_hour: 12, time_allocated_minutes: 240, deduct_prepaid: false });
    expect(res.statusCode).toBe(201);
    expect(balanceCalls).toEqual([expect.objectContaining({ p_member_id: 'mem-1', p_time_delta: -240 })]);
    expect(res.body.deducted_prepaid_minutes).toBe(240);
  });

  it('restricted: an allocation above the ceiling is refused', async () => {
    const res = await start(CASHIER, { member_id: 'mem-1', rate_per_hour: 12, time_allocated_minutes: 5000000 });
    expect(res.statusCode).toBe(400);
    expect(balanceCalls).toHaveLength(0);
  });

  it('restricted: time added to a prepaid session is deducted even when the request says not to', async () => {
    const res = await addTime(CASHIER, 's-prepaid', { deduct_prepaid: false });
    expect(res.statusCode).toBe(200);
    expect(balanceCalls).toEqual([expect.objectContaining({ p_member_id: 'mem-1', p_time_delta: -60 })]);
    expect(res.body.deducted_prepaid).toBe(true);
  });

  it('allowed: a member with no prepaid minutes on a pay-as-you-go session is not deducted, as before', async () => {
    const res = await addTime(CASHIER, 's-payg', { deduct_prepaid: false });
    expect(res.statusCode).toBe(200);
    expect(balanceCalls).toHaveLength(0);
  });

  it('allowed: a walk-in with a time limit is not deducted (there is no balance)', async () => {
    const res = await start(CASHIER, { rate_per_hour: 12, time_allocated_minutes: 120 });
    expect(res.statusCode).toBe(201);
    expect(balanceCalls).toHaveLength(0);
  });
});
