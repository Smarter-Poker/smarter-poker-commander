/**
 * Route audit 2026-12-10, GET /api/squads: the list answered anyone with
 * every column of every squad, which included `invite_code` (what a private
 * squad asks for before letting somebody join) and each member's account id.
 * It now answers a staff session with its own room's squads (no invite
 * codes), a signed-in player with the squads they lead or belong to (the
 * invite code only on those they lead), and nobody else.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_SQUADS=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: squads } = await import(process.env.CMDA_SQUADS || '../../pages/api/squads/index.js');

const FLOOR_A = staffRow('floor-a', 12, 'floor');

beforeEach(() => {
  harness.reset({
    commander_staff: [FLOOR_A],
    commander_waitlist_groups: [
      { id: 'sq-1', venue_id: 12, leader_id: 'user-lead', game_type: 'nlh', stakes: '1/3', group_status: 'forming', is_private: true, invite_code: 'SECRET1', created_at: '2026-12-01T00:00:00Z' },
      { id: 'sq-2', venue_id: 34, leader_id: 'user-other', game_type: 'plo', stakes: '2/5', group_status: 'forming', is_private: true, invite_code: 'SECRET2', created_at: '2026-12-02T00:00:00Z' },
    ],
    commander_waitlist_group_members: [
      { id: 'gm-1', group_id: 'sq-1', player_id: 'user-lead', joined_at: '2026-12-01T00:00:00Z' },
      { id: 'gm-2', group_id: 'sq-1', player_id: 'user-member', joined_at: '2026-12-01T00:00:00Z' },
      { id: 'gm-3', group_id: 'sq-2', player_id: 'user-other', joined_at: '2026-12-02T00:00:00Z' },
    ],
  });
  harness.db.users['token-lead'] = { id: 'user-lead' };
  harness.db.users['token-member'] = { id: 'user-member' };
  harness.db.users['token-stranger'] = { id: 'user-stranger' };
});

const list = (headers = {}, query = {}) => call(squads, { method: 'GET', headers, query });
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const codes = (res) => JSON.stringify(res.body);

describe('GET /api/squads', () => {
  it('restricted: a caller with no sign-in gets nothing', async () => {
    const res = await list();
    expect(res.statusCode).toBe(401);
    expect(codes(res)).not.toContain('SECRET');
  });

  it('restricted: a signed-in stranger sees no squad and no invite code', async () => {
    const res = await list(bearer('token-stranger'));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.squads).toHaveLength(0);
    expect(codes(res)).not.toContain('SECRET');
  });

  it('restricted: a member sees their squad but not its invite code, and no other squad', async () => {
    const res = await list(bearer('token-member'));
    expect(res.body.data.squads.map((s) => s.id)).toEqual(['sq-1']);
    expect(codes(res)).not.toContain('SECRET');
  });

  it('restricted: staff see their own room only, never another room\'s squads or any invite code', async () => {
    const res = await list(await staffHeader(FLOOR_A));
    expect(res.body.data.squads.map((s) => s.id)).toEqual(['sq-1']);
    expect(codes(res)).not.toContain('SECRET');
    expect((await list(await staffHeader(FLOOR_A), { venue_id: '34' })).statusCode).toBe(403);
  });

  it('allowed: the leader gets their squad with its invite code and members', async () => {
    const res = await list(bearer('token-lead'));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.squads).toHaveLength(1);
    expect(res.body.data.squads[0].invite_code).toBe('SECRET1');
    expect(res.body.data.squads[0].commander_waitlist_group_members).toHaveLength(2);
  });
});
