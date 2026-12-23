/**
 * Route audit 2026-12-10 (CMD-J): POST /api/time-billing/sessions/[id]/payment
 * claims its key with the cage ledger row before money moves (CMD-I). Every
 * RETURNED error released the claim, but an exception thrown after the claim
 * left it, so a retry answered "already recorded" for a payment that took no
 * money. The catch now settles from what is known: nothing committed releases
 * the claim; an outcome that cannot be known (the call that throws is the
 * deduction or the payment itself) keeps it, so a retry can never take the
 * money twice.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: pay } = await import(routePath('pages/api/time-billing/sessions/[id]/payment.js'));
const CASHIER = staffRow('cash-j', 12, 'cashier');
let member;
let session;
let throwOn;

beforeEach(() => {
  const db = resetCmdj({
    commander_staff: [CASHIER],
    // No hourly rate on the session: a prepaid-time payment reads the room's rate.
    commander_table_sessions: [{ id: 'ts-j', venue_id: 12, member_id: 'm-1', player_name: 'Morgan', table_number: 3, seat_number: 5, rate_per_hour: null, amount_paid: 0 }],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }],
    commander_cash_transactions: [],
  }, { commander_cash_transactions: ['idempotency_key'] });
  member = { time_balance_minutes: 600 };
  session = db.tables.commander_table_sessions[0];
  throwOn = null;
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const builder = baseFrom(name);
    if (throwOn !== name) return builder;
    // Only the payment's own read of the rate; the closed-day check reads the
    // same table for other columns.
    const baseSelect = builder.select;
    builder.select = (columns, ...rest) => {
      if (columns === 'time_billing_rate') throw new Error(`connection dropped reading ${name}`);
      return baseSelect(columns, ...rest);
    };
    return builder;
  };
  db.rpcHandlers.commander_adjust_member_balances = (a) => {
    if (throwOn === 'deduction') throw new Error('connection dropped mid deduction');
    if (member.time_balance_minutes + a.p_time_delta < 0) return { data: null, error: { code: 'P0001', message: 'insufficient' } };
    member.time_balance_minutes += a.p_time_delta;
    return { data: { ...member }, error: null };
  };
  db.rpcHandlers.commander_adjust_table_session_payment = (a) => {
    if (throwOn === 'payment') throw new Error('connection dropped mid payment');
    session.amount_paid += a.p_delta;
    return { data: { ...session }, error: null };
  };
});

const submit = async (body) => call(pay, { method: 'POST', query: { id: 'ts-j' }, headers: await staffHeader(CASHIER), body });
const ledger = () => harness.db.tables.commander_cash_transactions;
const BODY = { amount: 12, payment_method: 'time_balance', idempotency_key: 'tb_pay_ts-j_1' };

describe('POST /api/time-billing/sessions/[id]/payment after an exception', () => {
  it('restricted: an exception before any money moved leaves no claim, so the retry takes the payment', async () => {
    throwOn = 'commander_venue_settings';
    const first = await submit(BODY);
    expect(first.statusCode).toBe(500);
    expect(ledger()).toHaveLength(0);
    throwOn = null;
    const retry = await submit(BODY);
    expect(retry.statusCode).toBe(200);
    expect(retry.body.replayed).toBe(false);
    expect(member.time_balance_minutes).toBe(540);
    expect(session.amount_paid).toBe(12);
    expect(ledger()).toHaveLength(1);
  });

  it('allowed: an exception inside the deduction keeps the claim (its outcome is unknown), so a retry never deducts twice', async () => {
    throwOn = 'deduction';
    const first = await submit(BODY);
    expect(first.statusCode).toBe(500);
    expect(ledger()).toHaveLength(1);
    throwOn = null;
    const retry = await submit(BODY);
    expect(retry.statusCode).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(member.time_balance_minutes).toBe(600);
  });

  it('allowed: an exception inside the payment call keeps the claim and the deduction (the payment may have recorded)', async () => {
    throwOn = 'payment';
    const first = await submit(BODY);
    expect(first.statusCode).toBe(500);
    expect(ledger()).toHaveLength(1);
    expect(member.time_balance_minutes).toBe(540);
    throwOn = null;
    const retry = await submit(BODY);
    expect(retry.body.replayed).toBe(true);
    expect(member.time_balance_minutes).toBe(540);
  });

  it('allowed: a normal payment is unchanged', async () => {
    const res = await submit(BODY);
    expect(res.statusCode).toBe(200);
    expect(res.body.replayed).toBe(false);
    expect(member.time_balance_minutes).toBe(540);
  });
});
