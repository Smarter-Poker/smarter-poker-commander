// @vitest-environment jsdom
/**
 * The real TV heartbeat hook recovers a lost or refused credential by itself
 * (tvReconnect.js) and only shows the pairing screen when nothing can be recovered.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { getTvCredential, setTvCredential } from '../../src/lib/commander/deviceCredentialClient';
const router = vi.hoisted(() => ({ isReady: true, query: { device_id: 'tv-lobby' }, asPath: '/commander/displays/waitlist', replace: vi.fn().mockResolvedValue(true) }));
vi.mock('next/router', () => ({ useRouter: () => router }));
const staffSession = vi.hoisted(() => ({ value: null }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffSession: () => staffSession.value }));
vi.mock('../../src/lib/commander/tvRealtime', () => ({ useTvRealtime: () => null }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...args) => fetch(...args) }));
import useDisplayHeartbeat from '../../src/hooks/useDisplayHeartbeat';

const display = { device_id: 'tv-lobby', venue_id: '12', display_mode: 'waitlist' };
const expires = () => new Date(Date.now() + 180 * 86400000).toISOString();
const tokenOf = (init) => init?.headers?.['x-device-credential'] || '';
const refusal = (code) => Response.json({ success: false, error: { code, message: 'Refused' } }, { status: 401 });
const recovered = () => Response.json({ success: true, data: { reconnected: true, device_credential: 'recovered', device_id: 'tv-lobby', venue_id: '12', device_name: 'Lobby', expires_at: expires() } });

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); router.replace.mockClear(); staffSession.value = null; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('a screen with nothing in storage recovers its pairing before its first heartbeat', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push([String(url), tokenOf(init)]);
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/displays/reconnect')) return recovered();
    if (!tokenOf(init)) return refusal('AUTH_REQUIRED');
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true });
    return Response.json({ success: true, data: { display } });
  }));
  const { result } = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(result.current.deviceConfig).toMatchObject(display));
  expect(getTvCredential('tv-lobby').token).toBe('recovered');
  const heartbeat = calls.find(([url]) => url.endsWith('/displays/heartbeat'));
  expect(heartbeat[1]).toBe('recovered');
  expect(calls.findIndex(([url]) => url.endsWith('/displays/reconnect'))).toBeLessThan(calls.indexOf(heartbeat));
  expect(router.replace).not.toHaveBeenCalled();
  expect(result.current.credentialRevoked).toBe(false);
});

it('a refused stored credential is replaced through the saved pairing instead of unpairing the screen', async () => {
  setTvCredential({ token: 'stale', device_id: 'tv-lobby', venue_id: '12', expires_at: expires() });
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/displays/reconnect')) return recovered();
    if (tokenOf(init) === 'stale') return refusal('DEVICE_CREDENTIAL_INVALID');
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true });
    return Response.json({ success: true, data: { display } });
  }));
  const { result } = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(result.current.deviceConfig).toMatchObject(display));
  expect(getTvCredential('tv-lobby').token).toBe('recovered');
  expect(router.replace).not.toHaveBeenCalled();
  expect(result.current.credentialRevoked).toBe(false);
});

it('a screen the room really unpaired still goes to pairing', async () => {
  setTvCredential({ token: 'stale', device_id: 'tv-lobby', venue_id: '12', expires_at: expires() });
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/displays/reconnect')) return refusal('RECONNECT_UNAVAILABLE');
    if (tokenOf(init) === 'stale') return refusal('DEVICE_CREDENTIAL_REVOKED');
    return refusal('AUTH_REQUIRED');
  }));
  const { result } = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(result.current.credentialRevoked).toBe(true));
  expect(getTvCredential('tv-lobby')).toBeNull();
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('/commander/displays/pair?unpaired=1')));
});

it('a staff preview with a live session never asks for a reconnect', async () => {
  staffSession.value = { venue_id: '12', role: 'owner' };
  const urls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    urls.push(String(url));
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true });
    return Response.json({ success: true, data: { display } });
  }));
  const { result } = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(result.current.deviceConfig).toMatchObject(display));
  expect(urls.some((url) => url.endsWith('/displays/reconnect'))).toBe(false);
});

it('a wall TV carrying only an expired staff session recovers its pairing through the shared fetch wrapper', async () => {
  const { fetchWithTvCredential } = await import('../../src/lib/commander/deviceCredentialClient');
  staffSession.value = { venue_id: '12', role: 'owner' };
  const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 11; AFTMA08C15) CommanderTvKiosk/1.0');
  const replace = vi.fn();
  vi.stubGlobal('location', { pathname: '/commander/displays/waitlist', search: '?venue_id=12', replace });
  vi.stubGlobal('fetch', vi.fn(async () => recovered()));
  // Earlier cases in this file leave a refusal backoff; a fresh module state is not needed because force is not used here.
  const { reconnectTvCredential } = await import('../../src/lib/commander/deviceCredentialClient');
  await reconnectTvCredential({ force: true });
  localStorage.clear();
  const response = await fetchWithTvCredential('/api/commander/waitlist', {}, async () => refusal('INVALID_SESSION'));
  expect(response.status).toBe(401);
  await waitFor(() => expect(replace).toHaveBeenCalledWith('/commander/tv'));
  expect(getTvCredential('tv-lobby').token).toBe('recovered');
  ua.mockRestore();
});

it.each([
  ['the Commander TV app', 'Mozilla/5.0 (Linux; Android 11; AFTMA08C15 Build/RS8149) AppleWebKit/537.36 Chrome/118.0 Mobile Safari/537.36 CommanderTvKiosk/1.0'],
  ['Silk on a Fire Stick', 'Mozilla/5.0 (Linux; Android 11; AFTMA08C15) AppleWebKit/537.36 (KHTML, like Gecko) Silk/130.4.1 like Chrome/130.0.6723.102 Safari/537.36'],
  ['Silk in desktop mode', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Silk/130.4.1 like Chrome/130.0.6723.102 Safari/537.36'],
])('%s counts as a room TV for reconnecting; a staff desktop does not', async (_name, agent) => {
  const { isTvReceiver } = await import('../../src/lib/commander/deviceCredentialClient');
  const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(agent);
  expect(isTvReceiver()).toBe(true);
  ua.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  expect(isTvReceiver()).toBe(false);
  ua.mockRestore();
});

it('a staff desktop with an expired session is never sent to TV pairing', async () => {
  const { fetchWithTvCredential } = await import('../../src/lib/commander/deviceCredentialClient');
  staffSession.value = { venue_id: '12', role: 'owner' };
  const replace = vi.fn();
  vi.stubGlobal('location', { pathname: '/commander/displays/waitlist', search: '?venue_id=12', replace });
  const fetchSpy = vi.fn(async () => recovered());
  vi.stubGlobal('fetch', fetchSpy);
  const response = await fetchWithTvCredential('/api/commander/waitlist', {}, async () => refusal('INVALID_SESSION'));
  expect(response.status).toBe(401);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it('a TV link opened on a staff computer never reports that TV as connected; a Fire Stick on a staff sign-in does', async () => {
  staffSession.value = { venue_id: '12', role: 'owner' };
  const urls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    urls.push(String(url));
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true });
    return Response.json({ success: true, data: { display } });
  }));
  const desk = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(desk.result.current.deviceConfig).toMatchObject(display));
  expect(urls.some((url) => url.endsWith('/heartbeat'))).toBe(false);
  desk.unmount();
  const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 11; AFTMA08C15) Silk/130.4.1 like Chrome/130.0 Safari/537.36');
  renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(urls.some((url) => url.endsWith('/heartbeat'))).toBe(true));
  ua.mockRestore();
});

it('the pairing screen address answers on both origins and carries the lost TV', async () => {
  const { tvPairingUrl } = await import('../../src/lib/commander/deviceCredentialClient');
  expect(tvPairingUrl()).toBe('/commander/tv');
  expect(tvPairingUrl({ lost: true, deviceId: 'tv-a' })).toBe('/commander/tv?lost=1&device_id=tv-a');
});

it('a Fire TV whose board is loading fine without a pairing is left alone', async () => {
  const { fetchWithTvCredential } = await import('../../src/lib/commander/deviceCredentialClient');
  const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 11; AFTT) Silk/130.4.1 like Chrome/130.0 Safari/537.36');
  const replace = vi.fn();
  vi.stubGlobal('location', { pathname: '/commander/displays/waitlist', search: '', replace });
  const fetchSpy = vi.fn(async () => refusal('RECONNECT_UNAVAILABLE'));
  vi.stubGlobal('fetch', fetchSpy);
  window.__commanderTvFeedHealth = { last_good_at: Date.now() };
  await fetchWithTvCredential('/api/commander/tournaments/x/floor-view', {}, async () => refusal('AUTH_REQUIRED'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  delete window.__commanderTvFeedHealth;
  ua.mockRestore();
});
