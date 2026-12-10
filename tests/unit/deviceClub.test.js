import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loginWithDeviceClub, readDeviceClubPreference, saveDeviceClubPreference } from '../../src/lib/commander/deviceClub';
import { readConfirmationClub } from '../../src/lib/commander/clubConfirmation';

const user = { id: 'operator' };
let replace;
beforeEach(() => {
  const data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k),
  });
  replace = vi.fn();
  vi.stubGlobal('window', { location: { replace } });
});
afterEach(() => vi.unstubAllGlobals());

describe('device-specific club selection', () => {
  it('uses the usual sign-in when unset, and keeps preferences separate by user', async () => {
    saveDeviceClubPreference('other', '1996');
    const complete = vi.fn().mockResolvedValue(true);
    expect(await loginWithDeviceClub(user, complete)).toBe(true);
    expect(complete).toHaveBeenCalledWith();
    expect(readDeviceClubPreference('other')).toBe('1996');
    saveDeviceClubPreference('other', '');
    expect(readDeviceClubPreference('other')).toBeNull();
  });
  it('prompts before creating a staff session when Ask is selected', async () => {
    saveDeviceClubPreference(user.id, 'ask');
    const complete = vi.fn();
    expect(await loginWithDeviceClub(user, complete)).toBe(true);
    expect(complete).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith('/commander/choose-club');
  });
  it('keeps an unchecked remember setting across the picker', async () => {
    saveDeviceClubPreference(user.id, 'ask');
    await loginWithDeviceClub(user, vi.fn(), false);
    expect(replace).toHaveBeenCalledWith('/commander/choose-club?remember=0');
  });
  it('requires an exact match and returns to the picker when membership changes', async () => {
    saveDeviceClubPreference(user.id, '1996');
    const complete = vi.fn().mockResolvedValue({ status: 403 });
    expect(await loginWithDeviceClub(user, complete)).toBe(true);
    expect(complete).toHaveBeenCalledWith({ preferredVenueId: '1996', requirePreferredVenue: true });
    expect(replace).toHaveBeenCalledOnce();
  });
  it('preserves network errors for retry', async () => {
    saveDeviceClubPreference(user.id, '1996');
    expect(await loginWithDeviceClub(user, () => ({ status: 503 }))).toEqual({ status: 503 });
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('staff form identity', () => {
  const staff = { venue_id: 1996, id: 'operator', user_id: 'owner', role: 'floor', venue_name: 'Club JAQK' };
  function capture(s) {
    localStorage.setItem('commander_staff', JSON.stringify(s));
    return readConfirmationClub();
  }
  it('retains case from the matching venue and tolerates session renewal', () => {
    localStorage.setItem('commander_venue', JSON.stringify({ id: 1996, name: 'Club JAQK' }));
    const opened = capture(staff);
    expect(opened.name).toBe('Club JAQK');
    expect(capture({ ...staff, sig: 'new', session_ts: 88 }).key).toBe(opened.key);
    localStorage.setItem('commander_venue', JSON.stringify({ id: 123, name: 'Other' }));
    expect(readConfirmationClub().name).toBe('Club JAQK');
  });
  it('invalidates stale forms on a venue, operator, user or role change and sign-out', () => {
    const opened = capture(staff);
    for (const change of [{ venue_id: 123 }, { id: 'different' }, { user_id: 'other' }, { role: 'owner' }]) {
      expect(capture({ ...staff, ...change }).key).not.toBe(opened.key);
    }
    localStorage.removeItem('commander_staff');
    expect(readConfirmationClub()).toBeNull();
  });
});
