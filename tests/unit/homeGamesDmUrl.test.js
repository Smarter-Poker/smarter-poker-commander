/**
 * POST /api/home-games/groups/[id]/dm-player answers the URL the World Hub
 * opens (2026-12-17).
 *
 * The three World Hub callers (home-games/[id], [id]/manage, [id]/roster) do
 * `if (data.success && data.dm_url) router.push(data.dm_url)` and otherwise
 * show "Failed To Start Message". Both RPCs behind the route return
 * conversation_id and no URL, and the route passed the RPC result through, so
 * every Message button failed after the conversation had been created.
 */
import { it, expect, vi, beforeEach } from 'vitest';

const rpc = vi.fn();
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc }) }));
vi.mock('../../src/lib/commander/auth', () => ({ guardUser: async () => ({ id: '44444444-4444-4444-8444-444444444441' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: handler } = await import('../../pages/api/home-games/groups/[id]/dm-player.js');
const GROUP = '11111111-1111-4111-8111-111111111111';
const TARGET = '44444444-4444-4444-8444-444444444442';
const CONVERSATION = '66666666-6666-4666-8666-666666666661';

async function send(body) {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(d) { this.data = d; return this; } };
  await handler({ method: 'POST', query: { id: GROUP }, headers: { authorization: 'Bearer t' }, body }, res);
  return res;
}

beforeEach(() => rpc.mockReset());

it('returns a Messenger URL for the conversation the roster RPC opened', async () => {
  rpc.mockResolvedValue({ data: { success: true, conversation_id: CONVERSATION, created: true, message_sent: false }, error: null });
  const res = await send({ target_user_id: TARGET });
  expect(res.code).toBe(200);
  expect(res.data).toMatchObject({ success: true, conversation_id: CONVERSATION, dm_url: `/hub/messenger?conversation=${CONVERSATION}` });
});

it('returns the same URL shape from the game RPC', async () => {
  rpc.mockResolvedValue({ data: { success: true, conversation_id: CONVERSATION, created: false, message_sent: true }, error: null });
  const res = await send({ target_user_id: TARGET, game_id: '22222222-2222-4222-8222-222222222222' });
  expect(rpc.mock.calls[0][0]).toBe('start_home_game_player_dm');
  expect(res.data.dm_url).toBe(`/hub/messenger?conversation=${CONVERSATION}`);
});

it('never claims success without a conversation the URL can open', async () => {
  for (const conversation_id of [undefined, null, '', 'javascript:alert(1)', '../x']) {
    rpc.mockResolvedValue({ data: { success: true, conversation_id }, error: null });
    const res = await send({ target_user_id: TARGET });
    expect(res.code).toBe(502);
    expect(res.data.success).toBe(false);
    expect(res.data.dm_url).toBeUndefined();
  }
});
