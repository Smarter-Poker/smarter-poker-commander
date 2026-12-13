import { beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../pages/api/dealer/end-game';
import { promiseLike } from './helpers/memoryDb';

const api = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn(), device: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: api.rpc }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: api.guard }));
vi.mock('../../src/lib/commander/deviceCredential', () => ({ checkDeviceCredential: api.device, DEVICE_CREDENTIAL_HEADER: 'x-device-credential' }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));

const body = { table_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', game_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  table_number: 6, request_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
async function post(changes = {}) {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler({ method: 'POST', headers: { 'x-device-credential': 'paired-fixture' }, body: { ...body, ...changes } }, res);
  return res;
}
describe('dealer tablet End Game', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.guard.mockResolvedValue({ id: 'staff', venue_id: 7, role: 'dealer' });
    api.device.mockResolvedValue({ device: { venue_id: 7, kind: 'tablet', table_number: 6 } });
    api.rpc.mockImplementation(() => promiseLike({ data: { closed: true } }));
  });
  it('binds a signed dealer to the paired table and verified venue', async () => {
    const res = await post({ venue_id: 800, staff_id: 'untrusted' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(api.rpc).toHaveBeenCalledWith('commander_tablet_end_cash_game', {
      p_venue: 7, p_table: body.table_id, p_game: body.game_id, p_staff: 'staff', p_key: body.request_id, p_table_number: 6,
    });
  });
  it.each([{venue_id: 8, kind: 'tablet', table_number: 6}, {venue_id: 7, kind: 'tablet', table_number: 5}, {venue_id: 7, kind: 'kiosk', table_number: 6}])('rejects an incorrectly paired dealer device', async device => {
    api.device.mockResolvedValue({ device });
    expect((await post()).status).toHaveBeenCalledWith(403);
    expect(api.rpc).not.toHaveBeenCalled();
  });
  it('rejects revoked devices and preserves floor authority', async () => {
    api.device.mockResolvedValue({ error: { status: 401, code: 'DEVICE_CREDENTIAL_REVOKED' } });
    expect((await post()).status).toHaveBeenCalledWith(401);
    expect(api.rpc).not.toHaveBeenCalled();
    api.guard.mockResolvedValue({ id: 'staff', venue_id: 7, role: 'floor' });
    expect((await post()).status).toHaveBeenCalledWith(200);
    expect(api.device).toHaveBeenCalledTimes(1);
  });
  it('requires signed staff, permitted role, valid table and stable request id', async () => {
    expect((await post({ request_id: '' })).status).toHaveBeenCalledWith(400);
    expect((await post({ table_number: 0 })).status).toHaveBeenCalledWith(400);
    api.guard.mockResolvedValue({ id: 's', venue_id: 7, role: 'brush' });
    expect((await post()).status).toHaveBeenCalledWith(403);
    api.guard.mockResolvedValue(null);
    await post();
    expect(api.rpc).not.toHaveBeenCalled();
  });
  it('forwards transaction rejection to the tablet', async () => {
    api.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', message: 'The Game Still Has Players' } }));
    expect((await post()).status).toHaveBeenCalledWith(409);
  });
});
