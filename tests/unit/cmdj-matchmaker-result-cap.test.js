/**
 * Route audit 2026-12-10 (CMD-J): GET /api/home-games/matchmaker put the
 * caller's `max_results` straight into the AI prompt ("Return up to N
 * matches") and the result slice. It is now 1 to 20.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call } from './helpers/w2cHarness';
import { resetCmdj, routePath } from './helpers/cmdjHarness';

const prompts = vi.hoisted(() => []);
const fakeAi = vi.hoisted(() => () => ({
  chat: { completions: { create: async (req) => { prompts.push(JSON.stringify(req)); return { choices: [{ message: { content: '{"matches":[]}' } }] }; } } },
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/grokClient', () => ({ getAIClient: fakeAi }));
vi.mock(process.env.CMDJ_PRE ? `${process.env.CMDJ_PRE}/src/lib/grokClient.js` : '../../src/lib/grokClient.js', () => ({ getAIClient: fakeAi }));

const { default: matchmaker } = await import(routePath('pages/api/home-games/matchmaker.js'));
const PLAYER = { id: '55555555-5555-4555-8555-555555555555' };

beforeEach(() => {
  prompts.length = 0;
  resetCmdj({
    profiles: [{ id: PLAYER.id, display_name: 'Pat', city: 'Oak Lawn', state: 'IL' }],
    commander_home_groups: [{ id: 'g-1', name: 'Tuesday Game', is_active: true, is_private: false, city: 'Oak Lawn', state: 'IL' }],
    commander_home_games: [],
  });
  harness.db.users['player-token'] = PLAYER;
  // 2026-12-10 (W1-E): the durable per-account model cap, under its limit.
  harness.db.rpcHandlers.check_rate_limit_strict = () => ({ data: true, error: null });
});

describe('GET /api/home-games/matchmaker', () => {
  it('restricted: a requested 100000 results asks the model for at most 20', async () => {
    const res = await call(matchmaker, { method: 'GET', query: { max_results: '100000' }, headers: { authorization: 'Bearer player-token' } });
    expect(res.statusCode).toBe(200);
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain('Return up to 20 matches');
    expect(prompts[0]).not.toContain('100000');
  });
});
