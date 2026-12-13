/**
 * Route audit 2026-12-10 (CMD-H): POST /api/members wrote any comp_balance and
 * time_balance_minutes the body named onto the new member, with no ledger row,
 * for every role that may create members (floor included). Comps and prepaid
 * time move only through their ledgers; the Add Member screen never sends an
 * opening balance.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: members } = await import(routePath('pages/api/members/index.js'));
const FLOOR = staffRow('floor-a', 12, 'floor');

beforeEach(() => { resetCmdh({ commander_staff: [FLOOR], commander_members: [], poker_venues: [{ id: 12, name: 'Room Twelve' }] }); });

const create = async (extra) => call(members, { method: 'POST', headers: await staffHeader(FLOOR), body: { venue_id: 12, first_name: 'Pat', last_name: 'Lee', ...extra } });

describe('POST /api/members starts a member with no balances', () => {
  it('restricted: an opening comp balance is refused and no member is made', async () => {
    const res = await create({ comp_balance: 1000000 });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_members).toHaveLength(0);
  });
  it('restricted: an opening prepaid-time balance is refused', async () => {
    const res = await create({ time_balance_minutes: 600000 });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_members).toHaveLength(0);
  });
  it('allowed: the Add Member screen body creates the member', async () => {
    const res = await create({ email: 'pat@example.invalid', membership_tier: 'standard', waiver_accepted: true });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_members).toHaveLength(1);
    expect(harness.db.tables.commander_members[0].comp_balance).toBeUndefined();
  });
});
