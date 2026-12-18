/**
 * Route audit 2026-12-10 (CMD-I): POST /api/time-billing/sessions/[id]/payment
 * looked for its idempotency key in the notes of earlier cage rows and only
 * then moved money, so two submits with one key both passed the look and both
 * deducted the member's prepaid minutes and both added to amount_paid; a
 * request with no key had no protection at all. The payment now claims its
 * key with the unique cage ledger row before any balance moves, and a key is
 * required.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: pay } = await import(routePath('pages/api/time-billing/sessions/[id]/payment.js'));
const CASHIER = staffRow('cash-a', 12, 'cashier');
let member;
let session;

beforeEach(() => {
  const db = resetCmdi({
    commander_staff: [CASHIER],
    commander_table_sessions: [{ id: 'ts-1', venue_id: 12, member_id: 'm-1', player_name: 'Morgan', table_number: 3, seat_number: 5, rate_per_hour: 12, amount_paid: 0 }],
    commander_cash_transactions: [],
  }, { commander_cash_transactions: ['idempotency_key'] });
  member = { time_balance_minutes: 600 };
  session = db.tables.commander_table_sessions[0];
  db.rpcHandlers.commander_adjust_member_balances = (a) => {
    if (member.time_balance_minutes + a.p_time_delta < 0) return { data: null, error: { code: 'P0001', message: 'insufficient' } };
    member.time_balance_minutes += a.p_time_delta;
    return { data: { ...member }, error: null };
  };
  db.rpcHandlers.commander_adjust_table_session_payment = (a) => {
    session.amount_paid += a.p_delta;
    return { data: { ...session }, error: null };
  };
});

const submit = async (body) => call(pay, { method: 'POST', query: { id: 'ts-1' }, headers: await staffHeader(CASHIER), body });

describe('POST /api/time-billing/sessions/[id]/payment claims its key before money moves', () => {
  it('restricted: two concurrent submits with one key deduct prepaid time once', async () => {
    const body = { amount: 12, payment_method: 'time_balance', idempotency_key: 'tb_pay_ts-1_abc' };
    const [a, b] = await Promise.all([submit(body), submit(body)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.body.replayed, b.body.replayed].sort()).toEqual([false, true]);
    expect(member.time_balance_minutes).toBe(540);
    expect(session.amount_paid).toBe(12);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
  });

  it('restricted: a payment with no key is refused before any balance moves', async () => {
    const res = await submit({ amount: 12, payment_method: 'time_balance' });
    expect(res.statusCode).toBe(400);
    expect(member.time_balance_minutes).toBe(600);
    expect(session.amount_paid).toBe(0);
  });

  it('allowed: a failed deduction releases the claim, so the same key can be retried', async () => {
    member.time_balance_minutes = 10;
    const body = { amount: 12, payment_method: 'time_balance', idempotency_key: 'tb_pay_ts-1_def' };
    const first = await submit(body);
    expect(first.statusCode).toBe(400);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
    member.time_balance_minutes = 600;
    const second = await submit(body);
    expect(second.statusCode).toBe(200);
    expect(second.body.replayed).toBe(false);
    expect(member.time_balance_minutes).toBe(540);
  });

  it('restricted: a [MEMBER:] tag typed into the note is removed (2026-12-18, cashMemberTag.stripMemberTags)', async () => {
    // The session carries the member; a typed tag would outrank it in title31.resolveLinkedMembers.
    const forged = '[MEMBER:22222222-2222-4222-8222-222222222222]';
    const res = await submit({ amount: 24, payment_method: 'cash', idempotency_key: 'tb_pay_ts-1_tag', notes: `Window 2 ${forged}` });
    expect(res.statusCode).toBe(200);
    const row = harness.db.tables.commander_cash_transactions.at(-1);
    expect(row.notes).not.toContain('[MEMBER:');
    expect(row.notes).toContain('Window 2');
    expect(row.session_id).toBe('ts-1');
  });

  it('allowed: a cash payment records one cage row carrying its claimed key', async () => {
    const res = await submit({ amount: 24, payment_method: 'cash', idempotency_key: 'tb_pay_ts-1_ghi' });
    expect(res.statusCode).toBe(200);
    const rows = harness.db.tables.commander_cash_transactions;
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotency_key).toBe('tb_pay:12:ts-1:tb_pay_ts-1_ghi');
    expect(res.body.cashier_transaction_id).toBe(rows[0].id);
  });
});

describe('POST /api/time-billing/sessions/[id]/payment comp retry', () => {
  it('restricted: a retry after a failed attempt takes the comp again instead of replaying the returned one', async () => {
    const { installCompLedger } = await import('./helpers/cmdiHarness');
    harness.db.tables.commander_members = [{ id: 'm-1', venue_id: 12, comp_balance: 100, comp_lifetime_earned: 100 }];
    installCompLedger(harness.db);
    let failOnce = true;
    harness.db.rpcHandlers.commander_adjust_table_session_payment = (a) => {
      if (failOnce) { failOnce = false; return { data: null, error: { code: 'XX000', message: 'transient' } }; }
      session.amount_paid += a.p_delta;
      return { data: { ...session }, error: null };
    };
    const body = { amount: 20, payment_method: 'comp', idempotency_key: 'tb_pay_ts-1_comp' };
    const first = await submit(body);
    expect(first.statusCode).toBe(500);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(100);
    const second = await submit(body);
    expect(second.statusCode).toBe(200);
    expect(session.amount_paid).toBe(20);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(80);
  });
});
