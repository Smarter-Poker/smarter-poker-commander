/** Custody tickets belong to the room of the session that asks (2026-12-18). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const inserted = [];
vi.mock('../../src/lib/commander/auth', async (load) => ({ ...(await load()), guardStaff: async () => ({ id: 's1', venue_id: 77, role: 'cashier', display_name: 'Cashier' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: {} }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'key' }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: () => ({ insert: async (row) => { inserted.push(row); return { error: null }; } }) }) }));

process.env.SUPABASE_JWT_SECRET ||= 'unit-test-secret-unit-test-secret-unit';
const { default: handler } = await import('../../pages/api/custody/sign-ticket');
async function post(body) {
  const res = { statusCode: 200, headersSent: false, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(payload) { this.body = payload; this.headersSent = true; return this; } };
  await handler({ method: 'POST', headers: {}, query: {}, body }, res);
  return { status: res.statusCode, body: res.body };
}
const sign = (venue) => post({ action: 'sign', ticket_id: 't1', ticket_type: 'table_fill', table_number: 2, amount: 300, ...venue });

describe('POST /custody/sign-ticket', () => {
  beforeEach(() => { inserted.length = 0; });

  it('signs for the session\'s own room, named either way or left out', async () => {
    for (const venue of [{ venue_id: 77 }, { venue_id: '77' }, { venue_id: null }, {}]) {
      const answer = await sign(venue);
      expect([answer.status, answer.body.data?.venue_id], JSON.stringify(venue)).toEqual([200, 77]);
    }
  });

  it('refuses a body for any other room, the practice room included, and records nothing', async () => {
    const { token } = (await sign({ venue_id: 77 })).body.data;
    for (const venue_id of ['practice', 78, '078', 0, '', false]) {
      expect((await sign({ venue_id })).body.error?.code, `sign ${JSON.stringify(venue_id)}`).toBe('WRONG_VENUE');
      expect((await post({ action: 'verify_handoff', token, badge_code: 'STAFF-1001', venue_id })).status, `handoff ${JSON.stringify(venue_id)}`).toBe(403);
    }
    expect(inserted).toEqual([]);
    expect((await post({ action: 'verify_handoff', token, badge_code: 'STAFF-1001', venue_id: 77 })).status).toBe(200);
    expect(inserted).toHaveLength(1);
  });
});
