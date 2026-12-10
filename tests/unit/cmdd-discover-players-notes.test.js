/**
 * Route audit 2026-12-10 (CMD-D), GET /api/home-games/discover?type=players:
 * every listed player's own preference note (`notes`, written by the player
 * for themselves) was sent to any signed-in user, and the route read every
 * column of the preferences row to do it. The note is no longer read or sent.
 * Real handler, in-memory database.
 * Pre-fix run: CMDD_DISCOVER=<path to the copy of the route before this change>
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
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: discover } = await import(process.env.CMDD_DISCOVER || '../../pages/api/home-games/discover.js');

beforeEach(() => {
  resetWithExtras({
    commander_player_preferences: [
      { id: 'pp-1', player_id: 'user-listed', auto_join_waitlist: true, preferred_games: ['nlh'], preferred_stakes: ['1/3'], notes: 'PRIVATE NOTE: I Only Play When My Boss Is Away', table_vibe: 'quiet',
        profiles: { id: 'user-listed', display_name: 'Listed Player', avatar_url: null, city: 'Chicago', state: 'IL' } },
      { id: 'pp-2', player_id: 'user-me', auto_join_waitlist: true, preferred_games: ['plo'], preferred_stakes: ['2/5'], notes: 'my own note',
        profiles: { id: 'user-me', display_name: 'Me', avatar_url: null, city: 'Chicago', state: 'IL' } },
    ],
  });
  harness.db.users['token-me'] = { id: 'user-me' };
});

const find = (token, query = {}) => call(discover, { method: 'GET', query: { type: 'players', ...query }, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe('GET /api/home-games/discover?type=players', () => {
  it('restricted: another player\'s private preference note is not sent', async () => {
    const res = await find('token-me');
    expect(res.statusCode).toBe(200);
    expect(res.body.players).toHaveLength(1);
    expect(res.body.players[0].notes).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE NOTE');
  });

  it('allowed: the fields a player card shows are still sent', async () => {
    const res = await find('token-me');
    expect(res.body.players[0]).toEqual({
      id: 'user-listed', display_name: 'Listed Player', avatar_url: null, city: 'Chicago', state: 'IL',
      preferred_games: ['nlh'], preferred_stakes: ['1/3'],
    });
  });

  it('allowed: the game and stakes filters still work', async () => {
    expect((await find('token-me', { game_type: 'nlh', stakes: '1/3' })).body.players).toHaveLength(1);
    expect((await find('token-me', { game_type: 'plo' })).body.players).toHaveLength(0);
  });

  it('unchanged: a caller with no token is refused', async () => {
    const res = await find(null);
    expect(res.statusCode).toBe(401);
  });
});
