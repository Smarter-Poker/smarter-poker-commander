/**
 * Route audit 2026-12-10, PUT /api/members/[id]: prepaid time and the
 * membership end date are paid for at the cage. Setting the time balance
 * outright already needed a manager, but `time_balance_delta` (up to 100,000
 * minutes) and `membership_expires` were open to every staff session, so a
 * dealer's or brush's session could credit hours or extend a membership.
 * They now need the roles the cashier and member screens already ask for
 * (owner, manager, admin, dualrate, floor, cashier), judged on the person who
 * approved when a PIN override is sent.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_MEMBER=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: memberRoute } = await import(process.env.CMDA_MEMBER || '../../pages/api/members/[id].js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');

beforeEach(() => {
  harness.reset({
    commander_staff: [DEALER, BRUSH, CASHIER, FLOOR],
    commander_members: [{
      id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', notes: null,
      time_balance_minutes: 60, membership_status: 'active', membership_expires: '2026-12-31T00:00:00.000Z',
    }],
  });
  harness.db.rpcHandlers.commander_adjust_card_minutes = (args) => {
    const row = harness.db.tables.commander_members.find(m => m.id === args.p_member && m.venue_id === args.p_venue);
    row.time_balance_minutes += args.p_delta;
    return { data: { member: row, receipt: { actor_id: args.p_actor } }, error: null };
  };
});

const member = () => harness.db.tables.commander_members[0];
const override = async (row) => ({ 'x-staff-override': (await staffHeader(row))['x-staff-session'] });
const put = async (sessionRow, body, extraHeaders = {}) => call(memberRoute, {
  method: 'PUT', query: { id: 'm-1' }, headers: { ...(await staffHeader(sessionRow)), ...extraHeaders }, body,
});

describe('PUT /api/members/[id] paid fields', () => {
  it('restricted: a dealer session cannot add prepaid time', async () => {
    const res = await put(DEALER, { time_balance_delta: 6000 });
    expect(res.statusCode).toBe(403);
    expect(member().time_balance_minutes).toBe(60);
  });

  it('restricted: a brush session cannot extend a membership', async () => {
    const res = await put(BRUSH, { membership_expires: '2036-01-01', membership_status: 'active' });
    expect(res.statusCode).toBe(403);
    expect(member().membership_expires).toBe('2026-12-31T00:00:00.000Z');
  });

  it('restricted: a dealer approving on a cashier terminal is still a dealer', async () => {
    const res = await put(CASHIER, { time_balance_delta: 600 }, await override(DEALER));
    expect(res.statusCode).toBe(403);
    expect(member().time_balance_minutes).toBe(60);
  });

  it('allowed: a cashier adds time, as the cashier screen does', async () => {
    const res = await put(CASHIER, { time_balance_delta: 120 });
    expect(res.statusCode).toBe(200);
    expect(member().time_balance_minutes).toBe(180);
  });

  it('allowed: a floor PIN approval on a dealer device', async () => {
    const res = await put(DEALER, { time_balance_delta: 30 }, await override(FLOOR));
    expect(res.statusCode).toBe(200);
    expect(member().time_balance_minutes).toBe(90);
  });

  it('requires a manager to reverse a manual card receipt', async () => {
    const res = await put(CASHIER, { reverse_receipt_id: '42525916-e87a-4bd1-a437-844c1fcf4b28' });
    expect(res.statusCode).toBe(403);
    expect(member().time_balance_minutes).toBe(60);
  });

  it('allowed: a cashier extends a membership end date; changing membership_tier requires a manager', async () => {
    const res = await put(CASHIER, { membership_status: 'active', membership_expires: '2027-01-31T00:00:00.000Z' });
    expect(res.statusCode).toBe(200);
    expect(member().membership_expires).toBe('2027-01-31T00:00:00.000Z');
    const tierRes = await put(CASHIER, { membership_tier: 'monthly' });
    expect(tierRes.statusCode).toBe(403);
  });

  it('restricted: a dealer session cannot edit member profile fields without an authorized override', async () => {
    const denied = await put(DEALER, { notes: 'Prefers seat 5' });
    expect(denied.statusCode).toBe(403);
    expect(member().notes).toBeNull();
    const ok = await put(CASHIER, { notes: 'Prefers seat 5' });
    expect(ok.statusCode).toBe(200);
    expect(member().notes).toBe('Prefers seat 5');
  });
});
