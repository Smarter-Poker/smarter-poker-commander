/**
 * The club's ID rules hold on the server when a member is edited (2026-12-22),
 * not only in the Scan Or Enter ID window.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: memberApi } = await import('../../pages/api/members/[id].js');
const A = 101;
const M = '33333333-3333-4333-8333-333333333331';
const CASHIER = staffRow('cash-a', A, 'cashier');
const OWNER = staffRow('own-a', A, 'owner');
const yearsAgo = (n) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - n); return d.toISOString().slice(0, 10); };
let db;

const edit = async (body, who = CASHIER) => call(memberApi, { method: 'PATCH', query: { id: M }, headers: await staffHeader(who), body });
const saved = () => db.tables.commander_members[0];

beforeEach(() => {
  db = harness.reset({
    poker_venues: [{ id: A, name: 'Club A', is_active: true, timezone: 'America/Chicago' }],
    commander_staff: [CASHIER, OWNER],
    commander_venue_settings: [{ venue_id: A, desk_customization: { id_security: { minimum_age: 21 } } }],
    commander_members: [{ id: M, venue_id: A, first_name: 'Pat', last_name: 'Player', membership_status: 'active', date_of_birth: null, id_number: null, id_type: 'drivers_license', id_expiry: null, notes: '' }],
  });
});

describe('editing a member', () => {
  it('refuses a birth date under the club minimum, whoever saves it', async () => {
    for (const who of [CASHIER, OWNER]) {
      const res = await edit({ date_of_birth: yearsAgo(20) }, who);
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('UNDER_MINIMUM_AGE');
    }
    expect(saved().date_of_birth).toBeNull();
  });

  it('refuses an expired ID from the desk; an owner may record it', async () => {
    const res = await edit({ id_expiry: '2020-01-31' });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ID_EXPIRED_OVERRIDE_REQUIRED');
    expect(saved().id_expiry).toBeNull();
    expect((await edit({ id_expiry: '2020-01-31' }, OWNER)).statusCode).toBe(200);
  });

  it('saves a good ID', async () => {
    const res = await edit({ date_of_birth: yearsAgo(40), id_expiry: '2099-01-31' });
    expect(res.statusCode).toBe(200);
    expect(saved().id_expiry).toBe('2099-01-31');
  });

  it('does not block other edits for a member whose ID already lapsed', async () => {
    Object.assign(saved(), { id_expiry: '2020-01-31', date_of_birth: yearsAgo(19) });
    const res = await edit({ phone: '3125550100', id_expiry: '2020-01-31', date_of_birth: saved().date_of_birth });
    expect(res.statusCode).toBe(200);
    expect(saved().phone).toBe('3125550100');
  });
});
