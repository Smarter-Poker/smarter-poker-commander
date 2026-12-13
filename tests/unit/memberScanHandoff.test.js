// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stashPendingAamvaMember, consumePendingAamvaMember } from '../../src/lib/commander/scanFeedback';
const desk = { id: 'staff-1', venue_id: 10 };
const fields = { first_name: 'Fixture', id_number: 'FIXTURE-ID', raw: 'excluded' };

afterEach(() => {
  consumePendingAamvaMember(desk);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe('ID scan routing between staff pages', () => {
  it('keeps the form in the same tab, venue and staff session and only hands it off once', () => {
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    expect(stashPendingAamvaMember(fields, desk)).toBe(true);
    expect(consumePendingAamvaMember(desk)).toEqual({ first_name: 'Fixture', id_number: 'FIXTURE-ID' });
    expect(consumePendingAamvaMember(desk)).toBeNull();
    for (const other of [{ ...desk, venue_id: 11 }, { ...desk, id: 'staff-2' }]) {
      stashPendingAamvaMember(fields, desk);
      expect(consumePendingAamvaMember(other)).toBeNull();
      expect(consumePendingAamvaMember(desk)).toBeNull();
    }
    expect(writes).not.toHaveBeenCalled();
  });
  it('expires an unclaimed form and clears the timer on consumption or replacement', () => {
    vi.useFakeTimers();
    stashPendingAamvaMember(fields, desk);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(30_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(consumePendingAamvaMember(desk)).toBeNull();
    stashPendingAamvaMember(fields, desk);
    stashPendingAamvaMember({ first_name: 'Later' }, desk);
    expect(vi.getTimerCount()).toBe(1);
    expect(consumePendingAamvaMember(desk)).toEqual({ first_name: 'Later' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
