// @vitest-environment jsdom
/**
 * Phase 5 sponsor screen time, wired end to end in the browser: the clock's
 * Sponsor Logos tile says which sponsor is on screen, and the page meter
 * records it only on a paired room TV that is not a preview or rehearsal.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentClockBoard from '../../src/components/commander/displays/TournamentClockBoard';
import { useSponsorAirtime } from '../../src/lib/commander/useSponsorAirtime';
import { SPONSOR_AIRTIME_FLUSH_MS, SPONSOR_SHOWN_EVENT, currentSponsorShown } from '../../src/lib/commander/sponsorAirtime';

const VENUE = 990001;
const pairTv = () => localStorage.setItem('commander_tv_credential_v1', JSON.stringify({
  active: 'tv-bar', byId: { 'tv-bar': { token: 'tv-token', source: 'tv_pair', device_id: 'tv-bar', venue_id: String(VENUE) } },
}));

describe('sponsor screen time in the browser', () => {
  let root, host, posts;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    posts = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { posts.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ success: true }) }; }));
    localStorage.clear();
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

  const layout = { version: 1, zones: { left: [], center: [], right: ['sponsor_logos'], bottom: [] } };
  const sponsors = [{ id: 'sp-1', name: 'Prime Grill', seconds: 10 }, { id: 'sp-2', name: 'Rail Bar', seconds: 10 }];
  function Screen({ enabled, showTile = true }) {
    useSponsorAirtime({ venueId: VENUE, deviceId: 'tv-bar', enabled });
    return React.createElement(TournamentClockBoard, { countdown: '15:00', level: 3, blinds: '100 / 200', layout: showTile ? layout : null, facts: { sponsors } });
  }

  it('the tile announces each sponsor as it rotates', () => {
    const heard = [];
    const listen = e => heard.push(e.detail.id);
    window.addEventListener(SPONSOR_SHOWN_EVENT, listen);
    act(() => root.render(React.createElement(TournamentClockBoard, { countdown: '15:00', level: 3, blinds: '1 / 2', layout, facts: { sponsors } })));
    act(() => { vi.advanceTimersByTime(10_000); });
    window.removeEventListener(SPONSOR_SHOWN_EVENT, listen);
    expect(heard).toEqual(['sp-1', null, 'sp-2']);
    expect(currentSponsorShown('clock')).toBe('sp-2');
  });

  it('a paired TV records the measured time of each sponsor, starting with the one already on screen', () => {
    pairTv();
    act(() => root.render(React.createElement(Screen, { enabled: true })));
    // The tile turns every 10 seconds; each turn is its own render.
    for (let t = 0; t < SPONSOR_AIRTIME_FLUSH_MS; t += 10_000) act(() => { vi.advanceTimersByTime(10_000); });
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/api/commander/displays/sponsor-airtime');
    expect(posts[0].headers['x-device-credential']).toBe('tv-token');
    expect(posts[0].headers['x-staff-session']).toBeUndefined();
    const measured = posts[0].body.sponsors;
    expect(posts[0].body.surface).toBe('clock');
    expect(measured['sp-1'][0] + measured['sp-2'][0]).toBe(SPONSOR_AIRTIME_FLUSH_MS / 1000);
    expect(measured['sp-1']).toEqual([300, 30]);
    expect(measured['sp-2']).toEqual([300, 30]);
  });

  it('a preview, a rehearsal and a screen with no TV credential record nothing', () => {
    pairTv();
    act(() => root.render(React.createElement(Screen, { enabled: false })));
    act(() => { vi.advanceTimersByTime(SPONSOR_AIRTIME_FLUSH_MS * 2); });
    act(() => root.unmount());
    root = createRoot(host);
    localStorage.clear();
    act(() => root.render(React.createElement(Screen, { enabled: true })));
    act(() => { vi.advanceTimersByTime(SPONSOR_AIRTIME_FLUSH_MS * 2); });
    expect(posts).toEqual([]);
  });

  it('stops counting while the TV page is hidden', () => {
    pairTv();
    act(() => root.render(React.createElement(Screen, { enabled: true })));
    act(() => { vi.advanceTimersByTime(4_000); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { vi.advanceTimersByTime(SPONSOR_AIRTIME_FLUSH_MS); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    const total = posts.reduce((sum, p) => sum + Object.values(p.body.sponsors).reduce((s, pair) => s + pair[0], 0), 0);
    expect(total).toBe(4);
  });
});
