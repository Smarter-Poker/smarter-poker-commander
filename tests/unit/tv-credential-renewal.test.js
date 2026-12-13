// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { acceptTvCredentialRenewal, clearTvCredentialIfCurrent, getTvCredential, setTvCredential, storeDeviceCredential, tvCredentialHeaders } from '../../src/lib/commander/deviceCredentialClient';
const router = vi.hoisted(() => ({ query: { device_id: 'tv-lobby' }, asPath: '/commander/displays/waitlist', replace: vi.fn().mockResolvedValue(true) }));
vi.mock('next/router', () => ({ useRouter: () => router }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffSession: () => null }));
vi.mock('../../src/lib/commander/tvRealtime', () => ({ useTvRealtime: () => null }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...args) => fetch(...args) }));
import useDisplayHeartbeat from '../../src/hooks/useDisplayHeartbeat';
const renewal = token => ({ token, device_id: 'tv-lobby', venue_id: '12', expires_at: new Date(Date.now() + 180 * 86400000).toISOString() });
const pair = token => setTvCredential(renewal(token));
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); router.replace.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('atomically adopts the renewal and rejects delayed old responses and refusals', () => {
  pair('old');
  storeDeviceCredential('12', 'old');
  expect(acceptTvCredentialRenewal('tv-lobby', '12', 'old', renewal('fresh'))).toBe(true);
  expect(tvCredentialHeaders('tv-lobby', '12')['x-device-credential']).toBe('fresh');
  expect(acceptTvCredentialRenewal('tv-lobby', '12', 'old', renewal('older-response'))).toBe(false);
  expect(clearTvCredentialIfCurrent('tv-lobby', '12', 'old')).toBe(false);
  expect(getTvCredential('tv-lobby').token).toBe('fresh');
  expect(clearTvCredentialIfCurrent('tv-lobby', '12', 'fresh')).toBe(true);
  expect(getTvCredential('tv-lobby')).toBeNull();
});
it('migrates short-code room storage into canonical TV storage without accepting another room/device', () => {
  storeDeviceCredential('12', 'legacy');
  expect(acceptTvCredentialRenewal('tv-lobby', '34', 'legacy', renewal('wrong-room'))).toBe(false);
  expect(acceptTvCredentialRenewal('tv-other', '12', 'legacy', renewal('wrong-device'))).toBe(false);
  expect(acceptTvCredentialRenewal('tv-lobby', '12', 'legacy', renewal('fresh'))).toBe(true);
  expect(getTvCredential('tv-lobby').token).toBe('fresh');
});
it('the real heartbeat hook persists renewal before its config request', async () => {
  pair('old');
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push([url, init]);
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true, credential_renewal: renewal('fresh') });
    return Response.json({ success: true, data: { display: { device_id: 'tv-lobby', venue_id: '12', display_mode: 'waitlist' } } });
  }));
  renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(calls.some(([url]) => String(url).endsWith('/config'))).toBe(true));
  expect(calls.find(([url]) => String(url).endsWith('/heartbeat'))[1].headers['x-device-credential']).toBe('old');
  expect(calls.find(([url]) => String(url).endsWith('/config'))[1].headers['x-device-credential']).toBe('fresh');
  expect(getTvCredential('tv-lobby').token).toBe('fresh');
});
it('the real heartbeat hook cannot unpair a fresh credential when an older request returns 401', async () => {
  pair('old');
  let resolveHeartbeat;
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/heartbeat')) return new Promise(resolve => { resolveHeartbeat = resolve; });
    return Response.json({ success: true });
  }));
  renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(resolveHeartbeat).toBeTypeOf('function'));
  pair('fresh');
  await act(async () => { resolveHeartbeat(Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 })); });
  expect(getTvCredential('tv-lobby').token).toBe('fresh');
  expect(router.replace).not.toHaveBeenCalled();
});
