/**
 * Route audit 2026-12-10 (CMD-B), POST and PATCH /api/comps/balances: one
 * award had no ceiling (any number of comp dollars, prepaid minutes or
 * membership days in a single request), and the comp ledger's "PIN verified"
 * flag was set whenever the request body said `authorized_pin: true`. Awards
 * now have sanity ceilings and the flag is set only by a verified override
 * session.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_COMPS=<path to the origin/main copy>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { signStaffSession } from '../../src/lib/commander/auth';
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: comps } = await import(process.env.CMDB_COMPS || '../../pages/api/comps/balances.js');

const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager' });
const OWNER = staffRow('own-a', 12, 'owner', { display_name: 'Olivia Owner' });

let awarded;
beforeEach(() => {
  resetWithExtras({
    commander_staff: [MANAGER, OWNER],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 0, time_balance_minutes: 0, membership_status: 'active', membership_expires: null }],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }],
    commander_member_comp_log: [{ id: 'log-1', member_id: 'm-1', venue_id: 12, amount: 25, type: 'award', comp_category: 'cash_bonus', notes: null }],
  });
  awarded = [];
  harness.db.rpcHandlers.commander_txn_award_comp = (a) => { awarded.push(a); return { data: { replayed: false, member: null }, error: null }; };
});

const award = async (body, headers = {}) => call(comps, {
  method: 'POST',
  headers: { ...(await staffHeader(MANAGER)), ...headers },
  body: { member_id: 'm-1', type: 'award', idempotency_key: `c-${Math.random()}`, ...body },
});

describe('POST /api/comps/balances ceilings', () => {
  it('restricted: one award cannot credit ten million comp dollars', async () => {
    const res = await award({ amount: 10000000, comp_category: 'cash_bonus' });
    expect(res.statusCode).toBe(400);
    expect(awarded).toHaveLength(0);
  });

  it('restricted: one award cannot credit a million prepaid minutes', async () => {
    const res = await award({ comp_category: 'free_time', time_minutes: 1000000, amount: 0 });
    expect(res.statusCode).toBe(400);
    expect(awarded).toHaveLength(0);
  });

  it('restricted: one award cannot extend a membership by a century', async () => {
    const res = await award({ comp_category: 'free_membership', membership_days: 36500 });
    expect(res.statusCode).toBe(400);
    expect(awarded).toHaveLength(0);
    expect(harness.db.tables.commander_members[0].membership_expires).toBe(null);
  });

  it('allowed: ordinary awards of each kind go through', async () => {
    expect((await award({ amount: 50, comp_category: 'cash_bonus' })).statusCode).toBe(200);
    expect((await award({ comp_category: 'free_time', time_minutes: 120 })).statusCode).toBe(200);
    expect((await award({ comp_category: 'free_membership', membership_days: 30 })).statusCode).toBe(200);
    expect(awarded.map((a) => [a.p_comp_delta, a.p_time_delta])).toEqual([[50, 0], [0, 120], [0, 0]]);
  });
});

describe('comp ledger PIN flag', () => {
  it('restricted: authorized_pin in the body does not record a PIN check on an award', async () => {
    await award({ amount: 50, authorized_pin: true, authorized_by: 'Olivia Owner' });
    expect(awarded[0].p_authorized_pin).toBe(false);
    expect(awarded[0].p_authorized_by).toBe('Morgan Manager');
  });

  it('restricted: nor on a void', async () => {
    const res = await call(comps, {
      method: 'PATCH',
      headers: await staffHeader(MANAGER),
      body: { comp_log_id: 'log-1', authorized_pin: true, void_reason: 'Test' },
    });
    expect(res.statusCode).toBe(200);
    expect(awarded[0].p_authorized_pin).toBe(false);
  });

  it('allowed: a verified override session records the PIN check and its own name', async () => {
    const override = JSON.stringify(signStaffSession({ id: OWNER.id, venue_id: 12, role: 'owner', receipt_auth: 'pin_override' }));
    await award({ amount: 50, authorized_pin: true }, { 'x-staff-override': override });
    expect(awarded[0].p_authorized_pin).toBe(true);
    expect(awarded[0].p_authorized_by).toBe('Olivia Owner');
  });
});
