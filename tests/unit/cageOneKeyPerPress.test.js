/**
 * One key per press at the cage (2026-12-23): markers, repayments and drop
 * counts had none; a closed box still belonged to its last holder; a split sale
 * printed the whole total under one method; and a refused membership did not
 * say that nothing had been posted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { installSettlementRpcs } from './helpers/settlementRpcs';
import { createMoneyAttempts } from '../../src/lib/commander/moneyAttempt';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: vault } = await import('../../pages/api/cashier/vault-markers.js');
const { default: boxes } = await import('../../pages/api/cashier/player-boxes.js');
const { default: membership } = await import('../../pages/api/cashier/membership.js');
const { buildCashierThermalPayload, buildThermalReceiptHtml } = await import('../../src/components/commander/cashier/cashierUtils');

const CASHIER = staffRow('00000000-0000-4000-8000-0000000000c1', 12, 'cashier');
const MANAGER = staffRow('00000000-0000-4000-8000-0000000000m1', 12, 'manager');
const ID = (n) => `00000000-0000-4000-8000-0000000000${n}`;

let db;
beforeEach(() => {
  db = harness.reset({
    commander_staff: [CASHIER, MANAGER],
    poker_venues: [{ id: 12, timezone: 'America/Chicago' }],
    commander_venue_settings: [{
      venue_id: 12, room_open: true, updated_at: '2026-12-23T00:00:00Z',
      desk_customization: {
        tc_config: {
          player_markers: [{ id: 'mk-1', marker_number: 'M-1', member_id: ID('a1'), player_name: 'Pat', amount_usd: 500, repaid_usd: 0, remaining_usd: 500, status: 'active', issued_at: '2026-12-20T00:00:00Z', repayments: [] }],
          player_boxes: [{ id: ID('b1'), box_number: '7', player_name: 'Old Holder', member_id: ID('a1'), balance: 0, status: 'closed', opened_at: '2026-01-01T00:00:00Z', closed_at: '2026-06-01T00:00:00Z', history: [] }],
        },
      },
    }],
    commander_members: [
      { id: ID('a1'), venue_id: 12, first_name: 'Old', last_name: 'Holder', membership_status: 'active' },
      { id: ID('a2'), venue_id: 12, first_name: 'New', last_name: 'Holder', membership_status: 'active' },
      { id: ID('a3'), venue_id: 12, first_name: 'Ban', last_name: 'Ned', membership_status: 'banned' },
    ],
    commander_cash_transactions: [],
  });
  installSettlementRpcs(db);
});
const post = async (handler, body, key, extraHeaders = {}) => call(handler, {
  method: 'POST',
  headers: { ...await staffHeader(CASHIER), ...(key ? { 'x-idempotency-key': key } : {}), ...extraHeaders },
  body: { venue_id: 12, ...body },
});
const mgrOverride = async () => ({ 'x-staff-override': (await staffHeader(MANAGER))['x-staff-session'] });
const config = () => db.tables.commander_venue_settings[0].desk_customization.tc_config;

describe('vault markers', () => {
  const REPAY = { action: 'repay_marker', marker_id: 'mk-1', amount_usd: 100, payment_method: 'cash' };

  it('a repayment pressed again after a lost answer is one repayment, also when both arrive together', async () => {
    const both = await Promise.all([post(vault, REPAY, 'vault_key-1'), post(vault, REPAY, 'vault_key-1')]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const again = await post(vault, REPAY, 'vault_key-1');
    expect(again.body.replayed).toBe(true);
    expect(again.body.data.marker.remaining_usd).toBe(400);
    expect(config().player_markers[0].repayments).toHaveLength(1);
    expect((await post(vault, REPAY, 'vault_key-2')).body.data.marker.remaining_usd).toBe(300);
  });

  it('a marker and a drop count are recorded once per key; a key cannot be reused for another entry', async () => {
    const issue = { action: 'issue_marker', player_name: 'New Holder', member_id: ID('a2'), member_limit_usd: 1000, requested_amount_usd: 200 };
    const drop = { action: 'reconcile_drop', table_number: 4, expected_table_drop_usd: 1000, counted_drop_usd: 1000 };
    for (const [body, key] of [[issue, 'vault_key-3'], [drop, 'vault_key-4']]) {
      expect((await post(vault, body, key)).statusCode).toBe(200);
      expect((await post(vault, body, key)).body.replayed).toBe(true);
    }
    expect(config().player_markers).toHaveLength(2);
    expect(config().drop_reconciliations).toHaveLength(1);
    expect((await post(vault, { ...issue, requested_amount_usd: 300 }, 'vault_key-3')).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await post(vault, issue)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('a closed box', () => {
  it('opens for the player who deposits, not for its last holder', async () => {
    const res = await post(boxes, { action: 'deposit', box_number: '7', player_name: 'New Holder', member_id: ID('a2'), amount: 500 }, 'box_key-1', await mgrOverride());
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.box).toMatchObject({ player_name: 'New Holder', member_id: ID('a2'), balance: 500, status: 'active', closed_at: null });
    expect(res.body.data.box.opened_at > '2026-06-01').toBe(true);
    expect(res.body.data.box.history.at(-1)).toMatchObject({ previous_holder: 'Old Holder', reopened_for: 'New Holder' });
  });
  it('a name alone does not inherit the last member, and no name opens nothing', async () => {
    expect((await post(boxes, { action: 'deposit', box_id: ID('b1'), amount: 500 }, 'box_key-2', await mgrOverride())).body.code).toBe('BOX_CLOSED');
    const res = await post(boxes, { action: 'deposit', box_number: '7', player_name: 'Walk Up', amount: 500 }, 'box_key-3', await mgrOverride());
    expect(res.body.data.box).toMatchObject({ player_name: 'Walk Up', member_id: null });
  });
});

describe('a split sale\'s receipt', () => {
  const tx = {
    id: 'leg-1', type: 'buy_in', amount: 300, payment_method: 'cash', player_name: 'Pat',
    split_transactions: [{ id: 'leg-1', payment_method: 'cash', amount: 200 }, { id: 'leg-2', payment_method: 'card', amount: 100 }],
  };
  it('names both payments with their own amounts, on paper and on the thermal printer', () => {
    const { lines, total } = buildCashierThermalPayload(tx);
    const value = (label) => lines.find((l) => l.label === label)?.value;
    expect([value('Cash'), value('Card'), value('Method'), value('Second Receipt #'), total]).toEqual(['$200', '$100', 'SPLIT TENDER', 'leg-2', '$300']);
    const html = buildThermalReceiptHtml(tx);
    expect(html).toMatch(/Cash:<\/span><span class="bold">\$200/);
    expect(html).toMatch(/Card:<\/span><span class="bold">\$100/);
    expect(html).toContain('<div class="center sm">SPLIT TENDER</div>');
  });
  it('a sale paid one way prints as before', () => {
    const { lines } = buildCashierThermalPayload({ ...tx, split_transactions: undefined });
    expect(lines.find((l) => l.label === 'Method').value).toBe('CASH');
    expect(lines.some((l) => l.label === 'Card')).toBe(false);
  });
});

describe('a refused membership sale', () => {
  const sale = (member) => post(membership, {
    type: 'membership', player_name: 'X', member_id: member, plan_id: ID('e1'), operation_id: ID('d1'), amount: 50, payment_method: 'cash',
  }, `membership_${ID('d1')}`);
  it('says not_posted when it never reached the ledger, and does not when it may have', async () => {
    const banned = await sale(ID('a3'));
    expect(banned.statusCode).toBe(403);
    expect(banned.body.not_posted).toBe(true);
    db.rpcHandlers.commander_purchase_membership = () => ({ data: null, error: { code: '22023', message: 'Price Changed' } });
    expect((await sale(ID('a2'))).body.not_posted).toBe(true);
    db.rpcHandlers.commander_purchase_membership = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
    const unknown = await sale(ID('a2'));
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body.not_posted).toBeUndefined();
  });
});

describe('keys', () => {
  it('another operation does not push out a key still owed an answer, nor does refusing its retry', () => {
    let n = 0;
    const attempts = createMoneyAttempts(() => `k${(n += 1)}`);
    const lost = attempts.key(['a']);
    attempts.settle(0, false);
    attempts.settle(201, true, attempts.key(['b']));
    expect(attempts.key(['a'])).toBe(lost);
    expect(attempts.settle(403, false)).toBe(true);
    expect(attempts.key(['a'])).toBe(lost);
    attempts.settle(200, true);
    expect(attempts.key(['a'])).not.toBe(lost);
  });
});
