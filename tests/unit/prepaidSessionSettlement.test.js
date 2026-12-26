/**
 * Prepaid table time (2026-12-23).
 *  - Stop billed a session the member had already paid for, and kept the unused minutes.
 *  - +1 Hr and Start Session took the minutes again when a lost answer was retried.
 *  - Voiding a Time Billing payment gave nothing back.
 * Real handlers, real auth.js, in-memory rows; the SQL is proven by
 * scripts/ci/test-session-settlement.sh.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installSettlementRpcs } from './helpers/settlementRpcs';
import { liveSessionCharge } from '../../src/lib/commander/prepaidSession';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: sessions } = await import('../../pages/api/time-billing/sessions/index.js');
const { default: sessionById } = await import('../../pages/api/time-billing/sessions/[id]/index.js');
const { default: stop } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');
const { default: pay } = await import('../../pages/api/time-billing/sessions/[id]/payment.js');
const { default: unseat } = await import('../../pages/api/dealer/player-unseat.js');
const { default: closeDay } = await import('../../pages/api/close-day.js');
const { default: cashier } = await import('../../pages/api/cashier.js');

const V = 12;
const CASHIER = staffRow('00000000-0000-4000-8000-0000000000c1', V, 'cashier');
const MANAGER = staffRow('00000000-0000-4000-8000-0000000000c2', V, 'manager');
const MEMBER = '00000000-0000-4000-8000-0000000000a1';
const NO_TIME = '00000000-0000-4000-8000-0000000000a2';
const OP = '00000000-0000-4000-8000-0000000000d1';
const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();
const session = (id, extra) => ({
  id, venue_id: V, member_id: MEMBER, player_name: 'Pat', table_number: 4, seat_number: 1, status: 'active', started_at: minutesAgo(60),
  rate_per_hour: 12, time_allocated_minutes: 0, time_added_minutes: 0, total_paused_minutes: 0, amount_paid: 0, ...extra,
});

let db;
beforeEach(() => {
  db = harness.reset({
    commander_staff: [CASHIER, MANAGER],
    poker_venues: [{ id: V, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: V, room_open: true, time_billing_rate: 12, auto_comp_rate: 0, desk_customization: {} }],
    commander_tables: [{ id: 't4', venue_id: V, table_number: 4, mode: 'cash' }],
    commander_members: [
      { id: MEMBER, venue_id: V, member_number: 'M1', membership_status: 'active', time_balance_minutes: 300, comp_balance: 50 },
      { id: NO_TIME, venue_id: V, member_number: 'M2', membership_status: 'active', time_balance_minutes: 0, comp_balance: 0 },
    ],
    commander_table_sessions: [
      session('prepaid', { time_allocated_minutes: 120 }),
      session('over', { seat_number: 2, time_allocated_minutes: 30 }),
      session('payg', { seat_number: 3, member_id: NO_TIME }),
      session('guest', { seat_number: 4, member_id: null, time_allocated_minutes: 120 }),
    ],
    commander_cash_transactions: [],
  });
  db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'], commander_table_sessions: ['id'] };
  installSettlementRpcs(db);
  db.rpcHandlers.commander_end_table_session = ({ p_session_id }) => {
    const s = db.tables.commander_table_sessions.find((r) => r.id === p_session_id && r.status !== 'ended');
    if (s) s.status = 'ended';
    return { data: s ? { ...s } : null, error: null };
  };
});

const row = (id) => db.tables.commander_table_sessions.find((s) => s.id === id);
const card = (id = MEMBER) => db.tables.commander_members.find((m) => m.id === id);
const send = async (handler, method, body, query = {}, who = CASHIER) => call(handler, { method, query, body, headers: await staffHeader(who) });
const doStop = (id) => send(stop, 'POST', {}, { id });

describe('a prepaid session costs nothing more, and unused minutes go back once', () => {
  it('Stop: no charge, 60 of 120 minutes returned; stopping again returns nothing', async () => {
    const res = await doStop('prepaid');
    expect(res.statusCode).toBe(200);
    expect(Number(res.body.data.total_charge)).toBe(0);
    expect(res.body.data.unused_minutes_returned).toBeGreaterThanOrEqual(59);
    const after = card().time_balance_minutes;
    expect(after).toBe(300 + res.body.data.unused_minutes_returned);
    await doStop('prepaid');
    expect(card().time_balance_minutes).toBe(after);
  });

  it('two Stops at the same moment, or a Stop and a tablet unseat, return the minutes once', async () => {
    await Promise.all([doStop('prepaid'), doStop('prepaid'), send(unseat, 'POST', { venue_id: V, session_id: 'prepaid' })]);
    expect(card().time_balance_minutes).toBeGreaterThanOrEqual(359);
    expect(card().time_balance_minutes).toBeLessThanOrEqual(360);
  });

  it('time past the funded minutes is not billed, as Close Day already ruled', async () => {
    const res = await doStop('over');
    expect(Number(res.body.data.total_charge)).toBe(0);
    expect(card().time_balance_minutes).toBe(300);
  });

  it('a pay-as-you-go member and a guest with a time limit are still billed by the clock', async () => {
    expect(Number((await doStop('payg')).body.data.total_charge)).toBeGreaterThanOrEqual(12);
    expect(Number((await doStop('guest')).body.data.total_charge)).toBeGreaterThanOrEqual(12);
  });

  it('+1 Hr on a member with no prepaid time moves the limit only: the session is still billed', async () => {
    const added = await send(sessionById, 'PATCH', { action: 'add_time', minutes: 60, operation_id: OP }, { id: 'payg' });
    expect(added.body.deducted_prepaid).toBe(false);
    const res = await doStop('payg');
    expect(Number(res.body.data.total_charge)).toBeGreaterThanOrEqual(12);
    expect(card(NO_TIME).time_balance_minutes).toBe(0);
  });

  it('Close Day uses the same rule', async () => {
    const res = await send(closeDay, 'POST', { venue_id: V, action: 'force_close' }, {}, MANAGER);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(row('prepaid')).toMatchObject({ status: 'ended', total_charge: 0 });
    expect(card().time_balance_minutes).toBeGreaterThanOrEqual(359);
    expect(row('payg').total_charge).toBeGreaterThanOrEqual(12);
  });

  it('minutes that could not be returned are reported and recorded, not hidden', async () => {
    db.rpcHandlers.commander_adjust_member_balances = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
    const res = await doStop('prepaid');
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unused_minutes_returned).toBe(0);
    expect(res.body.data.unused_minutes_not_returned).toBeGreaterThanOrEqual(59);
    expect(db.tables.commander_audit_logs.some((l) => l.action === 'session_unused_minutes_return_failed')).toBe(true);
  });
});

describe('a retried press takes the minutes once', () => {
  it('+1 Hr', async () => {
    const press = () => send(sessionById, 'PATCH', { action: 'add_time', minutes: 60, operation_id: OP }, { id: 'prepaid' });
    expect((await press()).statusCode).toBe(200);
    const again = await press();
    expect(again.body).toMatchObject({ success: true, replayed: true });
    expect(card().time_balance_minutes).toBe(240);
    expect(row('prepaid').time_added_minutes).toBe(60);
  });

  it('Start Session: one session, one deduction, also when both copies arrive together', async () => {
    const press = () => send(sessions, 'POST', {
      player_name: 'Pat', member_id: MEMBER, table_number: 4, seat_number: 8, time_allocated_minutes: 60, operation_id: OP,
    });
    const both = await Promise.all([press(), press()]);
    expect(both.map((r) => r.body.success)).toEqual([true, true]);
    expect((await press()).body.replayed).toBe(true);
    expect(card().time_balance_minutes).toBe(240);
    expect(db.tables.commander_table_sessions.filter((s) => s.seat_number === 8)).toHaveLength(1);
  });

  it('a start that failed gives the minutes back, and its id cannot start a session for nothing', async () => {
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      if (name === 'commander_table_sessions') {
        builder.insert = () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '23505', message: 'seat taken' } }) }) });
      }
      return builder;
    };
    const body = { player_name: 'Pat', member_id: MEMBER, table_number: 4, seat_number: 1, time_allocated_minutes: 60, operation_id: OP };
    expect((await send(sessions, 'POST', body)).statusCode).toBe(409);
    expect(card().time_balance_minutes).toBe(300);
    db.client.from = baseFrom;
    expect((await send(sessions, 'POST', body)).statusCode).toBe(409);
    expect(card().time_balance_minutes).toBe(300);
    expect(db.tables.commander_table_sessions).toHaveLength(4);
  });
});

describe('voiding a Time Billing payment gives back what it took', () => {
  const payThenVoid = async (method, amount) => {
    const paid = await send(pay, 'POST', { amount, payment_method: method, idempotency_key: `k-${method}` }, { id: 'over' });
    expect(paid.statusCode, JSON.stringify(paid.body)).toBe(200);
    return () => send(cashier, 'PATCH', { transaction_id: paid.body.cashier_transaction_id, void_reason: 'Wrong Player' }, {}, MANAGER);
  };

  it('prepaid minutes, the amount on the session, and the row, once', async () => {
    const doVoid = await payThenVoid('time_balance', 12);
    expect(card().time_balance_minutes).toBe(240);
    row('over').rate_per_hour = 20; // the rate has moved since: the minutes taken have not
    const res = await doVoid();
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ time_returned_member_id: MEMBER, time_returned_minutes: 60, time_returned_balance: 300 });
    expect(card().time_balance_minutes).toBe(300);
    expect(row('over').amount_paid).toBe(0);
    expect((await doVoid()).statusCode).toBe(400);
    expect(card().time_balance_minutes).toBe(300);
  });

  it('comps', async () => {
    const doVoid = await payThenVoid('comp', 20);
    expect(card().comp_balance).toBe(30);
    const res = await doVoid();
    expect(res.body).toMatchObject({ comp_restored_member_id: MEMBER, comp_restored_balance: 50 });
    expect(card().comp_balance).toBe(50);
    expect(row('over').amount_paid).toBe(0);
  });

  it('a void the database refuses is refused here, and nothing changes', async () => {
    const doVoid = await payThenVoid('comp', 20);
    db.rpcHandlers.commander_void_session_payment = () => ({ data: null, error: { code: 'XX000', message: 'down' } });
    expect((await doVoid()).statusCode).toBe(503);
    expect(db.tables.commander_cash_transactions[0].voided_at).toBeFalsy();
  });
});

describe('the Time Billing page', () => {
  it('shows a prepaid session owing nothing, and a pay-as-you-go one owing what Stop will bill', () => {
    // A fixed 50 minutes: exactly one hour would tip into the next half hour.
    const now = Date.parse(row('payg').started_at) + 50 * 60000;
    expect(liveSessionCharge(row('prepaid'), 12, now)).toBe(0);
    expect(liveSessionCharge(row('payg'), 12, now)).toBe(12);
    expect(liveSessionCharge({ ...row('payg'), time_added_minutes: 60, unfunded_added_minutes: 60 }, 12, now)).toBe(12);
    expect(liveSessionCharge(row('guest'), 12, now)).toBe(12);
  });

  it('LAW: start, add time and payment take their key from the attempt, never from the clock or an opened window', () => {
    const page = readFileSync('pages/commander/time-billing.js', 'utf8');
    expect(page.match(/sendMoneyAttempt\(pressAttempts, /g)).toHaveLength(3);
    expect(page).toContain('idempotency_key: `tb_pay_${key}`');
    expect(page.match(/operation_id: key/g)).toHaveLength(2);
    expect(page).not.toMatch(/idempotency[^\n]*Date\.now/i);
  });
});
