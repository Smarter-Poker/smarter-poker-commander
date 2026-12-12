// @vitest-environment jsdom
// Keep the last good floor data when a refresh fails (2026-12-11).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus, { StaleDataBanner, cachedVenueTimeZone, formatLastGoodTime } from '../../src/components/commander/shared/FloorDataStatus.jsx';
import ClubSwitchNotice from '../../src/components/commander/shared/ClubSwitchNotice.jsx';

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.useRealTimers(); });

const at = Date.parse('2026-12-11T20:41:00Z'); // 2:41 PM in Chicago

describe('formatLastGoodTime', () => {
  it('prints the venue time when the zone is known', () => {
    expect(formatLastGoodTime(at, 'America/Chicago')).toBe('2:41 PM');
    expect(formatLastGoodTime(at, 'America/New_York')).toBe('3:41 PM');
  });
  it('reads the cached venue zone only for the signed-in venue', () => {
    localStorage.setItem('commander_staff', JSON.stringify({ venue_id: 'v1' }));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 'v1', time_zone: 'America/Chicago' }));
    expect(cachedVenueTimeZone()).toBe('America/Chicago');
    localStorage.setItem('commander_staff', JSON.stringify({ venue_id: 'v2' }));
    expect(cachedVenueTimeZone()).toBeNull();
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 'v2', time_zone: 'Not/AZone' }));
    expect(cachedVenueTimeZone()).toBeNull();
  });
});

describe('useLastGoodData', () => {
  it('fail() is false before the first load and true after it', () => {
    const { result } = renderHook(() => useLastGoodData());
    let kept;
    act(() => { kept = result.current.fail(); });
    expect(kept).toBe(false);
    expect(result.current.stale).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    act(() => { result.current.succeed(); });
    vi.setSystemTime(at + 60000);
    act(() => { kept = result.current.fail(); });
    expect(kept).toBe(true);
    // The banner names the last good read, not the failure.
    expect(result.current).toMatchObject({ stale: true, loadedAt: at });
    act(() => { result.current.fail(); });
    expect(result.current.loadedAt).toBe(at);
    act(() => { result.current.succeed(); });
    expect(result.current.stale).toBe(false);
  });
});

describe('StaleDataBanner', () => {
  it('renders nothing while the data is current', () => {
    const { container } = render(h(StaleDataBanner, { lastGood: { stale: false }, onRetry: () => {} }));
    expect(container.innerHTML).toBe('');
  });
  it('says when the data was last updated and retries', () => {
    const onRetry = vi.fn();
    render(h(StaleDataBanner, { lastGood: { stale: true, loadedAt: at }, onRetry, timeZone: 'America/Chicago' }));
    const banner = screen.getByRole('status');
    expect(banner.textContent).toBe('Not Updated Since 2:41 PM. Retry');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(banner.textContent).not.toMatch(/\u2014/);
  });
});

describe('ClubSwitchNotice', () => {
  it('shows the new club and dismisses itself', () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    render(h(ClubSwitchNotice, { notice: 'Switched To Bay 101', onDone, durationMs: 1000 }));
    expect(screen.getByRole('status').textContent).toBe('Switched To Bay 101');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
  it('FloorDataStatus is the stale banner', () => {
    render(h(FloorDataStatus, { lastGood: { stale: true, loadedAt: at }, onRetry: () => {}, timeZone: 'America/Chicago' }));
    expect(screen.getByRole('status').textContent).toBe('Not Updated Since 2:41 PM. Retry');
  });
});
