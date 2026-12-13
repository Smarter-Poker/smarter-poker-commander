/**
 * Comp rates applied (2026-12-11, lane comp-rates-applied): the real
 * time-billing stop and dealer session end handlers on the in-memory
 * database, with the real auth.js. Proves one award per session, the right
 * amount and reason, and that a room with no rates gets exactly the old
 * Auto Rake-Back amount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

const { default: stop } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');
const { default: dealerEnd } = await import('../../pages/api/dealer/sessions/[id]/end.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier');
// Saturday 2026-12-12 16:00 Chicago; sessions start 3.5 hours earlier.
const SAT_NOW = new Date('2026-12-12T22:00:00.000Z');
const WED_NOW = new Date('2026-12-09T22:00:00.000Z');
const MIN = 60000;

const R = (over) => ({
  venue_id: 12, rate_type: 'hourly', per_unit: 1, unit_label: 'hr', min_session_hours: null,
  weekday_multiplier: 1, weekend_multiplier: 1.5, happy_hour_multiplier: 1, vip_multiplier: 2,
  is_active: true, is_default: false, created_at: '2026-01-01T00:00:00Z', settings: {}, ...over,
});

const ROOM_RATES = [
  R({ id: 'rate-12', name: 'NLH 1/2', comp_value: 1, min_stakes: '1/2', game_types: ['nlh'], is_default: true }),
  R({ id: 'rate-25', name: 'NLH PLO 2/5', comp_value: 2, min_stakes: '2/5', game_types: ['nlh', 'plo'] }),
  R({ id: 'rate-510', name: 'Big Game', comp_value: 4, min_stakes: '5/10', game_types: ['nlh', 'plo'], vip_multiplier: 3 }),
  // Another room's rate and a template with no room never apply here.
  R({ id: 'other-room', venue_id: 99, name: 'Other', comp_value: 50, min_stakes: null, game_types: [] }),
  R({ id: 'template', venue_id: null, name: 'Template', comp_value: 50, min_stakes: null, game_types: [] }),
];

let log;

function seed({ rates = [], autoCompRate = 1.5, tables, members, now = SAT_NOW } = {}) {
  vi.setSystemTime(now);
  const started = new Date(now.getTime() - 210 * MIN).toISOString();
  const db = resetWithExtras({
    commander_staff: [CASHIER],
    poker_venues: [{ id: 12, timezone: 'America/Chicago', state: 'TX' }],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 10, auto_comp_rate: autoCompRate, desk_customization: {} }],
    commander_comp_rates: rates,
    commander_tables: tables || [
      { id: 't1', venue_id: 12, table_number: 1, game_type: 'nlh', stakes: '1/2' },
      { id: 't2', venue_id: 12, table_number: 2, game_type: 'plo', stakes: '5/10' },
      { id: 't3', venue_id: 12, table_number: 3, game_type: 'stud', stakes: '1/2' },
    ],
    commander_members: members || [
      { id: 'mem-1', venue_id: 12, membership_tier: 'monthly', comp_balance: 0, comp_lifetime_earned: 0 },
      { id: 'mem-vip', venue_id: 12, membership_tier: 'vip', comp_balance: 0, comp_lifetime_earned: 0 },
    ],
    commander_table_sessions: [
      { id: 's1', venue_id: 12, member_id: 'mem-1', table_number: 1, seat_number: 1, status: 'active', started_at: started, rate_per_hour: 10, total_paused_minutes: 0 },
      { id: 's2', venue_id: 12, member_id: 'mem-vip', table_number: 2, seat_number: 1, status: 'active', started_at: started, rate_per_hour: 10, total_paused_minutes: 0 },
      { id: 's3', venue_id: 12, member_id: 'mem-1', table_number: 3, seat_number: 2, status: 'active', started_at: started, rate_per_hour: 10, total_paused_minutes: 0 },
    ],
    commander_member_comp_log: [],
  });
  log = db.tables.commander_member_comp_log;
  // commander_txn_award_comp as the database implements it (catalog read
  // 2026-12-11): a repeat idempotency key is a replay and moves nothing.
  db.rpcHandlers.commander_txn_award_comp = (a) => {
    if (a.p_idempotency_key && log.some((r) => r.idempotency_key === a.p_idempotency_key)) {
      return { data: { replayed: true }, error: null };
    }
    const member = db.tables.commander_members.find((m) => m.id === a.p_member_id);
    log.push({ member_id: a.p_member_id, amount: a.p_log_amount, type: a.p_type, reason: a.p_reason, notes: a.p_notes ?? null, idempotency_key: a.p_idempotency_key });
    member.comp_balance = Math.round((member.comp_balance + a.p_comp_delta) * 100) / 100;
    return { data: { replayed: false }, error: null };
  };
  db.rpcHandlers.commander_adjust_member_balances = () => ({ data: null, error: null });
  db.rpcHandlers.commander_end_table_session = (a) => {
    const s = db.tables.commander_table_sessions.find((x) => x.id === a.p_session_id && x.status !== 'ended');
    if (!s) return { data: null, error: null };
    s.status = 'ended';
    return { data: { ...s }, error: null };
  };
  db.rpcHandlers.commander_end_session_with_seat = args => {
    const result=db.rpcHandlers.commander_end_table_session(args);
    return {data:{ended_session:result.data,seat_release:{released:false,reason:'occupancy_missing'}},error:result.error};
  };
  return db;
}

const stopAs = async (id) => call(stop, { method: 'POST', query: { id }, headers: await staffHeader(CASHIER) });
const balance = (id) => harness.db.tables.commander_members.find((m) => m.id === id).comp_balance;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('a room with no rates keeps the old Auto Rake-Back award exactly', () => {
  it('210 minutes at $1.50/hr pays $5.25 with the old reason and key', async () => {
    seed({ rates: [] });
    const res = await stopAs('s1');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.auto_comp_awarded).toBe(5.25);
    expect(log).toEqual([{
      member_id: 'mem-1', amount: 5.25, type: 'auto_hourly',
      reason: 'Seat-Time Auto-Comp (210 Min @ $1.5/Hr)', notes: null, idempotency_key: 'auto-comp:s1',
    }]);
  });
  it('a room with neither rates nor rake-back pays nothing', async () => {
    seed({ rates: [], autoCompRate: 0 });
    const res = await stopAs('s1');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.auto_comp_awarded).toBe(0);
    expect(log).toHaveLength(0);
  });
  it('rates only in other rooms or with no room change nothing', async () => {
    seed({ rates: ROOM_RATES.filter((r) => r.venue_id !== 12) });
    await stopAs('s1');
    expect(log.map((r) => [r.amount, r.reason])).toEqual([[5.25, 'Seat-Time Auto-Comp (210 Min @ $1.5/Hr)']]);
  });
});

describe('a matching hourly rate pays when it is at least the Auto Rake-Back', () => {
  it('NLH 1/2 on a Saturday: 3.5 Hr x $1.00 x 1.5 Weekend, once', async () => {
    seed({ rates: ROOM_RATES });
    const res = await stopAs('s1');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.auto_comp_awarded).toBe(5.25);
    expect(log).toEqual([{
      member_id: 'mem-1', amount: 5.25, type: 'auto_hourly',
      reason: 'Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00 × 1.5 Weekend', notes: 'rate:rate-12', idempotency_key: 'auto-comp:s1',
    }]);
    // A retried stop cannot pay again.
    const again = await stopAs('s1');
    expect(again.statusCode).toBe(400);
    expect(log).toHaveLength(1);
    // Even a stop that got past the status check again (a race) replays the
    // same idempotency key and moves nothing.
    harness.db.tables.commander_table_sessions.find((s) => s.id === 's1').status = 'active';
    const raced = await stopAs('s1');
    expect(raced.statusCode).toBe(200);
    expect(raced.body.data.auto_comp_awarded).toBe(0);
    expect(log).toHaveLength(1);
    expect(balance('mem-1')).toBe(5.25);
  });
  it('on a Wednesday the rate ($3.50) is below the rake-back ($5.25), so the rake-back pays: a rate never lowers earnings', async () => {
    seed({ rates: ROOM_RATES, now: WED_NOW });
    await stopAs('s1');
    expect(log.map((r) => [r.amount, r.reason])).toEqual([[5.25, 'Seat-Time Auto-Comp (210 Min @ $1.5/Hr)']]);
  });
  it('a VIP member at PLO 5/10 earns under the 5/10 rate at the VIP multiplier only', async () => {
    seed({ rates: ROOM_RATES });
    await stopAs('s2');
    expect(log.map((r) => [r.amount, r.reason, r.notes])).toEqual([[42, 'Hourly Rate: Big Game · 3.5 Hr × $4.00 × 3 VIP', 'rate:rate-510']]);
  });
  it('a table no rate fits (Stud) pays the Auto Rake-Back Rate, never both', async () => {
    seed({ rates: ROOM_RATES });
    await stopAs('s3');
    expect(log.map((r) => [r.amount, r.reason])).toEqual([[5.25, 'Seat-Time Auto-Comp (210 Min @ $1.5/Hr)']]);
  });
  it('when the rates cannot be read the Auto Rake-Back pays exactly as before', async () => {
    const db = seed({ rates: ROOM_RATES });
    db.failTables.commander_comp_rates = true;
    const res = await stopAs('s1');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.auto_comp_awarded).toBe(5.25);
    expect(log.map((r) => [r.amount, r.reason])).toEqual([[5.25, 'Seat-Time Auto-Comp (210 Min @ $1.5/Hr)']]);
  });
});

describe('Per Session rates', () => {
  it('pay a flat comp once per session beside the hourly award', async () => {
    seed({ rates: [...ROOM_RATES, R({ id: 'sess', rate_type: 'session', name: 'Session Bonus', comp_value: 3, min_stakes: null, game_types: [], min_session_hours: 2 })] });
    const res = await stopAs('s1');
    expect(res.body.data.session_comp_awarded).toBe(4.5);
    expect(log.map((r) => [r.idempotency_key, r.amount, r.reason])).toEqual([
      ['auto-comp:s1', 5.25, 'Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00 × 1.5 Weekend'],
      ['rate-session:s1', 4.5, 'Session Rate: Session Bonus · 1 Session × $3.00 × 1.5 Weekend'],
    ]);
  });
  it('do not pay a session shorter than their minimum hours', async () => {
    seed({ rates: [R({ id: 'sess', rate_type: 'session', name: 'Long Session', comp_value: 3, min_stakes: null, game_types: [], min_session_hours: 4 })] });
    await stopAs('s1');
    expect(log.map((r) => r.idempotency_key)).toEqual(['auto-comp:s1']);
  });
});

describe('the dealer tablet ends sessions under the same rule', () => {
  it('dealer session end pays the rate once under the unified auto-comp key', async () => {
    seed({ rates: ROOM_RATES });
    const res = await call(dealerEnd, { method: 'POST', query: { id: 's1' }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.comp_earned).toBe(5.25);
    expect(log.map((r) => [r.idempotency_key, r.amount, r.reason])).toEqual([
      ['auto-comp:s1', 5.25, 'Hourly Rate: NLH 1/2 · 3.5 Hr × $1.00 × 1.5 Weekend'],
    ]);
    const again = await call(dealerEnd, { method: 'POST', query: { id: 's1' }, headers: await staffHeader(CASHIER) });
    expect(again.statusCode).toBe(200);
    expect(again.body.data.already_ended).toBe(true);
    expect(again.body.data.unused_minutes_returned).toBe(0);
    expect(again.body.data.comp_earned).toBe(0);
    expect(log).toHaveLength(1);
  });
  it('a room with no rates keeps the old dealer award and reason', async () => {
    seed({ rates: [] });
    await call(dealerEnd, { method: 'POST', query: { id: 's1' }, headers: await staffHeader(CASHIER) });
    expect(log.map((r) => [r.amount, r.reason, r.notes])).toEqual([[5.25, 'Auto comp: 210 min × $1.5/hr', null]]);
  });
});
