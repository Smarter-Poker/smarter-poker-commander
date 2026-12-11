import { describe, expect, it, vi } from 'vitest';
import { nextVenueLocalStart, parseVenueLocalStart, venueLocalStart } from '../../src/lib/commander/tournamentSchedule';

const zone = 'America/New_York';

describe('venue tournament schedule inputs', () => {
  it('keeps the venue wall time when cloning across either DST change', () => {
    expect(nextVenueLocalStart('2026-03-08T00:00:00Z', zone)).toBe('2026-03-14T19:00');
    expect(parseVenueLocalStart('2026-03-14T19:00', zone)?.toISOString()).toBe('2026-03-14T23:00:00.000Z');
    expect(nextVenueLocalStart('2026-11-01T00:00:00Z', zone)).toBe('2026-11-07T20:00');
    expect(parseVenueLocalStart('2026-11-07T20:00', zone)?.toISOString()).toBe('2026-11-08T01:00:00.000Z');
  });

  it('uses the venue calendar for an unscheduled source instead of starting from the Unix epoch', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-03-08T00:00:00Z'));
      expect(venueLocalStart(null, zone)).toBe('');
      expect(nextVenueLocalStart(null, zone)).toBe('2026-03-14T19:00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects nonexistent or invalid input before a scheduling write', () => {
    expect(parseVenueLocalStart('2026-03-08T02:30', zone)).toBeNull();
    expect(parseVenueLocalStart('2026-02-29T18:00', zone)).toBeNull();
    expect(parseVenueLocalStart('2026-03-08T25:00', zone)).toBeNull();
    expect(parseVenueLocalStart('2026-03-08T03:30', undefined)).toBeNull();
    expect(parseVenueLocalStart('2026-03-08T03:30', zone)?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('preserves an unchanged start in the repeated fall hour', () => {
    const existing = '2026-11-01T06:30:00Z';
    expect(venueLocalStart(existing, zone)).toBe('2026-11-01T01:30');
    expect(parseVenueLocalStart('2026-11-01T01:30', zone, existing)?.toISOString()).toBe('2026-11-01T06:30:00.000Z');
    expect(parseVenueLocalStart('2026-11-01T01:30', zone)?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });
});
