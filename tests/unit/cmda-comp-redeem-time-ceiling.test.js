/**
 * Route audit 2026-12-10, POST /api/comps/redeem (desk flow, cash_time): the
 * prepaid minutes a redemption credits were taken from the request when it
 * sent any, so one dollar of comps could be "redeemed" for any number of
 * minutes. The room's time_billing_rate is now the ceiling. The authorizer
 * written to the comp ledger is the verified staff member, not a name from
 * the request, and "PIN verified" is only recorded for a verified override.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_REDEEM=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: redeem } = await import(process.env.CMDA_REDEEM || '../../pages/api/comps/redeem.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier', { display_name: 'Casey Cashier' });
const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager' });

let awarded;
beforeEach(() => {
  harness.reset({
    commander_staff: [CASHIER, MANAGER],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', comp_balance: 100, time_balance_minutes: 0, membership_status: 'active' }],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 12 }], // 12 an hour: 1 dollar buys 5 minutes
  });
  awarded = [];
  harness.db.rpcHandlers.commander_txn_award_comp = (a) => { awarded.push(a); return { data: { replayed: false, member: null }, error: null }; };
});

const post = async (body, headers = {}) => call(redeem, {
  method: 'POST',
  headers: { ...(await staffHeader(CASHIER)), ...headers },
  body: { venue_id: 12, member_id: 'm-1', redemption_type: 'cash_time', idempotency_key: 'redeem_test_1', ...body },
});

describe('POST /api/comps/redeem cash time', () => {
  it('restricted: one dollar of comps cannot buy more minutes than the room rate gives', async () => {
    const res = await post({ amount: 1, time_minutes: 100000 });
    expect(res.statusCode).toBe(200);
    expect(awarded).toHaveLength(1);
    expect(awarded[0].p_time_delta).toBe(5);
    expect(res.body.data.time_minutes_added).toBe(5);
  });

  // 2026-12-11 comps audit: this used to answer 200, take the ten comp
  // dollars and credit no minutes. It is now refused before anything is taken.
  it('restricted: a room with no hourly rate credits no minutes and takes no comps, whatever is asked', async () => {
    harness.db.tables.commander_venue_settings[0].time_billing_rate = 0;
    const res = await post({ amount: 10, time_minutes: 600 });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Time Billing Rate/);
    expect(awarded).toHaveLength(0);
  });

  it('restricted: the authorizer on the ledger is the verified staff member, not a typed name', async () => {
    await post({ amount: 12, authorized_by: 'Owner Olivia', authorized_pin: true });
    expect(awarded[0].p_authorized_by).toBe('Casey Cashier');
    expect(awarded[0].p_authorized_pin).toBe(false);
  });

  it('allowed: the minutes the comps screen sends (amount at the room rate) are credited in full', async () => {
    const res = await post({ amount: 24, time_minutes: 120 });
    expect(res.statusCode).toBe(200);
    expect(awarded[0].p_time_delta).toBe(120);
    expect(awarded[0].p_comp_delta).toBe(-24);
  });

  it('allowed: no minutes sent means the room rate decides, and fewer may be asked', async () => {
    await post({ amount: 24 });
    expect(awarded[0].p_time_delta).toBe(120);
    await post({ amount: 24, time_minutes: 60, idempotency_key: 'redeem_test_2' });
    expect(awarded[1].p_time_delta).toBe(60);
  });

  it('allowed: a verified PIN override is recorded as the authorizer with the PIN flag', async () => {
    const { signStaffSession } = await import('../../src/lib/commander/auth');
    const signedOverride = signStaffSession({
      id: MANAGER.id, venue_id: MANAGER.venue_id, role: MANAGER.role, receipt_auth: 'pin_override',
    });
    const override = { 'x-staff-override': JSON.stringify(signedOverride) };
    await post({ amount: 12, authorized_by: 'Morgan Manager', authorized_pin: true }, override);
    expect(awarded[0].p_authorized_by).toBe('Morgan Manager');
    expect(awarded[0].p_authorized_pin).toBe(true);
    expect(awarded[0].p_processed_by).toBe('mgr-a');
  });
});
