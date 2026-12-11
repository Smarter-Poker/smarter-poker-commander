// @vitest-environment jsdom
// A floor page follows a club switch made in another tab (2026-12-11).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import useClubSwitchFollow, {
  CLUB_SWITCH_NOTICE_KEY, clubSwitchNotice, detectClubSwitch, isFloorRoute, isStaffStorageEvent, readStaffVenue,
} from '../../src/lib/commander/useClubSwitchFollow';

const staff = (venue_id, venue_name) => JSON.stringify({ id: 's1', venue_id, venue_name });
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

describe('club switch decision', () => {
  it('reads the stored venue', () => {
    expect(readStaffVenue(staff(42, ' Bay 101 '))).toEqual({ id: '42', name: 'Bay 101' });
    expect(readStaffVenue('')).toBeNull();
    expect(readStaffVenue('{bad')).toBeNull();
    expect(readStaffVenue(JSON.stringify({ id: 's1' }))).toBeNull();
  });
  it('detects only a real change of venue', () => {
    expect(detectClubSwitch('v1', staff('v1', 'Old'))).toBeNull();
    expect(detectClubSwitch(1, staff('1', 'Old'))).toBeNull(); // number vs string id
    expect(detectClubSwitch('v1', staff('v2', 'New Club'))).toEqual({ id: 'v2', name: 'New Club' });
    expect(detectClubSwitch(null, staff('v2', 'New Club'))).toBeNull(); // page not loaded yet
    expect(detectClubSwitch('v1', '')).toBeNull(); // sign-out is the layout's job
  });
  it('listens to the staff key and full clears only', () => {
    expect(isStaffStorageEvent({ type: 'storage', key: 'commander_staff' })).toBe(true);
    expect(isStaffStorageEvent({ type: 'storage', key: null })).toBe(true);
    expect(isStaffStorageEvent({ type: 'storage', key: 'commander_venue_timezone' })).toBe(false);
    expect(isStaffStorageEvent({ type: 'commander:staff-session-refreshed' })).toBe(true);
  });
  it('follows in place only on floor pages', () => {
    for (const path of ['/commander/tables', '/commander/dealer-rotation', '/commander/floor-calls', '/commander/floor', '/commander/table-tablets']) {
      expect(isFloorRoute(path)).toBe(true);
    }
    expect(isFloorRoute('/commander/floor?tableId=7')).toBe(true);
    expect(isFloorRoute('/commander/cashier')).toBe(false);
    expect(isFloorRoute('/commander/dashboard')).toBe(false);
  });
  it('words the notice in Title Case', () => {
    expect(clubSwitchNotice('Bay 101')).toBe('Switched To Bay 101');
    expect(clubSwitchNotice('')).toBe('Switched To Another Club');
  });
});

describe('useClubSwitchFollow', () => {
  it('reloads once with a parked notice when another tab switches the club', () => {
    localStorage.setItem('commander_staff', staff('v1', 'Old Club'));
    const reload = vi.fn();
    const { result } = renderHook(() => useClubSwitchFollow('v1', { reload }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'commander_venue_timezone' })); });
    expect(reload).not.toHaveBeenCalled();

    localStorage.setItem('commander_staff', staff('v2', 'New Club'));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'commander_staff' })); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(CLUB_SWITCH_NOTICE_KEY)).toBe('Switched To New Club');
    expect(result.current.notice).toBe('Switched To New Club');

    // A second event for the same new club does not reload again.
    act(() => { window.dispatchEvent(new CustomEvent('commander:staff-session-refreshed')); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores a same-club session renew', () => {
    localStorage.setItem('commander_staff', staff('v1', 'Old Club'));
    const reload = vi.fn();
    renderHook(() => useClubSwitchFollow('v1', { reload }));
    act(() => { window.dispatchEvent(new CustomEvent('commander:staff-session-refreshed', { detail: { venue_id: 'v1', via: 'renew' } })); });
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows the parked notice after the reload until dismissed', () => {
    sessionStorage.setItem(CLUB_SWITCH_NOTICE_KEY, 'Switched To New Club');
    const { result } = renderHook(() => useClubSwitchFollow('v2', { reload: vi.fn() }));
    expect(result.current.notice).toBe('Switched To New Club');
    // The loaded view mounts again after the loading view: it still sees the notice.
    const again = renderHook(() => useClubSwitchFollow('v2', { reload: vi.fn() }));
    expect(again.result.current.notice).toBe('Switched To New Club');
    act(() => { result.current.dismiss(); });
    expect(result.current.notice).toBeNull();
    expect(sessionStorage.getItem(CLUB_SWITCH_NOTICE_KEY)).toBeNull();
  });
});
