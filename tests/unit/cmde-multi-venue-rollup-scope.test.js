/**
 * Route audit 2026-12-10 (CMD-E), GET /api/analytics/multi-venue-rollup: the
 * rooms in the rollup were every room where the signed-in manager's account
 * had an active staff row of ANY role. A manager of one room who deals or
 * brushes at another was sent the other room's payout totals, large-cash
 * flags and W-2G flags. Only rooms the account manages (owner, manager,
 * admin) or claimed are included now.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: rollup } = await import(routePath('pages/api/analytics/multi-venue-rollup.js'));

const MANAGER = staffRow('mgr-a', 12, 'manager', { user_id: 'user-1' });
const ALSO_MANAGER = staffRow('mgr-c', 55, 'manager', { user_id: 'user-1' });
const DEALER_ELSEWHERE = staffRow('dealer-x', 77, 'dealer', { user_id: 'user-1' });
const BRUSH_ELSEWHERE = staffRow('brush-y', 78, 'brush', { linked_user_id: 'user-1' });

beforeEach(() => {
  resetCmde({
    commander_staff: [MANAGER, ALSO_MANAGER, DEALER_ELSEWHERE, BRUSH_ELSEWHERE],
    poker_venues: [
      { id: 12, name: 'Home Room', city: 'Chicago', state: 'IL' },
      { id: 55, name: 'Second Managed Room', city: 'Joliet', state: 'IL' },
      { id: 77, name: 'Room Where I Only Deal', city: 'Gary', state: 'IN' },
      { id: 78, name: 'Room Where I Only Brush', city: 'Hammond', state: 'IN' },
    ],
    commander_tables: [],
    commander_waitlist: [],
    commander_dealer_rotations: [],
    commander_cash_transactions: [
      { id: 'tx-1', venue_id: 77, type: 'payout', amount: 91234, player_name: 'Private Winner', created_at: new Date().toISOString(), voided_at: null },
      { id: 'tx-2', venue_id: 55, type: 'payout', amount: 400, player_name: 'Someone', created_at: new Date().toISOString(), voided_at: null },
    ],
    commander_tax_events: [],
  });
});

describe('GET /api/analytics/multi-venue-rollup', () => {
  it('restricted: a room where the manager only deals or brushes is not in the rollup', async () => {
    const res = await call(rollup, { method: 'GET', headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('Room Where I Only Deal');
    expect(text).not.toContain('Room Where I Only Brush');
    expect(text).not.toContain('91234');
  });

  it('allowed: the manager still sees the home room and the other room they manage', async () => {
    const res = await call(rollup, { method: 'GET', headers: await staffHeader(MANAGER) });
    const text = JSON.stringify(res.body);
    expect(text).toContain('Home Room');
    expect(text).toContain('Second Managed Room');
  });
});
