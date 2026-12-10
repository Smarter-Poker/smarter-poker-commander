/**
 * Route audit 2026-12-10 (CMD-J), role rules the earlier lanes left:
 *  - dealers/rotations POST: assigning a dealer to a table, pushing one onto
 *    a table and clocking one off answered any staff session (cashier and
 *    security included). Those are floor and above (the Dealers, Dealer
 *    Rotation and Floor screens). A dealer tablet's break, return and push
 *    off its own table stay open.
 *  - responsible-gaming/limits GET: any staff session read a member's limits;
 *    the page is owner and manager. Limit values now have an upper bound.
 *  - floor/shift-handover GET: any staff session got the day's tax events
 *    (W-2G amounts) and the floor's incident log. Tax events go to the roles
 *    that read cage records, incident logs to the incident roles.
 *  - shift-handoff POST: the outgoing name came from the body (a handoff
 *    under another person's name). It is the session's.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: rotations } = await import(routePath('pages/api/dealers/rotations.js'));
const { default: limits } = await import(routePath('pages/api/responsible-gaming/limits.js'));
const { default: handover } = await import(routePath('pages/api/floor/shift-handover.js'));
const { default: handoff } = await import(routePath('pages/api/shift-handoff.js'));

const OWNER = staffRow('own-r', 12, 'owner');
const MANAGER = staffRow('mgr-r', 12, 'manager');
const FLOOR = staffRow('flr-r', 12, 'floor', { display_name: 'Flo Floor' });
const CASHIER = staffRow('csh-r', 12, 'cashier');
const SECURITY = staffRow('sec-r', 12, 'security');
const BRUSH = staffRow('brs-r', 12, 'brush');
const DEALER = staffRow('dlr-r', 12, 'dealer');
const MEMBER = 'mem-12';

beforeEach(() => {
  const now = new Date().toISOString();
  resetCmdj({
    commander_staff: [OWNER, MANAGER, FLOOR, CASHIER, SECURITY, BRUSH, DEALER],
    commander_dealers: [{ id: 'dl-1', venue_id: 12, name: 'Dana Deal', is_active: true, current_status: 'available' }],
    commander_tables: [{ id: 't-1', venue_id: 12, table_number: 1, status: 'in_use' }],
    commander_dealer_rotations: [],
    commander_members: [{ id: MEMBER, venue_id: 12 }],
    commander_spending_limits: [{ player_id: MEMBER, daily_limit: 500, enabled: true }],
    commander_tax_events: [{ id: 'tax-1', venue_id: 12, event_type: 'w2g', gross_amount: 5000, net_amount: 4000, w2g_generated: false, withholding_required: true, created_at: now }],
    commander_audit_logs: [{ id: 'inc-1', venue_id: 12, target_type: 'shift_incident', actor_name: 'Flo', metadata: { summary: 'Dispute at table 1' }, created_at: now }],
    commander_shift_handoffs: [],
  });
});

const post = async (handler, staff, body, query = {}) => call(handler, { method: 'POST', query, headers: await staffHeader(staff), body });
const get = async (handler, staff, query = {}) => call(handler, { method: 'GET', query, headers: await staffHeader(staff) });

describe('POST /api/dealers/rotations', () => {
  it('restricted: a cashier cannot assign a dealer to a table', async () => {
    const res = await post(rotations, CASHIER, { venue_id: 12, dealer_id: 'dl-1', table_id: 't-1' });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_dealer_rotations).toHaveLength(0);
  });

  it('restricted: security cannot clock a dealer off', async () => {
    const res = await post(rotations, SECURITY, { venue_id: 12, dealer_id: 'dl-1', action: 'clock_off' });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_dealers[0].current_status).toBe('available');
  });

  it('allowed: a floor session assigns a dealer; a dealer tablet sends break', async () => {
    const assigned = await post(rotations, FLOOR, { venue_id: 12, dealer_id: 'dl-1', table_id: 't-1' });
    expect(assigned.statusCode).toBe(201);
    const brk = await post(rotations, DEALER, { venue_id: 12, dealer_id: 'dl-1', action: 'break' });
    expect(brk.statusCode).toBe(200);
  });
});

describe('GET /api/responsible-gaming/limits', () => {
  it('restricted: a dealer cannot read a member\'s limits', async () => {
    const res = await get(limits, DEALER, { player_id: MEMBER });
    expect(res.statusCode).toBe(403);
  });

  it('restricted: a limit above the ceiling is refused', async () => {
    const res = await call(limits, { method: 'PUT', headers: await staffHeader(MANAGER), body: { player_id: MEMBER, daily_limit: 1e12 } });
    expect(res.statusCode).toBe(400);
  });

  it('allowed: a manager reads them', async () => {
    const res = await get(limits, MANAGER, { player_id: MEMBER });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.limits.daily_limit).toBe(500);
  });
});

describe('GET /api/floor/shift-handover', () => {
  it('restricted: security gets the incident log but no tax events', async () => {
    const res = await get(handover, SECURITY);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.pending_compliance_flags).toEqual([]);
    expect(res.body.data.shift_incidents).toHaveLength(1);
  });

  it('restricted: a brush session gets neither', async () => {
    const res = await get(handover, BRUSH);
    expect(res.body.data.pending_compliance_flags).toEqual([]);
    expect(res.body.data.shift_incidents).toEqual([]);
  });

  it('allowed: the floor gets both', async () => {
    const res = await get(handover, FLOOR);
    expect(res.body.data.pending_compliance_flags).toHaveLength(1);
    expect(res.body.data.shift_incidents).toHaveLength(1);
  });
});

describe('POST /api/shift-handoff', () => {
  it('restricted: the outgoing name is the session\'s, not the body\'s', async () => {
    const res = await post(handoff, FLOOR, { venue_id: 12, staff_name: 'Someone Else', notes: 'All quiet' });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_shift_handoffs[0].outgoing_staff_name).toBe('Flo Floor');
  });
});
