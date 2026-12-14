/**
 * Offline desk (2026-12-13): a member check-in queued offline replays with its
 * operation_id. The route claims it in commander_floor_operation_receipts, so
 * a replay answers from the receipt and the visit is counted exactly once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/playerMilestones', () => ({
  evaluateAndAwardMemberMilestones: vi.fn(async () => ({ awarded: [] })),
  attributeFrontDeskWinBackReturn: vi.fn(async () => ({})),
}));

const { default: checkin } = await import('../../pages/api/members/checkin.js');

const VENUE = 101;
const MEMBER = '22222222-2222-4222-8222-222222222222';
const OP = '55555555-5555-4555-8555-555555555555';
const STAFF = staffRow('staff-desk', VENUE, 'manager');
let visits = 0;

beforeEach(() => {
  visits = 0;
  const db = harness.reset({
    commander_staff: [STAFF],
    commander_members: [{ id: MEMBER, venue_id: VENUE, first_name: 'Jordan', last_name: 'Rivers', total_visits: 3, membership_status: 'active', membership_active: true }],
    commander_floor_operation_receipts: [],
    commander_checkins: [],
  });
  db.uniqueKeys = { commander_floor_operation_receipts: ['venue_id', 'request_id'] };
  db.rpcHandlers.commander_record_member_visit = () => {
    visits += 1;
    return { data: { recorded: true, total_visits: 3 + visits, last_visit: new Date().toISOString() }, error: null };
  };
});

describe('member check-in idempotency', () => {
  it('a replayed operation counts the visit once and answers from the receipt', async () => {
    const headers = await staffHeader(STAFF);
    const first = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: OP } });
    expect(first.statusCode).toBe(200);
    const replay = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: OP } });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data).toMatchObject({ member_id: MEMBER, total_visits: 4, replayed: true });
    expect(visits).toBe(1);
    expect(harness.db.tables.commander_checkins).toHaveLength(1);
  });

  it('a new operation is a new visit, and a malformed operation ID is refused', async () => {
    const headers = await staffHeader(STAFF);
    await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: OP } });
    await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: '66666666-6666-4666-8666-666666666666' } });
    expect(visits).toBe(2);
    const bad = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: 'not-a-uuid' } });
    expect(bad.statusCode).toBe(400);
    expect(visits).toBe(2);
  });

  it('check-ins without an operation ID still work as before', async () => {
    const headers = await staffHeader(STAFF);
    const res = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER } });
    expect(res.statusCode).toBe(200);
    expect(visits).toBe(1);
  });
});
