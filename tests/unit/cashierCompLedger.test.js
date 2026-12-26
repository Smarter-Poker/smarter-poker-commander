/**
 * Comps spent at the cashier are redemptions on the comp ledger, and a void is
 * their paired entry (2026-12-23). They used to move the balance only, and a
 * return that failed was answered as a successful void.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installSettlementRpcs } from './helpers/settlementRpcs';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: cashier } = await import('../../pages/api/cashier.js');
const CASHIER = staffRow('00000000-0000-4000-8000-0000000000c1', 12, 'cashier');
const MANAGER = staffRow('00000000-0000-4000-8000-0000000000m1', 12, 'manager');
const MEMBER = '00000000-0000-4000-8000-0000000000a1';

let db;
beforeEach(() => {
  db = harness.reset({
    commander_staff: [CASHIER, MANAGER],
    poker_venues: [{ id: 12, timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, room_open: true, desk_customization: {} }],
    commander_members: [{ id: MEMBER, venue_id: 12, first_name: 'Pat', last_name: 'R', membership_status: 'active', comp_balance: 100, comp_lifetime_redeemed: 0 }],
    commander_cash_transactions: [],
  });
  db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
  installSettlementRpcs(db);
});
const member = () => db.tables.commander_members[0];
const log = () => db.tables.commander_member_comp_log || [];
const post = async (body, key = 'cashier_key-0001') => call(cashier, {
  method: 'POST', headers: { ...await staffHeader(CASHIER), 'x-idempotency-key': key },
  body: { venue_id: 12, type: 'buy_in', player_name: 'Pat R', member_id: MEMBER, amount: 40, payment_method: 'comp', ...body },
});
const doVoid = async (id) => call(cashier, {
  method: 'PATCH',
  headers: {
    ...(await staffHeader(CASHIER)),
    'x-staff-override': (await staffHeader(MANAGER))['x-staff-session'],
  },
  body: { transaction_id: id, void_reason: 'Wrong Player' },
});

describe('comps at the cashier', () => {
  it('a comp buy-in is a redemption line, and its void is the paired line', async () => {
    const res = await post({});
    expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.comp_balance_after).toBe(60);
    expect(log()).toEqual([expect.objectContaining({ type: 'redeem', amount: -40, balance_after: 60, idempotency_key: `cashier_comp:${res.body.data.id}` })]);
    expect(member().comp_lifetime_redeemed).toBe(40);

    const voided = await doVoid(res.body.data.id);
    expect(voided.body).toMatchObject({ success: true, comp_restored_member_id: MEMBER, comp_restored_balance: 100 });
    expect(log()[1]).toMatchObject({ type: 'void', amount: 40, idempotency_key: `void:${log()[0].id}` });
    expect(log()[1].notes.startsWith(`VOID-REF:${log()[0].id} |`)).toBe(true);
    expect(member()).toMatchObject({ comp_balance: 100, comp_lifetime_redeemed: 0 });
  });

  it('only the comp leg of a split sale is redeemed', async () => {
    const res = await post({ payment_method: 'cash', split_tender: [{ method: 'cash', amount: 25 }, { method: 'comp', amount: 15 }] });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
    expect(log()).toEqual([expect.objectContaining({ amount: -15, idempotency_key: `cashier_comp:${res.body.split_transactions[1].id}` })]);
  });

  it('a return that fails stops the void: nothing is reported or written as voided', async () => {
    const sale = await post({});
    const real = db.rpcHandlers.commander_txn_award_comp;
    db.rpcHandlers.commander_txn_award_comp = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
    const failed = await doVoid(sale.body.data.id);
    expect(failed.statusCode).toBe(503);
    expect(failed.body.code).toBe('COMP_RESTORE_FAILED');
    expect(db.tables.commander_cash_transactions[0].voided_at).toBeFalsy();
    db.rpcHandlers.commander_txn_award_comp = real;
    expect((await doVoid(sale.body.data.id)).statusCode).toBe(200);
    expect(member().comp_balance).toBe(100);
  });

  it('a sale that was not recorded puts the comps back, and the next try pays again', async () => {
    db.failTables.commander_cash_transactions = false;
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      if (name === 'commander_cash_transactions') builder.insert = () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) });
      return builder;
    };
    expect((await post({})).statusCode).toBe(500);
    expect(member().comp_balance).toBe(100);
    db.client.from = baseFrom;
    expect((await post({})).statusCode).toBe(201);
    expect(member().comp_balance).toBe(60);
  });

  it('a lost answer from the ledger is asked again under the same key, and takes the comps once', async () => {
    const real = db.rpcHandlers.commander_txn_award_comp;
    let calls = 0;
    db.rpcHandlers.commander_txn_award_comp = (args) => {
      calls += 1;
      const answer = real(args);
      return calls === 1 ? { data: null, error: { message: 'fetch failed' } } : answer;
    };
    expect((await post({})).statusCode).toBe(201);
    expect(member().comp_balance).toBe(60);
  });

  it('a sale from before the ledger returns its comps once, with no credit line for a redemption never held', async () => {
    db.tables.commander_cash_transactions.push({
      id: 'old-1', venue_id: 12, type: 'buy_in', amount: 30, player_name: 'Pat R', created_at: new Date().toISOString(),
      notes: `[COMP_DEDUCTED:30.00] [MEMBER:${MEMBER}]`, voided_at: null,
    });
    expect((await doVoid('old-1')).body.comp_restored_balance).toBe(130);
    expect(log()).toEqual([expect.objectContaining({ type: 'void', amount: 0 })]);
  });
});
