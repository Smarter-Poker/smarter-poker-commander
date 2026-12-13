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

it('seats, charges card time, moves, ends and retries one member session without changing the other club', async () => {
  const { default: sessionAction } = await import('../../pages/api/dealer/session-action.js');
  const { default: unseat } = await import('../../pages/api/dealer/player-unseat.js');
  const db = seed();
  const headers = await staffHeader(CASHIER);
  const card = db.tables.commander_members[0];
  const other = { id: 'other-card', venue_id: 99, time_balance_minutes: 300, member_number: card.member_number };
  db.tables.commander_members.push(other);
  db.tables.commander_table_sessions = [];
  db.tables.commander_tables.push({ id: 'tbl-5', venue_id: 12, table_number: 5, max_seats: 9, mode: 'cash' });
  db.rpcHandlers.commander_adjust_member_balances = ({p_member_id, p_time_delta}) => {
    expect(p_member_id).toBe(card.id);
    card.time_balance_minutes += p_time_delta;
    return { data: null, error: null };
  };
  db.rpcHandlers.commander_adjust_session_added_minutes = ({p_session_id,p_delta}) => {
    const s = rows().find(r => r.id === p_session_id);
    s.time_added_minutes = (s.time_added_minutes || 0) + p_delta;
    return { data: s.time_added_minutes, error: null };
  };
  db.rpcHandlers.commander_end_table_session = ({p_session_id}) => {
    const s = rows().find(r => r.id === p_session_id && r.status === 'active');
    if (s) s.status = 'ended';
    return { data: s || null, error: null };
  };
  db.rpcHandlers.commander_end_session_with_seat = args => {
    const result=db.rpcHandlers.commander_end_table_session(args);
    const session=result.data;
    const chair=session && db.tables.commander_table_seats.find(row=>row.venue_id===session.venue_id && row.table_number===session.table_number && row.seat_number===session.seat_number);
    const released=Boolean(chair && args.p_expected && ['member_id','player_name','seated_at'].every(key=>(chair[key] ?? null)===(args.p_expected[key] ?? null)));
    if(released)Object.assign(chair,{status:'empty',member_id:null,player_name:null,seated_at:null,vacancy_key:args.p_session_id});
    return {data:{ended_session:session,seat_release:{released,reason:released?'released':'occupancy_missing',seat_call_claim:{claimed:false,reason:'no_waiting_player'}}},error:result.error};
  };
  const opened = await start(CASHIER,{member_id: card.id,time_allocated_minutes: 60,rate_per_hour:12});
  expect(opened.statusCode).toBe(201);
  const id = opened.body.data.id;
  expect(card.time_balance_minutes).toBe(240);
  expect((await addTime(CASHIER,id,{minutes:30})).statusCode).toBe(200);
  expect(card.time_balance_minutes).toBe(210);
  const moved = await call(sessionAction,{method:'POST',headers,body:{venue_id:12,table_number:4,seat_number:5,action:'move',target_table:5,target_seat:3}});
  expect(moved.statusCode).toBe(200);
  expect(rows()[0]).toMatchObject({id, member_id:card.id,table_number:5,seat_number:3});
  const finish = () => call(unseat,{method:'POST',headers,body:{venue_id:12,session_id:id}});
  const ended = await finish();
  expect(ended.statusCode).toBe(200);
  expect(rows()[0].status).toBe('ended');
  const balanceAfter = 210 + ended.body.data.unused_minutes_returned;
  expect(card.time_balance_minutes).toBe(balanceAfter);
  expect(db.tables.commander_table_seats.find(r => r.table_number === 5).status).toBe('empty');
  const repeated=await finish();
  expect(repeated.statusCode).toBe(200);
  expect(repeated.body.data.already_ended).toBe(true);
  expect(repeated.body.data.unused_minutes_returned).toBe(0);
  expect(card.time_balance_minutes).toBe(balanceAfter);
  expect(other.time_balance_minutes).toBe(300);
});
