/**
 * Route audit 2026-12-10 (CMD-I): the win-back campaign
 * (POST /api/analytics/room-economics) read each member's comp balance, added
 * the offer and wrote the sum back, after a read-only check for today's
 * credit. Two submits at once both passed the check and both credited. The
 * credit now goes through commander_txn_award_comp with a key per member per
 * campaign day, so it moves the balance once.
 * Pre-fix run: CMDI_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdi, routePath, installCompLedger } from './helpers/cmdiHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock(process.env.CMDI_PRE ? `${process.env.CMDI_PRE}/src/lib/commander/venueTimeZone` : '../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: economics } = await import(routePath('pages/api/analytics/room-economics.js'));
const MANAGER = staffRow('mgr-a', 12, 'manager');
const LONG_AGO = new Date(Date.now() - 90 * 86400000).toISOString();

beforeEach(() => {
  resetCmdi({
    commander_staff: [MANAGER],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Lapsed', last_name: 'Regular', membership_status: 'active', total_hours_played: 40, total_visits: 20, last_visit: LONG_AGO, comp_balance: 10, comp_lifetime_earned: 10 }],
    commander_comp_transactions: [], commander_notifications: [], commander_audit_logs: [],
  });
  installCompLedger(harness.db);
});

const queue = async () => call(economics, {
  method: 'POST',
  headers: await staffHeader(MANAGER),
  body: { action: 'queue_win_back_campaign', venue_id: 12, comp_offer_usd: 25, max_budget_usd: 2500 },
});

describe('POST /api/analytics/room-economics win-back credit', () => {
  it('restricted: two submits at once credit the member once and record one credit', async () => {
    const [a, b] = await Promise.all([queue(), queue()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    // Before: both wrote 10 + 25 over each other (one credit in the balance)
    // while two credit rows said 50 had been paid.
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(35);
    expect(harness.db.tables.commander_comp_transactions).toHaveLength(1);
  });

  it('allowed: one submit credits the offer and logs it in the comp ledger', async () => {
    const res = await queue();
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(35);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(1);
  });
});
