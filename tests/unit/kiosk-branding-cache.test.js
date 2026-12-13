// @vitest-environment jsdom
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import useClubBranding from '../../src/lib/commander/useClubBranding';
const KEY = 'commander_branding';
let fetcher;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('commander_staff', 'local-branding-fixture');
  localStorage.setItem('commander_venue', JSON.stringify({ id: 1996, name: 'Club JAQK' }));
  fetcher = vi.fn(async () => ({ json: async () => ({ success: true, data: { club_logo_url: '/images/commander/kiosk/club-jaqk.webp', venue_profile: { name: 'Club JAQK' } } }) }));
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
describe('official logo cache and existing invalidation owners', () => {
  it('refetches a fresh legacy spade cache and records the current version under the existing key', async () => {
    localStorage.setItem(KEY, JSON.stringify({ club_name: 'Club JAQK', logo_url: '/old-spade.png', fetched_at: Date.now() }));
    const { result } = renderHook(() => useClubBranding());
    await waitFor(() => expect(result.current.logoUrl).toBe('/images/commander/kiosk/club-jaqk.webp'));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(KEY))).toMatchObject({ cache_version: 2, logo_url: '/images/commander/kiosk/club-jaqk.webp' });
  });
  it('reuses a current cache and the Settings invalidation still refreshes it', async () => {
    localStorage.setItem(KEY, JSON.stringify({ cache_version: 2, club_name: 'Club JAQK', logo_url: '/current-logo.png', fetched_at: Date.now() }));
    const { result } = renderHook(() => useClubBranding());
    await waitFor(() => expect(result.current.logoUrl).toBe('/current-logo.png'));
    expect(fetcher).not.toHaveBeenCalled();
    await act(async () => result.current.invalidateCache());
    await waitFor(() => expect(result.current.logoUrl).toBe('/images/commander/kiosk/club-jaqk.webp'));
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('the existing club switcher reset cannot leave the previous club logo behind', async () => {
    localStorage.setItem(KEY, JSON.stringify({ cache_version: 2, club_name: 'Previous Club', logo_url: '/previous.png', fetched_at: Date.now() }));
    // AccountSwitcher and CommanderLayout already remove this exact key.
    localStorage.removeItem(KEY);
    localStorage.setItem('commander_venue', JSON.stringify({ id: 1996, name: 'Club JAQK' }));
    const { result } = renderHook(() => useClubBranding());
    await waitFor(() => expect(result.current.clubName).toBe('Club JAQK'));
    await waitFor(() => expect(result.current.logoUrl).toBe('/images/commander/kiosk/club-jaqk.webp'));
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
