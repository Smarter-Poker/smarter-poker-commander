import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  guardUser: vi.fn(),
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => db }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardUser: db.guardUser }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {} },
}));

import handler from '../../pages/api/player/my-receipts';

const RECEIPT_DATE = '2026-12-13T12:00:00.000Z';
const MEMBER = '080bb0aa-0000-0000-0000-000000000001';
const row = {
  id: '1234abcd-0000-0000-0000-000000000001',
  type: 'cash_out',
  amount: '42.15',
  payment_method: 'card',
  created_at: RECEIPT_DATE,
  notes: 'Private staff note [MEMBER:private]',
  session_id: 'private session',
  processed_by: 'private staff',
  void_reason: 'private reason',
};

async function call(options = {}) {
  const res = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.code = code; return this; },
    json(data) { this.body = data; return this; },
  };
  await handler({ method: 'GET', query: { venue_id: '42' }, ...options }, res);
  return res;
}

describe('digital customer receipts', () => {
  let bindings;
  let membershipResults;
  beforeEach(() => {
    vi.clearAllMocks();
    bindings = [];
    membershipResults = [{ data: { id: MEMBER } }, { data: { id: MEMBER } }];
    db.guardUser.mockResolvedValue({ id: 'verified-user' });
    db.rpc.mockResolvedValue({ data: [row] });
    db.from.mockImplementation((table) => {
      const filters = [];
      const query = {
        select(fields) { bindings.push({ table, fields, filters }); return query; },
        eq(name, value) { filters.push([name, value]); return query; },
        async maybeSingle() { return membershipResults.shift(); },
      };
      return query;
    });
  });

  it('requires verified player auth even when identity hints are sent', async () => {
    db.guardUser.mockImplementationOnce((_req, res) => {
      res.status(401).json({ success: false });
      return null;
    });
    const res = await call({
      headers: { 'x-staff-session': 'staff-session' },
      query: { venue_id: '42', user_id: 'claimed-user', member_id: MEMBER },
    });
    expect(res.code).toBe(401);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('queries history only for the verified user membership in the requested room', async () => {
    const res = await call({ query: { venue_id: '42', user_id: 'foreign-user', member_id: 'foreign-member' } });
    expect(res.code).toBe(200);
    expect(db.rpc).toHaveBeenCalledOnce();
    expect(db.rpc).toHaveBeenCalledWith('commander_member_cashier_history', {
      p_venue: 42, p_member: MEMBER, p_limit: 100,
    });
    expect(bindings).toEqual(Array.from({ length: 2 }, () => ({
      table: 'commander_members', fields: 'id', filters: [['user_id', 'verified-user'], ['venue_id', 42]],
    })));
    expect(res.body).toEqual({
      success: true,
      data: { receipts: [{
        reference: '1234ABCD', type: 'cash_out', amount: 42.15,
        payment_method: 'card', issued_at: RECEIPT_DATE, voided: false,
      }] },
    });
  });

  it('fails closed on an unrelated room or a concurrently changed link', async () => {
    membershipResults = [{ data: null }];
    expect((await call()).code).toBe(404);
    expect(db.rpc).not.toHaveBeenCalled();

    membershipResults = [{ data: { id: MEMBER } }, { data: { id: 'new-member' } }];
    const changed = await call();
    expect(changed.code).toBe(404);
    expect(changed.body.data).toBeUndefined();
  });

  it('excludes internal chip movements and returns void status without the staff note', async () => {
    db.rpc.mockResolvedValueOnce({ data: [
      { ...row, notes: ' [CHIP FILL] Internal' },
      { ...row, notes: '[PROMO PAYOUT] Internal' },
      { ...row, type: 'table_credit' },
      { ...row, type: 'void' },
      { ...row, type: 'membership', voided_at: RECEIPT_DATE, payment_method: 'private-value' },
    ] });
    const res = await call();
    expect(res.body.data.receipts).toEqual([{
      reference: '1234ABCD', type: 'membership', amount: 42.15,
      payment_method: null, issued_at: RECEIPT_DATE, voided: true,
    }]);
    expect(JSON.stringify(res.body)).not.toContain('private');
  });

  it('rejects non-GET and invalid or multiple room identifiers without querying', async () => {
    const res = await call({ method: 'POST' });
    expect(res.code).toBe(405);
    expect(res.headers.Allow).toBe('GET');
    expect((await call({ query: { venue_id: ['42', '41'] } })).code).toBe(400);
    expect((await call({ query: { venue_id: '1.5' } })).code).toBe(400);
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
