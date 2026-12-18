/**
 * GET /api/members/merge-plan (2026-12-18): manager-only, venue-scoped,
 * read-only inventory of what merging one member into another would move.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: mergePlan, findBlockers } = await import('../../pages/api/members/merge-plan.js');
const { MEMBER_REFERENCE_INVENTORY } = await import('../../src/lib/commander/memberMergeInventory.js');

const VENUE = 61;
const KEEP = '55555555-5555-4555-8555-555555555555';
const MERGE = '66666666-6666-4666-8666-666666666666';
const FOREIGN = '77777777-7777-4777-8777-777777777777';
const MANAGER = staffRow('mgr-1', VENUE, 'manager');
const FLOOR = staffRow('floor-1', VENUE, 'floor');
const OTHER = staffRow('mgr-9', 62, 'manager');

/** The memory DB has no like/contains; record them and treat them as matching nothing. */
function withTextFilters() {
  const db = harness.db;
  const base = db.client.from;
  db.textFilterCalls = [];
  db.client.from = (name) => {
    const b = base(name);
    b.like = (c, v) => { db.textFilterCalls.push([name, 'like', c, v]); return b.eq('__never__', '__never__'); };
    b.contains = (c, v) => { db.textFilterCalls.push([name, 'contains', c, v]); return b.eq('__never__', '__never__'); };
    return b;
  };
}

beforeEach(() => {
  harness.reset({
    commander_staff: [MANAGER, FLOOR, OTHER],
    commander_members: [
      { id: KEEP, venue_id: VENUE, first_name: 'Kim', last_name: 'Lee', id_number: 'Q1234567', user_id: null },
      { id: MERGE, venue_id: VENUE, first_name: 'Kim', last_name: 'Le', id_number: 'Q1234567', user_id: null },
      { id: FOREIGN, venue_id: 62, first_name: 'Kim', last_name: 'Lee' },
    ],
    commander_checkins: [
      { id: 1, venue_id: VENUE, member_id: MERGE },
      { id: 2, venue_id: VENUE, member_id: MERGE },
      { id: 3, venue_id: VENUE, member_id: KEEP },
    ],
    commander_member_comp_log: [{ id: 4, venue_id: VENUE, member_id: MERGE }],
    commander_table_sessions: [],
  });
  withTextFilters();
});

const q = (extra = {}) => ({ venue_id: String(VENUE), keep: KEEP, merge: MERGE, ...extra });

describe('GET /api/members/merge-plan', () => {
  it('counts every inventory reference for both members and writes nothing', async () => {
    const res = await call(mergePlan, { query: q(), headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.references).toHaveLength(MEMBER_REFERENCE_INVENTORY.length);
    const checkins = d.references.find((r) => r.table === 'commander_checkins');
    expect(checkins).toMatchObject({ merge_count: 2, keep_count: 1, available: true, in_merge_function: true });
    expect(d.references.find((r) => r.table === 'commander_member_comp_log').merge_count).toBe(1);
    expect(d.rows_to_move).toBe(3);
    // No blocker applies to this pair, so the merge action is offered.
    expect(d.blockers).toEqual([]);
    expect(d.action).toEqual({ name: 'merge_members', ready: true });
    expect(JSON.stringify(d)).not.toContain('Q1234567');
    expect(harness.db.writes).toEqual([]);
    // the note tag and array kinds are queried with their own operators
    expect(harness.db.textFilterCalls).toEqual(expect.arrayContaining([
      ['commander_cash_transactions', 'like', 'notes', `%[MEMBER:${MERGE}]%`],
      ['commander_club_announcements', 'contains', 'target_member_ids', [MERGE]],
    ]));
  });

  it('a table it cannot read is reported as not counted, never as 0', async () => {
    harness.db.failTables.commander_checkins = true;
    const res = await call(mergePlan, { query: q(), headers: await staffHeader(MANAGER) });
    const checkins = res.body.data.references.find((r) => r.table === 'commander_checkins');
    expect(checkins).toMatchObject({ available: false, merge_count: null, keep_count: null });
    expect(res.body.data.unavailable).toBeGreaterThanOrEqual(1);
  });

  it('refuses non-managers, other venues, a member of another venue, the same member and bad ids', async () => {
    expect((await call(mergePlan, { query: q(), headers: await staffHeader(FLOOR) })).statusCode).toBe(403);
    expect((await call(mergePlan, { query: q(), headers: await staffHeader(OTHER) })).statusCode).toBe(403);
    const foreign = await call(mergePlan, { query: q({ merge: FOREIGN }), headers: await staffHeader(MANAGER) });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body.code).toBe('NOT_IN_VENUE');
    const same = await call(mergePlan, { query: q({ merge: KEEP }), headers: await staffHeader(MANAGER) });
    expect(same.statusCode).toBe(400);
    expect(same.body.code).toBe('SAME_MEMBER');
    expect((await call(mergePlan, { query: q({ keep: 'nope' }), headers: await staffHeader(MANAGER) })).statusCode).toBe(400);
    expect((await call(mergePlan, { method: 'POST', query: q(), headers: await staffHeader(MANAGER) })).statusCode).toBe(405);
  });

  it('lists the refusals: different accounts and both seated', async () => {
    harness.db.tables.commander_members[0].user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    harness.db.tables.commander_members[1].user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    harness.db.tables.commander_table_sessions.push(
      { id: 10, venue_id: VENUE, member_id: KEEP, status: 'active' },
      { id: 11, venue_id: VENUE, member_id: MERGE, status: 'paused' },
    );
    const res = await call(mergePlan, { query: q(), headers: await staffHeader(MANAGER) });
    const codes = res.body.data.blockers.map((b) => b.code);
    expect(codes).toEqual(expect.arrayContaining(['DIFFERENT_ACCOUNTS', 'BOTH_SEATED']));
  });

  it('refuses when both hold a live entry in the same tournament', async () => {
    const rows = [
      { tournament_id: 't1', player_id: null, metadata: { member_id: KEEP }, status: 'seated' },
      { tournament_id: 't1', player_id: MERGE, metadata: {}, status: 'registered' },
    ];
    const builder = { select: () => builder, eq: () => builder, in: () => builder, or: () => builder, limit: async () => ({ data: rows, error: null }) };
    const client = { from: (t) => (t === 'commander_tournament_entries' ? builder : { select: () => ({ eq: () => ({ eq: () => ({ in: async () => ({ count: 0, error: null }) }) }) }) }) };
    const blockers = await findBlockers(client, { id: KEEP }, { id: MERGE }, VENUE);
    expect(blockers.map((b) => b.code)).toEqual(['BOTH_IN_SAME_LIVE_TOURNAMENT']);
  });

  it('the duplicate panel shows the plan; its one write is the confirmed merge (2026-12-18)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/components/commander/members/DuplicateMembersPanel.jsx'), 'utf8');
    expect(src).toMatch(/data-slot="merge-members-action"/);
    expect(src).toMatch(/\/api\/commander\/members\/merge-plan\?/);
    expect(src).not.toMatch(/Available Soon/i);
    // Exactly one write, to the merge route, offered only on a ready plan and
    // sent only with a reason and the "cannot be undone" confirmation.
    expect(src.match(/method: 'POST'/g)).toHaveLength(1);
    expect(src).toMatch(/commanderFetch\('\/api\/commander\/members\/merge',/);
    expect(src).toMatch(/if \(!plan\?\.action\?\.ready\) return null;/);
    expect(src).toMatch(/mergeRequestReady\(\{ reason, confirmed, busy \}\)/);
    const page = fs.readFileSync(path.resolve(__dirname, '../../pages/commander/members.js'), 'utf8');
    expect(page).toMatch(/canManageMembers && showDuplicates && venueId &&/);
  });
});
