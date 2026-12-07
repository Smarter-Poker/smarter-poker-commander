import { describe, it, expect } from 'vitest';
import { roomDayStatus } from '../../src/lib/commander/roomDayStatus';
import { findUnfinishedTournaments } from '../../src/lib/commander/unfinishedTournaments';

describe('dashboard day status', () => {
  it('says the day was not opened when games run on a closed day', () => {
    expect(roomDayStatus({ roomOpen: false, openTables: 3, seatedPlayers: 21 }).label).toBe('Day Not Opened');
    expect(roomDayStatus({ roomOpen: false, openTables: 0, seatedPlayers: 0, activeTournaments: 1 }).tone).toBe('is-warning');
  });
  it('plain open and closed are unchanged, unknown shows nothing', () => {
    expect(roomDayStatus({ roomOpen: true, openTables: 3 }).label).toBe('Room Open');
    expect(roomDayStatus({ roomOpen: false, openTables: 0, seatedPlayers: 0 }).label).toBe('Room Closed');
    expect(roomDayStatus({ roomOpen: null })).toBeNull();
  });
});

describe('unfinished events', () => {
  const NOW = Date.parse('2026-12-07T12:00:00Z');
  it('flags a live event with no clock activity for twelve hours', () => {
    const out = findUnfinishedTournaments([
      { id: 'old', name: 'QA Verify $50', status: 'running', settings: { clock_state: { levelStartedAt: '2026-12-06T21:03:00Z' } } },
      { id: 'tonight', status: 'running', settings: { clock_state: { levelStartedAt: '2026-12-07T11:40:00Z' } } },
      { id: 'done', status: 'completed', actual_start: '2026-12-01T00:00:00Z' },
      { id: 'reg', status: 'registration', scheduled_start: '2026-12-01T00:00:00Z' },
    ], NOW);
    expect(out).toEqual([{ id: 'old', name: 'QA Verify $50', idleHours: 14 }]);
  });
  it('a paused event counts from when it was paused', () => {
    const t = { id: 'p', status: 'paused', actual_start: '2026-12-05T00:00:00Z', settings: { clock_state: { pausedAt: '2026-12-07T10:00:00Z' } } };
    expect(findUnfinishedTournaments([t], NOW)).toEqual([]);
  });
  it('handles junk input', () => {
    expect(findUnfinishedTournaments(null, NOW)).toEqual([]);
  });
});
