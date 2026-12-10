/**
 * Route audit 2026-12-10, POST /api/analytics/room-economics
 * (queue_win_back_campaign): the action credits comp dollars to every
 * recipient (up to 5,000 each) and any staff session could send it, while a
 * single comp award (comps/balances) needs owner, manager or dual rate. It now
 * needs the Issue Comps permission of the staff page; a campaign that issues
 * no comps needs Send Notifications.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_ECON=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
// CMD-I (2026-12-10): the credit now goes through commander_txn_award_comp.
import { installCompLedger } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: economics } = await import(process.env.CMDA_ECON || '../../pages/api/analytics/room-economics.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const DUAL = staffRow('dual-a', 12, 'dualrate');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const FLOOR_GRANTED = staffRow('floor-g', 12, 'floor', { permissions: { issue_comps: true } });

const LONG_AGO = new Date(Date.now() - 90 * 86400000).toISOString();

beforeEach(() => {
  harness.reset({
    commander_staff: [DEALER, CASHIER, FLOOR, DUAL, MANAGER, FLOOR_GRANTED],
    commander_members: [
      { id: 'm-1', venue_id: 12, first_name: 'Lapsed', last_name: 'Regular', membership_status: 'active', total_hours_played: 40, total_visits: 20, last_visit: LONG_AGO, comp_balance: 10, comp_lifetime_earned: 10 },
    ],
    commander_comp_transactions: [],
    commander_notifications: [],
    commander_audit_logs: [],
  });
  installCompLedger(harness.db);
});

const member = () => harness.db.tables.commander_members[0];
const queue = async (row, extra = {}) => call(economics, {
  method: 'POST',
  headers: await staffHeader(row),
  body: { action: 'queue_win_back_campaign', venue_id: 12, comp_offer_usd: 5000, max_budget_usd: 100000, ...extra },
});

describe('POST /api/analytics/room-economics win-back campaign', () => {
  for (const [label, row] of [['dealer', DEALER], ['cashier', CASHIER], ['floor', FLOOR]]) {
    it(`restricted: a ${label} session cannot credit comps to the room's members`, async () => {
      const res = await queue(row);
      expect(res.statusCode).toBe(403);
      expect(member().comp_balance).toBe(10);
      expect(harness.db.tables.commander_comp_transactions).toHaveLength(0);
      expect(harness.db.tables.commander_notifications).toHaveLength(0);
    });
  }

  it('restricted: a dealer cannot message the room with a no-comp campaign either', async () => {
    const res = await queue(DEALER, { issue_comps: false });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_notifications).toHaveLength(0);
  });

  it('allowed: a manager queues the campaign and the comp is credited', async () => {
    const res = await queue(MANAGER, { comp_offer_usd: 25, max_budget_usd: 2500 });
    expect(res.statusCode).toBe(200);
    expect(member().comp_balance).toBe(35);
    expect(harness.db.tables.commander_comp_transactions).toHaveLength(1);
  });

  it('allowed: dual rate issues comps by default, and a floor the owner granted Issue Comps', async () => {
    expect((await queue(DUAL, { comp_offer_usd: 25 })).statusCode).toBe(200);
    harness.db.tables.commander_comp_transactions.length = 0;
    expect((await queue(FLOOR_GRANTED, { comp_offer_usd: 25 })).statusCode).toBe(200);
  });

  it('allowed: a floor (Send Notifications) may queue a campaign that issues no comps', async () => {
    const res = await queue(FLOOR, { issue_comps: false });
    expect(res.statusCode).toBe(200);
    expect(member().comp_balance).toBe(10);
    expect(harness.db.tables.commander_comp_transactions).toHaveLength(0);
  });
});
