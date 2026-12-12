/**
 * Route audit 2026-12-10 (CMD-C), three contained cage fixes.
 * 1. POST /api/comps/transactions issued a manual comp of any size (the
 *    ceiling CMD-B put on comps/balances did not cover this second door).
 * 2. POST /api/close-day filed the close under closed_by_name from the
 *    request; it is now the verified person (the manager PIN override the
 *    screen sends, else the session).
 * 3. GET /api/open-day sent the cage bank and the jackpot pools to any staff
 *    role (the wizard that reads it sits on the dashboard).
 * Real handlers, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { overrideHeader } from './helpers/cmdcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: compTransactions } = await import('../../pages/api/comps/transactions.js');
const { default: closeDay } = await import('../../pages/api/close-day.js');
const { default: openDay } = await import('../../pages/api/open-day.js');
const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');

const DEALER = staffRow('dealer-a', 12, 'dealer', { display_name: 'Dee Dealer' });
const CASHIER = staffRow('cashier-a', 12, 'cashier', { display_name: 'Casey Cashier' });
const MANAGER = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager' });
const MANAGER_B = staffRow('mgr-b', 12, 'manager', { display_name: 'Blake Boss' });

let compCalls;

beforeEach(() => {
  const today = businessDateKey(new Date(), 'America/Chicago', 0);
  const db = resetWithExtras({
    commander_staff: [DEALER, CASHIER, MANAGER, MANAGER_B],
    commander_venue_settings: [{
      venue_id: 12, room_open: true,
      desk_customization: { tc_config: {
        last_open_day: { business_date: today, opening_bank: 25000, opened_by_name: 'Morgan Manager' },
        jackpot_pools: { primary_bbj: 18000 },
      } },
    }],
    commander_day_closes: [],
    commander_room_presets: [],
    commander_table_displays: [],
    commander_promotions: [],
    commander_time_clock: [],
    commander_comp_transactions: [],
    commander_comp_balances: [],
  });
  compCalls = [];
  db.rpcHandlers.issue_manual_comp = (args) => { compCalls.push(args); return { data: 'ct-1', error: null }; };
});

describe('POST /api/comps/transactions: one manual comp has a ceiling', () => {
  const issue = async (amount) => call(compTransactions, {
    method: 'POST', headers: await staffHeader(MANAGER),
    body: { venue_id: 12, player_id: 'user-1', amount, description: 'Thanks' },
  });

  it('restricted: a 5,000,000 comp is refused and nothing is issued', async () => {
    const res = await issue(5000000);
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('AMOUNT_OUT_OF_RANGE');
    expect(compCalls).toHaveLength(0);
  });

  it('restricted: nor a 5,000,000 negative adjustment', async () => {
    const res = await issue(-5000000);
    expect(res.statusCode).toBe(400);
    expect(compCalls).toHaveLength(0);
  });

  it('allowed: an ordinary comp is issued', async () => {
    const res = await issue(50);
    expect(res.statusCode).toBe(201);
    expect(compCalls).toEqual([expect.objectContaining({ p_amount: 50, p_staff_id: 'mgr-a' })]);
  });
});

describe('POST /api/close-day: the close is filed under the verified person', () => {
  const close = async (body, extraHeaders = {}) => call(closeDay, {
    method: 'POST', headers: { ...(await staffHeader(MANAGER)), ...extraHeaders },
    // R5 Close Day requires counted_cash whenever expected closing cash > 0 (opening_bank = 25000).
    body: { venue_id: 12, counted_cash: 25000, totals: {}, report_snapshot: {}, ...body },
  });
  const filed = () => harness.db.tables.commander_day_closes[0];

  it('restricted: a name typed into the request does not replace the session\'s', async () => {
    const res = await close({ closed_by_name: 'Olivia Owner' });
    expect(res.statusCode).toBe(200);
    expect(filed().closed_by_name).toBe('Morgan Manager');
    expect(filed().closed_by).toBe('mgr-a');
  });

  it('allowed: the manager whose PIN the screen took is recorded (signed override)', async () => {
    const res = await close({ closed_by_name: 'Blake Boss' }, await overrideHeader(MANAGER_B));
    expect(res.statusCode).toBe(200);
    expect(filed().closed_by_name).toBe('Blake Boss');
    expect(filed().closed_by).toBe('mgr-b');
  });
});

describe('GET /api/open-day: the cage bank goes to the roles that open the room or work the cage', () => {
  const read = async (row) => call(openDay, { method: 'GET', query: { venue_id: 12 }, headers: await staffHeader(row) });

  it('restricted: a dealer session is not sent the opening bank or the jackpot pools', async () => {
    const res = await read(DEALER);
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('25000');
    expect(JSON.stringify(res.body)).not.toContain('18000');
    expect(res.body.data.already_opened_today).toBe(true);
    expect(res.body.data.last_open_day.opened_by_name).toBe('Morgan Manager');
  });

  it('allowed: a manager and a cashier session still receive them', async () => {
    for (const row of [MANAGER, CASHIER]) {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.opening_bank_status.amount).toBe(25000);
      expect(res.body.data.jackpot_pools.primary_bbj).toBe(18000);
    }
  });
});
