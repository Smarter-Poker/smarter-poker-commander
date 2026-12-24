import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { staff: null, rows: {}, filters: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      const q = {};
      for (const m of ['select', 'order', 'limit']) q[m] = () => q;
      q.eq = (col, val) => { state.filters.push([table, col, val]); return q; };
      q.maybeSingle = async () => state.rows[table];
      q.then = (ok, bad) => Promise.resolve(state.rows[table]).then(ok, bad);
      return q;
    },
  }),
}));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async (_req, res) => { if (!state.staff) res.status(401).json({ success: false }); return state.staff; } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));

const { default: handler } = await import('../../pages/api/members/membership-form.js');
const get = async (method = 'GET') => {
  const res = { statusCode: 200, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method, headers: {}, query: { venue_id: '9' } }, res);
  return res;
};

beforeEach(() => {
  state.staff = { id: 's', venue_id: 7, role: 'cashier' };
  state.filters = [];
  state.rows = {
    commander_venue_settings: { data: { house_rules: 'No Phones.', club_logo_url: 'https://x/logo.png', desk_customization: { id_security: { minimum_age: 18 } } }, error: null },
    poker_venues: { data: { name: 'Club', city: 'Louisville', state: 'KY' }, error: null },
    commander_membership_plans: { data: [{ id: 'm', name: 'Monthly', price_monthly: 30 }], error: null },
  };
});

describe('GET /api/members/membership-form', () => {
  it('answers for the signed-in club only, with the version the server enforces', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ club: { name: 'Club', logo_url: 'https://x/logo.png' }, minimum_age: 18, plans: [{ id: 'm' }] });
    expect(res.body.data.waiver.version).toMatch(/^v1-[0-9a-f]{8}$/);
    expect(res.body.data.waiver.text).toContain('No Phones.');
    expect(state.filters.filter(([, col]) => col !== 'is_active').every(([, , v]) => v === 7)).toBe(true);
  });

  it('needs a desk role and never prints a guess when the club cannot be read', async () => {
    expect((await get('POST')).statusCode).toBe(405);
    state.staff = { id: 's', venue_id: 7, role: 'dealer' };
    expect((await get()).statusCode).toBe(403);
    state.staff = null;
    expect((await get()).statusCode).toBe(401);
    state.staff = { id: 's', venue_id: 7, role: 'manager' };
    state.rows.commander_venue_settings = { data: null, error: { message: 'down' } };
    expect((await get()).statusCode).toBe(503);
  });
});
