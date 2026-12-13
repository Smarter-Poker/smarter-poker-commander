import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../pages/api/waitlist/close-game';
import { promiseLike } from './helpers/memoryDb';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn(), signer: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: mocks.guard }));
vi.mock('../../src/lib/commander/deskGameSigner', () => ({ requireDeskGameSigner: mocks.signer }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const key = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
async function call(changes = {}, method = 'POST') {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method, body: { game_type: ' NLH ', stakes: ' 1/2 ', request_id: key, ...changes } }, res);
  return res;
}
describe('closing a waitlist from the desk', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ id: 'terminal', venue_id: 54, role: 'owner' });
    mocks.signer.mockResolvedValue({ id: 'verified-signer' });
    mocks.rpc.mockImplementation(() => promiseLike({ data: { removed_count: 2 } }));
  });
  it('binds the closure to the signed staff member, room and stable request', async () => {
    const res = await call({ staff_id: 'untrusted', keep_if_running: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenCalledWith('commander_close_waitlist_interest', {
      p_venue: 54, p_game_type: 'NLH', p_stakes: '1/2', p_staff: 'verified-signer', p_request_id: key, p_keep_if_running: false,
    });
  });
  it('rejects another venue and incomplete requests before checking the PIN', async () => {
    expect((await call({ venue_id: 55 })).status).toHaveBeenCalledWith(403);
    expect((await call({ request_id: '' })).status).toHaveBeenCalledWith(400);
    expect((await call({ stakes: undefined })).status).toHaveBeenCalledWith(400);
    expect((await call({}, 'GET')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('requires both a signed session and a verified signer', async () => {
    mocks.signer.mockResolvedValue(null);
    await call();
    mocks.guard.mockResolvedValue(null);
    await call();
    expect(mocks.signer).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('surfaces the authoritative in-play conflict', async () => {
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', details: 'GAME_IN_PLAY',
      message: 'End the running game on the dealer tablet before closing this waitlist.' } }));
    const res = await call();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: {
      code: 'GAME_IN_PLAY', message: 'End The Running Game On The Dealer Tablet Before Closing This Waitlist.',
    } });
  });
});
