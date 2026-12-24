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

const birthday = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../../src/lib/commander/loyaltyAwards', async (original) => ({ ...(await original()), checkBirthday: birthday }));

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
    expect(replay.body.data).toMatchObject({ member_id: MEMBER, total_visits: 4 });
    expect(replay.body.idempotent_replay).toBe(true);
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

  it('the older idempotency_key is held by the same receipt, not by one server\'s memory', async () => {
    const headers = await staffHeader(STAFF);
    const body = { member_id: MEMBER, idempotency_key: 'offline-checkin-minute-1' };
    await call(checkin, { method: 'POST', headers, body });
    await call(checkin, { method: 'POST', headers, body });
    expect(visits).toBe(1);
    expect(harness.db.tables.commander_floor_operation_receipts).toHaveLength(1);
  });

  it('a replay obeys today\'s rules: a member banned since is refused', async () => {
    const headers = await staffHeader(STAFF);
    harness.db.tables.commander_members[0].membership_status = 'banned';
    const res = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER, operation_id: OP } });
    expect(res.statusCode).toBe(403);
    expect(visits).toBe(0);
  });

  it('a failure after the visit was recorded does not let the retry count it again', async () => {
    const headers = await staffHeader(STAFF);
    birthday.mockRejectedValueOnce(new Error('late failure'));
    const body = { member_id: MEMBER, operation_id: OP };
    harness.db.tables.commander_members[0].date_of_birth = '1990-01-01';
    const first = await call(checkin, { method: 'POST', headers, body });
    expect(first.statusCode).toBe(500);
    const retry = await call(checkin, { method: 'POST', headers, body });
    expect(retry.body).toMatchObject({ success: true, idempotent_replay: true, data: { total_visits: 4 } });
    expect(visits).toBe(1);
  });

  it('check-ins without an operation ID still work as before', async () => {
    const headers = await staffHeader(STAFF);
    const res = await call(checkin, { method: 'POST', headers, body: { member_id: MEMBER } });
    expect(res.statusCode).toBe(200);
    expect(visits).toBe(1);
  });
});
