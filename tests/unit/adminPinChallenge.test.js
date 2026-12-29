import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { evaluateAdminEdgeGate } from '../../src/lib/commander/edgeProxyCore';
import { apiError, readJson } from '../../src/lib/commander/apiShape';

let commanderFetch;
const snapshots = '/api/commander/admin/venue-snapshots';
const renew = '/api/commander/staff-session/renew';
const staff = JSON.stringify({ user_id: 'u1', venue_id: 77, role: 'owner', sig: 'fixture', session_ts: Date.now() });

beforeEach(async () => {
  vi.resetModules();
  ({ commanderFetch } = await import('../../src/lib/commander/commanderFetch'));
  vi.stubGlobal('window', {
    location: { origin: 'https://commander.smarter.poker', pathname: '/commander/system-info' },
    dispatchEvent: vi.fn(),
  });
  const store = {
    commander_staff: staff,
    'smarter-poker-auth': JSON.stringify({ access_token: 'page-fixture', user: { id: 'u1' } }),
  };
  vi.stubGlobal('localStorage', {
    getItem: key => store[key] ?? null,
    setItem: vi.fn(),
  });
  vi.stubGlobal('sessionStorage', { setItem: vi.fn() });
});

afterEach(() => vi.unstubAllGlobals());

it('shows the real edge challenge in the snapshot panel without renewing or expiring staff', async () => {
  const denial = await evaluateAdminEdgeGate({
    pathname: snapshots, cookieHeader: null,
    readSessionCookie: () => null, verifySession: async () => null,
  });
  expect(denial).toMatchObject({ action: 'deny_api', status: 401 });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(denial.body, denial)));
  const result = await commanderFetch(snapshots + '?venue_id=77');
  expect(result.status).toBe(401);
  expect(apiError(result, await readJson(result), 'Venue Configuration Snapshots')).toContain('Admin PIN Required');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(window.dispatchEvent).not.toHaveBeenCalled();
  expect(sessionStorage.setItem).not.toHaveBeenCalled();
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

it('does not suppress a genuine staff refusal after the admin PIN gate passes', async () => {
  const decision = await evaluateAdminEdgeGate({
    pathname: snapshots, cookieHeader: null,
    readSessionCookie: () => 'fixture', verifySession: async () => ({ valid: true }),
  });
  expect(decision).toEqual({ action: 'pass', reason: 'verified' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Staff Authentication Required' }, { status: 401 })));
  expect((await commanderFetch(snapshots)).status).toBe(401);
  expect(fetch.mock.calls.map(([url]) => url)).toContain(renew);
  expect(window.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'commander:unauthorized' }));
});
