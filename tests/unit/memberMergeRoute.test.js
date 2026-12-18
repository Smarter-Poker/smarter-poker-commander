/**
 * POST /api/members/merge (2026-12-18): managers only, this venue only, a
 * reason, one call to commander_merge_duplicate_members, and its refusals
 * passed through as they are.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: merge, mergeErrorAnswer } = await import('../../pages/api/members/merge.js');
const { mergeRequestReady } = await import('../../src/lib/commander/memberMergeAction.js');

const VENUE = 61;
const KEEP = '55555555-5555-4555-8555-555555555555';
const DUP = '66666666-6666-4666-8666-666666666666';
const MANAGER = staffRow('a1111111-1111-4111-8111-111111111111', VENUE, 'manager');
const FLOOR = staffRow('b2222222-2222-4222-8222-222222222222', VENUE, 'floor');
const OTHER = staffRow('c3333333-3333-4333-8333-333333333333', 62, 'manager');

let calls;
let answer;
beforeEach(() => {
  harness.reset({ commander_staff: [MANAGER, FLOOR, OTHER] });
  calls = [];
  answer = { data: { merged: true, target_id: KEEP, source_id: DUP, moved: { checkins: 2, tournament_entries: 1 } }, error: null };
  harness.db.rpcHandlers.commander_merge_duplicate_members = (args) => { calls.push(args); return answer; };
});

const body = (extra = {}) => ({ venue_id: VENUE, keep: KEEP, merge: DUP, reason: 'Same person, two cards', ...extra });

describe('POST /api/members/merge', () => {
  it('a manager merges with one call carrying the reason and the actor', async () => {
    const res = await call(merge, { method: 'POST', body: body(), headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ target_id: KEEP, source_id: DUP, moved: { checkins: 2, tournament_entries: 1 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ p_venue_id: VENUE, p_source_id: DUP, p_target_id: KEEP, p_actor_staff_id: MANAGER.id, p_merge_reason: 'Same person, two cards', p_target_patch: null });
  });

  it('refuses non-managers, other venues, missing reasons, the same member and GET, without calling the merge', async () => {
    expect((await call(merge, { method: 'POST', body: body(), headers: await staffHeader(FLOOR) })).statusCode).toBe(403);
    expect((await call(merge, { method: 'POST', body: body(), headers: await staffHeader(OTHER) })).statusCode).toBe(403);
    expect((await call(merge, { method: 'POST', body: body({ reason: ' x ' }), headers: await staffHeader(MANAGER) })).body.code).toBe('REASON_REQUIRED');
    expect((await call(merge, { method: 'POST', body: body({ merge: KEEP }), headers: await staffHeader(MANAGER) })).body.code).toBe('SAME_MEMBER');
    expect((await call(merge, { method: 'POST', body: body({ keep: 'nope' }), headers: await staffHeader(MANAGER) })).statusCode).toBe(400);
    expect((await call(merge, { method: 'GET', headers: await staffHeader(MANAGER) })).statusCode).toBe(405);
    expect(calls).toEqual([]);
  });

  it('passes the database refusals through and never claims a merge on an unknown error', async () => {
    answer = { data: null, error: { code: '23505', message: 'Both Members Are Entered In The Same Live Tournament. Settle One Entry Before Merging.' } };
    let res = await call(merge, { method: 'POST', body: body(), headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/Same Live Tournament/);
    answer = { data: null, error: { code: 'P0002', message: 'Source Member Record Not Found At This Venue' } };
    expect((await call(merge, { method: 'POST', body: body(), headers: await staffHeader(MANAGER) })).statusCode).toBe(404);
    answer = { data: null, error: { code: '08006', message: 'connection lost' } };
    res = await call(merge, { method: 'POST', body: body(), headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
    expect(mergeErrorAnswer({ code: '22023', message: 'Lawfully Erased Member Records Cannot Be Merged' })).toMatchObject({ status: 400 });
  });
});

describe('the Merge button sends only with a reason and the confirmation', () => {
  it('mergeRequestReady', () => {
    expect(mergeRequestReady({ reason: 'Same person', confirmed: true, busy: false })).toBe(true);
    expect(mergeRequestReady({ reason: 'ab', confirmed: true })).toBe(false);
    expect(mergeRequestReady({ reason: 'Same person', confirmed: false })).toBe(false);
    expect(mergeRequestReady({ reason: 'Same person', confirmed: true, busy: true })).toBe(false);
  });
});
