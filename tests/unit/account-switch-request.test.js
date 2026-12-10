import { afterEach, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../vendor/commander-shared/src/lib/commander/commanderFetch';
import { getStaffSession } from '../../vendor/commander-shared/src/lib/commander/clientAuth';
import { refreshStaffSession } from '../../vendor/commander-shared/src/lib/commander/staffSession';

vi.mock('../../vendor/commander-shared/src/lib/commander/clientAuth', () => ({
  getToken: () => 'fixture', getStaffSession: vi.fn(),
}));
vi.mock('../../vendor/commander-shared/src/lib/commander/staffSession', () => ({
  refreshStaffSession: vi.fn(),
}));

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it.each(['request', 'refresh'])('a venue change during %s prevents replaying the original mutation', async phase => {
  vi.stubGlobal('window', {});
  let venue = 10;
  getStaffSession.mockImplementation(() => JSON.stringify({ venue_id: venue, role: 'owner' }));
  refreshStaffSession.mockImplementation(async () => { venue = 20; return true; });
  const send = vi.fn(async () => {
    if (phase === 'request') venue = 20;
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal('fetch', send);
  expect((await commanderFetch('/fixture', { method: 'POST', body: '{}' })).status).toBe(401);
  expect(send).toHaveBeenCalledTimes(1);
});
