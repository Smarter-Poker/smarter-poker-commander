// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { acceptTvCredentialRenewal, clearTvCredentialIfCurrent, getTvCredential, setTvCredential, storeDeviceCredential, tvCredentialHeaders, fetchWithTvCredential, TV_CREDENTIAL_REVOKED_EVENT } from '../../src/lib/commander/deviceCredentialClient';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import * as credentialClient from '../../src/lib/commander/deviceCredentialClient';
import * as apiShape from '../../src/lib/commander/apiShape';
import * as publicRoomBudget from '../../src/lib/requestPace/publicRoomBudget.mjs';
import * as tvBurnInShield from '../../src/lib/commander/tvBurnInShield';
const router = vi.hoisted(() => ({ isReady: true, query: { device_id: 'tv-lobby' }, asPath: '/commander/displays/waitlist', replace: vi.fn().mockResolvedValue(true) }));
vi.mock('next/router', () => ({ useRouter: () => router }));
const staffSession = vi.hoisted(() => ({ value: null }));
vi.mock('../../src/lib/commander/clientAuth', () => ({ getStaffSession: () => staffSession.value }));
vi.mock('../../src/lib/commander/tvRealtime', () => ({ useTvRealtime: () => null }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...args) => fetch(...args) }));
vi.mock('../../src/components/seo/SEOHead', () => ({ default: () => null }));
vi.mock('../../src/lib/commander/useQrImage', () => ({ useQrImage: () => '' }));
vi.mock('../../src/hooks/useWakeLock', () => ({ default: () => {} }));
import useDisplayHeartbeat, { buildScreenUrl } from '../../src/hooks/useDisplayHeartbeat';
// The Pages Router keeps JSX in .js files; transpile the actual page with the
// locked compiler so its effects run here without changing global test config.
const pageModule = { exports: {} };
const pageDependencies = { react: React, 'react/jsx-runtime': jsxRuntime, 'next/dynamic': { default: () => () => null }, 'next/router': { useRouter: () => router }, 'lucide-react': new Proxy({}, { get: () => () => null }), '../src/components/seo/SEOHead': { default: () => null }, '../src/lib/commander/useQrImage': { useQrImage: () => '' }, '../src/lib/commander/deviceCredentialClient': credentialClient, '../src/lib/commander/tvPairing': { detectTvBrandFromUA: () => 'Fire TV', tvPairChannelName: () => 'test-pair' }, '../src/lib/supabase': { supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: () => {} } }, '../src/hooks/useDisplayHeartbeat': { buildScreenUrl }, '../src/lib/commander/apiShape': apiShape, '../src/hooks/useWakeLock': { default: () => {} }, '../src/lib/requestPace/publicRoomBudget.mjs': publicRoomBudget, '../src/lib/commander/tvBurnInShield': tvBurnInShield };
const compiledPage = ts.transpileModule(readFileSync('pages/tv.js', 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS }, fileName: 'tv.jsx' }).outputText;
new Function('require', 'module', 'exports', compiledPage)(name => { if (!(name in pageDependencies)) throw new Error(`Unmocked Page Dependency: ${name}`); return pageDependencies[name]; }, pageModule, pageModule.exports);
const TvPairingPage = pageModule.exports.default;
const renewal = token => ({ token, device_id: 'tv-lobby', venue_id: '12', expires_at: new Date(Date.now() + 180 * 86400000).toISOString() });
const pair = token => setTvCredential(renewal(token));
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); router.replace.mockClear(); staffSession.value = null; });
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
it.each(['staff', 'empty'])('the real heartbeat still reads device configuration with %s storage and no TV token', async session => {
  staffSession.value = session === 'staff' ? { venue_id: '12', role: 'owner' } : null;
  // The screen is a Fire Stick: only a TV receiver checks in without its own credential.
  const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 11; AFTMA08C15) Silk/130.4.1 like Chrome/130.0 Safari/537.36');
  const calls = [];
  const display = { device_id: 'tv-lobby', venue_id: '12', display_mode: 'waitlist', is_dimmed: true };
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push([url, init]);
    if (String(url).includes('health')) return Response.json({ success: true });
    if (String(url).endsWith('/heartbeat')) return Response.json({ success: true });
    return Response.json({ success: true, data: { display } });
  }));
  const { result } = renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(result.current.deviceConfig).toEqual(display));
  expect(calls.some(([url]) => String(url).endsWith('/heartbeat'))).toBe(true);
  expect(calls.some(([url]) => String(url).endsWith('/config'))).toBe(true);
  expect(calls.filter(([url]) => !String(url).includes('health')).every(([, init]) => !init.headers['x-device-credential'])).toBe(true);
  expect(getTvCredential('tv-lobby')).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
  ua.mockRestore();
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

it.each([401, 404])('real /tv resume follows a fresh assignment after delayed %s without opening a new pairing code', async status => {
  pair('old');
  let resolveOld;
  const fetcher = vi.fn(async (url, init) => {
    if (init?.headers?.['x-device-credential'] === 'old') return new Promise(resolve => { resolveOld = resolve; });
    if (String(url).endsWith('/config')) return Response.json({ success: true, data: { display: { device_id: 'tv-fresh', venue_id: '12', display_mode: 'waitlist' } } });
    return Response.json({ success: true });
  });
  vi.stubGlobal('fetch', fetcher);
  render(React.createElement(TvPairingPage));
  await waitFor(() => expect(resolveOld).toBeTypeOf('function'));
  setTvCredential({ ...renewal('fresh'), device_id: 'tv-fresh' });
  storeDeviceCredential('12', 'fresh');
  expect(acceptTvCredentialRenewal('tv-lobby', '12', 'old', renewal('late-old-device'))).toBe(false);
  await act(async () => { resolveOld(Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status })); });
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('device_id=tv-fresh')));
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/config'))).toHaveLength(2);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/displays/pair'))).toBe(false);
  expect(getTvCredential('tv-fresh').token).toBe('fresh');
  expect(tvCredentialHeaders('tv-fresh', '12')['x-device-credential']).toBe('fresh');
});

it('the maintained TV fetch wrapper never emits a stale refusal after a new active device pairing', async () => {
  window.history.replaceState({}, '', '/commander/displays/waitlist?device_id=tv-lobby&venue_id=12');
  pair('old');
  const revoked = vi.fn();
  window.addEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked);
  try {
    const response = await fetchWithTvCredential('/api/commander/displays/room-board', {}, async (_url, init) => {
      expect(init.headers['x-device-credential']).toBe('old');
      setTvCredential({ ...renewal('fresh'), device_id: 'tv-fresh' });
      storeDeviceCredential('12', 'fresh');
      return Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 });
    });
    expect(response.status).toBe(401);
    expect(revoked).not.toHaveBeenCalled();
    expect(getTvCredential(null).device_id).toBe('tv-fresh');
    expect(credentialClient.getDeviceCredential('12', null)).toBe('fresh');
  } finally {
    window.removeEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked);
    window.history.replaceState({}, '', '/');
  }
});

it.each(['canonical', 'legacy', 'renewed-legacy'])('real heartbeat refusal preserves %s pairing provenance', async origin => {
  if (origin === 'canonical') pair('old');
  else {
    storeDeviceCredential('12', 'legacy');
    localStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-lobby', venue_id: '12' }));
    if (origin === 'renewed-legacy') expect(acceptTvCredentialRenewal('tv-lobby', '12', 'legacy', renewal('renewed'))).toBe(true);
  }
  vi.stubGlobal('fetch', vi.fn(async url => String(url).includes('health') ? Response.json({ success: true }) : Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 })));
  renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(origin === 'canonical' ? '/commander/displays/pair?unpaired=1&venue=12' : '/commander/tv?reset=1'));
});
it('the wrapper preserves legacy origin after renewal migrates its token to canonical storage', async () => {
  window.history.replaceState({}, '', '/commander/displays/waitlist?device_id=tv-lobby&venue_id=12');
  storeDeviceCredential('12', 'legacy');
  expect(acceptTvCredentialRenewal('tv-lobby', '12', 'legacy', renewal('renewed'))).toBe(true);
  const revoked = vi.fn();
  window.addEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked);
  try {
    await fetchWithTvCredential('/api/commander/displays/room-board', {}, async () => Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 }));
    expect(revoked).toHaveBeenCalledOnce();
    expect(revoked.mock.calls[0][0].detail.source).toBe('tv_short');
  } finally { window.removeEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked); window.history.replaceState({}, '', '/'); }
});

it.each(['canonical', 'legacy'])('compatibility renewal cannot overwrite a new assignment after an old %s request', async origin => {
  const expiry = new Date(Date.now() + 5 * 86400000).toISOString();
  if (origin === 'canonical') setTvCredential({ ...renewal('old'), expires_at: expiry });
  else storeDeviceCredential('12', 'old', expiry);
  const result = await credentialClient.renewStoredTvCredential({ deviceId: 'tv-lobby', venueId: '12', fetchImpl: async () => {
    setTvCredential({ ...renewal('fresh'), device_id: 'tv-fresh' });
    storeDeviceCredential('12', 'fresh', expiry);
    return Response.json({ success: true, data: { device_credential: 'late-old-replacement', device_id: 'tv-lobby', venue_id: '12', expires_at: renewal('any').expires_at } });
  } });
  expect(result).toMatchObject({ renewed: false, reason: 'credential_replaced' });
  expect(getTvCredential(null)).toMatchObject({ token: 'fresh', device_id: 'tv-fresh' });
  expect(credentialClient.getDeviceCredential('12', null)).toBe('fresh');
});

function seedPreviouslyMigratedLegacy() {
  localStorage.setItem('commander_tv_credential_v1', JSON.stringify({ active: 'tv-lobby', byId: { 'tv-lobby': { token: 'old', device_id: 'tv-lobby', venue_id: '12', expires_at: renewal('old').expires_at } } }));
  localStorage.setItem('commander_paired_tv_v1', JSON.stringify({ device_id: 'tv-lobby', venue_id: 12 }));
  storeDeviceCredential('12', 'old', renewal('old').expires_at);
}
it.each(['heartbeat', 'wrapper', 'renewal'])('recovers exact live #516 legacy provenance in the actual %s consumer', async consumer => {
  seedPreviouslyMigratedLegacy();
  if (consumer === 'renewal') {
    expect(acceptTvCredentialRenewal('tv-lobby', '12', 'old', renewal('fresh'))).toBe(true);
    const persisted = JSON.parse(localStorage.getItem('commander_tv_credential_v1'));
    expect(persisted.byId['tv-lobby'].source).toBe('tv_short');
  } else if (consumer === 'heartbeat') {
    vi.stubGlobal('fetch', vi.fn(async url => String(url).includes('health') ? Response.json({ success: true }) : Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 })));
    renderHook(() => useDisplayHeartbeat({ venueId: '12', currentScreen: 'waitlist' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/commander/tv?reset=1'));
  } else {
    window.history.replaceState({}, '', '/commander/displays/waitlist?device_id=tv-lobby&venue_id=12');
    const revoked = vi.fn();
    window.addEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked);
    try {
      await fetchWithTvCredential('/api/commander/displays/room-board', {}, async () => Response.json({ error: { code: 'DEVICE_CREDENTIAL_REVOKED' } }, { status: 401 }));
      expect(revoked).toHaveBeenCalledOnce();
      expect(revoked.mock.calls[0][0].detail.source).toBe('tv_short');
    } finally { window.removeEventListener(TV_CREDENTIAL_REVOKED_EVENT, revoked); window.history.replaceState({}, '', '/'); }
  }
});
it.each(['canonical-only', 'foreign-device', 'foreign-venue', 'different-token', 'explicit-pair', 'explicit-short'])('does not infer legacy origin from %s beyond exact missing-origin identity', variation => {
  seedPreviouslyMigratedLegacy();
  const store = JSON.parse(localStorage.getItem('commander_tv_credential_v1'));
  const saved = JSON.parse(localStorage.getItem('commander_paired_tv_v1'));
  if (variation === 'canonical-only') localStorage.removeItem('commander_paired_tv_v1');
  if (variation === 'foreign-device') { saved.device_id = 'tv-other'; localStorage.setItem('commander_paired_tv_v1', JSON.stringify(saved)); }
  if (variation === 'foreign-venue') { saved.venue_id = 34; localStorage.setItem('commander_paired_tv_v1', JSON.stringify(saved)); }
  if (variation === 'different-token') storeDeviceCredential('12', 'other-token');
  if (variation === 'explicit-pair' || variation === 'explicit-short') {
    store.byId['tv-lobby'].source = variation === 'explicit-pair' ? 'tv_pair' : 'tv_short';
    localStorage.setItem('commander_tv_credential_v1', JSON.stringify(store));
    if (variation === 'explicit-short') localStorage.removeItem('commander_paired_tv_v1');
  }
  const before = localStorage.getItem('commander_tv_credential_v1');
  expect(getTvCredential('tv-lobby').source).toBe(variation === 'explicit-short' ? 'tv_short' : 'tv_pair');
  expect(localStorage.getItem('commander_tv_credential_v1')).toBe(before);
});

it('keeps a loading clock connected, withholds screen proof and checks in before offline expiry in low bandwidth mode', async () => {
  pair('active');
  const beats = [];
  const intervals = vi.spyOn(globalThis, 'setInterval');
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (String(url).endsWith('/heartbeat')) beats.push(JSON.parse(init.body));
    return Response.json({ success: true, data: { display: {
      device_id: 'tv-lobby', venue_id: '12', display_mode: 'clock', config: { low_bandwidth_mode: true },
    } } });
  }));
  try {
    const { rerender, result } = renderHook(({ screenReady }) => useDisplayHeartbeat({
      venueId: '12', currentScreen: 'clock', tournamentId: 'test-event', screenReady,
    }), { initialProps: { screenReady: false } });
    await waitFor(() => expect(result.current.deviceConfig?.config?.low_bandwidth_mode).toBe(true));
    expect(intervals.mock.calls.map(([, delay]) => delay)).toContain(90000);
    expect(beats[0]?.screen_ready).toBe(false);
    expect(beats[0]).not.toHaveProperty('screen');
    expect(beats[0]).not.toHaveProperty('tournament_id');
    rerender({ screenReady: true });
    await waitFor(() => expect(beats.at(-1)).toMatchObject({ screen: 'clock', tournament_id: 'test-event' }));
  } finally {
    intervals.mockRestore();
  }
});

it.each([503, 200])('keeps the saved pairing after an unavailable or mismatched boot response (%s)', async status => {
  pair('active');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { display: {
    venue_id: '34', device_id: 'tv-elsewhere', display_mode: 'waitlist',
  } } }, { status })));
  const screen = render(React.createElement(TvPairingPage));
  expect(await screen.findByText('Retry Connection')).toBeTruthy();
  expect(screen.container.querySelector('[data-tv-pair-code]')).toBeNull();
  expect(getTvCredential('tv-lobby')?.token).toBe('active');
  expect(router.replace).not.toHaveBeenCalled();
});
