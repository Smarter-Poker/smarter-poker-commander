/**
 * Route audit 2026-12-10 (CMD-J): GET /api/dealers/toke-pool answered every
 * staff role with every dealer's hours, downs, employee id and every saved
 * toke run (each dealer's payout), because the Time Clock page opens the Toke
 * Pool for every role. Owner, manager and admin keep the whole room; a dealer
 * sees only their own row and their own line of each saved run; a floor or
 * cage session that is not a dealer sees no dealer rows.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: tokePool } = await import(routePath('pages/api/dealers/toke-pool.js'));
const MANAGER = staffRow('mgr-t', 12, 'manager');
const DEALER = staffRow('stf-dana', 12, 'dealer', { linked_user_id: 'u-dana', display_name: 'Dana Deal' });
const CASHIER = staffRow('stf-cash', 12, 'cashier', { display_name: 'Casey Cage' });
const D_DANA = 'dealer-dana';
const D_ROBIN = 'dealer-robin';

beforeEach(() => {
  const now = new Date().toISOString();
  resetCmdj({
    commander_staff: [MANAGER, DEALER, CASHIER],
    commander_dealers: [
      { id: D_DANA, venue_id: 12, name: 'Dana Deal', employee_id: 'E-100', user_id: 'u-dana', is_active: true },
      { id: D_ROBIN, venue_id: 12, name: 'Robin River', employee_id: 'E-200', user_id: 'u-robin', is_active: true },
    ],
    commander_tables: [{ id: 't-1', venue_id: 12, table_number: 1, game_type: 'NLH' }],
    commander_dealer_rotations: [
      { id: 'r-1', venue_id: 12, dealer_id: D_DANA, dealer_name: 'Dana Deal', table_id: 't-1', table_number: 1, started_at: now },
      { id: 'r-2', venue_id: 12, dealer_id: D_ROBIN, dealer_name: 'Robin River', table_id: 't-1', table_number: 1, started_at: now },
    ],
    commander_audit_logs: [{
      id: 'run-1', venue_id: 12, action: 'toke_pool_finalize', created_at: now,
      changes: {
        business_date: now.slice(0, 10), total_pool: 300, notes: 'Robin short a down after the fight',
        rows: [
          { dealer_id: D_DANA, dealer_name: 'Dana Deal', employee_id: 'E-100', total_payout: 150 },
          { dealer_id: D_ROBIN, dealer_name: 'Robin River', employee_id: 'E-200', total_payout: 150 },
        ],
      },
      metadata: { actor_name: 'Manager' },
    }],
    commander_time_clock: [],
  });
});

const read = async (staff) => call(tokePool, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(staff) });

describe('GET /api/dealers/toke-pool by role', () => {
  it('restricted: a dealer sees only their own row and their own line of a saved run', async () => {
    const res = await read(DEALER);
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.dealers.map((r) => r.dealer_id)).toEqual([D_DANA]);
    expect(d.saved_runs[0].rows.map((r) => r.dealer_id)).toEqual([D_DANA]);
    expect(d.saved_runs[0].notes).toBe('');
    expect(JSON.stringify(d)).not.toContain('E-200');
    expect(d.view).toBe('own');
  });

  it('restricted: a cage session that is not a dealer sees no dealer rows', async () => {
    const res = await read(CASHIER);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.dealers).toEqual([]);
    expect(res.body.data.saved_runs[0].rows).toEqual([]);
  });

  it('allowed: a manager sees every dealer and every line', async () => {
    const res = await read(MANAGER);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.dealers.map((r) => r.dealer_id).sort()).toEqual([D_DANA, D_ROBIN]);
    expect(res.body.data.saved_runs[0].rows).toHaveLength(2);
  });
});
