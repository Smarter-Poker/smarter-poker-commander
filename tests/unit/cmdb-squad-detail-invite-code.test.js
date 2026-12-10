/**
 * Route audit 2026-12-10 (CMD-B), GET /api/squads/[id]: anyone holding the
 * squad id was sent every column, `invite_code` included (what a private
 * squad asks for before letting somebody join). The invite code now goes only
 * to a signed-in leader or member of that squad. A caller with no token still
 * gets the page the World Hub squad screen draws (it reads this route without
 * a token), including the roster ids its buttons depend on.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_SQUAD=<path to the origin/main copy>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));


const { default: squadRoute } = await import(process.env.CMDB_SQUAD || '../../pages/api/squads/[id]/index.js');

beforeEach(() => {
  harness.reset({
    commander_waitlist_groups: [{ id: 'sq-1', venue_id: 12, name: 'Friday Crew', leader_id: 'user-lead', game_type: 'nlh', stakes: '1/3', group_status: 'forming', is_private: true, invite_code: 'SECRET1', max_size: 6, prefer_same_table: true, accept_split: false }],
    commander_waitlist_group_members: [
      { id: 'gm-1', group_id: 'sq-1', player_id: 'user-lead', joined_at: '2026-12-01T00:00:00Z' },
      { id: 'gm-2', group_id: 'sq-1', player_id: 'user-member', joined_at: '2026-12-01T00:00:00Z' },
    ],
    poker_venues: [{ id: 12, name: 'Test Room', city: 'Chicago', state: 'IL' }],
  });
  harness.db.users['token-lead'] = { id: 'user-lead' };
  harness.db.users['token-member'] = { id: 'user-member' };
  harness.db.users['token-stranger'] = { id: 'user-stranger' };
});

const read = (token) => call(squadRoute, { method: 'GET', query: { id: 'sq-1' }, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe('GET /api/squads/[id]', () => {
  it('restricted: a caller with no token is not sent the invite code', async () => {
    const res = await read(null);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.squad.invite_code).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('SECRET1');
  });

  it('restricted: a signed-in player who is not in the squad is not sent it either', async () => {
    const res = await read('token-stranger');
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('SECRET1');
  });

  it('restricted: an invalid token is treated as no token', async () => {
    const res = await read('token-nobody');
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('SECRET1');
  });

  for (const [label, token] of [['leader', 'token-lead'], ['member', 'token-member']]) {
    it(`allowed: the squad's ${label} is sent the invite code`, async () => {
      const res = await read(token);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.squad.invite_code).toBe('SECRET1');
    });
  }

  it('allowed: the fields the World Hub squad page draws are still sent without a token', async () => {
    const { squad } = (await read(null)).body.data;
    expect(squad).toMatchObject({ id: 'sq-1', name: 'Friday Crew', leader_id: 'user-lead', game_type: 'nlh', stakes: '1/3', group_status: 'forming', max_size: 6, prefer_same_table: true, accept_split: false });
    expect(squad.poker_venues.name).toBe('Test Room');
    expect(squad.commander_waitlist_group_members.map((m) => m.player_id)).toEqual(['user-lead', 'user-member']);
  });
});
